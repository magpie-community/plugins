"""面向 Magpie JS/Bun 插件宿主的轻量 stdin/stdout JSON 桥接器（复用 MCP 工具实现，零逻辑重复）。"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from typing import Any

from gemini_agent.config import AgentConfig
from gemini_agent.daemon import DaemonClient, _strict_json_loads
from gemini_agent.mcp_server import AsyncMcpServer, TOOLS, _optional_int, _require_str
from gemini_agent.models import ExitCode

SUPPORTED_BRIDGE_TOOLS = frozenset({t["name"] for t in TOOLS} | {"prepare_pool"})
PREPARE_POOL_DISABLED_MSG = (
    "prepare_pool is disabled by default to preserve strict zero-popup mode. "
    "Enable plugin option allowPreparePool=true in Magpie, or run "
    "`python3 -m gemini_agent.cli --json prepare-pool --project <dir> --count 1` manually."
)


def normalize_caller_id(raw: Any, default: str = "magpie_tools") -> str:
    """规范化并隔离调用者身份，拒绝空值或通配符 `*`。"""
    text = str(raw or "").strip()
    if not text or text == "*":
        return default
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", text).strip("._-")
    if not cleaned or cleaned == "*":
        return default
    if not cleaned.startswith("magpie_"):
        cleaned = f"magpie_{cleaned}"
    return cleaned[:64]


async def execute_bridge_request(
    req: dict[str, Any],
    *,
    config: AgentConfig | None = None,
    daemon_client: DaemonClient | None = None,
) -> tuple[dict[str, Any], bool]:
    """执行单次桥接工具调用，返回 (结构化载荷, is_error)。"""
    if not isinstance(req, dict):
        raise ValueError("请求体必须为 JSON 对象")
    tool_name = req.get("tool")
    if not isinstance(tool_name, str) or tool_name not in SUPPORTED_BRIDGE_TOOLS:
        raise ValueError(f"未知工具：{tool_name!r}")
    raw_args = req.get("arguments")
    if raw_args is None:
        args: dict[str, Any] = {}
    elif isinstance(raw_args, dict):
        args = raw_args
    else:
        raise ValueError("arguments 必须为 JSON 对象")

    caller_id = normalize_caller_id(req.get("caller_id"))
    cfg = config or AgentConfig.load()
    client = daemon_client or DaemonClient(cfg)

    if tool_name == "prepare_pool":
        allowed = bool(req.get("allow_prepare_pool", False)) or os.environ.get("GEMINI_AGENT_ALLOW_PREPARE_POOL", "").strip() == "1"
        if not allowed:
            return {
                "ok": False,
                "code": int(ExitCode.STRICT_BACKGROUND_BLOCKED),
                "error": PREPARE_POOL_DISABLED_MSG,
            }, True
        project_dir = _require_str(args, "dir")
        count = _optional_int(args, "count", 1, lo=1, hi=4)
        resp = await client.call(
            "prepare_pool",
            {"project_dir": project_dir, "count": count},
            timeout_sec=120.0 * count,
        )
        return resp, not bool(resp.get("ok"))

    server = AsyncMcpServer(cfg, daemon_client=client, caller_id=caller_id)
    res = await server._call_tool(tool_name, args)
    is_error = bool(res.get("isError", False))
    content = res.get("content") or []
    if content and isinstance(content[0], dict) and isinstance(content[0].get("text"), str):
        payload = _strict_json_loads(content[0]["text"])
        if isinstance(payload, dict):
            return payload, is_error
    return {"ok": not is_error, "raw": res}, is_error


def main() -> int:
    try:
        raw = sys.stdin.read()
        if not raw.strip():
            raise ValueError("空桥接请求")
        req = _strict_json_loads(raw)
        if not isinstance(req, dict):
            raise ValueError("桥接请求必须为 JSON 对象")
        state_override = os.environ.get("GEMINI_AGENT_STATE_DIR", "").strip() or None
        cfg = AgentConfig.load(state_override)
        payload, is_error = asyncio.run(execute_bridge_request(req, config=cfg))
        sys.stdout.write(json.dumps({"ok": not is_error, "is_error": is_error, "result": payload}, ensure_ascii=False, allow_nan=False) + "\n")
        sys.stdout.flush()
        return 0
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "is_error": True,
                    "result": {"ok": False, "error": str(exc)},
                },
                ensure_ascii=False,
                allow_nan=False,
            )
            + "\n"
        )
        sys.stdout.flush()
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
