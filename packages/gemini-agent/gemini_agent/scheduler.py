"""核心任务调度器：单一串行 AX 队列、严格零弹窗状态机、反刷量护栏、可降级观测与 Worktree 收口。"""
from __future__ import annotations

import asyncio
import concurrent.futures
import inspect
import shutil
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from gemini_agent.ax_client import AXClient, resolve_working_swiftc
from gemini_agent.config import AgentConfig, PolicyStore, canonical_path, format_cli_command
from gemini_agent.models import (
    ConversationBadge,
    ExitCode,
    IsolationMode,
    RunPolicy,
    SlotState,
    TaskRecord,
    TaskState,
    ToolApprovalMode,
)
from gemini_agent.observers.chatinfo_meta import (
    ChatInfoMetaObserver,
    inspect_app_settings_readonly,
    inspect_local_mcp_servers_readonly,
)
from gemini_agent.observers.diagnostic_log import DiagnosticLogObserver
from gemini_agent.protocol import (
    IpcBundle,
    UnsafePathError,
    build_dispatch_prompt,
    check_result_delivered,
    check_result_quality,
    extract_prompt_mentions,
    freeze_immutable_snapshot,
    prepare_ipc_bundle,
    read_immutable_snapshot_page,
    safe_read_regular_file,
)
from gemini_agent.store import StateStore, check_sqlite_version
from gemini_agent.worktree import (
    WorktreeError,
    WorktreeExportResult,
    WorktreeSession,
    cleanup_worktree_verified,
    create_worktree,
    export_worktree_patch,
    inspect_git_repo,
    query_worktree_registration,
)


def _parse_dev_ino_pair(raw: Any) -> Optional[tuple[int, int]]:
    if isinstance(raw, (list, tuple)) and len(raw) == 2:
        try:
            return (int(raw[0]), int(raw[1]))
        except (TypeError, ValueError):
            return None
    return None


def evaluate_ax_check_result(rc_chk: int, data_chk: dict[str, Any]) -> Optional[dict[str, Any]]:
    """共享的 AX 运行态预检判定（供 MCP 停机态预检与 Scheduler 入队前预检复用，杜绝漂移）。"""
    if data_chk.get("trusted") is False:
        return {
            "ok": False,
            "code": int(ExitCode.MISSING_ACCESSIBILITY),
            "error": str(
                data_chk.get("error")
                or "macOS Accessibility permission is required for the host app in System Settings -> Privacy & Security -> Accessibility."
            ),
            "host_app": data_chk.get("host_app"),
            "remediation_command": 'open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"',
        }
    if data_chk.get("gemini_installed") is False:
        return {
            "ok": False,
            "code": int(ExitCode.APP_UNAVAILABLE),
            "error": str(data_chk.get("error") or "/Applications/Gemini.app is not installed."),
        }
    if data_chk.get("gemini_running") is False:
        return {
            "ok": False,
            "code": int(ExitCode.APP_UNAVAILABLE),
            "error": (
                "Gemini.app is not running (strict-background mode never auto-launches apps). "
                "Please open Gemini.app and keep its main window and left sidebar visible."
            ),
        }
    if data_chk.get("main_window_available") is False:
        return {
            "ok": False,
            "code": int(ExitCode.APP_UNAVAILABLE),
            "error": "Gemini.app main window is unavailable. Please open a Gemini.app window (it can stay in the background).",
        }
    if data_chk.get("sidebar_visible") is False:
        return {
            "ok": False,
            "code": int(ExitCode.STRICT_BACKGROUND_BLOCKED),
            "error": (
                "Gemini.app left sidebar is collapsed (strict-background mode never auto-expands UI). "
                "Please expand the left sidebar in Gemini.app."
            ),
        }
    if rc_chk != 0 or not data_chk.get("ok"):
        return {
            "ok": False,
            "code": int(data_chk.get("code") or rc_chk or ExitCode.APP_UNAVAILABLE),
            "error": str(data_chk.get("error") or "Gemini.app environment preflight failed."),
            "host_app": data_chk.get("host_app"),
        }
    return None


def build_no_slots_error(cproj: str) -> dict[str, Any]:
    prep_cmd = format_cli_command("prepare-pool", "--project", cproj, "--count", "1", "--json")
    return {
        "ok": False,
        "code": int(ExitCode.UNMOUNTED_OR_NO_SLOT),
        "slot_status": "no_slots",
        "remediation_command": prep_cmd,
        "error": (
            f"Project {cproj} has no dedicated background conversation slot yet "
            "(strict-background mode never opens folder menus automatically). "
            "Enable Magpie plugin option allowPreparePool=true and call prepare_pool (or enable autoPrepareSlot=true), "
            f"or run manually: {prep_cmd}"
        ),
    }


def build_all_retired_or_quarantined_error(cproj: str) -> dict[str, Any]:
    pool_cmd = format_cli_command("pool-status", "--json")
    return {
        "ok": False,
        "code": int(ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED),
        "slot_status": "all_retired_or_quarantined",
        "remediation_command": pool_cmd,
        "error": (
            f"All slots for project {cproj} are retired or quarantined. "
            "Call manage_pool(action='list', dir=...) to inspect and unquarantine, or prepare a new slot "
            f"(CLI: {pool_cmd})."
        ),
    }


def evaluate_slot_preflight(
    store: Optional[StateStore],
    *,
    account_alias: str,
    canonical_project: str,
    max_turns: int,
    conv_id: str = "",
    caller_id: str = "",
) -> Optional[dict[str, Any]]:
    """无副作用槽位池预检（覆盖新任务与 submit_followup 追问两种路径）。"""
    cproj = canonical_path(canonical_project)
    if conv_id:
        if store is None:
            return {
                "ok": False,
                "code": int(ExitCode.UNMOUNTED_OR_NO_SLOT),
                "slot_status": "not_found",
                "error": f"Follow-up conversation {conv_id} was not found in the slot pool.",
            }
        slot = store.get_slot(account_alias, conv_id)
        if slot is None:
            return {
                "ok": False,
                "code": int(ExitCode.UNMOUNTED_OR_NO_SLOT),
                "slot_status": "not_found",
                "error": f"Follow-up conversation {conv_id} was not found for active account {account_alias}.",
            }
        if slot.canonical_project != cproj:
            return {
                "ok": False,
                "code": int(ExitCode.CALLER_FORBIDDEN),
                "slot_status": "project_mismatch",
                "error": f"Follow-up conversation {conv_id} belongs to project {slot.canonical_project}, not {cproj}.",
            }
        if slot.state == SlotState.QUARANTINED:
            return {
                "ok": False,
                "code": int(ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED),
                "slot_status": "quarantined",
                "error": (
                    f"Follow-up conversation {conv_id} is quarantined ({slot.quarantine_reason or 'previous error'}). "
                    f"Inspect and call manage_pool(action='unquarantine', conv_id='{conv_id}') before retrying."
                ),
            }
        if slot.state == SlotState.RETIRED or (slot.state == SlotState.AVAILABLE and slot.turns >= max_turns):
            return {
                "ok": False,
                "code": int(ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED),
                "slot_status": "retired",
                "error": f"Follow-up conversation {conv_id} reached its turn limit ({slot.turns}/{max_turns}) and is retired; start a new slot via submit/prepare_pool.",
            }
        now_ts = time.time()
        if (
            slot.state == SlotState.RESERVED
            and slot.reserved_until > now_ts
            and slot.owner_caller_id
            and caller_id
            and slot.owner_caller_id != caller_id
        ):
            return {
                "ok": False,
                "code": int(ExitCode.CALLER_FORBIDDEN),
                "slot_status": "caller_forbidden",
                "error": f"Follow-up conversation {conv_id} is currently reserved by another caller.",
            }
        if slot.state in {SlotState.LEASED, SlotState.INITIALIZING, SlotState.UNKNOWN}:
            return {
                "ok": False,
                "code": int(ExitCode.RATE_LIMITED),
                "slot_status": "busy",
                "error": f"Follow-up conversation {conv_id} is currently busy ({slot.state.value}); retry shortly.",
            }
        return None

    existing = store.list_slots(account_alias=account_alias, canonical_project=cproj) if store is not None else []
    if not existing:
        return build_no_slots_error(cproj)
    now_ts = time.time()
    has_immediate = any(
        (s.state == SlotState.AVAILABLE and s.turns < max_turns)
        or (s.state == SlotState.RESERVED and s.reserved_until <= now_ts and s.turns < max_turns)
        for s in existing
    )
    if has_immediate:
        return None
    # 若存在残留 LEASED/INITIALIZING/UNKNOWN，允许拉起 Daemon 触发 startup() 孤儿恢复对账
    has_orphan_lease = any(
        s.state in {SlotState.LEASED, SlotState.INITIALIZING, SlotState.UNKNOWN}
        for s in existing
    )
    if has_orphan_lease:
        return None
    has_active_reservation = any(
        s.state == SlotState.RESERVED and s.reserved_until > now_ts and s.turns < max_turns
        for s in existing
    )
    if has_active_reservation:
        return {
            "ok": False,
            "code": int(ExitCode.RATE_LIMITED),
            "slot_status": "all_busy",
            "error": f"All background slots for project {cproj} are currently reserved for follow-ups; retry shortly.",
        }
    return build_all_retired_or_quarantined_error(cproj)


def _parse_dev_ino_chain(raw: Any) -> Optional[tuple[tuple[int, int], ...]]:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    out: list[tuple[int, int]] = []
    for item in raw:
        pair = _parse_dev_ino_pair(item)
        if pair is None:
            return None
        out.append(pair)
    return tuple(out)


def _new_id(prefix: str) -> str:
    return f"{prefix}_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:8]}"


def sanitize_slot_name(raw: str) -> str:
    """清洗并规范化侧边栏槽位显示名（去控制字符/换行、压缩空白、限长 64 字符）。"""
    cleaned = "".join(" " if ord(ch) < 32 or ord(ch) == 127 else ch for ch in str(raw or ""))
    collapsed = " ".join(cleaned.split())
    if len(collapsed) <= 64:
        return collapsed
    return collapsed[:64].strip()


def format_default_slot_name(project_dir: str, index: int = 1, custom_base: str = "") -> str:
    """生成项目槽位的标准侧边栏会话名称：
    - 未指定 custom_base 时默认使用 `[GA] <项目名>`，第 2 个起自动追加 ` #<index>`；
    - 指定 custom_base 时第 1 个保持原样，批量建槽（index >= 2）自动追加 ` #<index>`。
    """
    base = sanitize_slot_name(custom_base)
    if not base:
        proj_name = Path(canonical_path(project_dir)).name or "project"
        base = sanitize_slot_name(f"[GA] {proj_name}")
    if index <= 1:
        return base
    suffix = f" #{index}"
    max_base = max(1, 64 - len(suffix))
    return f"{base[:max_base].rstrip()}{suffix}"


