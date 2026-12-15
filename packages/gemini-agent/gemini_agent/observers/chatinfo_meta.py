"""只读、零侵入的 ChatInfo2.store 明文元数据观察器与 app-settings.store 体检器。

安全与正确性硬约束：
1. 绝不直接对 Gemini.app 活跃私有目录发起 SQLite 连接（避免写入/修改 -shm），始终先将主库及 -wal/-shm
   只读拷贝到权限 0700 的临时目录后再打开，用完立刻删除；
2. 绝不查询或解码任何加密列（如 ZENCRYPTEDPROTOBYTES / ZENCRYPTEDOWNERGAIAID）；
3. 使用 ZMESSAGEUUID 集合差（而非有重复/非单调现象的 MAX(ZMESSAGEINDEX)）检测消息变化，
   且将 Apple CoreData 时间戳（2001-01-01 纪元）统一转换为 Unix 纪元秒；
4. 仅作辅助诊断证据，不单独证明提交归属或触发终态。
"""
from __future__ import annotations

import shutil
import sqlite3
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

# Apple CoreData / NSDate 纪元（2001-01-01T00:00:00Z）相对 Unix 纪元（1970-01-01）的秒数偏移
COREDATA_EPOCH_OFFSET_SEC = 978307200.0


def coredata_ts_to_unix(ts: Optional[float]) -> Optional[float]:
    if ts is None:
        return None
    val = float(ts)
    # 兼容：CoreData 2001 纪元时间约在 7e8~9e8，Unix 纪元在 1.7e9 以上
    if 0 < val < 1_200_000_000.0:
        return round(val + COREDATA_EPOCH_OFFSET_SEC, 3)
    return round(val, 3)


@contextmanager
def _open_snapshot_readonly(store_path: Path) -> Iterator[sqlite3.Connection]:
    """将 store + -wal + -shm 复制到独立私有临时目录后只读打开，绝不触碰原目录。"""
    tmp_dir = Path(tempfile.mkdtemp(prefix="gemini-ro-snap-"))
    try:
        for suffix in ("", "-wal", "-shm"):
            src = Path(str(store_path) + suffix)
            if src.is_file():
                shutil.copy2(src, tmp_dir / src.name)
        snap = tmp_dir / store_path.name
        conn = sqlite3.connect(f"file:{snap}?mode=ro", uri=True, timeout=3.0)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def normalize_conv_id_suffix(conv_id: str) -> str:
    """提取 sidebar.conversation.<suffix> 的后缀用于候选只读匹配（不强假定对应某一列）。"""
    prefix = "sidebar.conversation."
    if conv_id.startswith(prefix):
        return conv_id[len(prefix):]
    return conv_id


class ChatInfoMetaObserver:
    """只读读取 ChatInfo2.store 明文索引列，产出辅助证据。"""

    def __init__(self, cache_root: Path):
        self.cache_root = cache_root

    def store_path_for_account(self, account_alias: str) -> Path:
        return self.cache_root / account_alias / "ChatInfo2.store"

    def probe_store(self, account_alias: str) -> dict[str, Any]:
        """纯结构体检：确认目标账号的 ChatInfo2.store 是否可读且含预期明文索引列。"""
        if not account_alias:
            return {"status": "unknown", "reason": "missing_account_alias"}
        store = self.store_path_for_account(account_alias)
        try:
            if not store.is_file():
                return {"status": "unavailable", "reason": "store_not_found", "path": str(store)}
            with _open_snapshot_readonly(store) as conn:
                tables = {
                    r[0]
                    for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                }
                needed = {"ZCHATINFOSTOREDMODEL", "ZCHATMESSAGESTOREDMODEL"}
                if not needed.issubset(tables):
                    return {"status": "degraded", "reason": "schema_changed", "tables": sorted(tables)}
                chat_count = conn.execute("SELECT COUNT(*) FROM ZCHATINFOSTOREDMODEL").fetchone()[0]
                msg_count = conn.execute("SELECT COUNT(*) FROM ZCHATMESSAGESTOREDMODEL").fetchone()[0]
                return {
                    "status": "available",
                    "path": str(store),
                    "chat_rows": int(chat_count),
                    "message_rows": int(msg_count),
                }
        except Exception as exc:
            return {"status": "degraded", "reason": str(exc), "path": str(store)}

    def capture_message_uuids(self, account_alias: str, conv_id: str) -> dict[str, Any]:
        """捕获指定候选会话的明文 ZMESSAGEUUID 集合（用于发送前后集合差辅助核验）。"""
        if not account_alias:
            return {"ok": False, "degraded": True, "reason": "store_unavailable"}
        store = self.store_path_for_account(account_alias)
        suffix = normalize_conv_id_suffix(conv_id)
        try:
            if not store.is_file():
                return {"ok": False, "degraded": True, "reason": "store_unavailable"}
            with _open_snapshot_readonly(store) as conn:
                # 同时按 ZCHATUUID 与 ZROBINCONVERSATIONID 查找候选（因两者可能不同且 Robin ID 可能为空）
                rows = conn.execute(
                    """
                    SELECT ZCHATUUID, ZROBINCONVERSATIONID, ZLASTUPDATEDTIME
                    FROM ZCHATINFOSTOREDMODEL
                    WHERE ZCHATUUID = ? OR ZROBINCONVERSATIONID = ?
                    """,
                    (suffix, suffix),
                ).fetchall()
                if not rows:
                    return {"ok": True, "matched": False, "user_uuids": [], "assistant_uuids": []}
                if len(rows) > 1:
                    return {"ok": True, "matched": False, "ambiguous": True, "match_count": len(rows)}

                chat_uuid = str(rows[0]["ZCHATUUID"])
                msg_rows = conn.execute(
                    """
                    SELECT ZMESSAGEUUID, ZISUSERTURN, ZCREATEDTIME, ZBYTESIZE, ZHASTASKARTIFACTS
                    FROM ZCHATMESSAGESTOREDMODEL
                    WHERE ZCHATUUID = ?
                    """,
                    (chat_uuid,),
                ).fetchall()
                user_uuids: list[str] = []
                assistant_uuids: list[str] = []
                latest_unix: Optional[float] = None
                for mr in msg_rows:
                    mu = str(mr["ZMESSAGEUUID"] or "")
                    if not mu:
                        continue
                    if int(mr["ZISUSERTURN"] or 0) == 1:
                        user_uuids.append(mu)
                    else:
                        assistant_uuids.append(mu)
                    u = coredata_ts_to_unix(mr["ZCREATEDTIME"])
                    if u is not None and (latest_unix is None or u > latest_unix):
                        latest_unix = u
                return {
                    "ok": True,
                    "matched": True,
                    "chat_uuid": chat_uuid,
                    "robin_id_present": bool(rows[0]["ZROBINCONVERSATIONID"]),
                    "last_updated_unix": coredata_ts_to_unix(rows[0]["ZLASTUPDATEDTIME"]),
                    "latest_msg_unix": latest_unix,
                    "user_uuids": sorted(set(user_uuids)),
                    "assistant_uuids": sorted(set(assistant_uuids)),
                }
        except Exception as exc:
            return {"ok": False, "degraded": True, "reason": str(exc)}


