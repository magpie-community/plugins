"""可选 Git Worktree 写隔离：完整变更导出（含新文件/二进制/新提交）、补丁校验与失败保留。

安全边界声明（严格诚实）：
- Git Worktree 隔离的是「主 Agent 与后台 Gemini 并发写同一工作树时的文件覆盖冲突」；
- 它本身不是操作系统级权限沙箱：若 Gemini.app 获得了上层父目录授权，理论上仍可访问同父目录下其他路径。
"""
from __future__ import annotations

import os
import shutil
import stat
import subprocess
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from gemini_agent.config import canonical_path
from gemini_agent.protocol import (
    UnsafePathError,
    _open_dir_chain_nofollow,
    ensure_no_symlink_components,
    validate_safe_id,
)

WORKTREE_ROOT_NAME = ".gemini-agent-worktrees"


class WorktreeError(RuntimeError):
    """Git Worktree 准备、导出或验证异常。"""


@dataclass
class WorktreeSession:
    repo_root: str
    worktree_path: str
    base_commit: str
    canonical_mount: str = ""
    worktree_dev_ino: Optional[tuple[int, int]] = None
    has_submodules: bool = False
    dirty_base_ignored: bool = False
    warnings: list[str] = field(default_factory=list)


@dataclass
class WorktreeExportResult:
    ok: bool
    base_commit: str
    head_commit: str
    has_changes: bool
    patch_bytes: bytes
    changed_files: list[str] = field(default_factory=list)
    untracked_files: list[str] = field(default_factory=list)
    extra_commits: list[str] = field(default_factory=list)
    apply_verified: bool = False
    preserved: bool = False
    preserve_reason: str = ""
    warnings: list[str] = field(default_factory=list)
    snapshot_tree: str = ""
    can_cleanup_after_persist: bool = False

    def to_metadata(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "base_commit": self.base_commit,
            "head_commit": self.head_commit,
            "has_changes": self.has_changes,
            "patch_bytes": len(self.patch_bytes),
            "changed_files": self.changed_files,
            "untracked_files": self.untracked_files,
            "extra_commits": self.extra_commits,
            "apply_verified": self.apply_verified,
            "preserved": self.preserved,
            "preserve_reason": self.preserve_reason,
            "warnings": self.warnings,
            "isolation_boundary_note": "Worktree 仅隔离工作区并发写冲突，不替代父目录级文件访问边界。",
        }


def _run_git(
    cwd: str | Path,
    args: list[str],
    *,
    env: Optional[dict[str, str]] = None,
    timeout: float = 30.0,
    text: bool = True,
) -> subprocess.CompletedProcess:
    merged_env = os.environ.copy()
    if env:
        merged_env.update(env)
    return subprocess.run(
        ["git", "-C", str(cwd)] + args,
        capture_output=True,
        text=text,
        env=merged_env,
        timeout=timeout,
    )


def inspect_git_repo(project_dir: str) -> dict[str, Any]:
    """预检目标项目 Git 状态（是否有效仓库、有无 HEAD、是否脏工作区、有无子模块）。"""
    canon = canonical_path(project_dir)
    top = _run_git(canon, ["rev-parse", "--show-toplevel"])
    if top.returncode != 0:
        return {"is_git_repo": False, "error": (top.stderr or "不是有效的 Git 仓库").strip()}
    repo_root = canonical_path(top.stdout.strip())
    head = _run_git(repo_root, ["rev-parse", "--verify", "HEAD"])
    if head.returncode != 0:
        return {"is_git_repo": True, "repo_root": repo_root, "has_head": False, "error": "仓库尚无初始提交 HEAD"}
    base_commit = head.stdout.strip()
    st = _run_git(repo_root, ["status", "--porcelain=v1"])
    dirty_lines = [ln for ln in (st.stdout or "").splitlines() if ln.strip()]
    has_submodules = (Path(repo_root) / ".gitmodules").is_file()
    return {
        "is_git_repo": True,
        "repo_root": repo_root,
        "has_head": True,
        "base_commit": base_commit,
        "is_dirty": len(dirty_lines) > 0,
        "dirty_count": len(dirty_lines),
        "has_submodules": has_submodules,
    }


