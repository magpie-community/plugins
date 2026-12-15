"""只读监听 ~/Library/Caches/com.google.GeminiMacOS/Logs/diagnostic*.log 的辅助唤醒插件。

设计边界：
1. 仅匹配结构化日志头/已知状态关键字，绝不将原始日志正文写入任务事件库或暴露隐私内容；
2. 正确处理 10 MiB / 短文件轮转、文件名切换、inode 变更与跨 read 半行；
3. `finishGenerateResponse` 中 `treeComplete=false` 计为活跃心跳，`isMessageTreeCompleted=true` 仅产生
   `wake_recheck=True` 提示调度器提前复查交付文件与 AX，绝不直接判任务完成！
"""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Optional

from gemini_agent.observers import ObserverSignal

_RE_TREE_COMPLETE_TRUE = re.compile(r"finishGenerateResponse.*isMessageTreeCompleted=true")
_RE_TREE_COMPLETE_FALSE = re.compile(r"finishGenerateResponse.*treeComplete=false")
_RE_CLIENT_TOOL = re.compile(r"DesktopToolServiceImpl\.swift.*handleSessionRequest")
_RE_STREAM_RECONNECT = re.compile(r"openResume|openColdFallback|openResQueReconnect|Network stall watchdog")
_RE_QUOTA_HINT = re.compile(r"Recorded client-observed Remy quota exhaustion|Auto-switched unavailable or over-quota model")
_RE_CONSENT_HINT = re.compile(r"USER_CONSENT_REQUIRED|blocked_by_dialog")


class DiagnosticLogObserver:
    """增量只读跟踪最新 diagnostic*.log，仅输出脱敏辅助信号。"""

    def __init__(self, log_dir: Path):
        self.log_dir = log_dir
        self._current_path: Optional[Path] = None
        self._current_inode: int = -1
        self._offset: int = 0
        self._partial: str = ""

    def _find_latest_log(self) -> Optional[Path]:
        try:
            if not self.log_dir.is_dir():
                return None
            candidates = sorted(
                (p for p in self.log_dir.glob("diagnostic*.log") if p.is_file()),
                key=lambda p: (p.stat().st_mtime, p.name),
            )
            return candidates[-1] if candidates else None
        except OSError:
            return None

    def prime_to_tail(self) -> dict[str, Any]:
        """初始化定位到最新日志尾部，避免回放历史旧事件误归新任务。"""
        latest = self._find_latest_log()
        if latest is None:
            return {"available": False, "reason": "no_diagnostic_log"}
        try:
            st = latest.stat()
            self._current_path = latest
            self._current_inode = st.st_ino
            self._offset = st.st_size
            self._partial = ""
            return {"available": True, "file": latest.name, "size_bytes": st.st_size}
        except OSError as exc:
            return {"available": False, "reason": str(exc)}

    def poll(self, *, max_read_bytes: int = 512 * 1024) -> ObserverSignal:
        """增量读取新写入的日志行，返回脱敏统计与辅助唤醒提示。"""
        latest = self._find_latest_log()
        if latest is None:
            return ObserverSignal(source="diagnostic_log", degraded=True, degrade_reason="no_diagnostic_log")
        try:
            st = latest.stat()
        except OSError as exc:
            return ObserverSignal(source="diagnostic_log", degraded=True, degrade_reason=str(exc))

        rotated = False
        if self._current_path is None or st.st_ino != self._current_inode or st.st_size < self._offset:
            # 文件切换、轮转或被截断：从新文件头开始读取（首次未 prime 时只读尾部避免扫历史）
            if self._current_path is None:
                self._offset = max(0, st.st_size - min(65536, st.st_size))
            else:
                self._offset = 0
                rotated = True
            self._current_path = latest
            self._current_inode = st.st_ino
            self._partial = ""

        if st.st_size == self._offset:
            return ObserverSignal(
                source="diagnostic_log",
                wake_recheck=False,
                metrics={"lines_scanned": 0, "rotated": rotated, "file": latest.name},
            )

        try:
            with latest.open("rb") as f:
                f.seek(self._offset)
                raw = f.read(max_read_bytes)
                self._offset = f.tell()
        except OSError as exc:
            return ObserverSignal(source="diagnostic_log", degraded=True, degrade_reason=str(exc))

        chunk = self._partial + raw.decode("utf-8", errors="replace")
        if chunk.endswith("\n"):
            lines = chunk.splitlines()
            self._partial = ""
        else:
            parts = chunk.splitlines()
            if parts:
                self._partial = parts[-1]
                lines = parts[:-1]
            else:
                lines = []

        stream_active_frames = 0
        tree_completed_hits = 0
        client_tool_hits = 0
        reconnect_hits = 0
        quota_hits = 0
        consent_hits = 0

        for ln in lines:
            if _RE_TREE_COMPLETE_TRUE.search(ln):
                tree_completed_hits += 1
            elif _RE_TREE_COMPLETE_FALSE.search(ln):
                stream_active_frames += 1
            if _RE_CLIENT_TOOL.search(ln):
                client_tool_hits += 1
            if _RE_STREAM_RECONNECT.search(ln):
                reconnect_hits += 1
            if _RE_QUOTA_HINT.search(ln):
                quota_hits += 1
            if _RE_CONSENT_HINT.search(ln):
                consent_hits += 1

        hints: list[str] = []
        wake = False
        if tree_completed_hits > 0:
            hints.append("stream_tree_completed_hint")
            wake = True
        if consent_hits > 0:
            hints.append("consent_required_hint")
            wake = True
        if quota_hits > 0:
            hints.append("quota_or_downgrade_hint")
            wake = True
        if reconnect_hits > 0:
            hints.append("stream_reconnect_hint")

        return ObserverSignal(
            source="diagnostic_log",
            wake_recheck=wake,
            hints=hints,
            metrics={
                "file": latest.name,
                "rotated": rotated,
                "lines_scanned": len(lines),
                "stream_active_frames": stream_active_frames,
                "tree_completed_hits": tree_completed_hits,
                "client_tool_hits": client_tool_hits,
                "reconnect_hits": reconnect_hits,
                "quota_hits": quota_hits,
                "consent_hits": consent_hits,
            },
        )
