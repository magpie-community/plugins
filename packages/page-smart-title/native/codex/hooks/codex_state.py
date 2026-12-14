#!/usr/bin/env python3
"""为新会话观察首个显式名称：先读 threads.name，缺失时再查 session_index.jsonl。

这些本地存储只提供初始线索。周期评估通过 app-server；写回使用 CLI RPC 或桌面本地工具桥接。
"""

import json
import re
import sqlite3
from contextlib import closing
from functools import lru_cache

from title_runtime import codex_home

STATE_DB_NAME = re.compile(r"state_([0-9]+)\.sqlite")


def _latest_state_database(home):
    databases = []
    try:
        for path in home.iterdir():
            match = STATE_DB_NAME.fullmatch(path.name)
            if match and path.is_file():
                databases.append((int(match[1]), path))
    except OSError:
        pass
    return max(databases)[1] if databases else None


def _name_column(home, session_id):
    database = _latest_state_database(home)
    if database is None:
        return None
    # Older databases can contain stale names after an upgrade.
    # An initial name is only a hint. Keep this read short enough for Submit.
    uri = database.as_uri() + "?mode=ro"
    try:
        with closing(sqlite3.connect(uri, uri=True, timeout=0.05)) as conn:
            row = conn.execute("SELECT name FROM threads WHERE id=?", (session_id,)).fetchone()
    except sqlite3.Error:
        return None
    return row[0] if row and isinstance(row[0], str) and row[0] else None


def _index_candidates(fh, needle):
    """Read complete records newest first, including records split across blocks."""
    end = fh.seek(0, 2)
    fragments = []
    while end:
        start = max(0, end - 65536)
        fh.seek(start)
        block = fh.read(end - start)
        if len(block) != end - start:  # Index replaced or truncated during this read.
            return
        end = start
        first, separator, rest = block.partition(b"\n")
        if not separator:
            fragments.append(first)
            continue
        middle, _, tail = rest.rpartition(b"\n")
        if fragments:
            tail += b"".join(reversed(fragments))
        if needle in tail:
            yield tail
        limit = len(middle)
        while limit:
            pos = middle.rfind(needle, 0, limit)
            if pos < 0:
                break
            left = middle.rfind(b"\n", 0, pos) + 1
            right = middle.find(b"\n", pos, limit)
            yield middle[left:limit if right < 0 else right]
            limit = max(0, left - 1)
        fragments = [first]
    record = b"".join(reversed(fragments))
    if needle in record:
        yield record


@lru_cache(maxsize=1)
def _lookup_index(path, session_id, version):
    # A writer may poll for 35 seconds. A changed file gets a different cache key.
    # Only this short-lived process has a cache. Never persist index contents.
    with path.open("rb") as fh:
        for line in _index_candidates(fh, session_id.encode("utf-8")):
            try:
                entry = json.loads(line)
            except (ValueError, RecursionError):
                continue
            if isinstance(entry, dict) and entry.get("id") == session_id:
                name = entry.get("thread_name")
                if isinstance(name, str) and name:
                    return name
    return None


def _session_index_name(home, session_id):
    path = home / "session_index.jsonl"
    try:
        info = path.stat()
        version = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        return _lookup_index(path, session_id, version)
    except OSError:
        return None


def explicit_name(session_id):
    home = codex_home()
    return _name_column(home, session_id) or _session_index_name(home, session_id)