def create_worktree(
    *,
    canonical_mount: str,
    canonical_project: str,
    task_id: str,
    allow_dirty_base: bool = False,
) -> WorktreeSession:
    """在挂载根下的独立隐藏目录创建基于固定 HEAD 基准的 detached worktree。"""
    try:
        validate_safe_id(task_id, "task_id")
    except UnsafePathError as exc:
        raise WorktreeError(str(exc)) from exc
    info = inspect_git_repo(canonical_project)
    if not info.get("is_git_repo") or not info.get("has_head"):
        raise WorktreeError(str(info.get("error") or "无法创建 Git Worktree"))
    if info.get("is_dirty") and not allow_dirty_base:
        raise WorktreeError(
            f"目标仓库存在 {info['dirty_count']} 处未提交改动；"
            f"worktree 默认基于已提交 HEAD 创建且不会包含未提交改动。"
            f"请先提交/暂存，或显式传 --allow-dirty-base 仅基于当前 HEAD({info['base_commit'][:10]}) 创建。"
        )

    repo_root = info["repo_root"]
    base_commit = info["base_commit"]
    mount_path = Path(canonical_path(canonical_mount))
    wt_root = mount_path / WORKTREE_ROOT_NAME
    try:
        ensure_no_symlink_components(wt_root, stop_at=mount_path)
    except UnsafePathError as exc:
        raise WorktreeError(f"拒绝在符号链接目录下创建工作树：{exc}") from exc
    wt_root.mkdir(parents=True, exist_ok=True)
    try:
        ensure_no_symlink_components(wt_root, stop_at=mount_path)
        wt_path = wt_root / task_id
        ensure_no_symlink_components(wt_path, stop_at=mount_path)
    except UnsafePathError as exc:
        raise WorktreeError(f"工作树路径校验失败：{exc}") from exc
    if wt_path.exists() or wt_path.is_symlink():
        raise WorktreeError(f"工作树目录已存在：{wt_path}")

    res = _run_git(repo_root, ["worktree", "add", "--detach", str(wt_path), base_commit], timeout=60.0)
    if res.returncode != 0:
        raise WorktreeError(f"git worktree add 失败：{(res.stderr or res.stdout).strip()}")

    wt_canon = canonical_path(wt_path)
    try:
        ensure_no_symlink_components(wt_path, stop_at=mount_path)
        Path(wt_canon).relative_to(mount_path)
    except (UnsafePathError, ValueError) as exc:
        # 严禁对已逃逸到授权挂载根之外的外部路径执行 worktree remove --force，仅 prune 元数据并报错！
        _run_git(repo_root, ["worktree", "prune"])
        raise WorktreeError(f"工作树逃逸授权挂载根：{wt_canon} 不在 {mount_path} 内") from exc

    warnings: list[str] = []
    if info.get("has_submodules"):
        warnings.append("检测到 .gitmodules：Git 多工作树对子模块支持不完整，若任务修改子模块将保留工作树供人工核验。")
    if info.get("is_dirty"):
        warnings.append(f"主仓库当时存在 {info['dirty_count']} 处未提交改动，本工作树严格基于 HEAD({base_commit[:10]}) 创建。")

    wt_st = os.lstat(wt_canon)
    return WorktreeSession(
        repo_root=repo_root,
        worktree_path=wt_canon,
        base_commit=base_commit,
        canonical_mount=str(mount_path),
        worktree_dev_ino=(wt_st.st_dev, wt_st.st_ino),
        has_submodules=bool(info.get("has_submodules")),
        dirty_base_ignored=bool(info.get("is_dirty")),
        warnings=warnings,
    )


def _verify_worktree_containment(
    wt_path: Path,
    canonical_mount: str,
    expected_dev_ino: Optional[tuple[int, int]] = None,
) -> tuple[bool, str]:
    """在导出或清理前严格重验工作树自身及祖先无符号链接、目录 dev/ino 未被替换且仍落于授权挂载根内。"""
    if wt_path.is_symlink():
        return False, f"工作树路径已被替换为符号链接：{wt_path}"
    try:
        st = os.lstat(str(wt_path))
    except FileNotFoundError:
        return False, "worktree_missing"
    except OSError as exc:
        return False, f"lstat 失败：{exc}"
    if not os.path.isdir(str(wt_path)) or (st.st_mode & 0o170000) != 0o040000:
        return False, f"工作树路径不是真实目录：{wt_path}"
    if expected_dev_ino is not None and (st.st_dev, st.st_ino) != expected_dev_ino:
        return False, f"工作树目录身份(dev:ino)已被替换：{wt_path}"
    if canonical_mount:
        mount_path = Path(canonical_path(canonical_mount))
        try:
            ensure_no_symlink_components(wt_path, stop_at=mount_path)
            Path(canonical_path(wt_path)).relative_to(mount_path)
        except (UnsafePathError, ValueError) as exc:
            return False, f"工作树逃逸授权挂载根：{exc}"
    return True, ""


