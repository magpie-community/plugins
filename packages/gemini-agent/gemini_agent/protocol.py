"""安全任务交接协议：外置 IPC 交换区、防软链接读取、不可变结果快照与修复版质量门禁。"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import stat
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Sequence

from gemini_agent.config import atomic_write_bytes, atomic_write_json, canonical_path, ensure_private_dir

IPC_ROOT_NAME = ".gemini-agent-ipc"
REQUIRED_QUALITY_SECTIONS = ("结果", "改动", "验证", "没做完", "要我接手")
DEFAULT_MAX_RESULT_BYTES = 10 * 1024 * 1024  # 10 MiB
DEFAULT_MAX_PATCH_BYTES = 64 * 1024 * 1024  # 64 MiB
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_SAFE_MENTION_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{1,63}$")
_EXPLICIT_AT_MENTION_RE = re.compile(r"(?<![A-Za-z0-9._%+-])@([A-Za-z][A-Za-z0-9_-]{1,63})(?![A-Za-z0-9_/-]|\.[A-Za-z0-9_])")
# 常见编程语言装饰器与文档标注，避免从代码片段/技术讨论中误当成 Gemini.app @tool 提及
_CODE_DECORATOR_STOPWORDS = frozenset(
    {
        "dataclass",
        "property",
        "staticmethod",
        "classmethod",
        "abstractmethod",
        "override",
        "final",
        "overload",
        "cached_property",
        "lru_cache",
        "contextmanager",
        "asynccontextmanager",
        "wraps",
        "pytest",
        "mock",
        "patch",
        "fixture",
        "parametrize",
        "param",
        "params",
        "return",
        "returns",
        "raises",
        "type",
        "typedef",
        "deprecated",
        "todo",
        "fixme",
        "note",
        "see",
        "author",
        "since",
        "version",
        "ts-ignore",
        "ts-expect-error",
        "ts-nocheck",
        "eslint-disable",
        "app",
        "router",
        "get",
        "post",
        "put",
        "delete",
        "component",
        "injectable",
        "main",
        "objc",
        "available",
        "discardableresult",
        "escaping",
        "autoclosure",
        "mainactor",
        "sendable",
        "published",
        "state",
        "binding",
        "observedobject",
        "environment",
        "environmentobject",
        "viewbuilder",
    }
)


class UnsafePathError(ValueError):
    """检测到软链接、路径逃逸、非普通文件、硬链接或超大文件时抛出。"""


def validate_safe_id(value: str, label: str = "id") -> str:
    """严格校验 task_id / attempt_id，拒绝路径分隔符、.. 穿越或控制字符。"""
    if not isinstance(value, str) or not _SAFE_ID_RE.match(value) or ".." in value:
        raise UnsafePathError(f"非法 {label}：{value!r}（仅允许字母、数字、点、下划线与连字符且不含 '..'）")
    return value


def _relative_parts_under(path: Path, stop_at: Path) -> tuple[Path, tuple[str, ...]]:
    """计算 path 相对 stop_at 的安全相对分量，兼容 macOS /tmp->/private/tmp 系统根软链接。"""
    if ".." in path.parts:
        raise UnsafePathError(f"拒绝包含 '..' 的路径：{path}")
    stop_real = Path(canonical_path(stop_at))
    stop_abs = Path(os.path.abspath(str(stop_at)))
    abs_path = Path(os.path.abspath(str(path)))
    try:
        rel = abs_path.relative_to(stop_real)
    except ValueError:
        try:
            rel = abs_path.relative_to(stop_abs)
        except ValueError as exc:
            raise UnsafePathError(f"路径越界：{path} 不在 {stop_real} 内") from exc
    return stop_real, rel.parts


def ensure_no_symlink_components(path: Path, *, stop_at: Path) -> None:
    """检查 stop_at 之下至 path 的每一级路径分量，拒绝任意 '..'、符号链接或越界。"""
    stop_real, rel_parts = _relative_parts_under(path, stop_at)
    cur = stop_real
    for part in rel_parts:
        cur = cur / part
        try:
            st = os.lstat(str(cur))
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(st.st_mode):
            raise UnsafePathError(f"拒绝访问符号链接：{cur}")


def _open_dir_chain_with_stats(
    root_dir: Path,
    dir_parts: tuple[str, ...],
    *,
    create_missing: bool = False,
    expected_root_dev_ino: Optional[tuple[int, int]] = None,
    expected_chain_dev_inos: Optional[tuple[tuple[int, int], ...]] = None,
) -> tuple[int, tuple[tuple[int, int], ...]]:
    """使用 dirfd + O_DIRECTORY | O_NOFOLLOW 逐级内核级原子打开目录链，并校验每一级目录的 (st_dev, st_ino)。"""
    if expected_chain_dev_inos is not None:
        expected_len = 1 + len(dir_parts)
        if len(expected_chain_dev_inos) != expected_len:
            raise UnsafePathError(
                f"IPC 目录链校验长度不匹配：期望 {len(expected_chain_dev_inos)} 级，实际路径 {expected_len} 级 ({root_dir})"
            )
    if root_dir.is_symlink():
        raise UnsafePathError(f"拒绝使用符号链接作为信任根目录：{root_dir}")
    root_real = canonical_path(root_dir)
    nofollow_dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        cur_fd = os.open(root_real, nofollow_dir_flags)
    except OSError as exc:
        raise UnsafePathError(f"安全打开根目录失败 ({root_real}): {exc}") from exc
    observed_chain: list[tuple[int, int]] = []
    try:
        rst = os.fstat(cur_fd)
        root_di = (rst.st_dev, rst.st_ino)
        expected_root = expected_chain_dev_inos[0] if expected_chain_dev_inos is not None else expected_root_dev_ino
        if expected_root is not None and root_di != expected_root:
            raise UnsafePathError(f"信任根目录身份已变化：{root_dir}")
        observed_chain.append(root_di)
        for idx, part in enumerate(dir_parts, start=1):
            if create_missing:
                try:
                    os.mkdir(part, 0o700, dir_fd=cur_fd)
                except FileExistsError:
                    pass
                except OSError as exc:
                    raise UnsafePathError(f"安全创建中间目录失败 ({part}): {exc}") from exc
            try:
                next_fd = os.open(part, nofollow_dir_flags, dir_fd=cur_fd)
            except OSError as exc:
                raise UnsafePathError(f"拒绝跟随符号链接或非目录中间分量 ({part}): {exc}") from exc
            try:
                nst = os.fstat(next_fd)
                part_di = (nst.st_dev, nst.st_ino)
                if expected_chain_dev_inos is not None:
                    if part_di != expected_chain_dev_inos[idx]:
                        raise UnsafePathError(f"IPC 中间目录身份已被替换 ({part})：{root_dir}")
                observed_chain.append(part_di)
            except BaseException:
                os.close(next_fd)
                raise
            os.close(cur_fd)
            cur_fd = next_fd
        return cur_fd, tuple(observed_chain)
    except BaseException:
        os.close(cur_fd)
        raise


def _open_dir_chain_nofollow(
    root_dir: Path,
    dir_parts: tuple[str, ...],
    *,
    create_missing: bool = False,
    expected_root_dev_ino: Optional[tuple[int, int]] = None,
    expected_chain_dev_inos: Optional[tuple[tuple[int, int], ...]] = None,
) -> int:
    fd, _chain = _open_dir_chain_with_stats(
        root_dir,
        dir_parts,
        create_missing=create_missing,
        expected_root_dev_ino=expected_root_dev_ino,
        expected_chain_dev_inos=expected_chain_dev_inos,
    )
    return fd


def _atomic_write_in_dirfd(parent_fd: int, filename: str, data: bytes, mode: int = 0o600) -> None:
    """在经过 dirfd O_NOFOLLOW 校验的目录 FD 内原子写入文件（彻底消除写前中间目录软链接 TOCTOU）。"""
    tmp_name = f".{filename}.{os.getpid()}.{time.time_ns()}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(tmp_name, flags, mode, dir_fd=parent_fd)
    try:
        os.fchmod(fd, mode)
        view = memoryview(data)
        written = 0
        while written < len(view):
            n = os.write(fd, view[written:])
            if n <= 0:
                raise OSError("short write")
            written += n
        os.fsync(fd)
        os.close(fd)
        fd = -1
        os.replace(tmp_name, filename, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
    except BaseException:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.unlink(tmp_name, dir_fd=parent_fd)
        except OSError:
            pass
        raise


def safe_read_regular_file(
    path: Path,
    *,
    root_dir: Path,
    max_bytes: int = DEFAULT_MAX_RESULT_BYTES,
    require_single_link: bool = True,
    expected_root_dev_ino: Optional[tuple[int, int]] = None,
    expected_chain_dev_inos: Optional[tuple[tuple[int, int], ...]] = None,
) -> bytes:
    """逐级 dirfd + O_DIRECTORY|O_NOFOLLOW 原子打开 + O_NONBLOCK（防 FIFO 阻塞）+ 硬链接与普通文件校验的安全读取。"""
    if root_dir.is_symlink():
        raise UnsafePathError(f"拒绝使用符号链接作为信任根目录：{root_dir}")
    stop_real, rel_parts = _relative_parts_under(path, root_dir)
    if not rel_parts:
        raise UnsafePathError(f"目标路径不是根目录下的文件：{path}")
    dir_parts = rel_parts[:-1]
    file_name = rel_parts[-1]
    parent_fd = _open_dir_chain_nofollow(
        stop_real,
        dir_parts,
        create_missing=False,
        expected_root_dev_ino=expected_root_dev_ino,
        expected_chain_dev_inos=expected_chain_dev_inos,
    )
    try:
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(file_name, flags, dir_fd=parent_fd)
        except OSError as exc:
            raise UnsafePathError(f"安全打开文件失败 ({path}): {exc}") from exc
    finally:
        os.close(parent_fd)

    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise UnsafePathError(f"目标不是普通文件：{path}")
        if require_single_link and st.st_nlink != 1:
            raise UnsafePathError(f"拒绝读取多硬链接文件（st_nlink={st.st_nlink}）：{path}")
        if st.st_size > max_bytes:
            raise UnsafePathError(f"文件体积超过上限 ({st.st_size} > {max_bytes} bytes): {path}")
        chunks: list[bytes] = []
        total = 0
        while True:
            buf = os.read(fd, 65536)
            if not buf:
                break
            total += len(buf)
            if total > max_bytes:
                raise UnsafePathError(f"读取时文件体积超过上限 ({max_bytes} bytes): {path}")
            chunks.append(buf)
        return b"".join(chunks)
    finally:
        os.close(fd)


@dataclass
class IpcBundle:
    ipc_root: Path
    attempt_dir: Path
    brief_path: Path
    request_path: Path
    result_path: Path
    ipc_inside_repo: bool
    rel_attempt_dir: str
    rel_work_dir: str
    mount_root: Optional[Path] = None
    mount_dev_ino: Optional[tuple[int, int]] = None
    chain_dev_inos: tuple[tuple[int, int], ...] = ()


def prepare_ipc_bundle(
    *,
    canonical_mount: str,
    canonical_project: str,
    work_dir: str,
    task_id: str,
    attempt_id: str,
    brief_text: str,
    caller_id: str,
    isolation_mode: str,
) -> IpcBundle:
    """在授权挂载根下准备外置 IPC 交换目录，明确标注是否落在业务仓内。"""
    validate_safe_id(task_id, "task_id")
    validate_safe_id(attempt_id, "attempt_id")
    mount_path = Path(canonical_path(canonical_mount))
    project_path = Path(canonical_path(canonical_project))
    work_path = Path(canonical_path(work_dir))

    # 当授权根恰好等于业务仓（或位于业务仓内）时，诚实标注 ipc_inside_repo=True
    try:
        mount_path.relative_to(project_path)
        ipc_inside_repo = True
    except ValueError:
        ipc_inside_repo = False

    ipc_root = mount_path / IPC_ROOT_NAME
    attempt_dir = ipc_root / task_id / attempt_id
    brief_path = attempt_dir / "brief.md"
    request_path = attempt_dir / "request.json"
    result_path = attempt_dir / "result.md"

    # 通过逐级 dirfd + O_NOFOLLOW 创建并打开最终目录，绑定每一级目录 dev:ino 并在 dirfd 内原子写文件（彻底消灭 TOCTOU）
    mst = os.lstat(str(mount_path))
    mount_dev_ino = (mst.st_dev, mst.st_ino)
    attempt_dfd, chain_dev_inos = _open_dir_chain_with_stats(
        mount_path,
        (IPC_ROOT_NAME, task_id, attempt_id),
        create_missing=True,
        expected_root_dev_ino=mount_dev_ino,
    )
    try:
        req_bytes = (
            json.dumps(
                {
                    "protocol_version": 2,
                    "task_id": task_id,
                    "attempt_id": attempt_id,
                    "caller_id": caller_id,
                    "canonical_mount": str(mount_path),
                    "canonical_project": str(project_path),
                    "work_dir": str(work_path),
                    "isolation_mode": isolation_mode,
                    "done_marker": expected_done_marker(task_id, attempt_id),
                    "created_at": time.time(),
                },
                ensure_ascii=False,
                indent=2,
                allow_nan=False,
            )
            + "\n"
        ).encode("utf-8")
        _atomic_write_in_dirfd(attempt_dfd, "brief.md", brief_text.encode("utf-8"), mode=0o600)
        _atomic_write_in_dirfd(attempt_dfd, "request.json", req_bytes, mode=0o600)
    finally:
        os.close(attempt_dfd)

    rel_attempt = os.path.relpath(str(attempt_dir), str(mount_path))
    rel_work = "." if work_path == mount_path else os.path.relpath(str(work_path), str(mount_path))

    return IpcBundle(
        ipc_root=ipc_root,
        attempt_dir=attempt_dir,
        brief_path=brief_path,
        request_path=request_path,
        result_path=result_path,
        ipc_inside_repo=ipc_inside_repo,
        rel_attempt_dir=rel_attempt,
        rel_work_dir=rel_work,
        mount_root=mount_path,
        mount_dev_ino=mount_dev_ino,
        chain_dev_inos=chain_dev_inos,
    )


def expected_done_marker(task_id: str, attempt_id: str) -> str:
    return f"DONE:{task_id}:{attempt_id}"


def extract_prompt_mentions(
    brief_text: str,
    *,
    known_custom_mcps: Sequence[str] = (),
    explicit_mentions: Sequence[str] = (),
    max_mentions: int = 8,
) -> list[str]:
    """从任务书提取需要透传到 Gemini.app 输入框短指针的 `@<tool/mcp>` 提及名。

    设计原因：Gemini.app 仅在聊天消息正文包含 `@<name>` 时按需将该自定义本地 MCP / 工具注入当前会话的
    deferred tools；外置 brief.md 文件中的提及不会被客户端前置解析。
    - 自动识别任务书中显式 `@name`（严格排除邮箱、版本后缀、scoped 包名与常见代码装饰器）；
    - 自动识别本机已注册自定义本地 MCP 展示名（即便任务书中未加 `@` 前缀，如 ``my-custom-mcp``）；
    - 去重保序，最多返回 max_mentions 个合法名称。
    """
    canonical_map: dict[str, str] = {}
    valid_customs: list[str] = []
    for raw in known_custom_mcps:
        cleaned = str(raw or "").strip().lstrip("@")
        if len(cleaned) >= 3 and _SAFE_MENTION_NAME_RE.match(cleaned):
            low = cleaned.lower()
            if low not in canonical_map:
                canonical_map[low] = cleaned
                valid_customs.append(cleaned)

    out: list[str] = []
    seen: set[str] = set()

    def _add(name: str) -> None:
        if len(out) >= max_mentions:
            return
        cleaned = str(name or "").strip().lstrip("@")
        if not _SAFE_MENTION_NAME_RE.match(cleaned):
            return
        low = cleaned.lower()
        if low in seen:
            return
        seen.add(low)
        out.append(canonical_map.get(low, cleaned))

    for raw in explicit_mentions:
        _add(raw)

    text = str(brief_text or "")
    if text:
        for m in _EXPLICIT_AT_MENTION_RE.finditer(text):
            tok = m.group(1)
            low = tok.lower()
            if low not in canonical_map and low in _CODE_DECORATOR_STOPWORDS:
                continue
            _add(tok)
        for name in valid_customs:
            if name.lower() in seen:
                continue
            if re.search(rf"(?<![A-Za-z0-9_-]){re.escape(name)}(?![A-Za-z0-9_-])", text, flags=re.IGNORECASE):
                _add(name)

    return out


def build_dispatch_prompt(
    *,
    bundle: IpcBundle,
    work_dir: str,
    task_id: str,
    attempt_id: str,
    is_followup: bool = False,
    mentions: Sequence[str] = (),
    enable_quality_gate: bool = False,
) -> str:
    """统一路径模型的提示词构造（新派/追问走同一契约，明确要求带身份的结束标记与按需 @mention 透传）。"""
    marker = expected_done_marker(task_id, attempt_id)
    work_abs = canonical_path(work_dir)
    brief_rel = f"{bundle.rel_attempt_dir}/brief.md"
    result_rel = f"{bundle.rel_attempt_dir}/result.md"
    if is_followup:
        header = "【追问】沿用本对话上下文，"
        isolation_note = ""
    else:
        header = "【独立新任务】忽略此前历史消息，仅按本次任务书执行。"
        isolation_note = ""

    cleaned_mentions: list[str] = []
    seen_m: set[str] = set()
    for raw in mentions:
        tok = str(raw or "").strip().lstrip("@")
        if _SAFE_MENTION_NAME_RE.match(tok) and tok.lower() not in seen_m:
            seen_m.add(tok.lower())
            cleaned_mentions.append(tok)
    mention_prefix = (" ".join(f"@{m}" for m in cleaned_mentions) + " ") if cleaned_mentions else ""

    quality_note = ""
    if enable_quality_gate:
        sections_str = "、".join(f"## {sec}" for sec in REQUIRED_QUALITY_SECTIONS)
        quality_note = (
            f"本次已开启质量门禁，请在 {result_rel} 首行标注规范状态（如「状态：完成」或「状态：部分完成」），"
            f"并包含以下五个章节：{sections_str}。"
        )

    return (
        f"{mention_prefix}{header}本次工作目录是 {bundle.rel_work_dir}（绝对路径 {work_abs}），请仅在该工作目录及任务交接目录内读写。"
        f"请读取 {brief_rel} 执行任务，将完整结果写入 {result_rel}（请写实际文件，勿创建软链接）；"
        f"{quality_note}"
        f"全部完成后在 {result_rel} 最后一行单独写入结束标记：{marker}（未全部完成前请勿写入该标记）。"
        f"写入结束标记后，请在对话回复中仅用一句话简短确认已完成，勿在聊天框复述报告全文或继续执行额外操作。"
        f"{isolation_note}"
    )


def check_result_delivered(
    result_path: Path,
    *,
    ipc_root: Path,
    task_id: str,
    attempt_id: str,
    max_bytes: int = DEFAULT_MAX_RESULT_BYTES,
    expected_root_dev_ino: Optional[tuple[int, int]] = None,
    expected_chain_dev_inos: Optional[tuple[tuple[int, int], ...]] = None,
) -> tuple[bool, str, str]:
    """安全检查 result.md 是否满足协议 v2 交付条件。

    返回 (delivered, reason, text_content)。
    - 严禁软链接（含 .gemini-agent-ipc 自身及各级中间目录被替换）、硬链接、FIFO 与超限体积；
    - 协议 v2 仅接受带本轮身份的精确结束标记 `DONE:<task_id>:<attempt_id>` 且必须有实质正文，
      绝不放行无身份裸 `DONE`！
    """
    if not result_path.exists() and not result_path.is_symlink():
        return False, "result.md 尚未创建", ""
    try:
        raw = safe_read_regular_file(
            result_path,
            root_dir=ipc_root,
            max_bytes=max_bytes,
            expected_root_dev_ino=expected_root_dev_ino,
            expected_chain_dev_inos=expected_chain_dev_inos,
        )
    except UnsafePathError as exc:
        return False, f"unsafe_result_file: {exc}", ""
    text = raw.decode("utf-8", errors="replace")
    non_empty = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if not non_empty:
        return False, "result.md 内容为空", text

    last_clean = non_empty[-1].strip("`*_ \t\r")
    exact_marker = expected_done_marker(task_id, attempt_id)

    if last_clean == exact_marker:
        if len(non_empty) < 2:
            return False, "result.md 仅包含结束标记，缺少正文内容", text
        return True, "delivered_exact_marker", text
    return False, f"尚未写完或缺少本轮身份标记（末行：{non_empty[-1][:60]}）", text


def check_result_quality(
    result_text: str,
    brief_text: str,
    work_dir: Path,
) -> tuple[bool, list[str]]:
    """修复版质量自检（已修复原版 #{1,4}} 多花括号正则缺陷）。"""
    issues: list[str] = []
    non_empty = [ln.strip() for ln in result_text.splitlines() if ln.strip()]
    if not non_empty:
        return False, ["result.md 内容为空"]
    first_line = non_empty[0]
    if not re.match(
        r"^(?:[#>*\-\s]*)状态\s*[:：]\s*(ok|partial|blocked|完成|部分完成|停下|关卡|没做成)\b",
        first_line,
        re.IGNORECASE,
    ):
        issues.append(f"首行缺少规范状态（当前首行：{first_line[:50]}）")

    missing = []
    for sec in REQUIRED_QUALITY_SECTIONS:
        if not re.search(
            rf"(?m)^\s*(?:#{{1,4}}\s*|\*\*|[-*]\s*)?{re.escape(sec)}(?:\*\*|\s*[:：]|\s*$)",
            result_text,
        ):
            missing.append(sec)
    if missing:
        issues.append(f"缺少五段式章节：{'、'.join(missing)}")

    if brief_text:
        m = re.search(r"(?ms)^##\s*(?:怎么算过|验收标准|验收)\s*$(.*?)(?:^##\s+|\Z)", brief_text)
        if m:
            criteria = m.group(1)
            for rel in sorted(
                set(re.findall(r"`([A-Za-z0-9_./-]+\.(?:txt|diff|json|csv|md|py|sh|swift|yaml|yml|toml))`", criteria))
            ):
                if rel.startswith("/") or ".." in rel or "*" in rel:
                    continue
                if os.path.basename(rel) in ("brief.md", "result.md"):
                    continue
                if not (work_dir / rel).exists():
                    issues.append(f"验收要求的文件不存在：{rel}")
            if re.search(r"(测试|单测|pytest|unittest|test|通过)", criteria, re.IGNORECASE):
                # 修复后的正确正则：仅提取「验证」章节内容，绝不错误回退全文
                ver_m = re.search(
                    r"(?ms)^\s*(?:#{1,4}\s*|\*\*|[-*]\s*)?验证(?:\*\*|\s*[:：]|\s*$)(.*?)"
                    r"(?:^\s*(?:#{1,4}\s*|\*\*|[-*]\s*)?(?:没做完|要我接手)(?:\*\*|\s*[:：]|\s*$)|\Z)",
                    result_text,
                )
                if not ver_m:
                    issues.append("未找到「验证」章节内容")
                else:
                    ver_body = ver_m.group(1).strip()
                    if not re.search(r"\d+", ver_body) or re.search(r"^(?:未执行|无|暂未|待验证)$", ver_body):
                        issues.append("「验证」段缺少具体数字/命令验证证据")

    return len(issues) == 0, issues


