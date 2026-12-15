"""SQLite WAL 状态中枢：统一管理会话槽位租约、任务状态、事件审计与反刷量安全护栏。"""
from __future__ import annotations

import json
import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

from gemini_agent.config import GuardrailConfig, canonical_path, ensure_private_dir, format_cli_command
from gemini_agent.models import (
    ExitCode,
    GuardrailDecision,
    IsolationMode,
    SlotRecord,
    SlotState,
    TaskRecord,
    TaskState,
    ToolApprovalMode,
)

MIN_SAFE_SQLITE_VERSION = (3, 37, 0)

SCHEMA_SQL = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS slots (
    account_alias TEXT NOT NULL,
    conv_id TEXT NOT NULL,
    canonical_mount TEXT NOT NULL,
    canonical_project TEXT NOT NULL,
    state TEXT NOT NULL,
    turns INTEGER NOT NULL DEFAULT 0,
    lease_epoch INTEGER NOT NULL DEFAULT 0,
    active_task_id TEXT NOT NULL DEFAULT '',
    owner_caller_id TEXT NOT NULL DEFAULT '',
    reserved_until REAL NOT NULL DEFAULT 0.0,
    quarantine_reason TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (account_alias, conv_id)
);

CREATE INDEX IF NOT EXISTS idx_slots_project_state
    ON slots (account_alias, canonical_project, state);

CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL,
    caller_id TEXT NOT NULL,
    account_alias TEXT NOT NULL,
    canonical_mount TEXT NOT NULL,
    canonical_project TEXT NOT NULL,
    conv_id TEXT NOT NULL DEFAULT '',
    lease_epoch INTEGER NOT NULL DEFAULT 0,
    parent_task_id TEXT NOT NULL DEFAULT '',
    isolation_mode TEXT NOT NULL DEFAULT 'none',
    worktree_path TEXT NOT NULL DEFAULT '',
    base_commit TEXT NOT NULL DEFAULT '',
    worktree_preserved INTEGER NOT NULL DEFAULT 0,
    ipc_dir TEXT NOT NULL DEFAULT '',
    ipc_inside_repo INTEGER NOT NULL DEFAULT 0,
    result_snapshot_path TEXT NOT NULL DEFAULT '',
    patch_snapshot_path TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    protocol_delivered INTEGER NOT NULL DEFAULT 0,
    quality_passed INTEGER,
    exit_code INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    timeout_sec REAL NOT NULL DEFAULT 900.0,
    reserve_sec REAL NOT NULL DEFAULT 0.0,
    tool_approval_mode TEXT NOT NULL DEFAULT 'manual',
    waiting_tool_name TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    started_at REAL NOT NULL DEFAULT 0.0,
    finished_at REAL NOT NULL DEFAULT 0.0,
    deadline_at REAL NOT NULL DEFAULT 0.0,
    metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_tasks_state ON tasks (state);
CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_caller ON tasks (caller_id, created_at DESC);

CREATE TABLE IF NOT EXISTS task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    source TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    ts REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_task ON task_events (task_id, id);

CREATE TABLE IF NOT EXISTS guardrail_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_dispatch_ts REAL NOT NULL DEFAULT 0.0,
    failure_streak INTEGER NOT NULL DEFAULT 0,
    last_failure_kind TEXT NOT NULL DEFAULT '',
    circuit_open INTEGER NOT NULL DEFAULT 0,
    circuit_reason TEXT NOT NULL DEFAULT '',
    circuit_opened_at REAL NOT NULL DEFAULT 0.0
);