def _capture_worktree_snapshot_tree(wt: Path, head_or_base: str) -> str:
    """使用独立临时 GIT_INDEX_FILE + core.filemode=true 捕获工作区完整树对象 SHA。"""
    tmp_dir = Path(tempfile.mkdtemp(prefix="gemini-wt-snap-"))
    tmp_index = tmp_dir / "index"
    try:
        idx_env = {"GIT_INDEX_FILE": str(tmp_index)}
        r_read = _run_git(wt, ["-c", "core.filemode=true", "read-tree", head_or_base], env=idx_env)
        if r_read.returncode != 0:
            raise WorktreeError(f"read-tree 失败：{r_read.stderr.strip()}")
        r_add = _run_git(wt, ["-c", "core.filemode=true", "add", "-A"], env=idx_env, timeout=60.0)
        if r_add.returncode != 0:
            raise WorktreeError(f"临时索引快照 git add -A 失败：{r_add.stderr.strip()}")
        r_tree = _run_git(wt, ["-c", "core.filemode=true", "write-tree"], env=idx_env)
        if r_tree.returncode != 0:
            raise WorktreeError(f"write-tree 失败：{r_tree.stderr.strip()}")
        return r_tree.stdout.strip()
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _detect_staged_index_divergence(wt: Path, head_or_base: str, snap_tree: str) -> tuple[bool, str]:
    """检测工作树真实暂存区是否存在单补丁无法表达的独有改动或未合并冲突（防止 E8 数据丢失）。"""
    # 1. 未合并冲突条目
    unmerged = _run_git(wt, ["ls-files", "-u", "-z"])
    if unmerged.returncode != 0 or bool(unmerged.stdout):
        return True, "检测到工作树真实索引存在未合并冲突条目"
    # 2. 写出工作树真实索引对应的树对象（绝不修改索引本身）
    real_idx_res = _run_git(wt, ["-c", "core.filemode=true", "write-tree"])
    if real_idx_res.returncode != 0:
        return True, f"无法读取工作树真实索引树：{real_idx_res.stderr.strip()}"
    real_idx_tree = real_idx_res.stdout.strip()
    if real_idx_tree == head_or_base:
        # 真实暂存区与 HEAD 完全一致，不存在暂存独有改动
        return False, ""
    # 3. 找出真实索引相对 HEAD 改动过的路径集合，检查这些路径在真实索引与当前工作区快照树之间是否存在差异
    staged_diff = _run_git(wt, ["-c", "core.filemode=true", "diff-tree", "-r", "--name-only", "-z", "--no-commit-id", head_or_base, real_idx_tree])
    if staged_diff.returncode != 0:
        return True, "比对真实暂存区与 HEAD 失败"
    staged_paths = set(_parse_z_paths(staged_diff.stdout or ""))
    if not staged_paths:
        return False, ""
    idx_vs_wt = _run_git(wt, ["-c", "core.filemode=true", "diff-tree", "-r", "--name-only", "-z", "--no-commit-id", real_idx_tree, snap_tree])
    if idx_vs_wt.returncode != 0:
        return True, "比对真实暂存区与工作区快照失败"
    diverged = staged_paths.intersection(_parse_z_paths(idx_vs_wt.stdout or ""))
    if diverged:
        sample = ", ".join(sorted(diverged)[:5])
        return True, f"检测到暂存区独有改动与当前工作区内容不一致（{sample}），单补丁无法无损表达，已保留工作树"
    return False, ""


def _parse_z_paths(raw: str) -> list[str]:
    return [p for p in raw.split("\x00") if p]