def freeze_immutable_snapshot(
    *,
    snapshots_root: Path,
    task_id: str,
    attempt_id: str,
    result_text: str,
    receipt_data: dict[str, Any],
    patch_bytes: Optional[bytes] = None,
    max_result_bytes: int = DEFAULT_MAX_RESULT_BYTES,
    max_patch_bytes: int = DEFAULT_MAX_PATCH_BYTES,
) -> tuple[Path, Optional[Path]]:
    """将最终结果（或失败时的部分交付物）冻结到私有状态目录，冻结与读取共享严格一致的容量上限。"""
    validate_safe_id(task_id, "task_id")
    validate_safe_id(attempt_id, "attempt_id")
    result_bytes = result_text.encode("utf-8")
    if len(result_bytes) > max_result_bytes:
        raise UnsafePathError(f"结果快照体积超过上限 ({len(result_bytes)} > {max_result_bytes} bytes)")
    if patch_bytes is not None and len(patch_bytes) > max_patch_bytes:
        raise UnsafePathError(f"补丁快照体积超过上限 ({len(patch_bytes)} > {max_patch_bytes} bytes)")

    ensure_private_dir(snapshots_root, 0o700)
    snap_dir = ensure_private_dir(snapshots_root / task_id, 0o700)
    result_snap = snap_dir / "result.md"
    receipt_snap = snap_dir / "receipt.json"
    atomic_write_bytes(result_snap, result_bytes, mode=0o600, private_parent=True)

    patch_snap: Optional[Path] = None
    patch_sha = ""
    if patch_bytes is not None:
        patch_snap = snap_dir / "changes.patch"
        atomic_write_bytes(patch_snap, patch_bytes, mode=0o600, private_parent=True)
        patch_sha = hashlib.sha256(patch_bytes).hexdigest()

    full_receipt = dict(receipt_data)
    full_receipt.update(
        {
            "task_id": task_id,
            "attempt_id": attempt_id,
            "result_bytes": len(result_bytes),
            "result_sha256": hashlib.sha256(result_bytes).hexdigest(),
            "patch_bytes": len(patch_bytes) if patch_bytes is not None else 0,
            "patch_sha256": patch_sha,
            "frozen_at": time.time(),
        }
    )
    atomic_write_json(receipt_snap, full_receipt, mode=0o600, private_parent=True)
    return result_snap, patch_snap