INSERT OR IGNORE INTO guardrail_state (id) VALUES (1);
"""


def check_sqlite_version() -> tuple[bool, str]:
    ver = sqlite3.sqlite_version_info
    return ver >= MIN_SAFE_SQLITE_VERSION, sqlite3.sqlite_version


class StateStore:
    """短事务 SQLite WAL 状态中枢。

    设计硬约束：
    1. 每个方法仅持短事务，绝不在 SQLite 事务内调用 Swift AX、子进程或等待网络/文件；
    2. 槽位表主键为 (account_alias, conv_id)，配单调递增 lease_epoch，彻底杜绝一槽多租与幽灵恢复覆盖；
    3. 所有写操作受 BEGIN IMMEDIATE 保护，避免并发写锁升级死锁。
    """

    def __init__(self, db_path: Path):
        self.db_path = db_path
        ensure_private_dir(self.db_path.parent, 0o700)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=5.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _init_db(self) -> None:
        conn = self._connect()
        try:
            conn.executescript(SCHEMA_SQL)
            # 平滑迁移旧版数据库：为 slots 表补齐 display_name 列
            slot_cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(slots)").fetchall()}
            if "display_name" not in slot_cols:
                conn.execute("ALTER TABLE slots ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
        finally:
            conn.close()
        for suffix in ("", "-wal", "-shm"):
            p = Path(str(self.db_path) + suffix)
            if p.exists():
                try:
                    os.chmod(p, 0o600)
                except OSError:
                    pass

    @contextmanager
    def _write_tx(self) -> Iterator[sqlite3.Connection]:
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE;")
            yield conn
            conn.execute("COMMIT;")
        except BaseException:
            try:
                conn.execute("ROLLBACK;")
            except sqlite3.Error:
                pass
            raise
        finally:
            conn.close()

    @contextmanager
    def _read_conn(self) -> Iterator[sqlite3.Connection]:
        conn = self._connect()
        try:
            yield conn
        finally:
            conn.close()

    # ---------- 反刷量护栏 ----------

    @staticmethod
    def _evaluate_guardrails_in_conn(
        conn: sqlite3.Connection,
        guardrails: GuardrailConfig,
        ts: float,
    ) -> GuardrailDecision:
        gs = conn.execute("SELECT * FROM guardrail_state WHERE id = 1").fetchone()
        active_count = conn.execute(
            "SELECT COUNT(*) FROM tasks WHERE state IN (?, ?, ?, ?)",
            (
                TaskState.QUEUED.value,
                TaskState.DISPATCHING.value,
                TaskState.RUNNING.value,
                TaskState.WAITING_APPROVAL.value,
            ),
        ).fetchone()[0]
        hour_count = conn.execute(
            """
            SELECT COUNT(*) FROM tasks
            WHERE (started_at > 0 AND started_at >= ?)
               OR (state IN (?, ?, ?, ?) AND created_at >= ?)
            """,
            (
                ts - 3600.0,
                TaskState.QUEUED.value,
                TaskState.DISPATCHING.value,
                TaskState.RUNNING.value,
                TaskState.WAITING_APPROVAL.value,
                ts - 3600.0,
            ),
        ).fetchone()[0]
        day_count = conn.execute(
            """
            SELECT COUNT(*) FROM tasks
            WHERE (started_at > 0 AND started_at >= ?)
               OR (state IN (?, ?, ?, ?) AND created_at >= ?)
            """,
            (
                ts - 86400.0,
                TaskState.QUEUED.value,
                TaskState.DISPATCHING.value,
                TaskState.RUNNING.value,
                TaskState.WAITING_APPROVAL.value,
                ts - 86400.0,
            ),
        ).fetchone()[0]

        snap = {
            "active_tasks": active_count,
            "max_concurrent_tasks": guardrails.max_concurrent_tasks,
            "hour_count": hour_count,
            "max_tasks_per_hour": guardrails.max_tasks_per_hour,
            "day_count": day_count,
            "max_tasks_per_day": guardrails.max_tasks_per_day,
            "circuit_open": bool(gs["circuit_open"]),
            "failure_streak": int(gs["failure_streak"]),
        }

        if gs["circuit_open"]:
            reset_cmd = format_cli_command("guardrails", "reset", "--json")
            return GuardrailDecision(
                allowed=False,
                reason=(
                    f"Safety circuit breaker is open ({gs['circuit_reason'] or 'consecutive failures'}). "
                    f"Call manage_pool(action='reset_circuit') or run `{reset_cmd}` after investigating."
                ),
                exit_code=ExitCode.CIRCUIT_OPEN,
                snapshot=snap,
            )
        if active_count >= guardrails.max_concurrent_tasks:
            return GuardrailDecision(
                allowed=False,
                reason=f"Global concurrency limit reached ({active_count}/{guardrails.max_concurrent_tasks}).",
                exit_code=ExitCode.RATE_LIMITED,
                retry_after_sec=2.0,
                snapshot=snap,
            )
        if hour_count >= guardrails.max_tasks_per_hour:
            return GuardrailDecision(
                allowed=False,
                reason=(
                    f"Hourly anti-abuse soft limit reached ({hour_count}/{guardrails.max_tasks_per_hour}); "
                    "pausing dispatch to protect your Gemini account."
                ),
                exit_code=ExitCode.RATE_LIMITED,
                retry_after_sec=60.0,
                snapshot=snap,
            )
        if day_count >= guardrails.max_tasks_per_day:
            return GuardrailDecision(
                allowed=False,
                reason=(
                    f"Daily anti-abuse soft limit reached ({day_count}/{guardrails.max_tasks_per_day}); "
                    "pausing dispatch for today to protect your Gemini account."
                ),
                exit_code=ExitCode.RATE_LIMITED,
                retry_after_sec=300.0,
                snapshot=snap,
            )
        last_ts = float(gs["last_dispatch_ts"] or 0.0)
        elapsed = ts - last_ts
        if last_ts > 0 and elapsed < guardrails.min_dispatch_interval_sec:
            wait = round(guardrails.min_dispatch_interval_sec - elapsed, 2)
            return GuardrailDecision(
                allowed=False,
                reason=(
                    f"Dispatch cooldown active; retry in {wait:.1f}s "
                    f"(min interval {guardrails.min_dispatch_interval_sec:.1f}s)."
                ),
                exit_code=ExitCode.RATE_LIMITED,
                retry_after_sec=wait,
                snapshot=snap,
            )
        return GuardrailDecision(allowed=True, snapshot=snap)

    def check_guardrails(
        self,
        guardrails: GuardrailConfig,
        *,
        now: Optional[float] = None,
    ) -> GuardrailDecision:
        ts = time.time() if now is None else now
        with self._read_conn() as conn:
            return self._evaluate_guardrails_in_conn(conn, guardrails, ts)

    def mark_dispatch_started(self, now: Optional[float] = None) -> None:
        ts = time.time() if now is None else now
        with self._write_tx() as conn:
            conn.execute("UPDATE guardrail_state SET last_dispatch_ts = ? WHERE id = 1", (ts,))

    def record_guardrail_outcome(
        self,
        *,
        success: bool,
        failure_kind: str = "",
        streak_limit: int = 3,
        force_open: bool = False,
        now: Optional[float] = None,
    ) -> dict[str, Any]:
        ts = time.time() if now is None else now
        with self._write_tx() as conn:
            gs = conn.execute("SELECT * FROM guardrail_state WHERE id = 1").fetchone()
            if success:
                conn.execute(
                    "UPDATE guardrail_state SET failure_streak = 0, last_failure_kind = '' WHERE id = 1"
                )
                return {"circuit_open": bool(gs["circuit_open"]), "failure_streak": 0}

            prev_kind = str(gs["last_failure_kind"] or "")
            prev_streak = int(gs["failure_streak"] or 0)
            new_streak = (prev_streak + 1) if (failure_kind and failure_kind == prev_kind) else 1
            should_open = force_open or (new_streak >= max(1, streak_limit))
            if should_open:
                reason = (
                    f"触发限流/配额保护 ({failure_kind})"
                    if force_open
                    else f"连续 {new_streak} 次同类失败 ({failure_kind or 'unknown'})"
                )
                conn.execute(
                    """
                    UPDATE guardrail_state
                    SET failure_streak = ?, last_failure_kind = ?,
                        circuit_open = 1, circuit_reason = ?, circuit_opened_at = ?
                    WHERE id = 1
                    """,
                    (new_streak, failure_kind, reason, ts),
                )
                return {"circuit_open": True, "failure_streak": new_streak, "reason": reason}

            conn.execute(
                "UPDATE guardrail_state SET failure_streak = ?, last_failure_kind = ? WHERE id = 1",
                (new_streak, failure_kind),
            )
            return {"circuit_open": bool(gs["circuit_open"]), "failure_streak": new_streak}

    def reset_circuit_breaker(self) -> None:
        with self._write_tx() as conn:
            conn.execute(
                """
                UPDATE guardrail_state
                SET failure_streak = 0, last_failure_kind = '',
                    circuit_open = 0, circuit_reason = '', circuit_opened_at = 0.0
                WHERE id = 1
                """
            )

    def get_guardrail_state(self) -> dict[str, Any]:
        with self._read_conn() as conn:
            row = conn.execute("SELECT * FROM guardrail_state WHERE id = 1").fetchone()
            return dict(row) if row else {}

    # ---------- 槽位与租约（强绑定账号 + 同项目隔离 + 代次防覆盖） ----------

    @staticmethod
    def _row_to_slot(row: sqlite3.Row) -> SlotRecord:
        keys = row.keys()
        return SlotRecord(
            account_alias=row["account_alias"],
            conv_id=row["conv_id"],
            canonical_mount=row["canonical_mount"],
            canonical_project=row["canonical_project"],
            state=SlotState(row["state"]),
            turns=int(row["turns"]),
            lease_epoch=int(row["lease_epoch"]),
            active_task_id=row["active_task_id"],
            owner_caller_id=row["owner_caller_id"],
            reserved_until=float(row["reserved_until"]),
            quarantine_reason=row["quarantine_reason"],
            created_at=float(row["created_at"]),
            updated_at=float(row["updated_at"]),
            display_name=(str(row["display_name"] or "") if "display_name" in keys else ""),
        )

    def register_slot(
        self,
        *,
        account_alias: str,
        conv_id: str,
        canonical_mount: str,
        canonical_project: str,
        state: SlotState = SlotState.AVAILABLE,
        display_name: str = "",
        now: Optional[float] = None,
    ) -> SlotRecord:
        ts = time.time() if now is None else now
        cmount = canonical_path(canonical_mount)
        cproj = canonical_path(canonical_project)
        clean_display = str(display_name or "").strip()
        with self._write_tx() as conn:
            existing = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            if existing is None:
                conn.execute(
                    """
                    INSERT INTO slots (
                        account_alias, conv_id, canonical_mount, canonical_project,
                        state, turns, lease_epoch, active_task_id, owner_caller_id,
                        reserved_until, quarantine_reason, display_name, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, 0, 1, '', '', 0.0, '', ?, ?, ?)
                    """,
                    (account_alias, conv_id, cmount, cproj, state.value, clean_display, ts, ts),
                )
            else:
                cur_state = SlotState(existing["state"])
                cur_active = str(existing["active_task_id"] or "")
                if cur_state in {SlotState.LEASED, SlotState.QUARANTINED, SlotState.INITIALIZING} or cur_active:
                    raise ValueError(
                        f"槽位 {conv_id} 当前处于 {cur_state.value}（active_task_id={cur_active or 'none'}），"
                        f"禁止通过普通注册覆盖状态；如需解除隔离请使用 pool-reset-quarantine"
                    )
                new_epoch = int(existing["lease_epoch"]) + 1
                kept_display = clean_display or str(existing["display_name"] or "")
                conn.execute(
                    """
                    UPDATE slots
                    SET canonical_mount = ?, canonical_project = ?, state = ?,
                        lease_epoch = ?, active_task_id = '', owner_caller_id = '',
                        reserved_until = 0.0, quarantine_reason = '', display_name = ?, updated_at = ?
                    WHERE account_alias = ? AND conv_id = ?
                    """,
                    (cmount, cproj, state.value, new_epoch, kept_display, ts, account_alias, conv_id),
                )
            row = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            return self._row_to_slot(row)

    def update_slot_display_name(
        self,
        account_alias: str,
        conv_id: str,
        display_name: str,
        *,
        now: Optional[float] = None,
    ) -> Optional[SlotRecord]:
        ts = time.time() if now is None else now
        clean_display = str(display_name or "").strip()
        with self._write_tx() as conn:
            cur = conn.execute(
                """
                UPDATE slots
                SET display_name = ?, updated_at = ?
                WHERE account_alias = ? AND conv_id = ?
                """,
                (clean_display, ts, account_alias, conv_id),
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            return self._row_to_slot(row) if row else None

    def count_project_slots(
        self,
        account_alias: str,
        canonical_project: str,
        *,
        include_retired: bool = False,
    ) -> int:
        cproj = canonical_path(canonical_project)
        with self._read_conn() as conn:
            if include_retired:
                row = conn.execute(
                    "SELECT COUNT(*) FROM slots WHERE account_alias = ? AND canonical_project = ?",
                    (account_alias, cproj),
                ).fetchone()
            else:
                row = conn.execute(
                    "SELECT COUNT(*) FROM slots WHERE account_alias = ? AND canonical_project = ? AND state != ?",
                    (account_alias, cproj, SlotState.RETIRED.value),
                ).fetchone()
            return int(row[0]) if row else 0

    def list_slots(
        self,
        *,
        account_alias: Optional[str] = None,
        canonical_project: Optional[str] = None,
    ) -> list[SlotRecord]:
        clauses: list[str] = []
        params: list[Any] = []
        if account_alias:
            clauses.append("account_alias = ?")
            params.append(account_alias)
        if canonical_project:
            clauses.append("canonical_project = ?")
            params.append(canonical_path(canonical_project))
        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        with self._read_conn() as conn:
            rows = conn.execute(
                f"SELECT * FROM slots{where} ORDER BY canonical_project, turns ASC, updated_at ASC",
                params,
            ).fetchall()
            return [self._row_to_slot(r) for r in rows]

    def get_slot(self, account_alias: str, conv_id: str) -> Optional[SlotRecord]:
        with self._read_conn() as conn:
            row = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            return self._row_to_slot(row) if row else None

    def release_expired_reservations(self, now: Optional[float] = None) -> int:
        ts = time.time() if now is None else now
        with self._write_tx() as conn:
            cur = conn.execute(
                """
                UPDATE slots
                SET state = ?, reserved_until = 0.0, owner_caller_id = '', updated_at = ?
                WHERE state = ? AND reserved_until > 0 AND reserved_until <= ?
                """,
                (SlotState.AVAILABLE.value, ts, SlotState.RESERVED.value, ts),
            )
            return cur.rowcount

    def acquire_project_slot(
        self,
        *,
        account_alias: str,
        canonical_project: str,
        task_id: str,
        caller_id: str,
        max_turns: int,
        now: Optional[float] = None,
    ) -> tuple[Optional[SlotRecord], str]:
        """原子租用同账号同项目的空闲槽位。

        返回 (SlotRecord | None, status_code):
        - ("acquired", slot)
        - ("no_slots", None): 该项目从未建槽，需用户显式 prepare-pool
        - ("all_retired_or_quarantined", None): 槽位全部已淘汰或被隔离，需人工清理/补槽
        - ("all_busy", None): 槽位均在 leased / reserved / initializing 中，可排队等待
        """
        ts = time.time() if now is None else now
        cproj = canonical_path(canonical_project)
        with self._write_tx() as conn:
            # 1. 先释放到期保留槽位
            conn.execute(
                """
                UPDATE slots
                SET state = ?, reserved_until = 0.0, owner_caller_id = '', updated_at = ?
                WHERE account_alias = ? AND canonical_project = ?
                  AND state = ? AND reserved_until > 0 AND reserved_until <= ?
                """,
                (SlotState.AVAILABLE.value, ts, account_alias, cproj, SlotState.RESERVED.value, ts),
            )
            # 2. 将超轮数 TTL 的空闲槽位自动标记 retired
            conn.execute(
                """
                UPDATE slots
                SET state = ?, updated_at = ?
                WHERE account_alias = ? AND canonical_project = ?
                  AND state = ? AND turns >= ?
                """,
                (SlotState.RETIRED.value, ts, account_alias, cproj, SlotState.AVAILABLE.value, max_turns),
            )

            all_rows = conn.execute(
                """
                SELECT * FROM slots
                WHERE account_alias = ? AND canonical_project = ?
                ORDER BY turns ASC, updated_at ASC
                """,
                (account_alias, cproj),
            ).fetchall()
            if not all_rows:
                return None, "no_slots"

            picked = None
            has_busy_or_reserved = False
            for r in all_rows:
                st = SlotState(r["state"])
                if st == SlotState.AVAILABLE and int(r["turns"]) < max_turns:
                    picked = r
                    break
                if st in {SlotState.LEASED, SlotState.RESERVED, SlotState.INITIALIZING}:
                    has_busy_or_reserved = True

            if picked is None:
                return None, ("all_busy" if has_busy_or_reserved else "all_retired_or_quarantined")

            new_epoch = int(picked["lease_epoch"]) + 1
            conn.execute(
                """
                UPDATE slots
                SET state = ?, lease_epoch = ?, active_task_id = ?,
                    owner_caller_id = ?, reserved_until = 0.0, updated_at = ?
                WHERE account_alias = ? AND conv_id = ?
                  AND state = ? AND lease_epoch = ?
                """,
                (
                    SlotState.LEASED.value,
                    new_epoch,
                    task_id,
                    caller_id,
                    ts,
                    account_alias,
                    picked["conv_id"],
                    SlotState.AVAILABLE.value,
                    int(picked["lease_epoch"]),
                ),
            )
            row = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, picked["conv_id"]),
            ).fetchone()
            return self._row_to_slot(row), "acquired"

    def acquire_followup_slot(
        self,
        *,
        account_alias: str,
        conv_id: str,
        canonical_project: str,
        task_id: str,
        caller_id: str,
        max_turns: int = 10,
        now: Optional[float] = None,
    ) -> tuple[Optional[SlotRecord], str]:
        """原子租用指定历史会话执行追问：校验账号、项目归属、轮数退休限制、调用者权限与非隔离空闲态。"""
        ts = time.time() if now is None else now
        cproj = canonical_path(canonical_project)
        with self._write_tx() as conn:
            row = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            if row is None:
                return None, "not_found"
            if row["canonical_project"] != cproj:
                return None, "project_mismatch"
            st = SlotState(row["state"])
            if st == SlotState.QUARANTINED:
                return None, "quarantined"
            if st == SlotState.RETIRED or int(row["turns"]) >= max_turns:
                if st != SlotState.RETIRED and st == SlotState.AVAILABLE:
                    conn.execute(
                        "UPDATE slots SET state = ?, updated_at = ? WHERE account_alias = ? AND conv_id = ?",
                        (SlotState.RETIRED.value, ts, account_alias, conv_id),
                    )
                return None, "retired"
            if st in {SlotState.LEASED, SlotState.INITIALIZING, SlotState.UNKNOWN}:
                return None, "busy"
            if st == SlotState.RESERVED:
                owner = str(row["owner_caller_id"] or "")
                res_until = float(row["reserved_until"] or 0.0)
                if owner and owner != caller_id and res_until > ts:
                    return None, "caller_forbidden"
            new_epoch = int(row["lease_epoch"]) + 1
            conn.execute(
                """
                UPDATE slots
                SET state = ?, lease_epoch = ?, active_task_id = ?,
                    owner_caller_id = ?, reserved_until = 0.0, updated_at = ?
                WHERE account_alias = ? AND conv_id = ? AND lease_epoch = ?
                """,
                (
                    SlotState.LEASED.value,
                    new_epoch,
                    task_id,
                    caller_id,
                    ts,
                    account_alias,
                    conv_id,
                    int(row["lease_epoch"]),
                ),
            )
            updated = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            return self._row_to_slot(updated), "acquired"

    def atomic_admit_task(
        self,
        *,
        guardrails: GuardrailConfig,
        account_alias: str,
        canonical_mount: str,
        canonical_project: str,
        task_id: str,
        attempt_id: str,
        caller_id: str,
        timeout_sec: float,
        reserve_sec: float,
        isolation_mode: IsolationMode,
        tool_approval_mode: ToolApprovalMode,
        parent_task_id: str = "",
        followup_conv_id: str = "",
        metadata: Optional[dict[str, Any]] = None,
        now: Optional[float] = None,
    ) -> tuple[Optional[SlotRecord], Optional[TaskRecord], GuardrailDecision, str]:
        """单次 SQLite BEGIN IMMEDIATE 事务原子完成：护栏校验 + 租槽 + 建任务 + 预留冷却时间戳。"""
        ts = time.time() if now is None else now
        cmount = canonical_path(canonical_mount)
        cproj = canonical_path(canonical_project)
        with self._write_tx() as conn:
            gd = self._evaluate_guardrails_in_conn(conn, guardrails, ts)
            if not gd.allowed:
                return None, None, gd, "guardrail_blocked"

            if followup_conv_id:
                row = conn.execute(
                    "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                    (account_alias, followup_conv_id),
                ).fetchone()
                if row is None:
                    return None, None, gd, "not_found"
                if row["canonical_project"] != cproj:
                    return None, None, gd, "project_mismatch"
                st = SlotState(row["state"])
                if st == SlotState.QUARANTINED:
                    return None, None, gd, "quarantined"
                if st == SlotState.RETIRED or int(row["turns"]) >= guardrails.slot_max_turns:
                    if st == SlotState.AVAILABLE:
                        conn.execute(
                            "UPDATE slots SET state = ?, updated_at = ? WHERE account_alias = ? AND conv_id = ?",
                            (SlotState.RETIRED.value, ts, account_alias, followup_conv_id),
                        )
                    return None, None, gd, "retired"
                if st in {SlotState.LEASED, SlotState.INITIALIZING, SlotState.UNKNOWN}:
                    return None, None, gd, "busy"
                if st == SlotState.RESERVED:
                    owner = str(row["owner_caller_id"] or "")
                    res_until = float(row["reserved_until"] or 0.0)
                    if owner and owner != caller_id and res_until > ts:
                        return None, None, gd, "caller_forbidden"
                picked = row
            else:
                conn.execute(
                    """
                    UPDATE slots
                    SET state = ?, reserved_until = 0.0, owner_caller_id = '', updated_at = ?
                    WHERE account_alias = ? AND canonical_project = ?
                      AND state = ? AND reserved_until > 0 AND reserved_until <= ?
                    """,
                    (SlotState.AVAILABLE.value, ts, account_alias, cproj, SlotState.RESERVED.value, ts),
                )
                conn.execute(
                    """
                    UPDATE slots
                    SET state = ?, updated_at = ?
                    WHERE account_alias = ? AND canonical_project = ?
                      AND state = ? AND turns >= ?
                    """,
                    (SlotState.RETIRED.value, ts, account_alias, cproj, SlotState.AVAILABLE.value, guardrails.slot_max_turns),
                )
                all_rows = conn.execute(
                    """
                    SELECT * FROM slots
                    WHERE account_alias = ? AND canonical_project = ?
                    ORDER BY turns ASC, updated_at ASC
                    """,
                    (account_alias, cproj),
                ).fetchall()
                if not all_rows:
                    return None, None, gd, "no_slots"
                picked = None
                has_busy = False
                for r in all_rows:
                    st = SlotState(r["state"])
                    if st == SlotState.AVAILABLE and int(r["turns"]) < guardrails.slot_max_turns:
                        picked = r
                        break
                    if st in {SlotState.LEASED, SlotState.RESERVED, SlotState.INITIALIZING}:
                        has_busy = True
                if picked is None:
                    return None, None, gd, ("all_busy" if has_busy else "all_retired_or_quarantined")

            new_epoch = int(picked["lease_epoch"]) + 1
            cur_slot = conn.execute(
                """
                UPDATE slots
                SET state = ?, lease_epoch = ?, active_task_id = ?,
                    owner_caller_id = ?, reserved_until = 0.0, updated_at = ?
                WHERE account_alias = ? AND conv_id = ? AND lease_epoch = ?
                """,
                (
                    SlotState.LEASED.value,
                    new_epoch,
                    task_id,
                    caller_id,
                    ts,
                    account_alias,
                    picked["conv_id"],
                    int(picked["lease_epoch"]),
                ),
            )
            if cur_slot.rowcount != 1:
                return None, None, gd, "all_busy"

            record = TaskRecord(
                task_id=task_id,
                attempt_id=attempt_id,
                caller_id=caller_id,
                account_alias=account_alias,
                canonical_mount=cmount,
                canonical_project=cproj,
                conv_id=str(picked["conv_id"]),
                lease_epoch=new_epoch,
                parent_task_id=parent_task_id,
                isolation_mode=isolation_mode,
                state=TaskState.QUEUED,
                timeout_sec=timeout_sec,
                reserve_sec=reserve_sec,
                tool_approval_mode=tool_approval_mode,
                created_at=ts,
                metadata=dict(metadata or {}),
            )
            conn.execute(
                """
                INSERT INTO tasks (
                    task_id, attempt_id, caller_id, account_alias, canonical_mount, canonical_project,
                    conv_id, lease_epoch, parent_task_id, isolation_mode, worktree_path, base_commit,
                    worktree_preserved, ipc_dir, ipc_inside_repo, result_snapshot_path, patch_snapshot_path,
                    state, protocol_delivered, quality_passed, exit_code, error, waiting_tool_name,
                    tool_approval_mode, timeout_sec, reserve_sec, created_at, started_at, deadline_at,
                    finished_at, metadata_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record.task_id,
                    record.attempt_id,
                    record.caller_id,
                    record.account_alias,
                    record.canonical_mount,
                    record.canonical_project,
                    record.conv_id,
                    record.lease_epoch,
                    record.parent_task_id,
                    record.isolation_mode.value,
                    record.worktree_path,
                    record.base_commit,
                    0,
                    record.ipc_dir,
                    0,
                    "",
                    "",
                    record.state.value,
                    0,
                    None,
                    0,
                    "",
                    "",
                    record.tool_approval_mode.value,
                    record.timeout_sec,
                    record.reserve_sec,
                    record.created_at,
                    0.0,
                    0.0,
                    0.0,
                    json.dumps(record.metadata, ensure_ascii=False, allow_nan=False),
                ),
            )
            # 原子预留冷却时间戳，防止双并发穿透 min_dispatch_interval_sec
            conn.execute("UPDATE guardrail_state SET last_dispatch_ts = ? WHERE id = 1", (ts,))
            updated_slot = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, picked["conv_id"]),
            ).fetchone()
            return self._row_to_slot(updated_slot), record, gd, "acquired"

    def finalize_task_and_slot(
        self,
        *,
        task_id: str,
        account_alias: str,
        conv_id: str,
        expected_epoch: int,
        task_updates: dict[str, Any],
        increment_turns: bool = False,
        max_turns: int = 10,
        reserve_sec: float = 0.0,
        owner_caller_id: str = "",
        quarantine_reason: str = "",
        event_type: str = "",
        event_source: str = "scheduler",
        event_detail: Optional[dict[str, Any]] = None,
        now: Optional[float] = None,
    ) -> bool:
        """在单次 SQLite 事务中原子写入任务终态与槽位释放/保留/隔离，杜绝状态撕裂。"""
        ts = time.time() if now is None else now
        allowed_cols = {
            "state",
            "protocol_delivered",
            "quality_passed",
            "exit_code",
            "error",
            "waiting_tool_name",
            "started_at",
            "deadline_at",
            "finished_at",
            "worktree_path",
            "base_commit",
            "worktree_preserved",
            "result_snapshot_path",
            "patch_snapshot_path",
            "metadata",
        }
        cols: list[str] = []
        vals: list[Any] = []
        for k, v in task_updates.items():
            if k not in allowed_cols:
                continue
            if k == "state" and isinstance(v, TaskState):
                cols.append("state = ?")
                vals.append(v.value)
            elif k == "metadata":
                cols.append("metadata_json = ?")
                vals.append(json.dumps(v or {}, ensure_ascii=False, allow_nan=False))
            elif k in ("protocol_delivered", "worktree_preserved"):
                cols.append(f"{k} = ?")
                vals.append(1 if v else 0)
            elif k == "quality_passed":
                cols.append("quality_passed = ?")
                vals.append(None if v is None else (1 if v else 0))
            else:
                cols.append(f"{k} = ?")
                vals.append(v)

        with self._write_tx() as conn:
            if cols:
                conn.execute(f"UPDATE tasks SET {', '.join(cols)} WHERE task_id = ?", vals + [task_id])

            slot_released = False
            row = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            if row is not None and row["active_task_id"] == task_id and int(row["lease_epoch"]) == expected_epoch:
                turns = int(row["turns"]) + (1 if increment_turns else 0)
                if quarantine_reason:
                    next_state = SlotState.QUARANTINED
                    res_until = 0.0
                    owner = ""
                elif reserve_sec > 0.0 and turns < max_turns:
                    next_state = SlotState.RESERVED
                    res_until = ts + reserve_sec
                    owner = owner_caller_id
                elif turns >= max_turns:
                    next_state = SlotState.RETIRED
                    res_until = 0.0
                    owner = ""
                else:
                    next_state = SlotState.AVAILABLE
                    res_until = 0.0
                    owner = ""

                conn.execute(
                    """
                    UPDATE slots
                    SET state = ?, turns = ?, lease_epoch = ?, active_task_id = '',
                        owner_caller_id = ?, reserved_until = ?,
                        quarantine_reason = ?, updated_at = ?
                    WHERE account_alias = ? AND conv_id = ? AND lease_epoch = ?
                    """,
                    (
                        next_state.value,
                        turns,
                        expected_epoch + 1,
                        owner,
                        res_until,
                        quarantine_reason,
                        ts,
                        account_alias,
                        conv_id,
                        expected_epoch,
                    ),
                )
                slot_released = True

            if event_type:
                conn.execute(
                    "INSERT INTO task_events (task_id, event_type, source, detail_json, ts) VALUES (?, ?, ?, ?, ?)",
                    (
                        task_id,
                        event_type,
                        event_source,
                        json.dumps(event_detail or {}, ensure_ascii=False, allow_nan=False),
                        ts,
                    ),
                )
            return slot_released

    def verify_lease(self, account_alias: str, conv_id: str, task_id: str, expected_epoch: int) -> bool:
        """副作用前强校验租约代次，防止超时/恢复幽灵覆盖。"""
        with self._read_conn() as conn:
            row = conn.execute(
                "SELECT state, active_task_id, lease_epoch FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            if row is None:
                return False
            return (
                row["state"] == SlotState.LEASED.value
                and row["active_task_id"] == task_id
                and int(row["lease_epoch"]) == expected_epoch
            )

    def release_slot(
        self,
        *,
        account_alias: str,
        conv_id: str,
        task_id: str,
        expected_epoch: int,
        increment_turns: bool = False,
        max_turns: int = 10,
        reserve_sec: float = 0.0,
        owner_caller_id: str = "",
        quarantine_reason: str = "",
        now: Optional[float] = None,
    ) -> bool:
        ts = time.time() if now is None else now
        with self._write_tx() as conn:
            row = conn.execute(
                "SELECT * FROM slots WHERE account_alias = ? AND conv_id = ?",
                (account_alias, conv_id),
            ).fetchone()
            if row is None:
                return False
            if row["active_task_id"] != task_id or int(row["lease_epoch"]) != expected_epoch:
                return False

            turns = int(row["turns"]) + (1 if increment_turns else 0)
            if quarantine_reason:
                next_state = SlotState.QUARANTINED
                res_until = 0.0
                owner = ""
            elif reserve_sec > 0.0:
                next_state = SlotState.RESERVED
                res_until = ts + reserve_sec
                owner = owner_caller_id
            elif turns >= max_turns:
                next_state = SlotState.RETIRED
                res_until = 0.0
                owner = ""
            else:
                next_state = SlotState.AVAILABLE
                res_until = 0.0
                owner = ""

            conn.execute(
                """
                UPDATE slots
                SET state = ?, turns = ?, lease_epoch = ?, active_task_id = '',
                    owner_caller_id = ?, reserved_until = ?,
                    quarantine_reason = ?, updated_at = ?
                WHERE account_alias = ? AND conv_id = ? AND lease_epoch = ?
                """,
                (
                    next_state.value,
                    turns,
                    expected_epoch + 1,
                    owner,
                    res_until,
                    quarantine_reason,
                    ts,
                    account_alias,
                    conv_id,
                    expected_epoch,
                ),
            )
            return True

    def reset_quarantined_slot(self, account_alias: str, conv_id: str, now: Optional[float] = None) -> bool:
        """人工排查确认安全后显式解除槽位隔离（同步递增 lease_epoch 杜绝旧代次幽灵操作）。"""
        ts = time.time() if now is None else now
        with self._write_tx() as conn:
            cur = conn.execute(
                """
                UPDATE slots
                SET state = ?, lease_epoch = lease_epoch + 1,
                    quarantine_reason = '', active_task_id = '', owner_caller_id = '',
                    reserved_until = 0.0, updated_at = ?
                WHERE account_alias = ? AND conv_id = ? AND state IN (?, ?)
                """,
                (
                    SlotState.AVAILABLE.value,
                    ts,
                    account_alias,
                    conv_id,
                    SlotState.QUARANTINED.value,
                    SlotState.UNKNOWN.value,
                ),
            )
            return cur.rowcount > 0

    # ---------- 任务表与事件审计 ----------

    @staticmethod
    def _row_to_task(row: sqlite3.Row) -> TaskRecord:
        try:
            meta = json.loads(row["metadata_json"] or "{}")
            if not isinstance(meta, dict):
                meta = {}
        except ValueError:
            meta = {}
        qp = row["quality_passed"]
        return TaskRecord(
            task_id=row["task_id"],
            attempt_id=row["attempt_id"],
            caller_id=row["caller_id"],
            account_alias=row["account_alias"],
            canonical_mount=row["canonical_mount"],
            canonical_project=row["canonical_project"],
            conv_id=row["conv_id"],
            lease_epoch=int(row["lease_epoch"]),
            parent_task_id=row["parent_task_id"],
            isolation_mode=IsolationMode(row["isolation_mode"]),
            worktree_path=row["worktree_path"],
            base_commit=row["base_commit"],
            worktree_preserved=bool(row["worktree_preserved"]),
            ipc_dir=row["ipc_dir"],
            ipc_inside_repo=bool(row["ipc_inside_repo"]),
            result_snapshot_path=row["result_snapshot_path"],
            patch_snapshot_path=row["patch_snapshot_path"],
            state=TaskState(row["state"]),
            protocol_delivered=bool(row["protocol_delivered"]),
            quality_passed=(None if qp is None else bool(qp)),
            exit_code=int(row["exit_code"]),
            error=row["error"],
            timeout_sec=float(row["timeout_sec"]),
            reserve_sec=float(row["reserve_sec"]),
            tool_approval_mode=ToolApprovalMode(row["tool_approval_mode"]),
            waiting_tool_name=row["waiting_tool_name"],
            created_at=float(row["created_at"]),
            started_at=float(row["started_at"]),
            finished_at=float(row["finished_at"]),
            deadline_at=float(row["deadline_at"]),
            metadata=meta,
        )

    def create_task(self, task: TaskRecord) -> TaskRecord:
        with self._write_tx() as conn:
            conn.execute(
                """
                INSERT INTO tasks (
                    task_id, attempt_id, caller_id, account_alias, canonical_mount,
                    canonical_project, conv_id, lease_epoch, parent_task_id,
                    isolation_mode, worktree_path, base_commit, worktree_preserved,
                    ipc_dir, ipc_inside_repo, result_snapshot_path, patch_snapshot_path,
                    state, protocol_delivered, quality_passed, exit_code, error,
                    timeout_sec, reserve_sec, tool_approval_mode, waiting_tool_name,
                    created_at, started_at, finished_at, deadline_at, metadata_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    task.task_id,
                    task.attempt_id,
                    task.caller_id,
                    task.account_alias,
                    task.canonical_mount,
                    task.canonical_project,
                    task.conv_id,
                    task.lease_epoch,
                    task.parent_task_id,
                    task.isolation_mode.value,
                    task.worktree_path,
                    task.base_commit,
                    int(task.worktree_preserved),
                    task.ipc_dir,
                    int(task.ipc_inside_repo),
                    task.result_snapshot_path,
                    task.patch_snapshot_path,
                    task.state.value,
                    int(task.protocol_delivered),
                    (None if task.quality_passed is None else int(task.quality_passed)),
                    task.exit_code,
                    task.error,
                    task.timeout_sec,
                    task.reserve_sec,
                    task.tool_approval_mode.value,
                    task.waiting_tool_name,
                    task.created_at,
                    task.started_at,
                    task.finished_at,
                    task.deadline_at,
                    json.dumps(task.metadata, ensure_ascii=False),
                ),
            )
        return task

    def update_task(self, task_id: str, **fields: Any) -> Optional[TaskRecord]:
        if not fields:
            return self.get_task(task_id)
        allowed = {
            "conv_id",
            "lease_epoch",
            "worktree_path",
            "base_commit",
            "worktree_preserved",
            "ipc_dir",
            "ipc_inside_repo",
            "result_snapshot_path",
            "patch_snapshot_path",
            "state",
            "protocol_delivered",
            "quality_passed",
            "exit_code",
            "error",
            "started_at",
            "finished_at",
            "deadline_at",
            "waiting_tool_name",
            "metadata",
        }
        cols: list[str] = []
        vals: list[Any] = []
        for k, v in fields.items():
            if k not in allowed:
                raise ValueError(f"Unsupported task field: {k}")
            if k == "metadata":
                cols.append("metadata_json = ?")
                vals.append(json.dumps(v or {}, ensure_ascii=False))
            elif k == "state":
                cols.append("state = ?")
                vals.append(v.value if isinstance(v, TaskState) else str(v))
            elif k in {"worktree_preserved", "ipc_inside_repo", "protocol_delivered"}:
                cols.append(f"{k} = ?")
                vals.append(int(bool(v)))
            elif k == "quality_passed":
                cols.append("quality_passed = ?")
                vals.append(None if v is None else int(bool(v)))
            else:
                cols.append(f"{k} = ?")
                vals.append(v)
        vals.append(task_id)
        with self._write_tx() as conn:
            conn.execute(f"UPDATE tasks SET {', '.join(cols)} WHERE task_id = ?", vals)
            row = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
            return self._row_to_task(row) if row else None

    def get_task(
        self,
        task_id: str,
        *,
        caller_id: Optional[str] = None,
        allow_all_callers: bool = False,
    ) -> Optional[TaskRecord]:
        with self._read_conn() as conn:
            row = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
            if row is None:
                return None
            task = self._row_to_task(row)
            if caller_id is not None and not allow_all_callers and task.caller_id != caller_id:
                return None
            return task

    def list_tasks(
        self,
        *,
        caller_id: Optional[str] = None,
        allow_all_callers: bool = False,
        include_terminal: bool = False,
        limit: int = 50,
    ) -> list[TaskRecord]:
        clauses: list[str] = []
        params: list[Any] = []
        if caller_id is not None and not allow_all_callers:
            clauses.append("caller_id = ?")
            params.append(caller_id)
        if not include_terminal:
            clauses.append("state IN (?, ?, ?, ?)")
            params.extend(
                [
                    TaskState.QUEUED.value,
                    TaskState.DISPATCHING.value,
                    TaskState.RUNNING.value,
                    TaskState.WAITING_APPROVAL.value,
                ]
            )
        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        params.append(max(1, int(limit)))
        with self._read_conn() as conn:
            rows = conn.execute(
                f"SELECT * FROM tasks{where} ORDER BY created_at DESC LIMIT ?",
                params,
            ).fetchall()
            return [self._row_to_task(r) for r in rows]

    def list_terminal_preserved_worktree_tasks(
        self,
        *,
        after_created_at: Optional[float] = None,
        after_task_id: str = "",
        limit: int = 200,
    ) -> list[TaskRecord]:
        """按 (created_at, task_id) 游标分页查询全部处于终态且仍标 worktree_preserved=1 的任务（含已冻结快照，或初始化取消/失败回滚路径的空快照记录）。"""
        term_states = (
            TaskState.COMPLETED.value,
            TaskState.PARTIAL.value,
            TaskState.FAILED.value,
            TaskState.SUBMISSION_UNKNOWN.value,
            TaskState.CANCELLED.value,
            TaskState.TIMED_OUT.value,
        )
        clauses = [
            "state IN (?, ?, ?, ?, ?, ?)",
            "worktree_preserved = 1",
            "worktree_path != ''",
            "(result_snapshot_path != '' OR state IN (?, ?))",
        ]
        params: list[Any] = list(term_states) + [TaskState.CANCELLED.value, TaskState.FAILED.value]
        if after_created_at is not None:
            clauses.append("(created_at > ? OR (created_at = ? AND task_id > ?))")
            params.extend([after_created_at, after_created_at, after_task_id])
        params.append(max(1, int(limit)))
        where = " WHERE " + " AND ".join(clauses)
        with self._read_conn() as conn:
            rows = conn.execute(
                f"SELECT * FROM tasks{where} ORDER BY created_at ASC, task_id ASC LIMIT ?",
                params,
            ).fetchall()
            return [self._row_to_task(r) for r in rows]

    def append_event(
        self,
        task_id: str,
        event_type: str,
        source: str,
        detail: Optional[dict[str, Any]] = None,
        now: Optional[float] = None,
    ) -> None:
        ts = time.time() if now is None else now
        with self._write_tx() as conn:
            conn.execute(
                "INSERT INTO task_events (task_id, event_type, source, detail_json, ts) VALUES (?, ?, ?, ?, ?)",
                (task_id, event_type, source, json.dumps(detail or {}, ensure_ascii=False, allow_nan=False), ts),
            )

    def list_events(self, task_id: str, limit: int = 100) -> list[dict[str, Any]]:
        with self._read_conn() as conn:
            rows = conn.execute(
                "SELECT id, task_id, event_type, source, detail_json, ts FROM task_events WHERE task_id = ? ORDER BY id ASC LIMIT ?",
                (task_id, max(1, int(limit))),
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                try:
                    detail = json.loads(r["detail_json"] or "{}")
                except ValueError:
                    detail = {}
                out.append(
                    {
                        "id": r["id"],
                        "task_id": r["task_id"],
                        "event_type": r["event_type"],
                        "source": r["source"],
                        "detail": detail,
                        "ts": r["ts"],
                    }
                )
            return out

    def recover_orphaned_tasks_on_startup(self, now: Optional[float] = None) -> list[str]:
        """托管守护进程重启时完整对账：
        1. QUEUED 未发出任务 -> failed + 释放槽位回 available（递增 lease_epoch）；
        2. DISPATCHING / RUNNING / WAITING_APPROVAL -> failed + 强制隔离槽位为 quarantined（递增 lease_epoch）；
        3. 若带 worktree_path，先标记 worktree_preserved=1（由调度器启动钩子补做补丁导出与快照冻结）；
        4. 扫描所有无对应活跃任务的 ghost lease 槽位 -> 强制 quarantined（递增 lease_epoch）。
        """
        ts = time.time() if now is None else now
        recovered: list[str] = []
        with self._write_tx() as conn:
            rows = conn.execute(
                "SELECT * FROM tasks WHERE state IN (?, ?, ?, ?)",
                (
                    TaskState.QUEUED.value,
                    TaskState.DISPATCHING.value,
                    TaskState.RUNNING.value,
                    TaskState.WAITING_APPROVAL.value,
                ),
            ).fetchall()
            for r in rows:
                tid = r["task_id"]
                st = TaskState(r["state"])
                cid = r["conv_id"]
                acct = r["account_alias"]
                wt_path = str(r["worktree_path"] or "")
                if cid and acct:
                    if st == TaskState.QUEUED:
                        # 尚未发送过 AX，可安全释放槽位回 available
                        conn.execute(
                            """
                            UPDATE slots
                            SET state = ?, lease_epoch = lease_epoch + 1,
                                active_task_id = '', owner_caller_id = '',
                                reserved_until = 0.0, updated_at = ?
                            WHERE account_alias = ? AND conv_id = ? AND active_task_id = ?
                            """,
                            (SlotState.AVAILABLE.value, ts, acct, cid, tid),
                        )
                    else:
                        # 已发出或不确定态：强制隔离槽位防迟到串话，绝不自动重派
                        conn.execute(
                            """
                            UPDATE slots
                            SET state = ?, lease_epoch = lease_epoch + 1,
                                quarantine_reason = ?, active_task_id = '',
                                owner_caller_id = '', reserved_until = 0.0, updated_at = ?
                            WHERE account_alias = ? AND conv_id = ? AND active_task_id = ?
                            """,
                            (
                                SlotState.QUARANTINED.value,
                                f"daemon_restarted_while_{st.value}",
                                ts,
                                acct,
                                cid,
                                tid,
                            ),
                        )
                err_msg = (
                    "本地托管进程在任务排队期间重启，已中止并释放槽位"
                    if st == TaskState.QUEUED
                    else f"本地托管进程在任务处于 {st.value} 时重启，为防重复执行已中止并隔离槽位"
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET state = ?, exit_code = ?, error = ?, finished_at = ?,
                        worktree_preserved = CASE WHEN worktree_path != '' THEN 1 ELSE worktree_preserved END
                    WHERE task_id = ?
                    """,
                    (
                        TaskState.FAILED.value,
                        int(ExitCode.SLOT_UNHEALTHY_OR_QUARANTINED),
                        err_msg,
                        ts,
                        tid,
                    ),
                )
                conn.execute(
                    "INSERT INTO task_events (task_id, event_type, source, detail_json, ts) VALUES (?, ?, ?, ?, ?)",
                    (
                        tid,
                        "orphan_recovered_released" if st == TaskState.QUEUED else "orphan_recovered_quarantined",
                        "daemon",
                        json.dumps({"previous_state": st.value, "conv_id": cid, "worktree_preserved": bool(wt_path)}, ensure_ascii=False),
                        ts,
                    ),
                )
                recovered.append(tid)

            # 回收所有 ghost lease（slots.state='leased' 但没有匹配的非终态任务行）
            leased_slots = conn.execute(
                "SELECT account_alias, conv_id, active_task_id FROM slots WHERE state IN (?, ?)",
                (SlotState.LEASED.value, SlotState.INITIALIZING.value),
            ).fetchall()
            for sl in leased_slots:
                atid = str(sl["active_task_id"] or "")
                is_live = False
                if atid:
                    trow = conn.execute(
                        "SELECT state FROM tasks WHERE task_id = ?",
                        (atid,),
                    ).fetchone()
                    if trow is not None and trow["state"] in (
                        TaskState.QUEUED.value,
                        TaskState.DISPATCHING.value,
                        TaskState.RUNNING.value,
                        TaskState.WAITING_APPROVAL.value,
                    ):
                        is_live = True
                if not is_live:
                    conn.execute(
                        """
                        UPDATE slots
                        SET state = ?, lease_epoch = lease_epoch + 1,
                            quarantine_reason = ?, active_task_id = '',
                            owner_caller_id = '', reserved_until = 0.0, updated_at = ?
                        WHERE account_alias = ? AND conv_id = ?
                        """,
                        (
                            SlotState.QUARANTINED.value,
                            f"ghost_lease_recovered:{atid or 'none'}",
                            ts,
                            sl["account_alias"],
                            sl["conv_id"],
                        ),
                    )
        return recovered