def _inspect_nested_repos_and_submodules(wt: Path) -> tuple[bool, list[str]]:
    """使用零字节(-z)解析与目录遍历检查所有子模块及未登记内嵌 Git 仓库（涵盖修改、未跟踪与 ignored-only 文件）。"""
    dirty = False
    warns: list[str] = []

    # 1. 通过 ls-files -z --stage 精准提取全部 160000 gitlink（完美支持含空格/特殊字符路径）
    gitlink_rels: set[str] = set()
    gl_res = _run_git(wt, ["-c", "core.filemode=true", "ls-files", "-z", "--stage"])
    if gl_res.returncode != 0:
        return True, [f"无法列出工作树暂存索引（保守保留工作树）：{gl_res.stderr.strip()}"]
    for entry in _parse_z_paths(gl_res.stdout or ""):
        if entry.startswith("160000 ") and "\t" in entry:
            gitlink_rels.add(entry.split("\t", 1)[1])

    # 2. 检查 submodule status --recursive（按行首前缀判断提交变动或冲突）
    if gitlink_rels or (wt / ".gitmodules").is_file():
        sm_res = _run_git(wt, ["submodule", "status", "--recursive"])
        if sm_res.returncode != 0:
            dirty = True
            warns.append(f"检查子模块状态失败，保守保留工作树：{sm_res.stderr.strip()}")
        else:
            for ln in (sm_res.stdout or "").splitlines():
                if ln and ln[0] in ("+", "U"):
                    dirty = True
                    warns.append(f"检测到子模块提交或冲突变化：{ln.strip()}")

    # 3. 递归扫描工作树内所有内嵌 .git（涵盖已初始化子模块、嵌套子模块，以及未登记的内嵌 Git 仓库！）
    checked_dirs: set[Path] = set()
    for root_str, dirnames, filenames in os.walk(str(wt), followlinks=False):
        cur = Path(root_str)
        # 跳过顶层工作树自身的 .git，但检查其下所有子目录
        if cur != wt and (".git" in dirnames or ".git" in filenames):
            rel = os.path.relpath(str(cur), str(wt))
            checked_dirs.add(cur)
            if rel not in gitlink_rels:
                # 未在父仓登记的内嵌 Git 仓库（git add -A 只记 gitlink 不记内部文件内容，必须保留！）
                dirty = True
                warns.append(f"检测到未登记的内嵌 Git 仓库 {rel}，无法随标准补丁完整导出，已保留工作树")
            # 检查该子模块/内嵌仓库内部状态：含修改、未跟踪及 ignored-only 新文件！
            st_sub = _run_git(
                cur,
                ["-c", "core.filemode=true", "status", "--porcelain=v1", "--untracked-files=all", "--ignored=traditional", "-z"],
            )
            ign_sub = _run_git(cur, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])
            if st_sub.returncode != 0 or ign_sub.returncode != 0 or bool(st_sub.stdout) or bool(ign_sub.stdout):
                dirty = True
                warns.append(f"检测到子模块/内嵌仓库 {rel} 存在未提交改动、未跟踪或 ignored 文件")
        # 避免深入 .git 内部对象库
        if ".git" in dirnames:
            dirnames.remove(".git")

    # 4. 对尚未被 os.walk 命中的已登记 gitlink 再做 --ignore-submodules=none 兜底
    if gitlink_rels:
        st_parent = _run_git(wt, ["-c", "core.filemode=true", "status", "--porcelain=v1", "--ignore-submodules=none", "-z"])
        if st_parent.returncode != 0:
            dirty = True
            warns.append("父工作树子模块状态兜底检查失败，保守保留工作树")
        else:
            for item in _parse_z_paths(st_parent.stdout or ""):
                p = item[3:] if len(item) > 3 else ""
                if p in gitlink_rels:
                    dirty = True
                    warns.append(f"主工作树检测到子模块 {p} 存在变更")

    return dirty, warns