def read_immutable_snapshot_page(
    snapshot_path: Path,
    *,
    offset_chars: int = 0,
    max_chars: int = 32768,
    snapshots_root: Optional[Path] = None,
    kind: str = "result",
    max_bytes: Optional[int] = None,
    require_exists: bool = False,
    byte_offset: Optional[int] = None,
    max_bytes_page: Optional[int] = None,
) -> dict[str, Any]:
    """对不可变结果/补丁快照做安全分页读取：dirfd 防软链接、限体积并校验 receipt.json 冻结哈希。

    对 patch 快照同时返回按字节无损分页字段（content_base64 / byte_offset / next_byte_offset），
    杜绝非 UTF-8 补丁被字符替换解码静默损坏！
    """
    root_dir = snapshots_root if snapshots_root is not None else snapshot_path.parent
    eff_max_bytes = (
        max_bytes
        if max_bytes is not None
        else (DEFAULT_MAX_PATCH_BYTES if kind == "patch" else DEFAULT_MAX_RESULT_BYTES)
    )
    if not snapshot_path.exists() and not snapshot_path.is_symlink():
        if require_exists:
            raise UnsafePathError(f"已登记的不可变快照文件缺失：{snapshot_path}")
        return {
            "exists": False,
            "content": "",
            "offset_chars": 0,
            "total_chars": 0,
            "truncated": False,
            "next_offset_chars": None,
        }
    raw = safe_read_regular_file(snapshot_path, root_dir=root_dir, max_bytes=eff_max_bytes)
    actual_sha = hashlib.sha256(raw).hexdigest()

    receipt_path = snapshot_path.parent / "receipt.json"
    if not receipt_path.exists() and not receipt_path.is_symlink():
        raise UnsafePathError(f"不可变快照缺少完整性收据 receipt.json：{receipt_path}")
    receipt_raw = safe_read_regular_file(receipt_path, root_dir=root_dir, max_bytes=1024 * 1024)
    try:
        receipt = json.loads(receipt_raw.decode("utf-8"))
    except Exception as exc:
        raise UnsafePathError(f"不可变快照收据损坏：{exc}") from exc
    if not isinstance(receipt, dict):
        raise UnsafePathError("不可变快照收据格式非法")

    exp_len_key = "patch_bytes" if kind == "patch" else "result_bytes"
    exp_sha_key = "patch_sha256" if kind == "patch" else "result_sha256"
    exp_len = receipt.get(exp_len_key)
    exp_sha = receipt.get(exp_sha_key)
    if exp_len != len(raw) or not isinstance(exp_sha, str) or exp_sha != actual_sha:
        raise UnsafePathError(
            f"不可变快照完整性校验失败（{kind}）：期望 ({exp_len}B, {str(exp_sha)[:12]}), 实际 ({len(raw)}B, {actual_sha[:12]})"
        )

    try:
        text = raw.decode("utf-8", errors="strict")
        utf8_lossless = True
    except UnicodeDecodeError:
        text = raw.decode("utf-8", errors="replace")
        utf8_lossless = False

    total = len(text)
    start = max(0, min(total, int(offset_chars)))
    limit = max(1, min(262144, int(max_chars)))
    end = min(total, start + limit)
    chunk = text[start:end]
    has_more = end < total
    out: dict[str, Any] = {
        "exists": True,
        "content": chunk,
        "offset_chars": start,
        "returned_chars": len(chunk),
        "total_chars": total,
        "truncated": has_more,
        "next_offset_chars": end if has_more else None,
        "sha256": actual_sha,
        "integrity_verified": True,
        "utf8_lossless": utf8_lossless,
        "content_is_lossy_preview": (not utf8_lossless),
    }
    if kind == "patch" or byte_offset is not None or max_bytes_page is not None:
        total_b = len(raw)
        b_start = max(0, min(total_b, int(byte_offset if byte_offset is not None else offset_chars)))
        b_limit = max(1, min(262144, int(max_bytes_page if max_bytes_page is not None else max_chars)))
        b_end = min(total_b, b_start + b_limit)
        b_chunk = raw[b_start:b_end]
        b_more = b_end < total_b
        out.update(
            {
                "byte_offset": b_start,
                "returned_bytes": len(b_chunk),
                "total_bytes": total_b,
                "truncated_bytes": b_more,
                "next_byte_offset": b_end if b_more else None,
                "content_base64": base64.b64encode(b_chunk).decode("ascii"),
            }
        )
    return out