class TaskScheduler:
    """运行在本地托管守护进程内的唯一调度器。

    关键并发不变量：
    - 所有 Swift AX 操作均通过单一 max_workers=1 执行器串行运行，彻底避免跨进程 flock 竞态与自锁；
    - SQLite 短事务与 AX 阻塞执行严格分离（事务内绝不等待 AX 或子进程）；
    - 取消仅通过内存 cancel_events 通知，由任务主协程有序停会话并释放/隔离租约。
    """

    def __init__(
        self,
        config: AgentConfig,
        *,
        store: Optional[StateStore] = None,
        ax_client: Optional[AXClient] = None,
        policy_store: Optional[PolicyStore] = None,
    ):
        self.config = config
        self.config.ensure_dirs()
        self.store = store or StateStore(config.db_path)
        self.ax = ax_client or AXClient(config)
        self.policy_store = policy_store or PolicyStore(config.policy_file)
        self.log_observer = DiagnosticLogObserver(config.diagnostic_log_dir)
        self.chat_meta = ChatInfoMetaObserver(config.chatinfo_cache_root)

        self._ax_executor = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="ax-serial")
        # 独立 I/O 执行器：隔离可能阻塞的 Git Worktree、SQLite 快照拷贝与文件读取，绝不阻塞事件循环或 AX 队列
        self._io_executor = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix="io-worker")
        # Python 3.9 兼容：在运行中事件循环内惰性创建 asyncio.Lock，避免跨事件循环 RuntimeError
        self._ax_lock: Optional[asyncio.Lock] = None
        self._ax_lock_loop: Optional[asyncio.AbstractEventLoop] = None
        self._running_coros: dict[str, asyncio.Task[None]] = {}
        self._cancel_events: dict[str, asyncio.Event] = {}
        self._worktrees: dict[str, WorktreeSession] = {}
        self._bundles: dict[str, IpcBundle] = {}
        self._orphan_cleanup_tasks: set[asyncio.Task[None]] = set()
        self._inflight_submits: set[asyncio.Task[Any]] = set()

    def _get_ax_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._ax_lock is None or self._ax_lock_loop is not loop:
            self._ax_lock = asyncio.Lock()
            self._ax_lock_loop = loop
        return self._ax_lock

    async def _run_io(self, fn, *args, **kwargs) -> Any:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._io_executor, lambda: fn(*args, **kwargs))

    async def startup(self) -> dict[str, Any]:
        recovered = self.store.recover_orphaned_tasks_on_startup()
        # 对携带 Worktree 的孤儿任务补充只读补丁导出与结果快照保全（强制 auto_cleanup=False 绝不删除工作树）
        preserved_orphans: list[str] = []
        for tid in recovered:
            rec = self.store.get_task(tid, allow_all_callers=True)
            if rec is None or not rec.worktree_path:
                continue
            try:
                wt_path = Path(rec.worktree_path)
                if wt_path.is_dir():
                    repo_info = await self._run_io(inspect_git_repo, rec.canonical_project)
                    repo_root = str(repo_info.get("repo_root") or rec.canonical_project)
                    wt_dev_ino = _parse_dev_ino_pair(rec.metadata.get("worktree_dev_ino"))
                    sess = WorktreeSession(
                        repo_root=repo_root,
                        worktree_path=rec.worktree_path,
                        base_commit=rec.base_commit or str(repo_info.get("base_commit") or ""),
                        canonical_mount=rec.canonical_mount,
                        worktree_dev_ino=wt_dev_ino,
                        has_submodules=bool(repo_info.get("has_submodules")),
                    )
                    exp = await self._run_io(
                        export_worktree_patch,
                        sess,
                        auto_cleanup=False,
                        max_patch_bytes=self.config.guardrails.max_patch_bytes,
                    )
                    partial_text = ""
                    ipc_skip_reason = ""
                    if rec.ipc_dir:
                        res_file = Path(rec.ipc_dir) / "result.md"
                        chain_di = _parse_dev_ino_chain(rec.metadata.get("ipc_chain_dev_inos"))
                        if chain_di is None:
                            ipc_skip_reason = "missing_persisted_ipc_chain_dev_inos"
                        elif res_file.exists() and not res_file.is_symlink():
                            try:
                                raw = await self._run_io(
                                    safe_read_regular_file,
                                    res_file,
                                    root_dir=Path(rec.canonical_mount),
                                    max_bytes=self.config.guardrails.max_result_bytes,
                                    expected_root_dev_ino=chain_di[0],
                                    expected_chain_dev_inos=chain_di,
                                )
                                partial_text = raw.decode("utf-8", errors="replace")
                            except Exception as exc:
                                ipc_skip_reason = f"ipc_chain_verify_failed: {exc}"
                    merged_meta = dict(rec.metadata)
                    merged_meta["worktree_export"] = exp.to_metadata()
                    if ipc_skip_reason:
                        merged_meta["orphan_ipc_read_skipped"] = ipc_skip_reason
                    snap_res, snap_patch = await self._run_io(
                        freeze_immutable_snapshot,
                        snapshots_root=self.config.snapshots_dir,
                        task_id=tid,
                        attempt_id=rec.attempt_id,
                        result_text=partial_text,
                        receipt_data={
                            "state": rec.state.value,
                            "exit_code": rec.exit_code,
                            "protocol_delivered": False,
                            "conv_id": rec.conv_id,
                            "error": rec.error,
                            "worktree_preserved": True,
                            "orphan_recovered": True,
                        },
                        patch_bytes=(
                            exp.patch_bytes
                            if exp.has_changes and exp.patch_bytes and len(exp.patch_bytes) <= self.config.guardrails.max_patch_bytes
                            else None
                        ),
                        max_result_bytes=self.config.guardrails.max_result_bytes,
                        max_patch_bytes=self.config.guardrails.max_patch_bytes,
                    )
                    self.store.update_task(
                        tid,
                        worktree_preserved=True,
                        result_snapshot_path=str(snap_res),
                        patch_snapshot_path=(str(snap_patch) if snap_patch else ""),
                        metadata=merged_meta,
                    )
                    preserved_orphans.append(tid)
            except Exception:
                pass

        # 启动对账：按游标全量分页扫描历史终态 worktree_preserved=True 记录，
        # 仅在 Git 查询明确返回 not_registered（绝不把 query_failed 当成未登记！）且磁盘目录已消失时才回写 False。
        reconciled_cleanups: list[str] = []
        try:
            cursor_ts: Optional[float] = None
            cursor_tid = ""
            while True:
                batch = self.store.list_terminal_preserved_worktree_tasks(
                    after_created_at=cursor_ts,
                    after_task_id=cursor_tid,
                    limit=200,
                )
                if not batch:
                    break
                for term_rec in batch:
                    cursor_ts = term_rec.created_at
                    cursor_tid = term_rec.task_id
                    wt_p = Path(term_rec.worktree_path)
                    if wt_p.exists() or wt_p.is_symlink():
                        continue
                    reg_status = "query_failed"
                    try:
                        if term_rec.canonical_project and Path(term_rec.canonical_project).is_dir():
                            r_info = await self._run_io(inspect_git_repo, term_rec.canonical_project)
                            r_root = str(r_info.get("repo_root") or term_rec.canonical_project)
                            reg_status, _ = await self._run_io(query_worktree_registration, r_root, term_rec.worktree_path)
                    except Exception:
                        reg_status = "query_failed"
                    # 严格三态门禁：仅明确确认 not_registered 才允许对账回写 False！
                    if reg_status != "not_registered":
                        continue
                    m_meta = dict(term_rec.metadata)
                    wt_e = dict(m_meta.get("worktree_export") or {})
                    wt_e["preserved"] = False
                    wt_e["preserve_reason"] = ""
                    wt_e["cleanup_reconciled_on_startup"] = True
                    m_meta["worktree_export"] = wt_e
                    try:
                        self.store.update_task(term_rec.task_id, worktree_preserved=False, metadata=m_meta)
                        self.store.append_event(
                            term_rec.task_id,
                            "worktree_cleanup_reconciled",
                            "scheduler",
                            {"worktree_path": term_rec.worktree_path},
                        )
                        reconciled_cleanups.append(term_rec.task_id)
                    except Exception:
                        pass
                if len(batch) < 200:
                    break
        except Exception:
            pass

        log_prime = await self._run_io(self.log_observer.prime_to_tail)
        return {
            "recovered_orphans": recovered,
            "preserved_orphan_worktrees": preserved_orphans,
            "reconciled_worktree_cleanups": reconciled_cleanups,
            "log_observer": log_prime,
        }

    async def shutdown(self) -> None:
        # 循环排空在途 submit 结算协程、运行中任务与延迟 worktree 清理任务，确认无新增后台任务后再关闭执行器
        cur = asyncio.current_task()
        for _ in range(5):
            for ev in list(self._cancel_events.values()):
                ev.set()
            pending = [
                t
                for t in (
                    list(self._inflight_submits)
                    + list(self._running_coros.values())
                    + list(self._orphan_cleanup_tasks)
                )
                if not t.done() and t is not cur
            ]
            if not pending:
                break
            await asyncio.gather(*pending, return_exceptions=True)
        self._ax_executor.shutdown(wait=False)
        self._io_executor.shutdown(wait=False)

    async def _run_ax(self, fn, *args, **kwargs) -> tuple[int, dict[str, Any]]:
        """在单一串行执行器上执行 AX 调用，绝不阻塞 asyncio 事件循环。"""
        loop = asyncio.get_running_loop()
        async with self._get_ax_lock():
            return await loop.run_in_executor(self._ax_executor, lambda: fn(*args, **kwargs))

    # ---------- 提交新任务 / 追问 ----------

    async def submit_task(
        self,
        *,
        project_dir: str,
        brief_text: str,
        caller_id: str,
        timeout_sec: Optional[float] = None,
        reserve_sec: Optional[float] = None,
        isolation: IsolationMode = IsolationMode.NONE,
        allow_dirty_base: bool = False,
        followup_conv_id: str = "",
        parent_task_id: str = "",
        auto_cleanup_worktree: bool = True,
        enable_quality_gate: bool = False,
    ) -> dict[str, Any]:
        cur = asyncio.current_task()
        if cur is not None:
            self._inflight_submits.add(cur)
        try:
            return await self._submit_task_impl(
                project_dir=project_dir,
                brief_text=brief_text,
                caller_id=caller_id,
                timeout_sec=timeout_sec,
                reserve_sec=reserve_sec,
                isolation=isolation,
                allow_dirty_base=allow_dirty_base,
                followup_conv_id=followup_conv_id,
                parent_task_id=parent_task_id,
                auto_cleanup_worktree=auto_cleanup_worktree,
                enable_quality_gate=enable_quality_gate,
            )
        finally:
            if cur is not None:
                self._inflight_submits.discard(cur)

    async def _submit_task_impl(
        self,
        *,
        project_dir: str,
        brief_text: str,
        caller_id: str,
        timeout_sec: Optional[float] = None,
        reserve_sec: Optional[float] = None,
        isolation: IsolationMode = IsolationMode.NONE,
        allow_dirty_base: bool = False,
        followup_conv_id: str = "",
        parent_task_id: str = "",
        auto_cleanup_worktree: bool = True,
        enable_quality_gate: bool = False,
    ) -> dict[str, Any]:
        if not brief_text or not brief_text.strip():
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": "brief_text must not be empty."}
        if caller_id == "*":
            return {"ok": False, "code": int(ExitCode.CALLER_FORBIDDEN), "error": "Wildcard caller_id='*' is forbidden."}
        cproj = canonical_path(project_dir)
        if not Path(cproj).is_dir():
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": f"Project directory does not exist: {cproj}"}

        eff_timeout = min(
            self.config.guardrails.max_timeout_sec,
            max(5.0, float(timeout_sec if timeout_sec is not None else self.config.guardrails.default_timeout_sec)),
        )
        eff_reserve = min(
            self.config.guardrails.max_reserve_sec,
            max(0.0, float(reserve_sec if reserve_sec is not None else self.config.guardrails.default_reserve_sec)),
        )

        # 1. 快速前置护栏预检（避免熔断/配额满时无谓调用 AX；真正的原子准入在下方 SQLite BEGIN IMMEDIATE 事务中执行）
        gd_pre = self.store.check_guardrails(self.config.guardrails)
        if not gd_pre.allowed:
            return {
                "ok": False,
                "code": int(gd_pre.exit_code),
                "error": gd_pre.reason,
                "retry_after_sec": gd_pre.retry_after_sec,
                "guardrails": gd_pre.snapshot,
            }

        # 2. 校验多账号与挂载根目录（在创建任何 IPC/worktree 之前执行！）
        rc_mount, data_mount = await self._run_ax(self.ax.resolve_mount, cproj)
        if rc_mount != 0 or not data_mount.get("ok"):
            return {
                "ok": False,
                "code": int(data_mount.get("code") or rc_mount or ExitCode.UNMOUNTED_OR_NO_SLOT),
                "error": str(
                    data_mount.get("error")
                    or f"Project directory {cproj} is not authorized in Gemini.app or active account is ambiguous."
                ),
                "account_state": data_mount.get("account_state"),
            }
        account_alias = str(data_mount.get("active_user_alias") or "")
        cmount = canonical_path(str(data_mount.get("mount_dir") or ""))
        if not account_alias or not cmount:
            return {
                "ok": False,
                "code": int(ExitCode.ACCOUNT_AMBIGUOUS),
                "error": "Unable to uniquely identify active Gemini.app account or authorized root folder.",
            }

        # 2.5. 快速运行态预检（入队前验证 TCC 辅助功能权限与 Gemini.app 窗口/侧栏状态，绝不把注定秒败的任务排入队列或错报 queued）
        rc_chk, data_chk = await self._run_ax(self.ax.check)
        ax_preflight_err = evaluate_ax_check_result(rc_chk, data_chk)
        if ax_preflight_err is not None:
            return ax_preflight_err

        task_id = _new_id("task")
        attempt_id = _new_id("att")
        proj_policy = await self._run_io(self.policy_store.get_policy, cproj)

        # 3. 单次 SQLite BEGIN IMMEDIATE 原子准入：护栏复核 + 租槽 + 建任务 + 预留冷却时间戳（彻底消除双并发竞态！）
        slot, record, gd, admit_status = self.store.atomic_admit_task(
            guardrails=self.config.guardrails,
            account_alias=account_alias,
            canonical_mount=cmount,
            canonical_project=cproj,
            task_id=task_id,
            attempt_id=attempt_id,
            caller_id=caller_id,
            timeout_sec=eff_timeout,
            reserve_sec=eff_reserve,
            isolation_mode=isolation,
            tool_approval_mode=proj_policy.mode,
            parent_task_id=parent_task_id,
            followup_conv_id=followup_conv_id,
            metadata={
                "is_followup": bool(followup_conv_id),
                "auto_cleanup_worktree": bool(auto_cleanup_worktree),
                "enable_quality_gate": bool(enable_quality_gate),
                "policy_fingerprint_at_submit": proj_policy.fingerprint,
            },
        )
        if admit_status == "guardrail_blocked" or not gd.allowed:
            return {
                "ok": False,
                "code": int(gd.exit_code),
                "error": gd.reason,
                "retry_after_sec": gd.retry_after_sec,
                "guardrails": gd.snapshot,
            }
        if slot is None or record is None:
            if followup_conv_id:
                code_map = {
                    "not_found": ExitCode.UNMOUNTED_OR_NO_SLOT,
                    "project_mismatch": ExitCode.CALLER_FORBIDDEN,
                    "quarantined": ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED,
                    "retired": ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED,
                    "busy": ExitCode.RATE_LIMITED,
                    "caller_forbidden": ExitCode.CALLER_FORBIDDEN,
                }
                return {
                    "ok": False,
                    "code": int(code_map.get(admit_status, ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED)),
                    "error": f"Follow-up slot {followup_conv_id} is unavailable: {admit_status}.",
                    "slot_status": admit_status,
                }
            if admit_status == "no_slots":
                return build_no_slots_error(cproj)
            if admit_status == "all_busy":
                return {
                    "ok": False,
                    "code": int(ExitCode.RATE_LIMITED),
                    "error": f"All background slots for project {cproj} are currently busy or reserved; retry shortly.",
                    "slot_status": admit_status,
                }
            return build_all_retired_or_quarantined_error(cproj)

        # 4 & 5. 准入后统一托管 Worktree 创建、IPC 准备、入库与协程挂载：
        # 无论遭遇普通异常还是协程 CancelledError，一律等待已启动的后台 I/O 结算，
        # 先带重试持久化终态与释放槽位（保全 worktree），DB 提交成功后再清理临时 worktree 并回写！
        wt_session: Optional[WorktreeSession] = None
        wt_future: Optional[asyncio.Future[Any]] = None
        ipc_future: Optional[asyncio.Future[Any]] = None
        bundle = None
        work_dir = cproj
        init_phase = "worktree"

        async def _settle_bg_future(fut: Optional[asyncio.Future[Any]], timeout_s: float = 15.0) -> tuple[bool, Any]:
            if fut is None:
                return False, None
            end_m = time.monotonic() + timeout_s
            while not fut.done():
                remaining = end_m - time.monotonic()
                if remaining <= 0:
                    break
                try:
                    await asyncio.wait_for(asyncio.shield(fut), timeout=min(1.0, max(0.05, remaining)))
                except (asyncio.CancelledError, asyncio.TimeoutError):
                    # 必须区分单段 wait_for 超时与总期限，绝不可在首个 1.0s 切片超时后提前 break！
                    continue
                except Exception:
                    break
            if fut.done() and not fut.cancelled():
                try:
                    return True, fut.result()
                except BaseException:
                    return False, None
            return False, None

        try:
            if isolation == IsolationMode.WORKTREE:
                wt_future = asyncio.ensure_future(
                    self._run_io(
                        create_worktree,
                        canonical_mount=cmount,
                        canonical_project=cproj,
                        task_id=task_id,
                        allow_dirty_base=allow_dirty_base,
                    )
                )
                wt_session = await asyncio.shield(wt_future)
                work_dir = wt_session.worktree_path

            init_phase = "ipc_and_register"
            ipc_future = asyncio.ensure_future(
                self._run_io(
                    prepare_ipc_bundle,
                    canonical_mount=cmount,
                    canonical_project=cproj,
                    work_dir=work_dir,
                    task_id=task_id,
                    attempt_id=attempt_id,
                    brief_text=brief_text,
                    caller_id=caller_id,
                    isolation_mode=isolation.value,
                )
            )
            bundle = await asyncio.shield(ipc_future)

            record.worktree_path = wt_session.worktree_path if wt_session else ""
            record.base_commit = wt_session.base_commit if wt_session else ""
            record.ipc_dir = str(bundle.attempt_dir)
            record.ipc_inside_repo = bundle.ipc_inside_repo
            record.metadata.update(
                {
                    "slot_name": slot.display_name,
                    "worktree_warnings": (wt_session.warnings if wt_session else []),
                    "worktree_dev_ino": (list(wt_session.worktree_dev_ino) if (wt_session and wt_session.worktree_dev_ino) else None),
                    "ipc_chain_dev_inos": [[d, i] for d, i in bundle.chain_dev_inos],
                    "ipc_inside_repo_warning": (
                        "授权根目录与业务仓库相同，外置 IPC 目录落在仓库内" if bundle.ipc_inside_repo else ""
                    ),
                }
            )
            self.store.update_task(
                task_id,
                worktree_path=record.worktree_path,
                base_commit=record.base_commit,
                ipc_dir=record.ipc_dir,
                ipc_inside_repo=record.ipc_inside_repo,
                metadata=record.metadata,
            )
            self.store.append_event(
                task_id,
                "task_submitted",
                "scheduler",
                {
                    "conv_id": slot.conv_id,
                    "lease_epoch": slot.lease_epoch,
                    "isolation": isolation.value,
                    "tool_approval_mode": proj_policy.mode.value,
                },
            )

            if wt_session is not None:
                self._worktrees[task_id] = wt_session
            self._bundles[task_id] = bundle
            cancel_ev = asyncio.Event()
            self._cancel_events[task_id] = cancel_ev

            coro = asyncio.create_task(
                self._run_task_lifecycle(record, bundle, brief_text, cancel_ev),
                name=f"task-{task_id}",
            )
            self._running_coros[task_id] = coro
        except BaseException as exc:
            is_cancelled = isinstance(exc, asyncio.CancelledError)
            # 先等待已发往线程池的后台创建操作结算，防止遗留未回收的 worktree 或并发写入
            wt_still_pending = False
            if wt_session is None and wt_future is not None:
                ok_wt_res, val_wt = await _settle_bg_future(wt_future)
                if ok_wt_res and isinstance(val_wt, WorktreeSession):
                    wt_session = val_wt
                elif not wt_future.done():
                    wt_still_pending = True
            if ipc_future is not None and not ipc_future.done():
                await _settle_bg_future(ipc_future)

            self._worktrees.pop(task_id, None)
            self._bundles.pop(task_id, None)
            self._cancel_events.pop(task_id, None)
            self._running_coros.pop(task_id, None)

            if is_cancelled:
                fail_state = TaskState.CANCELLED
                fail_code = ExitCode.CANCELLED
                fail_err_msg = "提交初始化阶段被取消，已回滚租约"
                ev_type = "task_init_cancelled"
            elif init_phase == "worktree":
                fail_state = TaskState.FAILED
                fail_code = ExitCode.WORKTREE_ERROR
                fail_err_msg = f"创建 Git Worktree 失败：{exc}"
                ev_type = "worktree_create_failed"
            else:
                fail_state = TaskState.FAILED
                fail_code = ExitCode.INTERNAL_ERROR
                fail_err_msg = f"任务初始化或入库失败：{exc}"
                ev_type = "task_init_rollback"

            wt_preserved = bool(wt_session is not None)
            # 1) 先带重试持久化回滚终态与释放租约（此时 worktree 完整保留在磁盘，绝不先删后落库！）
            db_rolled_back = False
            for rb_attempt in range(3):
                try:
                    self.store.finalize_task_and_slot(
                        task_id=task_id,
                        account_alias=account_alias,
                        conv_id=slot.conv_id,
                        expected_epoch=slot.lease_epoch,
                        task_updates={
                            "state": fail_state,
                            "exit_code": int(fail_code),
                            "error": fail_err_msg,
                            "finished_at": time.time(),
                            "worktree_path": (wt_session.worktree_path if wt_session else ""),
                            "base_commit": (wt_session.base_commit if wt_session else ""),
                            "worktree_preserved": wt_preserved,
                        },
                        increment_turns=False,
                        max_turns=self.config.guardrails.slot_max_turns,
                        event_type=ev_type,
                        event_source="scheduler",
                        event_detail={"error": str(exc), "cancelled": is_cancelled, "worktree_preserved": wt_preserved},
                    )
                    db_rolled_back = True
                    break
                except Exception:
                    if rb_attempt < 2:
                        time.sleep(0.05 * (rb_attempt + 1))

            # 2) 仅在回滚事务已成功提交后，才尝试清理新建的空 worktree，并带重试回写 worktree_preserved=False；
            # 若极端慢盘导致 wt_future 超过总等待期限仍未结算，挂载后台可追踪收尾协程负责补录并清理！
            if db_rolled_back and wt_session is not None:
                cleanup_fut = asyncio.ensure_future(self._run_io(export_worktree_patch, wt_session, auto_cleanup=True))
                ok_cl, wt_exp = await _settle_bg_future(cleanup_fut)
                if ok_cl and isinstance(wt_exp, WorktreeExportResult) and not wt_exp.preserved:
                    for upd_attempt in range(3):
                        try:
                            self.store.update_task(task_id, worktree_path="", worktree_preserved=False)
                            break
                        except Exception:
                            if upd_attempt < 2:
                                time.sleep(0.05 * (upd_attempt + 1))
            elif db_rolled_back and wt_still_pending and wt_future is not None:
                async def _deferred_cleanup_late_wt(fut_late: asyncio.Future[Any], tid_late: str) -> None:
                    try:
                        late_sess = await fut_late
                    except BaseException:
                        return
                    if not isinstance(late_sess, WorktreeSession):
                        return
                    # 先将迟到的工作树路径与身份补记入库；若入库失败，严格保留工作树目录绝不自动删除！
                    path_persisted = False
                    for _ in range(3):
                        try:
                            cur_rec = self.store.get_task(tid_late, allow_all_callers=True)
                            if cur_rec is None:
                                break
                            m_meta = dict(cur_rec.metadata)
                            m_meta["worktree_dev_ino"] = list(late_sess.worktree_dev_ino or ())
                            self.store.update_task(
                                tid_late,
                                worktree_path=late_sess.worktree_path,
                                base_commit=late_sess.base_commit,
                                worktree_preserved=True,
                                metadata=m_meta,
                            )
                            path_persisted = True
                            break
                        except Exception:
                            await asyncio.sleep(0.05)
                    if not path_persisted:
                        return
                    try:
                        late_exp = await self._run_io(export_worktree_patch, late_sess, auto_cleanup=True)
                        if not late_exp.preserved:
                            for _ in range(3):
                                try:
                                    self.store.update_task(tid_late, worktree_path="", worktree_preserved=False)
                                    break
                                except Exception:
                                    await asyncio.sleep(0.05)
                    except Exception:
                        pass

                late_t = asyncio.create_task(_deferred_cleanup_late_wt(wt_future, task_id))
                self._orphan_cleanup_tasks.add(late_t)
                late_t.add_done_callback(self._orphan_cleanup_tasks.discard)

            if not isinstance(exc, Exception):
                raise
            return {"ok": False, "code": int(fail_code), "error": fail_err_msg}

        return {
            "ok": True,
            "code": 0,
            "task_id": task_id,
            "attempt_id": attempt_id,
            "conv_id": slot.conv_id,
            "slot_name": slot.display_name,
            "state": TaskState.QUEUED.value,
            "ipc_dir": str(bundle.attempt_dir),
            "ipc_inside_repo": bundle.ipc_inside_repo,
            "worktree_path": record.worktree_path,
        }

    # ---------- 后台生命周期协程（单调时钟预算 + 严禁自锁 + 异常安全收尾） ----------

    async def _run_task_lifecycle(
        self,
        task: TaskRecord,
        bundle: IpcBundle,
        brief_text: str,
        cancel_ev: asyncio.Event,
    ) -> None:
        tid = task.task_id
        acct = task.account_alias
        cid = task.conv_id
        epoch = task.lease_epoch
        work_dir = task.worktree_path or task.canonical_project
        is_followup = bool(task.metadata.get("is_followup"))
        auto_cleanup_wt = bool(task.metadata.get("auto_cleanup_worktree", True))
        enable_qgate = bool(task.metadata.get("enable_quality_gate", False))

        quarantine_reason = ""
        force_preserve_worktree = False
        increment_turns = False
        final_state = TaskState.FAILED
        final_code = ExitCode.INTERNAL_ERROR
        final_error = ""
        protocol_delivered = False
        quality_passed: Optional[bool] = None
        result_text = ""

        try:
            # 1. 发送前校验租约代次与取消状态
            if cancel_ev.is_set():
                final_state = TaskState.CANCELLED
                final_code = ExitCode.CANCELLED
                final_error = "派发前已取消"
                return

            if not self.store.verify_lease(acct, cid, tid, epoch):
                final_state = TaskState.FAILED
                final_code = ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED
                final_error = "租约代次校验失败，中止发送"
                return

            started_wall = time.time()
            started_mono = time.monotonic()
            deadline_mono = started_mono + task.timeout_sec
            self.store.update_task(
                tid,
                state=TaskState.DISPATCHING,
                started_at=started_wall,
                deadline_at=started_wall + task.timeout_sec,
            )

            # 2. 辅助诊断基线（只读，放在独立 IO 执行器中，失败静默降级，绝不阻塞事件循环）
            pre_meta = await self._run_io(self.chat_meta.capture_message_uuids, acct, cid)
            local_mcp_info = await self._run_io(inspect_local_mcp_servers_readonly, self.config.local_mcp_store)
            known_custom_mcps = list(local_mcp_info.get("custom_names") or [])
            prompt_mentions = extract_prompt_mentions(brief_text, known_custom_mcps=known_custom_mcps)
            self.store.append_event(
                tid,
                "pre_dispatch_meta",
                "chatinfo_meta",
                {
                    "matched": pre_meta.get("matched", False),
                    "prompt_mentions": prompt_mentions,
                },
            )

            prompt = build_dispatch_prompt(
                bundle=bundle,
                work_dir=work_dir,
                task_id=tid,
                attempt_id=task.attempt_id,
                is_followup=is_followup,
                mentions=prompt_mentions,
                enable_quality_gate=enable_qgate,
            )

            # 3. 取得串行 AX 执行权并二次复核取消/租约/预算后，再执行严格后台发送（绝不取消后仍发、绝不盲重发！）
            async def _send_guarded() -> tuple[bool, int, dict[str, Any]]:
                if cancel_ev.is_set():
                    return True, 0, {"cancelled_before_send": True}
                if not self.store.verify_lease(acct, cid, tid, epoch):
                    return True, int(ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED), {"lease_lost_before_send": True}
                rem = deadline_mono - time.monotonic()
                if rem < 1.0:
                    return True, int(ExitCode.TIMEOUT), {"timeout_before_send": True}
                async with self._get_ax_lock():
                    if cancel_ev.is_set():
                        return True, 0, {"cancelled_before_send": True}
                    if not self.store.verify_lease(acct, cid, tid, epoch):
                        return True, int(ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED), {"lease_lost_before_send": True}
                    rem2 = deadline_mono - time.monotonic()
                    if rem2 < 1.0:
                        return True, int(ExitCode.TIMEOUT), {"timeout_before_send": True}
                    loop = asyncio.get_running_loop()
                    rc, data = await loop.run_in_executor(
                        self._ax_executor,
                        lambda: self.ax.send(
                            conv_id=cid,
                            mount_dir=task.canonical_mount,
                            prompt=prompt,
                            policy=RunPolicy.STRICT_BACKGROUND,
                            expected_account=acct,
                            skip_post_wait=False,
                            timeout_sec=min(self.config.helper_timeout_sec, rem2),
                        ),
                    )
                    return False, rc, data

            aborted_pre, rc_send, data_send = await _send_guarded()
            if aborted_pre:
                if data_send.get("cancelled_before_send"):
                    final_state = TaskState.CANCELLED
                    final_code = ExitCode.CANCELLED
                    final_error = "派发前已取消（未发送给 Gemini）"
                    return
                if data_send.get("timeout_before_send"):
                    final_state = TaskState.TIMED_OUT
                    final_code = ExitCode.TIMEOUT
                    final_error = "发送前已超过总超时预算（未发送）"
                    return
                final_state = TaskState.FAILED
                final_code = ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED
                final_error = "发送前租约代次校验失败（未发送）"
                return
            raw_sub_state = str(data_send.get("submission_state") or "")
            if rc_send == 0 and data_send.get("ok") and raw_sub_state in ("confirmed", ""):
                sub_state = "confirmed"
            elif raw_sub_state == "pre_send_failed":
                sub_state = "pre_send_failed"
            elif raw_sub_state == "pending_send":
                sub_state = "pending_send"
            elif raw_sub_state == "failed" and bool(data_send.get("draft_protected")):
                # 兼容旧测试桩：明确草稿保护发生在写前
                sub_state = "pre_send_failed"
            else:
                # 关键安全不变量：任何超时、异常退出、无 JSON 或缺少“点击前明确失败”证明，一律按不确定状态隔离！
                sub_state = "submission_unknown"

            self.store.mark_dispatch_started()
            self.store.append_event(
                tid,
                "send_completed",
                "ax_helper",
                {"rc": rc_send, "submission_state": sub_state, "error": data_send.get("error")},
            )

            if sub_state in ("submission_unknown", "pending_send"):
                quarantine_reason = f"send_{sub_state}"
                final_state = TaskState.SUBMISSION_UNKNOWN if sub_state == "submission_unknown" else TaskState.FAILED
                final_code = ExitCode.SUBMISSION_UNKNOWN
                final_error = str(data_send.get("error") or f"发送处于不确定状态({sub_state})，已隔离槽位防止重复执行")
                self.store.record_guardrail_outcome(
                    success=False,
                    failure_kind=sub_state,
                    streak_limit=self.config.guardrails.circuit_breaker_failure_streak,
                )
                return

            if sub_state == "pre_send_failed":
                # 经原生明确证明发生在点击发送按钮前的失败（如草稿保护、未挂载根目录标签、strict-background 阻拦、账号漂移）
                final_state = TaskState.FAILED
                raw_code = int(data_send.get("code") or rc_send or ExitCode.SEND_FAILED)
                final_code = ExitCode(raw_code) if raw_code in ExitCode._value2member_map_ else ExitCode.SEND_FAILED
                final_error = str(data_send.get("error") or f"发送前校验未通过（exit {rc_send}）")
                if final_code in (
                    ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED,
                    ExitCode.ACCOUNT_AMBIGUOUS,
                    ExitCode.CONVERSATION_LOST,
                ):
                    quarantine_reason = f"pre_send_{final_code.name.lower()}"
                self.store.record_guardrail_outcome(
                    success=False,
                    failure_kind=f"send_{final_code.name.lower()}",
                    streak_limit=self.config.guardrails.circuit_breaker_failure_streak,
                )
                return

            increment_turns = True
            self.store.update_task(tid, state=TaskState.RUNNING)

            # 4. 监控主循环（文件安全交付 + 辅助日志唤醒 + 周期 AX 权威核验 + 实时白名单指纹校验）
            last_ax_check_mono = time.monotonic()
            conv_missing_streak = 0
            while True:
                # 4a. 优先检查交付文件（以已验证 mount_root 为信任根，将 .gemini-agent-ipc 与任务目录全链纳入 dirfd O_NOFOLLOW + dev:ino！）
                ipc_anchor = bundle.mount_root or bundle.ipc_root
                chain_di = bundle.chain_dev_inos if (bundle.mount_root and bundle.chain_dev_inos) else None
                delivered, detail_msg, latest_text = await self._run_io(
                    check_result_delivered,
                    bundle.result_path,
                    ipc_root=ipc_anchor,
                    task_id=tid,
                    attempt_id=task.attempt_id,
                    max_bytes=self.config.guardrails.max_result_bytes,
                    expected_root_dev_ino=bundle.mount_dev_ino,
                    expected_chain_dev_inos=chain_di,
                )
                if latest_text:
                    result_text = latest_text
                if delivered:
                    await asyncio.sleep(0.25)
                    delivered2, _d2, latest_text2 = await self._run_io(
                        check_result_delivered,
                        bundle.result_path,
                        ipc_root=ipc_anchor,
                        task_id=tid,
                        attempt_id=task.attempt_id,
                        max_bytes=self.config.guardrails.max_result_bytes,
                        expected_root_dev_ino=bundle.mount_dev_ino,
                        expected_chain_dev_inos=chain_di,
                    )
                    if delivered2:
                        # 关键安全核验：收到 DONE 后对目标会话执行权威 AX 空闲校验（允许模型在宽限期内自然结束最后一句流式收尾）；
                        # 若超时仍运行/审批/离线或无法确认，则尝试 stop，仍未确认前严禁释放槽位或删除 worktree！
                        post_ok, post_reason = await self._verify_post_delivery_idle(
                            acct,
                            cid,
                            tid,
                            epoch,
                            project_dir=task.canonical_project,
                            deadline_mono=deadline_mono,
                            cancel_ev=cancel_ev,
                        )
                        result_text = latest_text2 or result_text
                        protocol_delivered = True
                        if not post_ok:
                            force_preserve_worktree = True
                            quarantine_reason = post_reason or "post_delivery_session_unverified"
                            final_state = TaskState.PARTIAL
                            final_code = ExitCode.OK
                            final_error = f"收到 DONE 标记，但会话尚未确认完全空闲/停止（{quarantine_reason}），已保留工作树并隔离槽位"
                            self.store.append_event(
                                tid,
                                "post_delivery_idle_unverified",
                                "ax_helper",
                                {"reason": quarantine_reason},
                            )
                            return
                        if enable_qgate:
                            q_ok, q_issues = await self._run_io(check_result_quality, result_text, brief_text, Path(work_dir))
                            quality_passed = q_ok
                            if not q_ok:
                                final_state = TaskState.PARTIAL
                                final_code = ExitCode.OK
                                final_error = "质量门禁未完全达标：" + "；".join(q_issues)
                            else:
                                final_state = TaskState.COMPLETED
                                final_code = ExitCode.OK
                        else:
                            final_state = TaskState.COMPLETED
                            final_code = ExitCode.OK
                        self.store.record_guardrail_outcome(success=True)
                        return

                # 4b. 检查取消标志（绝不在信号处理里抢锁，由主协程有序停会话）
                if cancel_ev.is_set():
                    stop_ok = await self._stop_conversation_guarded(acct, cid, tid, epoch)
                    if not stop_ok:
                        quarantine_reason = "cancel_stop_unverified"
                    final_state = TaskState.CANCELLED
                    final_code = ExitCode.CANCELLED
                    final_error = "任务已取消" if stop_ok else "任务已取消，但未能确认会话停止，已隔离槽位"
                    return

                # 4c. 检查严格单调时钟总超时预算
                now_mono = time.monotonic()
                if now_mono >= deadline_mono:
                    stop_ok = await self._stop_conversation_guarded(acct, cid, tid, epoch)
                    if not stop_ok:
                        quarantine_reason = "timeout_stop_unverified"
                    final_state = TaskState.TIMED_OUT
                    final_code = ExitCode.TIMEOUT
                    final_error = f"等待任务交付超时（{task.timeout_sec:.0f}s）：{detail_msg}"
                    self.store.record_guardrail_outcome(
                        success=False,
                        failure_kind="timeout",
                        streak_limit=self.config.guardrails.circuit_breaker_failure_streak,
                    )
                    return

                # 4d. 轻量辅助日志观测（仅做唤醒提示，绝不直接判终态）
                sig = await self._run_io(self.log_observer.poll)
                wake_ax = sig.wake_recheck
                if sig.hints:
                    self.store.append_event(tid, "observer_hint", "diagnostic_log", {"hints": sig.hints})

                # 4e. 周期性或被日志唤醒时执行权威 AX 状态核验
                if wake_ax or (now_mono - last_ax_check_mono) >= self.config.ax_fallback_poll_sec:
                    last_ax_check_mono = now_mono
                    if not self.store.verify_lease(acct, cid, tid, epoch):
                        final_state = TaskState.FAILED
                        final_code = ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED
                        final_error = "运行期间租约代次失效"
                        return
                    rem_chk = min(self.config.helper_timeout_sec, max(0.25, deadline_mono - time.monotonic()))
                    # 防止在途目录替换 TOCTOU：每次核验前实时重算项目指纹与白名单策略，并将 dev:ino 透传给原生层点击前最后一步核验！
                    live_policy = await self._run_io(self.policy_store.get_policy, task.canonical_project)
                    submit_fp = str(task.metadata.get("policy_fingerprint_at_submit") or "")
                    if submit_fp and live_policy.fingerprint != submit_fp:
                        eff_allow = []
                        eff_mode = ToolApprovalMode.MANUAL
                        eff_dev_ino = ""
                    elif live_policy.mode == ToolApprovalMode.ALLOWLIST and live_policy.dev_ino not in ("", "missing", "not_dir"):
                        eff_allow = list(live_policy.allowed_tools)
                        eff_mode = ToolApprovalMode.ALLOWLIST
                        eff_dev_ino = live_policy.dev_ino
                    else:
                        eff_allow = []
                        eff_mode = ToolApprovalMode.MANUAL
                        eff_dev_ino = ""

                    rc_st, data_st = await self._run_ax(
                        self.ax.conv_status,
                        cid,
                        policy=RunPolicy.STRICT_BACKGROUND,
                        allowed_tools=eff_allow,
                        project_dir=task.canonical_project,
                        expected_dev_ino=eff_dev_ino,
                        expected_account=acct,
                        timeout_sec=rem_chk,
                    )
                    if rc_st == 0 and data_st.get("ok"):
                        if data_st.get("conv_found") is False:
                            conv_missing_streak += 1
                            self.store.append_event(tid, "conv_not_found", "ax_helper", {"streak": conv_missing_streak})
                            if conv_missing_streak >= 2:
                                quarantine_reason = "runtime_conv_not_found"
                                final_state = TaskState.FAILED
                                final_code = ExitCode.CONVERSATION_LOST
                                final_error = "运行期间连续未在侧边栏找到目标会话，已隔离槽位并保留工作树"
                                self.store.record_guardrail_outcome(
                                    success=False,
                                    failure_kind="runtime_conv_not_found",
                                    streak_limit=self.config.guardrails.circuit_breaker_failure_streak,
                                )
                                return
                        else:
                            conv_missing_streak = 0
                            badge = str(data_st.get("badge") or ConversationBadge.NONE.value)
                            if data_st.get("pending_send") or badge == ConversationBadge.PENDING_SEND.value:
                                quarantine_reason = "runtime_pending_send"
                                final_state = TaskState.FAILED
                                final_code = ExitCode.SUBMISSION_UNKNOWN
                                final_error = "运行中检测到会话处于离线待发送态(pendingSend)，已隔离槽位"
                                self.store.record_guardrail_outcome(
                                    success=False,
                                    failure_kind="pending_send",
                                    streak_limit=self.config.guardrails.circuit_breaker_failure_streak,
                                )
                                return
                            if data_st.get("failed_badge") or badge == ConversationBadge.FAILED.value:
                                final_state = TaskState.FAILED
                                final_code = ExitCode.SEND_FAILED
                                final_error = f"Gemini.app 会话显示失败徽标({data_st.get('sidebar_desc', '')})"
                                self.store.record_guardrail_outcome(
                                    success=False,
                                    failure_kind="badge_failed",
                                    streak_limit=self.config.guardrails.circuit_breaker_failure_streak,
                                )
                                return
                            if data_st.get("tool_allowed"):
                                self.store.append_event(
                                    tid,
                                    "tool_allow_once_approved",
                                    "policy",
                                    {"tool": data_st.get("tool_allowed")},
                                )
                                self.store.update_task(tid, state=TaskState.RUNNING, waiting_tool_name="")
                            elif data_st.get("needs_attention"):
                                wtool = str(data_st.get("waiting_tool_name") or "unknown")
                                self.store.update_task(tid, state=TaskState.WAITING_APPROVAL, waiting_tool_name=wtool)
                                self.store.append_event(
                                    tid,
                                    "waiting_manual_approval",
                                    "ax_helper",
                                    {"tool": wtool, "mode": eff_mode.value},
                                )
                            elif data_st.get("in_progress"):
                                self.store.update_task(tid, state=TaskState.RUNNING, waiting_tool_name="")
                    elif rc_st in (int(ExitCode.ACCOUNT_AMBIGUOUS), int(ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED), int(ExitCode.CONVERSATION_LOST)):
                        quarantine_reason = f"runtime_ax_code_{rc_st}"
                        final_state = TaskState.FAILED
                        final_code = ExitCode(rc_st)
                        final_error = str(data_st.get("error") or f"运行期间账号或槽位异常（code={rc_st}），已隔离槽位")
                        self.store.record_guardrail_outcome(
                            success=False,
                            failure_kind=f"runtime_{final_code.name.lower()}",
                            streak_limit=self.config.guardrails.circuit_breaker_failure_streak,
                        )
                        return
                    else:
                        # 无法获得明确会话状态（如 AX 超时或瞬时通信错误）时重置连续丢会话计数，避免跨超时误判连续丢失
                        conv_missing_streak = 0

                # 等待下一拍，支持被 cancel_ev 立即唤醒
                sleep_dur = min(self.config.poll_interval_sec, max(0.05, deadline_mono - time.monotonic()))
                try:
                    await asyncio.wait_for(cancel_ev.wait(), timeout=sleep_dur)
                except asyncio.TimeoutError:
                    pass
        except asyncio.CancelledError:
            quarantine_reason = quarantine_reason or "coro_cancelled_abruptly"
            final_state = TaskState.CANCELLED
            final_code = ExitCode.CANCELLED
            final_error = "宿主协程被中止，已隔离槽位"
            raise
        except Exception as exc:
            quarantine_reason = quarantine_reason or "unexpected_scheduler_exception"
            final_state = TaskState.FAILED
            final_code = ExitCode.INTERNAL_ERROR
            final_error = f"调度器内部异常：{exc}"
        finally:
            # 5. 两阶段异常安全收口：
            #    第 1 阶段：只导出保留工作树 + 冻结并回读校验快照；
            #    第 2 阶段：先行在单事务原子落库终态、快照路径与槽位状态（worktree_preserved=True）；
            #    第 3 阶段：仅在数据库已成功提交之后，才执行可重验清理工作树并回写 worktree_preserved=False！
            try:
                ipc_anchor = bundle.mount_root or bundle.ipc_root
                chain_di = bundle.chain_dev_inos if (bundle.mount_root and bundle.chain_dev_inos) else None
                if not result_text and (bundle.result_path.exists() and not bundle.result_path.is_symlink()):
                    try:
                        raw_res = await self._run_io(
                            safe_read_regular_file,
                            bundle.result_path,
                            root_dir=ipc_anchor,
                            max_bytes=self.config.guardrails.max_result_bytes,
                            expected_root_dev_ino=bundle.mount_dev_ino,
                            expected_chain_dev_inos=chain_di,
                        )
                        result_text = raw_res.decode("utf-8", errors="replace")
                    except Exception:
                        pass

                # 补采发送后 ChatInfo2.store 消息 UUID 差分证据（仅记录脱敏计数，绝对不影响主终态）
                try:
                    post_meta = await self._run_io(self.chat_meta.capture_message_uuids, acct, cid)
                    pre_u = set(pre_meta.get("user_uuids") or [])
                    pre_a = set(pre_meta.get("assistant_uuids") or [])
                    post_u = set(post_meta.get("user_uuids") or [])
                    post_a = set(post_meta.get("assistant_uuids") or [])
                    self.store.append_event(
                        tid,
                        "post_dispatch_meta_diff",
                        "chatinfo_meta",
                        {
                            "matched": bool(post_meta.get("matched", False)),
                            "new_user_msgs": len(post_u - pre_u),
                            "new_assistant_msgs": len(post_a - pre_a),
                        },
                    )
                except Exception:
                    pass

                patch_bytes: Optional[bytes] = None
                wt_meta: dict[str, Any] = {}
                wt_preserved = False
                wt_export: Optional[WorktreeExportResult] = None
                wt_sess = self._worktrees.pop(tid, None)
                want_cleanup_wt = False
                if wt_sess is not None:
                    want_cleanup_wt = bool(
                        auto_cleanup_wt
                        and not force_preserve_worktree
                        and (final_state in {TaskState.COMPLETED, TaskState.PARTIAL})
                        and not quarantine_reason
                    )
                    try:
                        # 第 1 阶段：强制 auto_cleanup=False，仅导出补丁并校验，工作树完整保留在原位！
                        wt_export = await self._run_io(
                            export_worktree_patch,
                            wt_sess,
                            auto_cleanup=False,
                            max_patch_bytes=self.config.guardrails.max_patch_bytes,
                        )
                        if wt_export.has_changes and wt_export.patch_bytes:
                            if len(wt_export.patch_bytes) <= self.config.guardrails.max_patch_bytes:
                                patch_bytes = wt_export.patch_bytes
                            else:
                                patch_bytes = None
                        wt_preserved = True
                        wt_meta = wt_export.to_metadata()
                        if (not wt_export.ok or not wt_export.can_cleanup_after_persist) and final_state == TaskState.COMPLETED and wt_export.preserve_reason not in ("", "auto_cleanup_disabled"):
                            final_state = TaskState.PARTIAL
                            final_error = (final_error + "；" if final_error else "") + f"Worktree 补丁校验或保全提示，已保留工作树：{wt_sess.worktree_path}"
                    except Exception as exc:
                        wt_preserved = True
                        want_cleanup_wt = False
                        wt_meta = {"ok": False, "preserved": True, "preserve_reason": f"export_exception: {exc}"}
                        if final_state == TaskState.COMPLETED:
                            final_state = TaskState.PARTIAL
                        final_error = (final_error + "；" if final_error else "") + f"Worktree 导出异常，已保留工作树：{exc}"

                try:
                    cur_task = self.store.get_task(tid, allow_all_callers=True)
                except Exception:
                    cur_task = None
                merged_meta = dict(cur_task.metadata if cur_task else task.metadata)
                if wt_meta:
                    merged_meta["worktree_export"] = wt_meta

                snap_res_str = ""
                snap_patch_str = ""
                snapshot_persisted_ok = False
                try:
                    snap_res, snap_patch = await self._run_io(
                        freeze_immutable_snapshot,
                        snapshots_root=self.config.snapshots_dir,
                        task_id=tid,
                        attempt_id=task.attempt_id,
                        result_text=result_text,
                        receipt_data={
                            "state": final_state.value,
                            "exit_code": int(final_code),
                            "protocol_delivered": protocol_delivered,
                            "quality_passed": quality_passed,
                            "conv_id": cid,
                            "error": final_error,
                            "quarantine_reason": quarantine_reason,
                            "worktree_preserved": wt_preserved,
                        },
                        patch_bytes=patch_bytes,
                        max_result_bytes=self.config.guardrails.max_result_bytes,
                        max_patch_bytes=self.config.guardrails.max_patch_bytes,
                    )
                    # 回读验证快照与收据均真实落盘且校验通过，才允许标记持久化成功
                    await self._run_io(
                        read_immutable_snapshot_page,
                        snap_res,
                        offset_chars=0,
                        max_chars=128,
                        snapshots_root=self.config.snapshots_dir,
                        kind="result",
                        max_bytes=self.config.guardrails.max_result_bytes,
                        require_exists=True,
                    )
                    if snap_patch is not None:
                        await self._run_io(
                            read_immutable_snapshot_page,
                            snap_patch,
                            offset_chars=0,
                            max_chars=128,
                            snapshots_root=self.config.snapshots_dir,
                            kind="patch",
                            max_bytes=self.config.guardrails.max_patch_bytes,
                            require_exists=True,
                        )
                    snap_res_str = str(snap_res)
                    snap_patch_str = str(snap_patch) if snap_patch else ""
                    snapshot_persisted_ok = True
                except Exception as exc:
                    merged_meta["snapshot_freeze_error"] = str(exc)
                    want_cleanup_wt = False
                    if final_state == TaskState.COMPLETED:
                        final_state = TaskState.PARTIAL
                    final_error = (final_error + "；" if final_error else "") + f"冻结结果快照失败：{exc}"

                # 第 2 阶段：先单事务原子落库终态、快照路径与释放/隔离槽位（此时 worktree 仍完整保留在磁盘！）
                db_finalized_ok = False
                try:
                    self.store.finalize_task_and_slot(
                        task_id=tid,
                        account_alias=acct,
                        conv_id=cid,
                        expected_epoch=epoch,
                        task_updates={
                            "state": final_state,
                            "protocol_delivered": protocol_delivered,
                            "quality_passed": quality_passed,
                            "exit_code": int(final_code),
                            "error": final_error,
                            "finished_at": time.time(),
                            "worktree_preserved": wt_preserved,
                            "result_snapshot_path": snap_res_str,
                            "patch_snapshot_path": snap_patch_str,
                            "metadata": merged_meta,
                        },
                        increment_turns=increment_turns,
                        max_turns=self.config.guardrails.slot_max_turns,
                        reserve_sec=(task.reserve_sec if final_state in {TaskState.COMPLETED, TaskState.PARTIAL} and not quarantine_reason else 0.0),
                        owner_caller_id=task.caller_id,
                        quarantine_reason=quarantine_reason,
                        event_type="task_finalized",
                        event_source="scheduler",
                        event_detail={
                            "state": final_state.value,
                            "exit_code": int(final_code),
                            "quarantine_reason": quarantine_reason,
                            "worktree_preserved": wt_preserved,
                            "snapshot_persisted": snapshot_persisted_ok,
                        },
                    )
                    db_finalized_ok = True
                except Exception as exc:
                    # 极端 DB 失败二次兜底：绝不删除工作树，仅尝试最小化写终态与隔离槽位
                    try:
                        self.store.finalize_task_and_slot(
                            task_id=tid,
                            account_alias=acct,
                            conv_id=cid,
                            expected_epoch=epoch,
                            task_updates={
                                "state": TaskState.FAILED,
                                "exit_code": int(ExitCode.INTERNAL_ERROR),
                                "error": f"收尾落库异常：{exc}",
                                "finished_at": time.time(),
                                "worktree_preserved": wt_preserved,
                            },
                            quarantine_reason=quarantine_reason or "finalize_db_error",
                        )
                    except Exception:
                        pass

                # 第 3 阶段：仅在数据库已成功提交、快照与补丁均回读校验通过之后，才执行可重验的工作树清理，并回写 worktree_preserved=False
                if (
                    db_finalized_ok
                    and wt_sess is not None
                    and wt_export is not None
                    and snapshot_persisted_ok
                    and want_cleanup_wt
                    and wt_export.can_cleanup_after_persist
                ):
                    rm_ok = False
                    rm_err = ""
                    for attempt_rm in range(2):
                        try:
                            rm_ok, rm_err = await self._run_io(
                                cleanup_worktree_verified,
                                wt_sess,
                                expected_snapshot_tree=wt_export.snapshot_tree,
                            )
                        except Exception as exc:
                            rm_ok, rm_err = False, f"cleanup_exception: {exc}"
                        if rm_ok:
                            break
                        if attempt_rm == 0 and "path_unsafe" not in rm_err and "modified" not in rm_err and "registration_unsafe" not in rm_err:
                            await asyncio.sleep(0.1)
                            continue
                        break

                    if rm_ok:
                        wt_preserved = False
                        wt_meta["preserved"] = False
                        wt_meta["preserve_reason"] = ""
                        merged_meta["worktree_export"] = wt_meta
                        for upd_attempt in range(3):
                            try:
                                self.store.update_task(tid, worktree_preserved=False, metadata=merged_meta)
                                self.store.append_event(
                                    tid,
                                    "worktree_cleaned",
                                    "scheduler",
                                    {"worktree_path": wt_sess.worktree_path},
                                )
                                break
                            except Exception:
                                if upd_attempt < 2:
                                    await asyncio.sleep(0.05 * (upd_attempt + 1))
                    else:
                        wt_preserved = True
                        wt_meta["preserved"] = True
                        wt_meta["preserve_reason"] = f"cleanup_blocked_or_failed: {rm_err}"
                        merged_meta["worktree_export"] = wt_meta
                        try:
                            self.store.update_task(tid, worktree_preserved=True, metadata=merged_meta)
                            self.store.append_event(
                                tid,
                                "worktree_cleanup_deferred",
                                "scheduler",
                                {"reason": rm_err},
                            )
                        except Exception:
                            pass
            finally:
                # 最外层无条件释放全部内存句柄，绝不泄漏！
                self._worktrees.pop(tid, None)
                self._bundles.pop(tid, None)
                self._cancel_events.pop(tid, None)
                self._running_coros.pop(tid, None)

    async def _verify_post_delivery_idle(
        self,
        acct: str,
        cid: str,
        tid: str,
        epoch: int,
        *,
        project_dir: str,
        deadline_mono: float,
        cancel_ev: Optional[asyncio.Event] = None,
    ) -> tuple[bool, str]:
        """在 DONE 标记到达后执行权威 AX 空闲核验：
        - 允许在 post_delivery_idle_wait_sec 宽限期内（且不突破任务总超时预算）等待 Gemini.app 自然结束最后一句收尾流式回复；
        - 仅在目标会话存在、账号匹配、已选中、正文 stop_button 明确不存在且徽标属于明确空闲白名单（none/unread）时才允许放行；
        - 任何 unknown / 未选中 / 读失败 / 审批挂起 / 宽限期满仍活跃，一律拒绝释放槽位与删除 worktree！
        """
        cs_params = inspect.signature(self.ax.conv_status).parameters
        supports_verify_idle = "verify_idle" in cs_params or any(
            p.kind == inspect.Parameter.VAR_KEYWORD for p in cs_params.values()
        )
        grace_wait = max(0.0, float(getattr(self.config, "post_delivery_idle_wait_sec", 20.0)))
        grace_deadline = min(time.monotonic() + grace_wait, deadline_mono - 0.35)
        step_sec = min(1.0, max(0.1, float(self.config.poll_interval_sec)))

        async def _sleep_or_cancel(sec: float) -> bool:
            if sec <= 0:
                return bool(cancel_ev and cancel_ev.is_set())
            if cancel_ev is None:
                await asyncio.sleep(sec)
                return False
            if cancel_ev.is_set():
                return True
            try:
                await asyncio.wait_for(cancel_ev.wait(), timeout=sec)
                return True
            except asyncio.TimeoutError:
                return False

        while True:
            if not self.store.verify_lease(acct, cid, tid, epoch):
                return False, "post_delivery_lease_lost"
            rem = max(0.5, min(self.config.helper_timeout_sec, deadline_mono - time.monotonic()))
            cs_kwargs: dict[str, Any] = {
                "policy": RunPolicy.STRICT_BACKGROUND,
                "allowed_tools": [],
                "project_dir": project_dir,
                "expected_dev_ino": "",
                "expected_account": acct,
                "timeout_sec": rem,
            }
            if supports_verify_idle:
                cs_kwargs["verify_idle"] = True
            rc_st, data_st = await self._run_ax(self.ax.conv_status, cid, **cs_kwargs)
            if rc_st != 0 or data_st.get("ok") is not True:
                return False, f"post_delivery_ax_error_code_{rc_st}"
            if data_st.get("conv_found") is not True:
                return False, "post_delivery_conv_missing"
            if data_st.get("account_verified") is not True:
                return False, "post_delivery_account_unverified"
            actual_alias = data_st.get("active_user_alias")
            if actual_alias is not None and str(actual_alias).strip() and str(actual_alias).strip() != acct:
                return False, "post_delivery_account_mismatch"
            if data_st.get("conv_selected") is not True:
                return False, "post_delivery_conv_not_selected"

            raw_badge = data_st.get("badge")
            badge = str(raw_badge) if raw_badge is not None else ""
            if data_st.get("pending_send") or badge == ConversationBadge.PENDING_SEND.value:
                return False, "post_delivery_pending_send"
            if data_st.get("failed_badge") or badge == ConversationBadge.FAILED.value:
                return False, "post_delivery_failed_badge"
            if data_st.get("needs_attention") or badge == ConversationBadge.NEEDS_ATTENTION.value:
                await self._stop_conversation_guarded(acct, cid, tid, epoch)
                return False, "post_delivery_needs_attention"

            stop_state = data_st.get("stop_button_state")
            if stop_state != "absent":
                if stop_state == "present":
                    now_m = time.monotonic()
                    if now_m < grace_deadline and not (cancel_ev and cancel_ev.is_set()):
                        cancelled = await _sleep_or_cancel(min(step_sec, max(0.05, grace_deadline - now_m)))
                        if not cancelled:
                            continue
                    stop_ok = await self._stop_conversation_guarded(acct, cid, tid, epoch)
                    return False, ("post_delivery_stopped_after_stop_btn" if stop_ok else "post_delivery_stop_btn_stop_failed")
                return False, f"post_delivery_stop_button_{stop_state or 'missing'}"
            if data_st.get("has_stop_button") is not False:
                if data_st.get("has_stop_button") is True:
                    now_m = time.monotonic()
                    if now_m < grace_deadline and not (cancel_ev and cancel_ev.is_set()):
                        cancelled = await _sleep_or_cancel(min(step_sec, max(0.05, grace_deadline - now_m)))
                        if not cancelled:
                            continue
                    stop_ok = await self._stop_conversation_guarded(acct, cid, tid, epoch)
                    return False, ("post_delivery_stopped_after_stop_btn" if stop_ok else "post_delivery_stop_btn_stop_failed")
                return False, "post_delivery_has_stop_button_uncertain"

            if data_st.get("in_progress") or badge == ConversationBadge.IN_PROGRESS.value:
                now_m = time.monotonic()
                if now_m < grace_deadline and not (cancel_ev and cancel_ev.is_set()):
                    cancelled = await _sleep_or_cancel(min(step_sec, max(0.05, grace_deadline - now_m)))
                    if not cancelled:
                        continue
                stop_ok = await self._stop_conversation_guarded(acct, cid, tid, epoch)
                return False, ("post_delivery_stopped_after_active" if stop_ok else "post_delivery_active_stop_failed")
            if badge not in (ConversationBadge.NONE.value, ConversationBadge.UNREAD.value):
                return False, f"post_delivery_badge_unverified_{badge or 'missing'}"
            return True, ""

    async def _stop_conversation_guarded(self, acct: str, cid: str, tid: str, epoch: int) -> bool:
        if not self.store.verify_lease(acct, cid, tid, epoch):
            return False
        rc, data = await self._run_ax(
            self.ax.stop,
            cid,
            policy=RunPolicy.STRICT_BACKGROUND,
            expected_account=acct,
            wait_sec=min(15.0, max(2.0, self.config.stop_timeout_sec - 3.0)),
        )
        ok = rc == 0 and bool(data.get("stopped"))
        try:
            self.store.append_event(
                tid,
                "stop_attempt",
                "ax_helper",
                {
                    "rc": rc,
                    "stopped": ok,
                    "message": data.get("message"),
                    "badge": data.get("badge"),
                    "stop_button_state": data.get("stop_button_state"),
                    "has_stop_button": data.get("has_stop_button"),
                    "error": data.get("error"),
                },
            )
        except Exception:
            pass
        return ok

    # ---------- 查询 / 分页 / 取消 / 维护 / 体检 ----------

    async def wait_task(
        self,
        task_id: str,
        *,
        caller_id: str,
        poll_sec: float = 0.2,
        timeout_sec: Optional[float] = None,
        stop_on_waiting_approval: bool = False,
    ) -> Optional[TaskRecord]:
        if caller_id == "*":
            return None
        # 先验证归属权限再等待，避免无权限调用者借 wait_task 探测其他 caller 任务
        initial = self.store.get_task(task_id, caller_id=caller_id)
        if initial is None:
            return None
        if initial.state.is_terminal:
            return initial
        if stop_on_waiting_approval and initial.state == TaskState.WAITING_APPROVAL:
            return initial

        eff_poll = max(0.05, float(poll_sec))
        deadline: Optional[float] = (
            (time.monotonic() + max(0.0, float(timeout_sec))) if timeout_sec is not None else None
        )

        # 未设等待上限且不早退 waiting_approval 时，直接挂接在途协程零轮询开销
        coro = self._running_coros.get(task_id)
        if coro is not None and deadline is None and not stop_on_waiting_approval:
            try:
                await asyncio.shield(coro)
            except Exception:
                pass
            return self.store.get_task(task_id, caller_id=caller_id)

        while True:
            rec = self.store.get_task(task_id, caller_id=caller_id)
            if rec is None or rec.state.is_terminal:
                return rec
            if stop_on_waiting_approval and rec.state == TaskState.WAITING_APPROVAL:
                return rec
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0.0:
                    return rec
                sleep_s = min(eff_poll, remaining)
            else:
                sleep_s = eff_poll
            coro_now = self._running_coros.get(task_id)
            if coro_now is not None and not coro_now.done():
                try:
                    await asyncio.wait_for(asyncio.shield(coro_now), timeout=sleep_s)
                    return self.store.get_task(task_id, caller_id=caller_id)
                except asyncio.TimeoutError:
                    continue
                except Exception:
                    return self.store.get_task(task_id, caller_id=caller_id)
            await asyncio.sleep(sleep_s)

    async def cancel_task(self, task_id: str, *, caller_id: str) -> dict[str, Any]:
        if caller_id == "*":
            return {"ok": False, "code": int(ExitCode.CALLER_FORBIDDEN), "error": "Wildcard caller_id='*' is forbidden."}
        rec = self.store.get_task(task_id, allow_all_callers=True)
        if rec is None:
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": f"Task not found: {task_id}"}
        if rec.caller_id != caller_id:
            return {"ok": False, "code": int(ExitCode.CALLER_FORBIDDEN), "error": "Permission denied: cannot cancel another caller's task."}
        if rec.state.is_terminal:
            return {"ok": True, "code": 0, "task_id": task_id, "state": rec.state.value, "message": "Task already finished."}

        ev = self._cancel_events.get(task_id)
        if ev is not None:
            ev.set()
            coro = self._running_coros.get(task_id)
            if coro is not None:
                try:
                    await asyncio.wait_for(asyncio.shield(coro), timeout=self.config.stop_timeout_sec + 3.0)
                except asyncio.TimeoutError:
                    return {
                        "ok": False,
                        "code": int(ExitCode.TIMEOUT),
                        "task_id": task_id,
                        "state": rec.state.value,
                        "error": "Cancellation requested, but stop confirmation timed out; re-check status shortly.",
                    }
        final_rec = self.store.get_task(task_id, allow_all_callers=True)
        return {
            "ok": True,
            "code": 0,
            "task_id": task_id,
            "state": (final_rec.state.value if final_rec else TaskState.CANCELLED.value),
            "conv_id": (final_rec.conv_id if final_rec else rec.conv_id),
        }

    def _resolve_task_slot_name(self, rec: TaskRecord) -> str:
        if rec.account_alias and rec.conv_id:
            slot = self.store.get_slot(rec.account_alias, rec.conv_id)
            if slot is not None and slot.display_name:
                return slot.display_name
        return str(rec.metadata.get("slot_name") or "")

    def get_task_view(self, task_id: str, *, caller_id: str) -> dict[str, Any]:
        if caller_id == "*":
            return {"ok": False, "code": int(ExitCode.CALLER_FORBIDDEN), "error": "Wildcard caller_id='*' is forbidden."}
        rec = self.store.get_task(task_id, allow_all_callers=True)
        if rec is None:
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": f"Task not found: {task_id}"}
        if rec.caller_id != caller_id:
            return {"ok": False, "code": int(ExitCode.CALLER_FORBIDDEN), "error": "Permission denied: cannot inspect another caller's task."}
        slot_name = self._resolve_task_slot_name(rec)
        task_dict = rec.to_dict()
        task_dict["slot_name"] = slot_name
        out: dict[str, Any] = {
            "ok": True,
            "code": 0,
            "slot_name": slot_name,
            "task": task_dict,
            "events": self.store.list_events(task_id, limit=50),
        }
        if rec.state == TaskState.WAITING_APPROVAL:
            label = f"'{slot_name}' ({rec.conv_id})" if slot_name else rec.conv_id
            tool_hint = rec.waiting_tool_name or "pending tool"
            out["approval_hint"] = f"Open conversation {label} in Gemini.app to approve or reject tool: {tool_hint}"
        return out

    async def get_result_page_async(
        self,
        task_id: str,
        *,
        caller_id: str,
        offset_chars: int = 0,
        max_chars: int = 32768,
        include_patch: bool = False,
        patch_offset_chars: Optional[int] = None,
    ) -> dict[str, Any]:
        """在独立 IO 执行器中完成快照读取、哈希校验与分页，绝不阻塞 Daemon 事件循环。"""
        return await self._run_io(
            self.get_result_page,
            task_id,
            caller_id=caller_id,
            offset_chars=offset_chars,
            max_chars=max_chars,
            include_patch=include_patch,
            patch_offset_chars=patch_offset_chars,
        )

    def get_result_page(
        self,
        task_id: str,
        *,
        caller_id: str,
        offset_chars: int = 0,
        max_chars: int = 32768,
        include_patch: bool = False,
        patch_offset_chars: Optional[int] = None,
    ) -> dict[str, Any]:
        if caller_id == "*":
            return {"ok": False, "code": int(ExitCode.CALLER_FORBIDDEN), "error": "Wildcard caller_id='*' is forbidden."}
        rec = self.store.get_task(task_id, allow_all_callers=True)
        if rec is None:
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": f"Task not found: {task_id}"}
        if rec.caller_id != caller_id:
            return {"ok": False, "code": int(ExitCode.CALLER_FORBIDDEN), "error": "Permission denied: cannot read another caller's task result."}
        if not rec.state.is_terminal:
            return {
                "ok": False,
                "code": int(ExitCode.RATE_LIMITED),
                "state": rec.state.value,
                "error": f"Task result snapshot is not ready yet (current state: {rec.state.value}); wait until terminal state.",
            }
        # 若结果/补丁快照落盘阶段失败（metadata 记录 snapshot_freeze_error 且无快照路径），绝不返回 ok=True！
        if not rec.result_snapshot_path:
            freeze_err = str(rec.metadata.get("snapshot_freeze_error") or rec.error or "结果快照未成功持久化")
            return {
                "ok": False,
                "code": int(ExitCode.INTERNAL_ERROR),
                "task_id": rec.task_id,
                "state": rec.state.value,
                "worktree_path": rec.worktree_path,
                "worktree_preserved": rec.worktree_preserved,
                "error": f"不可变快照不可用：{freeze_err}",
            }
        try:
            if rec.result_snapshot_path:
                page = read_immutable_snapshot_page(
                    Path(rec.result_snapshot_path),
                    offset_chars=offset_chars,
                    max_chars=max_chars,
                    snapshots_root=self.config.snapshots_dir,
                    kind="result",
                    max_bytes=self.config.guardrails.max_result_bytes,
                    require_exists=True,
                )
            else:
                page = {
                    "exists": False,
                    "content": "",
                    "offset_chars": 0,
                    "total_chars": 0,
                    "truncated": False,
                    "next_offset_chars": None,
                }
        except UnsafePathError as exc:
            return {
                "ok": False,
                "code": int(ExitCode.INTERNAL_ERROR),
                "task_id": rec.task_id,
                "error": f"结果快照完整性校验失败：{exc}",
            }

        slot_name = self._resolve_task_slot_name(rec)
        out: dict[str, Any] = {
            "ok": True,
            "code": 0,
            "task_id": rec.task_id,
            "conv_id": rec.conv_id,
            "slot_name": slot_name,
            "state": rec.state.value,
            "protocol_delivered": rec.protocol_delivered,
            "quality_passed": rec.quality_passed,
            "exit_code": rec.exit_code,
            "error": rec.error,
            "worktree_path": rec.worktree_path,
            "worktree_preserved": rec.worktree_preserved,
            "patch_snapshot_path": rec.patch_snapshot_path,
            "result": page,
        }
        if include_patch and rec.patch_snapshot_path:
            p_offset = offset_chars if patch_offset_chars is None else patch_offset_chars
            try:
                out["patch"] = read_immutable_snapshot_page(
                    Path(rec.patch_snapshot_path),
                    offset_chars=p_offset,
                    max_chars=max_chars,
                    snapshots_root=self.config.snapshots_dir,
                    kind="patch",
                    max_bytes=self.config.guardrails.max_patch_bytes,
                    require_exists=True,
                )
            except UnsafePathError as exc:
                return {
                    "ok": False,
                    "code": int(ExitCode.INTERNAL_ERROR),
                    "task_id": rec.task_id,
                    "error": f"补丁快照完整性校验失败：{exc}",
                }
        return out

    async def prepare_pool(self, *, project_dir: str, count: int = 1, name: str = "") -> dict[str, Any]:
        """显式维护操作：为指定项目预建专属槽位并命名（仅在 explicit-setup 下执行）。"""
        cproj = canonical_path(project_dir)
        if not Path(cproj).is_dir():
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": f"项目目录不存在：{cproj}"}
        rc_m, data_m = await self._run_ax(self.ax.resolve_mount, cproj)
        if rc_m != 0 or not data_m.get("ok"):
            return {
                "ok": False,
                "code": int(data_m.get("code") or rc_m or ExitCode.UNMOUNTED_OR_NO_SLOT),
                "error": str(data_m.get("error") or "目录未授权或账号不明"),
            }
        acct = str(data_m.get("active_user_alias") or "")
        cmount = canonical_path(str(data_m.get("mount_dir") or ""))
        created: list[dict[str, Any]] = []
        n = max(1, min(5, int(count)))

        existing_slots = [
            s for s in self.store.list_slots(account_alias=acct, canonical_project=cproj)
            if s.state != SlotState.RETIRED
        ]
        used_names = {s.display_name for s in existing_slots if s.display_name}
        next_seq = len(existing_slots) + 1
        custom_base = sanitize_slot_name(name)

        prep_params = inspect.signature(self.ax.prepare_slot).parameters
        supports_slot_name = "slot_name" in prep_params or any(
            p.kind == inspect.Parameter.VAR_KEYWORD for p in prep_params.values()
        )

        for i in range(n):
            if custom_base:
                target_name = format_default_slot_name(cproj, index=(i + 1 if n > 1 else 1), custom_base=custom_base)
            else:
                target_name = format_default_slot_name(cproj, index=next_seq)
                while target_name in used_names:
                    next_seq += 1
                    target_name = format_default_slot_name(cproj, index=next_seq)
                next_seq += 1
            used_names.add(target_name)

            prep_kwargs: dict[str, Any] = {"mount_dir": cmount, "project_dir": cproj}
            if supports_slot_name:
                prep_kwargs["slot_name"] = target_name
            rc_p, data_p = await self._run_ax(self.ax.prepare_slot, **prep_kwargs)
            cid = str(data_p.get("conv_id") or "")
            raw_cands = data_p.get("candidate_conv_ids")
            cand_ids = [str(x) for x in raw_cands if str(x)] if isinstance(raw_cands, list) else []
            if rc_p != 0 or not data_p.get("ok") or not cid:
                # 将全部可能已创建或有歧义的候选 conv_id 逐一登记为 quarantined，彻底杜绝未隔离孤儿会话！
                to_quarantine = sorted(set(([cid] if cid else []) + cand_ids))
                quarantined_ids: list[str] = []
                for qcid in to_quarantine:
                    try:
                        self.store.register_slot(
                            account_alias=acct,
                            conv_id=qcid,
                            canonical_mount=cmount,
                            canonical_project=cproj,
                            state=SlotState.QUARANTINED,
                        )
                        quarantined_ids.append(qcid)
                    except Exception:
                        pass
                return {
                    "ok": False,
                    "code": int(data_p.get("code") or rc_p or ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED),
                    "error": str(data_p.get("error") or "建槽失败或未获得有效 conv_id"),
                    "conv_id": cid or None,
                    "quarantined_conv_ids": quarantined_ids,
                    "created": created,
                }

            renamed_flag = data_p.get("renamed")
            rename_warning = str(data_p.get("rename_warning") or "")
            raw_display = sanitize_slot_name(str(data_p.get("display_name") or ""))
            if renamed_flag is False:
                # 若原生重命名降级失败，如实记录侧边栏标题（或留空），绝不误报未生效的标题
                effective_name = raw_display
            else:
                effective_name = raw_display or target_name

            slot = self.store.register_slot(
                account_alias=acct,
                conv_id=cid,
                canonical_mount=cmount,
                canonical_project=cproj,
                state=SlotState.AVAILABLE,
                display_name=effective_name,
            )
            entry = slot.to_dict()
            if renamed_flag is not None:
                entry["renamed"] = bool(renamed_flag)
            if rename_warning:
                entry["rename_warning"] = rename_warning
            created.append(entry)
        return {"ok": True, "code": 0, "account_alias": acct, "mount_dir": cmount, "project_dir": cproj, "created": created}

    async def rename_slot(
        self,
        *,
        conv_id: str,
        name: str,
        account_alias: str = "",
    ) -> dict[str, Any]:
        """显式维护操作：重命名槽位池中的指定会话（严格拒绝改名正在执行的在途槽位）。"""
        cid = str(conv_id or "").strip()
        clean_name = sanitize_slot_name(name)
        if not cid:
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": "conv_id must not be empty."}
        if not clean_name:
            return {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": "New slot name is empty after sanitization."}

        loop = asyncio.get_running_loop()
        async with self._get_ax_lock():
            acct = str(account_alias or "").strip()
            if not acct:
                rc_chk, data_chk = await loop.run_in_executor(self._ax_executor, self.ax.check)
                if rc_chk != 0 or not data_chk.get("ok"):
                    return {
                        "ok": False,
                        "code": int(data_chk.get("code") or rc_chk or ExitCode.ACCOUNT_AMBIGUOUS),
                        "error": str(data_chk.get("error") or "Unable to determine active Gemini.app account."),
                    }
                acct = str(data_chk.get("active_user_alias") or "").strip()
                if not acct:
                    return {
                        "ok": False,
                        "code": int(ExitCode.ACCOUNT_AMBIGUOUS),
                        "error": "Unable to uniquely identify active Gemini.app account; specify account_alias explicitly.",
                    }

            slot = self.store.get_slot(acct, cid)
            if slot is None:
                return {
                    "ok": False,
                    "code": int(ExitCode.UNMOUNTED_OR_NO_SLOT),
                    "error": f"Conversation {cid} was not found in slot pool for account {acct}.",
                    "account_alias": acct,
                    "conv_id": cid,
                }
            if slot.state in {SlotState.LEASED, SlotState.INITIALIZING} or slot.active_task_id:
                return {
                    "ok": False,
                    "code": int(ExitCode.RATE_LIMITED),
                    "error": f"Slot {cid} is currently {slot.state.value} (active_task_id={slot.active_task_id or 'none'}); cannot rename an active slot.",
                    "account_alias": acct,
                    "conv_id": cid,
                    "slot_state": slot.state.value,
                }

            rc_r, data_r = await loop.run_in_executor(
                self._ax_executor,
                lambda: self.ax.rename_slot(
                    conv_id=cid,
                    name=clean_name,
                    expected_account=acct,
                ),
            )

        if rc_r != 0 or not data_r.get("ok"):
            return {
                "ok": False,
                "code": int(data_r.get("code") or rc_r or ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED),
                "error": str(data_r.get("error") or data_r.get("rename_warning") or "重命名槽位失败"),
                "account_alias": acct,
                "conv_id": cid,
                "renamed": False,
                "sidebar_desc": data_r.get("sidebar_desc"),
            }

        final_name = sanitize_slot_name(str(data_r.get("display_name") or "")) or clean_name
        updated = self.store.update_slot_display_name(acct, cid, final_name)
        return {
            "ok": True,
            "code": 0,
            "account_alias": acct,
            "conv_id": cid,
            "display_name": final_name,
            "renamed": True,
            "sidebar_desc": data_r.get("sidebar_desc"),
            "slot": (updated.to_dict() if updated else slot.to_dict()),
        }

    async def doctor(self) -> dict[str, Any]:
        """纯只读环境体检（不触碰 Gemini.app UI，不改任何配置，也不干扰运行任务的日志游标）。"""
        sql_ok, sql_ver = check_sqlite_version()
        rc_chk, data_chk = await self._run_ax(self.ax.check)
        acct = str(data_chk.get("active_user_alias") or "")
        chat_meta_probe = (
            await self._run_io(self.chat_meta.probe_store, acct)
            if acct
            else {"status": "unknown", "reason": "no_active_account"}
        )
        log_probe = await self._run_io(DiagnosticLogObserver(self.config.diagnostic_log_dir).prime_to_tail)
        settings_probe = await self._run_io(inspect_app_settings_readonly, self.config.app_settings_store)
        local_mcp_probe = await self._run_io(inspect_local_mcp_servers_readonly, self.config.local_mcp_store)
        raw_slots = self.store.list_slots()
        slots_by_state: dict[str, int] = {}
        slots_summary: list[dict[str, Any]] = []
        for s in raw_slots:
            st_val = s.state.value
            slots_by_state[st_val] = slots_by_state.get(st_val, 0) + 1
            entry: dict[str, Any] = {
                "account_alias": s.account_alias,
                "conv_id": s.conv_id,
                "display_name": s.display_name,
                "canonical_project": s.canonical_project,
                "state": st_val,
                "turns": s.turns,
            }
            if s.quarantine_reason:
                entry["quarantine_reason"] = s.quarantine_reason
            slots_summary.append(entry)
        guardrail_snap = self.store.check_guardrails(self.config.guardrails).snapshot
        swiftc_path = resolve_working_swiftc() or ""
        return {
            "ok": bool(sql_ok and rc_chk == 0 and data_chk.get("ok")),
            "sqlite": {"ok": sql_ok, "version": sql_ver},
            "swiftc": {"ok": bool(swiftc_path), "path": swiftc_path},
            "ax_helper": data_chk,
            "observers": {
                "diagnostic_log": log_probe,
                "chatinfo_meta": chat_meta_probe,
                "app_settings": settings_probe,
                "local_mcp_servers": local_mcp_probe,
            },
            "guardrails": guardrail_snap,
            "slots_count": len(raw_slots),
            "slots_by_state": slots_by_state,
            "slots_summary": slots_summary,
            "state_dir": str(self.config.state_dir),
        }