def export_worktree_patch(
    session: WorktreeSession,
    *,
    auto_cleanup: bool = True,
    max_patch_bytes: Optional[int] = None,
) -> WorktreeExportResult:
    """完整捕获工作树相对 base_commit 的所有变动（含未跟踪新文件、二进制、执行位、暂存区与 detached 新提交）。"""
    wt = Path(session.worktree_path)
    ok_contain, contain_err = _verify_worktree_containment(wt, session.canonical_mount, session.worktree_dev_ino)
    if not ok_contain:
        is_missing = contain_err == "worktree_missing"
        return WorktreeExportResult(
            ok=False,
            base_commit=session.base_commit,
            head_commit="",
            has_changes=(not is_missing),
            patch_bytes=b"",
            preserved=(not is_missing),
            preserve_reason=("worktree_missing" if is_missing else f"worktree_path_unsafe: {contain_err}"),
            warnings=[contain_err],
        )

    warnings = list(session.warnings)
    head_res = _run_git(wt, ["rev-parse", "--verify", "HEAD"])
    head_commit = head_res.stdout.strip() if head_res.returncode == 0 else ""

    extra_commits: list[str] = []
    if head_commit and head_commit != session.base_commit:
        log_res = _run_git(wt, ["rev-list", f"{session.base_commit}..{head_commit}"])
        if log_res.returncode == 0:
            extra_commits = [ln.strip() for ln in log_res.stdout.splitlines() if ln.strip()]

    # 递归检查所有子模块（含含空格路径、子模块内 ignored 文件）与未登记内嵌仓库
    submodule_dirty, sm_warnings = _inspect_nested_repos_and_submodules(wt)
    warnings.extend(sm_warnings)

    untracked_res = _run_git(wt, ["ls-files", "--others", "--exclude-standard", "-z"])
    untracked_files = _parse_z_paths(untracked_res.stdout or "") if untracked_res.returncode == 0 else []

    # 检查父工作树中仅被 .gitignore 忽略的新文件（-z 零字节安全解析）
    ignored_res = _run_git(wt, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])
    if ignored_res.returncode != 0:
        ignored_files = ["<ignored_probe_failed>"]
        warnings.append(f"探测 ignored 文件失败，保守保留工作树：{ignored_res.stderr.strip()}")
    else:
        ignored_files = _parse_z_paths(ignored_res.stdout or "")

    # 用独立临时 GIT_INDEX_FILE + 显式 core.filemode=true 快照整个工作区（含新文件、删除、执行位、二进制与新提交）
    snap_tree = ""
    try:
        snap_tree = _capture_worktree_snapshot_tree(wt, head_commit or session.base_commit)
        r_names = _run_git(wt, ["-c", "core.filemode=true", "diff-tree", "-r", "--name-only", "-z", "--no-commit-id", session.base_commit, snap_tree])
        changed_files = _parse_z_paths(r_names.stdout or "") if r_names.returncode == 0 else []

        r_patch = _run_git(
            wt,
            ["-c", "core.filemode=true", "diff-tree", "-p", "--binary", "--full-index", "--no-commit-id", session.base_commit, snap_tree],
            text=False,
            timeout=60.0,
        )
        if r_patch.returncode != 0:
            raise WorktreeError(f"diff-tree 导出补丁失败：{r_patch.stderr.decode('utf-8', 'replace').strip()}")
        patch_bytes = r_patch.stdout or b""
    except Exception as exc:
        return WorktreeExportResult(
            ok=False,
            base_commit=session.base_commit,
            head_commit=head_commit,
            has_changes=True,
            patch_bytes=b"",
            untracked_files=untracked_files,
            extra_commits=extra_commits,
            apply_verified=False,
            preserved=True,
            preserve_reason=f"export_failed: {exc}",
            warnings=warnings,
        )

    # 检测工作树真实暂存区独有改动或未合并冲突（防止 E8 数据丢失！）
    staged_diverged, staged_msg = _detect_staged_index_divergence(wt, head_commit or session.base_commit, snap_tree)
    if staged_diverged:
        warnings.append(staged_msg)

    has_changes = bool(changed_files or patch_bytes or submodule_dirty or ignored_files or staged_diverged)
    apply_verified = True
    preserve_reason = ""

    if patch_bytes:
        apply_verified = _verify_patch_applicable(session.repo_root, session.base_commit, patch_bytes)
        if not apply_verified:
            preserve_reason = "patch_apply_verification_failed"
            warnings.append("导出的补丁在基准提交上预检未通过，已保留工作树供人工检查。")
        if max_patch_bytes is not None and len(patch_bytes) > max_patch_bytes:
            preserve_reason = preserve_reason or "patch_exceeds_max_bytes"
            warnings.append(f"补丁体积超限 ({len(patch_bytes)} > {max_patch_bytes} bytes)，无法写入补丁快照，已保留工作树防数据丢失。")

    if staged_diverged:
        preserve_reason = preserve_reason or "staged_index_differs_from_worktree"
    if submodule_dirty:
        preserve_reason = preserve_reason or "submodule_modified"
    if ignored_files:
        preserve_reason = preserve_reason or "ignored_files_present"
        warnings.append(f"检测到 {len(ignored_files)} 个被 .gitignore 忽略的新文件，无法纳入标准补丁，已保留工作树防数据丢失。")

    can_cleanup = bool((not preserve_reason) and apply_verified and bool(snap_tree))
    preserved = True
    if auto_cleanup and can_cleanup:
        rm_ok, rm_err = cleanup_worktree_verified(session, expected_snapshot_tree=snap_tree)
        if rm_ok:
            preserved = False
        else:
            preserved = True
            preserve_reason = f"cleanup_blocked_or_failed: {rm_err}"
            warnings.append(f"清理工作树未执行或失败，已保留工作树：{rm_err}")
    elif not auto_cleanup:
        preserve_reason = preserve_reason or "auto_cleanup_disabled"

    return WorktreeExportResult(
        ok=(apply_verified and not submodule_dirty and not ignored_files and not staged_diverged and not preserve_reason.startswith("cleanup_blocked")),
        base_commit=session.base_commit,
        head_commit=head_commit,
        has_changes=has_changes,
        patch_bytes=patch_bytes,
        changed_files=changed_files,
        untracked_files=untracked_files,
        extra_commits=extra_commits,
        apply_verified=apply_verified,
        preserved=preserved,
        preserve_reason=preserve_reason,
        warnings=warnings,
        snapshot_tree=snap_tree,
        can_cleanup_after_persist=can_cleanup,
    )


