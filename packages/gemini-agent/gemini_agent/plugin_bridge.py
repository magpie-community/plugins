"""面向 Magpie JS/Bun 插件宿主的轻量 stdin/stdout JSON 桥接器（适配 55s ToolTimeout，异步无孤儿契约）。"""
from __future__ import annotations

import asyncio
import json
import os
import re
import signal
import sys
import time
from typing import Any

from gemini_agent.ax_client import AXClient
from gemini_agent.config import AgentConfig
from gemini_agent.daemon import DaemonClient, _strict_json_loads
from gemini_agent.mcp_server import AsyncMcpServer, TOOLS, _optional_int, _require_str
from gemini_agent.models import ExitCode

# Magpie 宿主对 tools 插件强制实施 55s ToolTimeout，因此桥接层仅暴露立即返回的异步契约工具，
# 明确排除同步长阻塞的 dispatch / followup，彻底避免 55s 超时中断产生无 task_id 的孤儿任务。
ASYNC_BRIDGE_MCP_TOOLS = frozenset(
    t["name"] for t in TOOLS if t["name"] not in {"dispatch", "followup"}
)
SUPPORTED_BRIDGE_TOOLS = frozenset(ASYNC_BRIDGE_MCP_TOOLS | {"prepare_pool"})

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


def _extract_payload(res: dict[str, Any], is_error: bool) -> dict[str, Any]:
    content = res.get("content") or []
    if content and isinstance(content[0], dict) and isinstance(content[0].get("text"), str):
        payload = _strict_json_loads(content[0]["text"])
        if isinstance(payload, dict):
            return payload
    return {"ok": not is_error, "raw": res}


async def execute_bridge_request(
    req: dict[str, Any],
    *,
    config: AgentConfig | None = None,
    daemon_client: DaemonClient | None = None,
) -> tuple[dict[str, Any], bool]:
    """执行单次桥接工具调用，返回 (结构化载荷, is_error)。

    若在 submit / submit_followup 刚向 Daemon 创建任务但桥接进程尚未写回响应时遭遇 SIGTERM/abort，
    自动向 Daemon 补发 cancel 回收该任务，确保绝不留下无主孤儿任务。
    """
    if not isinstance(req, dict):
        raise ValueError("请求体必须为 JSON 对象")
    tool_name = req.get("tool")
    if not isinstance(tool_name, str) or tool_name not in SUPPORTED_BRIDGE_TOOLS:
        raise ValueError(f"未知或不支持的桥接工具：{tool_name!r}")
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

    # 先执行零副作用参数预检，非法参数立即快速失败（不触发任何后台编译或守护进程拉起）
    if tool_name == "submit":
        _require_str(args, "dir")
        _require_str(args, "brief_text")
    elif tool_name == "submit_followup":
        _require_str(args, "conv_id")
        _require_str(args, "dir")
        _require_str(args, "text")
    elif tool_name in {"get_task", "get_result", "cancel"}:
        _require_str(args, "task_id")

    if tool_name == "prepare_pool":
        allowed = (
            bool(req.get("allow_prepare_pool", False))
            or os.environ.get("GEMINI_AGENT_ALLOW_PREPARE_POOL", "").strip() == "1"
        )
        if not allowed:
            return {
                "ok": False,
                "code": int(ExitCode.STRICT_BACKGROUND_BLOCKED),
                "error": PREPARE_POOL_DISABLED_MSG,
            }, True
        _require_str(args, "dir")

    # 针对首次运行冷模块缓存 swiftc 编译可能超过 Magpie 55s ToolTimeout 的保护：
    # 仅对需要 AX 二进制的工具，在真实运行态启动受 flock 单实例锁保护的后台编译并最多等待 35s。
    if daemon_client is None and tool_name in {"capabilities", "submit", "submit_followup", "prepare_pool"}:
        ax = AXClient(cfg)
        if not ax.is_binary_ready():
            ax.spawn_background_build()
            warmup_budget = float(os.environ.get("GEMINI_AGENT_BRIDGE_BUILD_WAIT_SEC", "35.0") or "35.0")
            deadline = time.monotonic() + max(0.2, min(45.0, warmup_budget))
            while time.monotonic() < deadline:
                if ax.is_binary_ready():
                    break
                await asyncio.sleep(0.25)
            if not ax.is_binary_ready():
                return {
                    "ok": False,
                    "code": int(ExitCode.HELPER_BUILD_OR_EXEC_ERROR),
                    "building_native_helper": True,
                    "retry_after_sec": 45,
                    "error": (
                        "First-run Swift AX helper compilation is warming up in the background inside private "
                        "state_dir (0700) so this call stays under Magpie's 55s ToolTimeout. Please retry in ~45s."
                    ),
                }, True

    if tool_name == "prepare_pool":
        project_dir = _require_str(args, "dir")
        # 严格限制单次建槽数量为 1，并控制总 RPC 超时在 50s 内以适配 Magpie 55s ToolTimeout
        count = _optional_int(args, "count", 1, lo=1, hi=1)
        raw_name = args.get("name")
        if raw_name is not None and not isinstance(raw_name, str):
            raise ValueError("参数 `name` 必须为字符串")
        resp = await client.call(
            "prepare_pool",
            {"project_dir": project_dir, "count": count, "name": (raw_name or "").strip()},
            timeout_sec=50.0,
        )
        return resp, not bool(resp.get("ok"))

    server = AsyncMcpServer(cfg, daemon_client=client, caller_id=caller_id)
    if tool_name in {"submit", "submit_followup"}:
        call_task: asyncio.Task[dict[str, Any]] = asyncio.create_task(
            server._call_tool(tool_name, args)
        )
        try:
            res = await asyncio.shield(call_task)
        except asyncio.CancelledError:
            # 桥接被外部 abort 取消：若 submit 已在 Daemon 落库返回 task_id，立即补发 cancel 防孤儿
            try:
                done_res = await asyncio.wait_for(asyncio.shield(call_task), timeout=0.8)
                payload = _extract_payload(done_res, bool(done_res.get("isError", False)))
                tid = str(payload.get("task_id") or "")
                if tid:
                    await client.call("cancel", {"task_id": tid, "caller_id": caller_id}, timeout_sec=1.0, auto_start=False)
            except Exception:
                pass
            raise
    else:
        res = await server._call_tool(tool_name, args)

    is_error = bool(res.get("isError", False))
    payload = _extract_payload(res, is_error)
    return payload, is_error


async def _run_main_async(req: dict[str, Any], cfg: AgentConfig) -> tuple[dict[str, Any], bool]:
    loop = asyncio.get_running_loop()
    main_task = asyncio.current_task()

    def _on_term() -> None:
        if main_task is not None and not main_task.done():
            main_task.cancel()

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, _on_term)
        except NotImplementedError:
            pass

    return await execute_bridge_request(req, config=cfg)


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
        payload, is_error = asyncio.run(_run_main_async(req, cfg))
        sys.stdout.write(
            json.dumps(
                {"ok": not is_error, "is_error": is_error, "result": payload},
                ensure_ascii=False,
                allow_nan=False,
            )
            + "\n"
        )
        sys.stdout.flush()
        return 0
    except asyncio.CancelledError:
        return 130
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "is_error": True,
                    "result": {"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": str(exc)},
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