def inspect_app_settings_readonly(settings_store: Path) -> dict[str, Any]:
    """只读体检 Gemini.app 的 app-settings.store；多行/未知/不可读严格返回 unknown 绝不猜测。"""
    try:
        if not settings_store.is_file():
            return {"status": "unknown", "reason": "settings_store_not_found"}
        with _open_snapshot_readonly(settings_store) as conn:
            tbl = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='ZPERSISTENTSETTINGS'"
            ).fetchone()
            if tbl is None:
                return {"status": "unknown", "reason": "table_missing"}
            rows = conn.execute(
                """
                SELECT Z_PK, ZENABLEADVANCEDBACKUPS, ZPREVENTSLEEPDURINGTASKS
                FROM ZPERSISTENTSETTINGS
                ORDER BY Z_PK ASC
                """
            ).fetchall()
            if not rows:
                return {"status": "unknown", "reason": "no_settings_rows"}

            def _resolve_bool_col(col_name: str) -> Any:
                raw_vals = [r[col_name] for r in rows]
                if any(v is None for v in raw_vals):
                    return "unknown_multi_row" if len(rows) > 1 else "unknown"
                uniq = sorted({int(v) for v in raw_vals})
                if len(uniq) == 1:
                    return bool(uniq[0])
                return "unknown_multi_row"

            return {
                "status": "observed",
                "row_count": len(rows),
                # 仅当所有行均非 NULL 且值完全一致时返回布尔值，否则诚实返回 unknown
                "prevent_sleep_during_tasks": _resolve_bool_col("ZPREVENTSLEEPDURINGTASKS"),
                "enable_advanced_backups": _resolve_bool_col("ZENABLEADVANCEDBACKUPS"),
                "note": "备份是否实际生效还受 macOS 完全磁盘访问权限与独立告警开关影响，仅供参考。",
            }
    except Exception as exc:
        return {"status": "unknown", "reason": str(exc)}


def inspect_local_mcp_servers_readonly(store_path: Path) -> dict[str, Any]:
    """只读读取 Gemini.app 的 custom-local-mcp-servers.store，仅提取展示名（ZNAME）与内置标记（ZISBUNDLED），
    严禁读取命令、参数、环境变量或任何凭据列；文件缺失或结构变更时安全降级返回空列表。
    """
    try:
        if not store_path.is_file():
            return {"status": "unknown", "custom_names": [], "bundled_names": [], "reason": "local_mcp_store_not_found"}
        with _open_snapshot_readonly(store_path) as conn:
            tbl = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='ZPERSISTENTCUSTOMLOCALMCPSERVER'"
            ).fetchone()
            if tbl is None:
                return {"status": "unknown", "custom_names": [], "bundled_names": [], "reason": "table_missing"}
            rows = conn.execute(
                """
                SELECT ZNAME, ZISBUNDLED
                FROM ZPERSISTENTCUSTOMLOCALMCPSERVER
                ORDER BY Z_PK ASC
                """
            ).fetchall()
            custom_names: list[str] = []
            bundled_names: list[str] = []
            seen_custom: set[str] = set()
            seen_bundled: set[str] = set()
            for r in rows:
                name = str(r["ZNAME"] or "").strip()
                if not name:
                    continue
                is_bundled = int(r["ZISBUNDLED"] or 0) == 1
                key = name.lower()
                if is_bundled:
                    if key not in seen_bundled:
                        seen_bundled.add(key)
                        bundled_names.append(name)
                else:
                    if key not in seen_custom:
                        seen_custom.add(key)
                        custom_names.append(name)
            return {
                "status": "observed",
                "custom_names": custom_names,
                "bundled_names": bundled_names,
            }
    except Exception as exc:
        return {"status": "unknown", "custom_names": [], "bundled_names": [], "reason": str(exc)}