def query_worktree_registration(repo_root: str, worktree_path: str) -> tuple[str, str]:
    """三态+锁核验目标路径在 git worktree list --porcelain 中的登记状态：
    返回 (status, detail)，status 取值：
    - 'registered_unlocked': 确认为已登记且未锁定的辅助工作树；
    - 'registered_locked': 确认为已登记但被 git worktree lock 锁定的辅助工作树（严禁强制删除）；
    - 'primary_worktree': 目标为主工作树（严禁删除）；
    - 'not_registered': git worktree list 成功执行且明确确认目标未登记；
    - 'query_failed': git 查询非零退出或异常（绝不当作未登记！）。
    """
    wt_canon = canonical_path(worktree_path)
    repo_canon = canonical_path(repo_root)
    if wt_canon == repo_canon:
        return "primary_worktree", "refusing_main_repo_root_as_worktree"
    try:
        res = _run_git(repo_root, ["worktree", "list", "--porcelain", "-z"], timeout=15.0)
    except Exception as exc:
        return "query_failed", f"worktree_list_exception: {exc}"
    if res.returncode != 0:
        return "query_failed", f"worktree_list_failed: {(res.stderr or res.stdout).strip()}"

    # 使用 -z NUL 分隔解析，彻底消除兄弟工作树路径含换行符(\n)注入伪造 unlocked stanza 的风险！
    stanzas: list[tuple[str, bool]] = []
    cur_path: Optional[str] = None
    cur_locked = False
    for tok in (res.stdout or "").split("\x00"):
        if tok == "":
            if cur_path is not None:
                stanzas.append((cur_path, cur_locked))
                cur_path = None
                cur_locked = False
            continue
        if tok.startswith("worktree "):
            if cur_path is not None:
                stanzas.append((cur_path, cur_locked))
            p = tok[len("worktree "):]
            cur_path = canonical_path(p) if p else None
            cur_locked = False
        elif tok == "locked" or tok.startswith("locked "):
            cur_locked = True
    if cur_path is not None:
        stanzas.append((cur_path, cur_locked))

    matched = [(idx, is_locked) for idx, (entry_path, is_locked) in enumerate(stanzas) if entry_path == wt_canon]
    if not matched:
        return "not_registered", "worktree_not_registered_in_git"
    if any(idx == 0 for idx, _ in matched):
        return "primary_worktree", "target_matches_primary_worktree_entry"
    if any(is_locked for _, is_locked in matched):
        return "registered_locked", "worktree_locked_in_git"
    return "registered_unlocked", ""


def _is_registered_secondary_worktree(repo_root: str, worktree_path: str) -> tuple[bool, str]:
    """仅当目标为 Git 已登记且未锁定的辅助工作树时返回 True。"""
    status, detail = query_worktree_registration(repo_root, worktree_path)
    if status == "registered_unlocked":
        return True, ""
    return False, (detail or status)


def is_worktree_registered(repo_root: str, worktree_path: str) -> tuple[bool, str]:
    """公开入口：通过 git worktree list --porcelain 核验目标路径确为该仓库登记且未锁定的辅助工作树。"""
    return _is_registered_secondary_worktree(repo_root, worktree_path)


