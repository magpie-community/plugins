"""幂等、可预览、带备份与归属校验的宿主 Agent MCP 接入器（Antigravity / Codex / Claude Code / Cursor）。"""
from __future__ import annotations

import json
import os
import re
import shutil
import sys
import time
from pathlib import Path
from typing import Any, Optional

from gemini_agent.config import atomic_write_bytes, atomic_write_json

SERVER_KEY = "gemini-agent"
PACKAGE_ROOT = Path(__file__).resolve().parent.parent
MANAGED_MARKER = "# BEGIN gemini-agent managed block (do not edit manually)"
MANAGED_END = "# END gemini-agent managed block"


def _mcp_command(agent_name: str = "") -> tuple[str, list[str], dict[str, str]]:
    python_bin = sys.executable or "/usr/bin/python3"
    args = ["-m", "gemini_agent.mcp_server"]
    env = {"PYTHONPATH": str(PACKAGE_ROOT)}
    if agent_name:
        env["GEMINI_AGENT_CALLER_ID"] = f"mcp_{agent_name}"
    return python_bin, args, env


def _backup_if_exists(path: Path) -> Optional[str]:
    if not path.is_file():
        return None
    ts = time.strftime("%Y%m%d-%H%M%S")
    bak = path.with_name(f"{path.name}.gemini-agent.{ts}.bak")
    shutil.copy2(path, bak)
    return str(bak)


def _upsert_json_mcp(path: Path, *, server_entry: dict[str, Any], dry_run: bool, uninstall: bool) -> dict[str, Any]:
    """安全更新 JSON MCP 配置：若原文件损坏则绝不覆盖清零，直接报错保护用户配置！"""
    if path.exists():
        raw_text = path.read_text(encoding="utf-8")
        try:
            data = json.loads(raw_text)
        except json.JSONDecodeError as exc:
            return {"ok": False, "path": str(path), "error": f"原 JSON 配置解析失败，拒绝覆盖以防丢配置：{exc}"}
        if not isinstance(data, dict):
            return {"ok": False, "path": str(path), "error": "原 JSON 顶层不是对象，拒绝覆盖"}
    else:
        if uninstall:
            return {"ok": True, "path": str(path), "action": "noop_missing"}
        data = {}

    servers = data.setdefault("mcpServers", {})
    if not isinstance(servers, dict):
        return {"ok": False, "path": str(path), "error": "mcpServers 字段不是对象，拒绝覆盖"}

    if uninstall:
        if SERVER_KEY not in servers:
            return {"ok": True, "path": str(path), "action": "noop_not_installed"}
        if dry_run:
            return {"ok": True, "path": str(path), "action": "would_remove", "dry_run": True}
        bak = _backup_if_exists(path)
        del servers[SERVER_KEY]
        atomic_write_json(path, data, mode=0o600)
        return {"ok": True, "path": str(path), "action": "removed", "backup": bak}

    if dry_run:
        return {"ok": True, "path": str(path), "action": "would_upsert", "dry_run": True, "entry": server_entry}
    bak = _backup_if_exists(path)
    servers[SERVER_KEY] = server_entry
    atomic_write_json(path, data, mode=0o600)
    return {"ok": True, "path": str(path), "action": "upserted", "backup": bak}


def _upsert_codex_toml(path: Path, *, command: str, args: list[str], env: dict[str, str], dry_run: bool, uninstall: bool) -> dict[str, Any]:
    """用受控标记块幂等维护 ~/.codex/config.toml，绝不误伤用户已有同名区块或其他设置。"""
    existing = path.read_text(encoding="utf-8") if path.is_file() else ""
    block_re = re.compile(rf"(?ms)\n?{re.escape(MANAGED_MARKER)}.*?{re.escape(MANAGED_END)}\n?")
    has_managed = bool(block_re.search(existing))

    if uninstall:
        if not has_managed:
            return {"ok": True, "path": str(path), "action": "noop_not_installed"}
        if dry_run:
            return {"ok": True, "path": str(path), "action": "would_remove", "dry_run": True}
        bak = _backup_if_exists(path)
        updated = block_re.sub("\n", existing).rstrip() + "\n"
        atomic_write_bytes(path, updated.encode("utf-8"), mode=0o600)
        return {"ok": True, "path": str(path), "action": "removed", "backup": bak}

    # 若存在用户手写的非受管 [mcp_servers.gemini-agent] 块，拒绝覆盖以保护用户配置
    if not has_managed and re.search(r"(?m)^\s*\[mcp_servers\.(?:\"gemini-agent\"|gemini-agent)\]", existing):
        return {
            "ok": False,
            "path": str(path),
            "error": "检测到非受管的 [mcp_servers.gemini-agent] 手动配置块，为防覆盖已跳过",
        }

    args_toml = ", ".join(json.dumps(a) for a in args)
    env_lines = "\n".join(f"{k} = {json.dumps(v)}" for k, v in sorted(env.items()))
    block = (
        f"{MANAGED_MARKER}\n"
        f"[mcp_servers.\"{SERVER_KEY}\"]\n"
        f"command = {json.dumps(command)}\n"
        f"args = [{args_toml}]\n"
        f"\n"
        f"[mcp_servers.\"{SERVER_KEY}\".env]\n"
        f"{env_lines}\n"
        f"{MANAGED_END}\n"
    )
    if dry_run:
        return {"ok": True, "path": str(path), "action": "would_upsert", "dry_run": True}
    bak = _backup_if_exists(path)
    if has_managed:
        updated = block_re.sub("\n" + block, existing)
    else:
        sep = "\n" if (existing and not existing.endswith("\n")) else ""
        updated = existing + sep + ("\n" if existing.strip() else "") + block
    atomic_write_bytes(path, updated.encode("utf-8"), mode=0o600)
    return {"ok": True, "path": str(path), "action": "upserted", "backup": bak}


def configure_agents(
    agents: list[str],
    *,
    home_dir: Optional[Path] = None,
    dry_run: bool = False,
    uninstall: bool = False,
) -> dict[str, Any]:
    home = home_dir or Path.home()

    targets_map = {
        "antigravity": ("json", home / ".gemini" / "config" / "mcp_config.json"),
        "claude": ("json", home / ".claude.json"),
        "cursor": ("json", home / ".cursor" / "mcp.json"),
        "codex": ("toml", home / ".codex" / "config.toml"),
    }

    selected = list(targets_map.keys()) if ("all" in agents) else agents
    results: dict[str, Any] = {}
    all_ok = True
    for name in selected:
        if name not in targets_map:
            results[name] = {"ok": False, "error": f"不支持的宿主：{name}"}
            all_ok = False
            continue
        cmd, args, env = _mcp_command(name)
        json_entry = {"command": cmd, "args": args, "env": env}
        fmt, cfg_path = targets_map[name]
        if fmt == "json":
            r = _upsert_json_mcp(cfg_path, server_entry=json_entry, dry_run=dry_run, uninstall=uninstall)
        else:
            r = _upsert_codex_toml(cfg_path, command=cmd, args=args, env=env, dry_run=dry_run, uninstall=uninstall)
        results[name] = r
        if not r.get("ok"):
            all_ok = False
    return {"ok": all_ok, "dry_run": dry_run, "uninstall": uninstall, "results": results}