def _rmtree_verified_dirfd(dir_fd: int) -> None:
    """全程绑定已打开目录描述符（dirfd + O_NOFOLLOW）的递归清空，绝不回退绝对路径解析，彻底消除删前 TOCTOU。"""
    nofollow_dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        os.fchmod(dir_fd, 0o700)
    except OSError:
        pass
    for name in os.listdir(dir_fd):
        st = os.lstat(name, dir_fd=dir_fd)
        if stat.S_ISDIR(st.st_mode):
            sub_fd = os.open(name, nofollow_dir_flags, dir_fd=dir_fd)
            try:
                _rmtree_verified_dirfd(sub_fd)
            finally:
                os.close(sub_fd)
            os.rmdir(name, dir_fd=dir_fd)
        else:
            os.unlink(name, dir_fd=dir_fd)


def cleanup_worktree_verified(
    session: WorktreeSession,
    *,
    expected_snapshot_tree: str,
) -> tuple[bool, str]:
    """持久化补丁快照后的第二阶段安全清理：重验路径归属、dev/ino、零新改动、树哈希、Git 登记与最终身份后才原子移除。"""
    if not session.canonical_mount or session.worktree_dev_ino is None:
        return False, "path_unsafe: missing_required_worktree_identity"
    wt = Path(session.worktree_path)
    ok_pre_rm, pre_rm_err = _verify_worktree_containment(wt, session.canonical_mount, session.worktree_dev_ino)
    if not ok_pre_rm:
        return False, f"path_unsafe: {pre_rm_err}"
    head_res = _run_git(wt, ["rev-parse", "--verify", "HEAD"])
    head_now = head_res.stdout.strip() if head_res.returncode == 0 else session.base_commit
    sm_dirty, _ = _inspect_nested_repos_and_submodules(wt)
    if sm_dirty:
        return False, "submodule_or_nested_repo_dirty_before_cleanup"
    ign_res = _run_git(wt, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])
    if ign_res.returncode != 0 or bool(ign_res.stdout):
        return False, "ignored_files_appeared_before_cleanup"
    try:
        cur_tree = _capture_worktree_snapshot_tree(wt, head_now or session.base_commit)
    except Exception as exc:
        return False, f"snapshot_recheck_failed: {exc}"
    if expected_snapshot_tree and cur_tree != expected_snapshot_tree:
        return False, "worktree_modified_after_export"
    staged_div, staged_msg = _detect_staged_index_divergence(wt, head_now or session.base_commit, cur_tree)
    if staged_div:
        return False, staged_msg
    # 删除前顺序：先核验 Git 辅助工作树登记列表，再立即复核目录 dev:ino 归属，随后由 remove_worktree 基于 dirfd 原子隔离并销毁
    reg_ok, reg_err = _is_registered_secondary_worktree(session.repo_root, session.worktree_path)
    if not reg_ok:
        return False, f"registration_unsafe: {reg_err}"
    ok_final_path, final_path_err = _verify_worktree_containment(wt, session.canonical_mount, session.worktree_dev_ino)
    if not ok_final_path:
        return False, f"path_unsafe_immediately_before_remove: {final_path_err}"
    return remove_worktree(
        session.repo_root,
        session.worktree_path,
        canonical_mount=session.canonical_mount,
        expected_dev_ino=session.worktree_dev_ino,
    )


def _verify_patch_applicable(repo_root: str, base_commit: str, patch_bytes: bytes) -> bool:
    """在隔离临时索引上验证补丁能干净应用于 base_commit，不触碰真实工作区。"""
    if not patch_bytes:
        return True
    tmp_dir = Path(tempfile.mkdtemp(prefix="gemini-patch-check-"))
    tmp_index = tmp_dir / "index"
    patch_file = tmp_dir / "changes.patch"
    try:
        patch_file.write_bytes(patch_bytes)
        idx_env = {"GIT_INDEX_FILE": str(tmp_index)}
        r1 = _run_git(repo_root, ["-c", "core.filemode=true", "read-tree", base_commit], env=idx_env)
        if r1.returncode != 0:
            return False
        r2 = _run_git(repo_root, ["-c", "core.filemode=true", "apply", "--cached", "--check", str(patch_file)], env=idx_env, timeout=30.0)
        return r2.returncode == 0
    except Exception:
        return False
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def remove_worktree(
    repo_root: str,
    worktree_path: str,
    *,
    canonical_mount: str,
    expected_dev_ino: tuple[int, int],
) -> tuple[bool, str]:
    """强身份绑定删除工作树：
    1. 强制要求调用方提供 canonical_mount 与 expected_dev_ino；
    2. 先查 git worktree list --porcelain 确认目标为辅助工作树；
    3. 查询返回后立即基于 dirfd + O_DIRECTORY|O_NOFOLLOW 核验 dev:ino，并原子 rename 至不可预测暂存名；
    4. 对暂存名目录再次 fstat 核验 dev:ino 完全一致后才执行安全递归删除并 git worktree prune，
       避免仅按可变路径调用 `git worktree remove --force` 的 TOCTOU 窗口！
    """
    if not canonical_mount or expected_dev_ino is None or len(expected_dev_ino) != 2:
        return False, "path_unsafe_in_remove: missing_required_worktree_identity"
    reg_ok, reg_err = _is_registered_secondary_worktree(repo_root, worktree_path)
    if not reg_ok:
        return False, f"registration_unsafe_in_remove: {reg_err}"

    wt_path = Path(worktree_path)
    ok_wt, wt_err = _verify_worktree_containment(wt_path, canonical_mount, expected_dev_ino)
    if not ok_wt:
        return False, f"path_unsafe_in_remove: {wt_err}"

    mount_path = Path(canonical_path(canonical_mount))
    wt_canon = Path(canonical_path(wt_path))
    try:
        rel_parts = wt_canon.relative_to(mount_path).parts
    except ValueError as exc:
        return False, f"path_unsafe_in_remove: {exc}"
    if not rel_parts:
        return False, "path_unsafe_in_remove: refusing_mount_root"

    parent_parts = rel_parts[:-1]
    wt_name = rel_parts[-1]
    staging_name = f".removing-{wt_name}-{uuid.uuid4().hex[:12]}"
    nofollow_dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)

    try:
        parent_fd = _open_dir_chain_nofollow(mount_path, parent_parts, create_missing=False)
    except UnsafePathError as exc:
        return False, f"path_unsafe_in_remove: {exc}"

    try:
        try:
            wt_fd = os.open(wt_name, nofollow_dir_flags, dir_fd=parent_fd)
        except OSError as exc:
            return False, f"path_unsafe_in_remove: open_target_failed({exc})"
        try:
            wst = os.fstat(wt_fd)
            if (wst.st_dev, wst.st_ino) != expected_dev_ino:
                return False, "path_unsafe_in_remove: dev_ino_mismatch_before_rename"
        finally:
            os.close(wt_fd)

        try:
            os.rename(wt_name, staging_name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
        except OSError as exc:
            return False, f"path_unsafe_in_remove: atomic_stage_rename_failed({exc})"

        # 原子改名后再次对暂存名执行 O_NOFOLLOW + fstat 核验，并直接持有 st_fd / parent_fd 完成全链路 dirfd 销毁！
        try:
            st_fd = os.open(staging_name, nofollow_dir_flags, dir_fd=parent_fd)
        except OSError as exc:
            return False, f"path_unsafe_in_remove: open_staged_failed({exc})"
        try:
            sst = os.fstat(st_fd)
            if (sst.st_dev, sst.st_ino) != expected_dev_ino:
                # 严禁删除非预期对象：若原位空闲则尽力移回，否则原样保留并报错
                try:
                    os.lstat(wt_name, dir_fd=parent_fd)
                except FileNotFoundError:
                    try:
                        os.rename(staging_name, wt_name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
                    except OSError:
                        pass
                return False, "path_unsafe_in_remove: dev_ino_swapped_during_rename"
            # 在保持 st_fd 打开的状态下直接基于已验证目录描述符递归清空内容，绝不按绝对路径递归删除！
            _rmtree_verified_dirfd(st_fd)
        except Exception as exc:
            return False, f"remove_staged_worktree_failed: {exc}"
        finally:
            os.close(st_fd)

        try:
            os.rmdir(staging_name, dir_fd=parent_fd)
        except OSError as exc:
            return False, f"remove_staged_worktree_dir_failed: {exc}"
    finally:
        os.close(parent_fd)

    prune_res = _run_git(repo_root, ["worktree", "prune"], timeout=30.0)
    if prune_res.returncode != 0:
        return False, f"worktree_prune_failed: {(prune_res.stderr or prune_res.stdout).strip()}"
    post_status, post_detail = query_worktree_registration(repo_root, worktree_path)
    if post_status != "not_registered":
        return False, f"worktree_still_registered_after_prune: {post_status} ({post_detail})"
    return True, ""
