"""零第三方依赖的 asyncio 并发 stdio MCP Server（轻客户端网关，任务托管在独立 Daemon 中）。

关键协议与工程规范（全面吸收 Gemini 4 Neon + Codex GPT-6.3 Astra max 审校意见）：
1. 显式调大 StreamReader 上限至 16 MiB（避免 Python 3.9 默认 64 KiB 限制导致长 brief_text 崩溃）；
2. 严格 JSON 解析（拒绝 NaN/Infinity 与重复键）；
3. 严格区分 JSON-RPC 协议错误与 MCP 工具业务错误（工具失败返回 result.isError=true，绝不崩溃进程）；
4. JSON-RPC 通知（无 id）绝不返回响应；支持 notifications/cancelled 取消在途同步请求；
5. 仅在客户端请求携带 progressToken 时发送 notifications/progress；
6. 同时提供异步一等工具（submit / submit_followup / get_task / get_result / cancel / capabilities）
   与向后兼容的同步工具（dispatch / followup / status），且不破坏原有同步 followup 契约。
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import sys
import uuid
from typing import Any, Optional

from gemini_agent import __version__
from gemini_agent.config import AgentConfig
from gemini_agent.daemon import DaemonClient, MAX_IPC_LINE_BYTES, _strict_json_loads

SERVER_INFO = {"name": "gemini-agent", "version": __version__}
SUPPORTED_PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
DEFAULT_PROTOCOL_VERSION = "2025-03-26"
BATCH_UNSUPPORTED_VERSIONS = frozenset({"2025-11-25", "2025-06-18"})

TOOLS: list[dict[str, Any]] = [
    {
        "name": "submit",
        "description": "异步向本机 Gemini.app（任务模式，strict-background 零弹窗）提交新任务并立即返回 task_id；任务由独立本地守护进程托管。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dir": {"type": "string", "description": "目标项目文件夹绝对路径"},
                "brief_text": {"type": "string", "description": "任务书正文内容"},
                "timeout_minutes": {"type": "number", "description": "总超时（分钟），默认 15", "default": 15},
                "isolation": {"type": "string", "enum": ["none", "worktree"], "description": "工作区隔离模式（worktree 隔离并发写冲突，非父目录安全沙箱）", "default": "none"},
                "allow_dirty_base": {"type": "boolean", "description": "worktree 模式下允许基于脏主仓的 HEAD 创建工作树", "default": False},
                "reserve_minutes": {"type": "number", "description": "完成后保留槽位供追问的分钟数（默认 0，立即回池）", "default": 0},
                "quality_gate": {"type": "boolean", "description": "是否启用五段式质量门禁标记", "default": False},
            },
            "required": ["dir", "brief_text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "submit_followup",
        "description": "异步在已有同项目会话（conv_id）中继续追问并立即返回 task_id。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "conv_id": {"type": "string", "description": "已有会话 ID"},
                "dir": {"type": "string", "description": "目标项目文件夹绝对路径"},
                "text": {"type": "string", "description": "追问内容"},
                "timeout_minutes": {"type": "number", "description": "总超时（分钟），默认 15", "default": 15},
                "reserve_minutes": {"type": "number", "description": "完成后保留分钟数，默认 0", "default": 0},
            },
            "required": ["conv_id", "dir", "text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_task",
        "description": "查询指定 task_id 的实时状态、租约会话 ID、等待人工确认的工具名及审计事件。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string", "description": "任务 ID"},
            },
            "required": ["task_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_result",
        "description": "基于冻结的不可变结果快照分页读取已结束任务的 result.md 与可选 Worktree 补丁。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string", "description": "任务 ID"},
                "offset_chars": {"type": "integer", "description": "分页起始字符偏移，默认 0", "default": 0},
                "max_chars": {"type": "integer", "description": "单页最大返回字符数，默认 32768", "default": 32768},
                "include_patch": {"type": "boolean", "description": "是否附带 Worktree 导出补丁预览", "default": False},
            },
            "required": ["task_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "cancel",
        "description": "取消指定后台任务并尝试有序停止对应 Gemini 会话（未确认停止时自动隔离槽位）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string", "description": "任务 ID"},
            },
            "required": ["task_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "capabilities",
        "description": "返回当前环境、严格零弹窗策略、反刷量护栏状态及只读观测器健康情况。",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "dispatch",
        "description": "兼容同步接口：派发新任务并等待终态返回结果（支持 progressToken 进度心跳）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dir": {"type": "string", "description": "目标项目文件夹绝对路径"},
                "brief_text": {"type": "string", "description": "任务书正文内容"},
                "timeout": {"type": "number", "description": "超时时间（分钟），默认 15", "default": 15},
                "isolation": {"type": "string", "enum": ["none", "worktree"], "default": "none"},
            },
            "required": ["dir", "brief_text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "followup",
        "description": "兼容同步接口：在已有会话（conv_id）追问并等待终态返回结果（返回真实最终 conv_id）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "conv_id": {"type": "string", "description": "已有会话 ID"},
                "dir": {"type": "string", "description": "目标项目文件夹绝对路径"},
                "text": {"type": "string", "description": "追问内容"},
                "timeout": {"type": "number", "description": "超时时间（分钟），默认 15", "default": 15},
            },
            "required": ["conv_id", "dir", "text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "status",
        "description": "查看当前调用者的在跑及可选历史任务列表（含 task_id 与 conv_id）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "all": {"type": "boolean", "description": "是否包含已结束历史任务", "default": False},
            },
            "additionalProperties": False,
        },
    },
]


def _tool_result(payload: dict[str, Any], *, is_error: bool = False) -> dict[str, Any]:
    return {
        "isError": bool(is_error),
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False, indent=2)}],
    }


def _require_str(args: dict[str, Any], key: str) -> str:
    val = args.get(key)
    if not isinstance(val, str) or not val.strip():
        raise ValueError(f"参数 `{key}` 必须为非空字符串")
    return val


def _optional_number(args: dict[str, Any], key: str, default: float, *, lo: float = 0.0, hi: float = 120.0) -> float:
    if key not in args or args[key] is None:
        return default
    val = args[key]
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"参数 `{key}` 必须为数字")
    f = float(val)
    if not math.isfinite(f) or f < lo or f > hi:
        raise ValueError(f"参数 `{key}` 超出合法范围 [{lo}, {hi}]")
    return f


def _optional_int(args: dict[str, Any], key: str, default: int, *, lo: int = 0, hi: int = 10_000_000) -> int:
    if key not in args or args[key] is None:
        return default
    val = args[key]
    if isinstance(val, bool) or not isinstance(val, int):
        raise ValueError(f"参数 `{key}` 必须为整数")
    if val < lo or val > hi:
        raise ValueError(f"参数 `{key}` 超出合法范围 [{lo}, {hi}]")
    return val


def _optional_bool(args: dict[str, Any], key: str, default: bool) -> bool:
    if key not in args or args[key] is None:
        return default
    val = args[key]
    if not isinstance(val, bool):
        raise ValueError(f"参数 `{key}` 必须为布尔值")
    return val


def _is_valid_jsonrpc_id(val: Any) -> bool:
    if val is None or isinstance(val, bool):
        return False
    if isinstance(val, str):
        return True
    if isinstance(val, int):
        return True
    return False


class AsyncMcpServer:
    """并发 stdio MCP Server，底层全部委托给独立 DaemonClient。"""

    def __init__(
        self,
        config: AgentConfig,
        *,
        daemon_client: Optional[DaemonClient] = None,
        caller_id: Optional[str] = None,
    ):
        self.config = config
        self.client = daemon_client or DaemonClient(config)
        raw_cid = caller_id or os.environ.get("GEMINI_AGENT_CALLER_ID", "").strip() or f"mcp_{uuid.uuid4().hex[:8]}"
        if raw_cid == "*":
            raw_cid = f"mcp_{uuid.uuid4().hex[:8]}"
        self.caller_id = raw_cid
        # Python 3.9 兼容：在运行中事件循环内惰性创建写锁
        self._write_lock: Optional[asyncio.Lock] = None
        self._write_lock_loop: Optional[asyncio.AbstractEventLoop] = None
        self._inflight: dict[Any, asyncio.Task[None]] = {}
        self._all_tasks: set[asyncio.Task[None]] = set()
        # 严格区分：只有收到显式 notifications/cancelled 的请求才联动取消 Daemon 任务；stdin EOF 绝不取消！
        self._explicitly_cancelled: set[Any] = set()
        self._negotiated_protocol_version: Optional[str] = None
        self._eof_reached: bool = False
        self._writer: Optional[asyncio.StreamWriter] = None

    def _get_write_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._write_lock is None or self._write_lock_loop is not loop:
            self._write_lock = asyncio.Lock()
            self._write_lock_loop = loop
        return self._write_lock

    async def _send_json(self, obj: Any) -> None:
        line = (json.dumps(obj, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
        async with self._get_write_lock():
            try:
                if self._writer is not None:
                    self._writer.write(line)
                    await self._writer.drain()
                else:
                    sys.stdout.buffer.write(line)
                    sys.stdout.buffer.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass

    async def _send_progress(self, progress_token: Any, progress: float, total: Optional[float], message: str) -> None:
        if progress_token is None:
            return
        params: dict[str, Any] = {"progressToken": progress_token, "progress": progress, "message": message}
        if total is not None:
            params["total"] = total
        await self._send_json({"jsonrpc": "2.0", "method": "notifications/progress", "params": params})

    async def handle_message(self, req: Any) -> Optional[dict[str, Any]]:
        if not isinstance(req, dict):
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request: must be a JSON object"}}
        if req.get("jsonrpc") != "2.0":
            raw_id = req.get("id")
            err_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
            return {"jsonrpc": "2.0", "id": err_id, "error": {"code": -32600, "message": "Invalid Request: jsonrpc must be '2.0'"}}

        method = req.get("method")
        has_id = "id" in req
        req_id = req.get("id")
        params = req.get("params")

        # 严格区分：无 "id" 字段才是通知；显式携带 "id": null 属于非法请求 ID，必须返回 -32600！
        if not has_id:
            if method == "notifications/cancelled" and isinstance(params, dict):
                target_id = params.get("requestId")
                if _is_valid_jsonrpc_id(target_id):
                    task = self._inflight.get(target_id)
                    if task is not None:
                        self._explicitly_cancelled.add(target_id)
                        if not task.done():
                            task.cancel()
            return None

        if not _is_valid_jsonrpc_id(req_id):
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request: id must be string or integer (not null/float/bool/array/object)"}}

        if not isinstance(method, str):
            return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32600, "message": "Invalid Request: missing string method"}}
        if params is not None and not isinstance(params, dict):
            return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": "Invalid params: must be an object"}}
        p = params or {}

        if method == "initialize":
            client_ver = str(p.get("protocolVersion") or DEFAULT_PROTOCOL_VERSION)
            chosen = client_ver if client_ver in SUPPORTED_PROTOCOL_VERSIONS else DEFAULT_PROTOCOL_VERSION
            self._negotiated_protocol_version = chosen
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": chosen,
                    "capabilities": {"tools": {}},
                    "serverInfo": SERVER_INFO,
                },
            }

        if method == "ping":
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}

        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}

        if method == "tools/call":
            tool_name = p.get("name")
            tool_args = p.get("arguments")
            meta = p.get("_meta") if isinstance(p.get("_meta"), dict) else {}
            progress_token = meta.get("progressToken")
            if not isinstance(tool_name, str):
                return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": "Missing tool name"}}
            if tool_args is None:
                tool_args = {}
            if not isinstance(tool_args, dict):
                return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": "Tool arguments must be an object"}}
            known = {t["name"] for t in TOOLS}
            if tool_name not in known:
                return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": f"Unknown tool: {tool_name}"}}

            try:
                res = await self._call_tool(tool_name, tool_args, progress_token=progress_token, req_id=req_id)
                return {"jsonrpc": "2.0", "id": req_id, "result": res}
            except ValueError as exc:
                return {"jsonrpc": "2.0", "id": req_id, "result": _tool_result({"ok": False, "error": str(exc)}, is_error=True)}
            except asyncio.CancelledError:
                return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32800, "message": "Request cancelled"}}
            except Exception as exc:
                return {"jsonrpc": "2.0", "id": req_id, "result": _tool_result({"ok": False, "error": f"工具执行异常：{exc}"}, is_error=True)}

        return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}

    async def _call_tool(
        self,
        name: str,
        args: dict[str, Any],
        *,
        progress_token: Any = None,
        req_id: Any = None,
    ) -> dict[str, Any]:
        if name == "submit":
            project_dir = _require_str(args, "dir")
            brief_text = _require_str(args, "brief_text")
            timeout_min = _optional_number(args, "timeout_minutes", 15.0, lo=0.1, hi=60.0)
            reserve_min = _optional_number(args, "reserve_minutes", 0.0, lo=0.0, hi=60.0)
            isolation = str(args.get("isolation") or "none")
            if isolation not in ("none", "worktree"):
                raise ValueError("参数 `isolation` 仅支持 none 或 worktree")
            resp = await self.client.call(
                "submit",
                {
                    "project_dir": project_dir,
                    "brief_text": brief_text,
                    "caller_id": self.caller_id,
                    "timeout_sec": timeout_min * 60.0,
                    "reserve_sec": reserve_min * 60.0,
                    "isolation": isolation,
                    "allow_dirty_base": _optional_bool(args, "allow_dirty_base", False),
                    "enable_quality_gate": _optional_bool(args, "quality_gate", False),
                },
            )
            return _tool_result(resp, is_error=not bool(resp.get("ok")))

        if name == "submit_followup":
            conv_id = _require_str(args, "conv_id")
            project_dir = _require_str(args, "dir")
            text = _require_str(args, "text")
            timeout_min = _optional_number(args, "timeout_minutes", 15.0, lo=0.1, hi=60.0)
            reserve_min = _optional_number(args, "reserve_minutes", 0.0, lo=0.0, hi=60.0)
            resp = await self.client.call(
                "submit",
                {
                    "project_dir": project_dir,
                    "brief_text": text,
                    "conv_id": conv_id,
                    "caller_id": self.caller_id,
                    "timeout_sec": timeout_min * 60.0,
                    "reserve_sec": reserve_min * 60.0,
                },
            )
            return _tool_result(resp, is_error=not bool(resp.get("ok")))

        if name == "get_task":
            task_id = _require_str(args, "task_id")
            resp = await self.client.call("get_task", {"task_id": task_id, "caller_id": self.caller_id})
            return _tool_result(resp, is_error=not bool(resp.get("ok")))

        if name == "get_result":
            task_id = _require_str(args, "task_id")
            offset_chars = _optional_int(args, "offset_chars", 0, lo=0)
            max_chars = _optional_int(args, "max_chars", 32768, lo=1, hi=262144)
            include_patch = _optional_bool(args, "include_patch", False)
            resp = await self.client.call(
                "get_result",
                {
                    "task_id": task_id,
                    "caller_id": self.caller_id,
                    "offset_chars": offset_chars,
                    "max_chars": max_chars,
                    "include_patch": include_patch,
                },
            )
            return _tool_result(resp, is_error=not bool(resp.get("ok")))

        if name == "cancel":
            task_id = _require_str(args, "task_id")
            resp = await self.client.call("cancel", {"task_id": task_id, "caller_id": self.caller_id})
            return _tool_result(resp, is_error=not bool(resp.get("ok")))

        if name == "capabilities":
            doc: Optional[dict[str, Any]] = None
            guardrails_snap: Optional[dict[str, Any]] = None
            ping = await self.client.ping(timeout_sec=1.0)
            if ping is not None:
                try:
                    doc = await self.client.call("doctor", {}, auto_start=False)
                    gs = await self.client.call("guardrails_status", {}, auto_start=False)
                    guardrails_snap = gs.get("guardrails")
                except Exception:
                    doc = None
            if doc is None:
                # 纯只读体检绝不拉起常驻守护进程：无活跃 Daemon 时直接在进程内只读探测并释放线程池
                from gemini_agent.scheduler import TaskScheduler

                sched = TaskScheduler(self.config)
                try:
                    doc = await sched.doctor()
                    guardrails_snap = sched.store.check_guardrails(self.config.guardrails).snapshot
                finally:
                    await sched.shutdown()
            return _tool_result(
                {
                    "ok": True,
                    "server": SERVER_INFO,
                    "policy": "strict-background",
                    "tool_approval_default": "manual",
                    "caller_id": self.caller_id,
                    "guardrails": guardrails_snap,
                    "doctor": doc,
                },
                is_error=False,
            )

        if name == "status":
            show_all = _optional_bool(args, "all", False)
            resp = await self.client.call(
                "list_tasks",
                {"caller_id": self.caller_id, "include_terminal": show_all, "limit": 50},
            )
            return _tool_result(resp, is_error=not bool(resp.get("ok")))

        if name in ("dispatch", "followup"):
            project_dir = _require_str(args, "dir")
            timeout_min = _optional_number(args, "timeout", 15.0, lo=0.1, hi=60.0)
            if name == "dispatch":
                brief_text = _require_str(args, "brief_text")
                conv_id = ""
                isolation = str(args.get("isolation") or "none")
                if isolation not in ("none", "worktree"):
                    raise ValueError("参数 `isolation` 仅支持 none 或 worktree")
            else:
                conv_id = _require_str(args, "conv_id")
                brief_text = _require_str(args, "text")
                isolation = "none"

            # 将 submit 过程 shield 并纳入取消处理窗口，防止在 submit await 期间收到显式 notifications/cancelled 漏取消 Daemon 任务！
            submit_task: asyncio.Task[dict[str, Any]] = asyncio.create_task(
                self.client.call(
                    "submit",
                    {
                        "project_dir": project_dir,
                        "brief_text": brief_text,
                        "conv_id": conv_id,
                        "caller_id": self.caller_id,
                        "timeout_sec": timeout_min * 60.0,
                        "isolation": isolation,
                    },
                )
            )
            tid = ""
            try:
                sub = await asyncio.shield(submit_task)
                if not sub.get("ok"):
                    return _tool_result(sub, is_error=True)
                tid = str(sub["task_id"])
                # 若刚提交完成就已收到显式取消通知，立即补发 Daemon cancel！
                if req_id is not None and req_id in self._explicitly_cancelled:
                    try:
                        await self.client.call("cancel", {"task_id": tid, "caller_id": self.caller_id}, timeout_sec=10.0)
                    except Exception:
                        pass
                    raise asyncio.CancelledError()
                await self._send_progress(progress_token, 0.0, timeout_min * 60.0, f"submitted {tid}")

                # 同步等待终态，期间周期汇报 progressToken，严格传播 get_result 快照完整性错误
                tick = 0
                while True:
                    view = await self.client.call("get_task", {"task_id": tid, "caller_id": self.caller_id})
                    task = view.get("task") or {}
                    st = str(task.get("state") or "")
                    if st in ("completed", "partial", "failed", "submission_unknown", "cancelled", "timed_out"):
                        res_page = await self.client.call(
                            "get_result",
                            {"task_id": tid, "caller_id": self.caller_id, "offset_chars": 0, "max_chars": 65536},
                        )
                        if not res_page.get("ok"):
                            return _tool_result(
                                {
                                    "ok": False,
                                    "task_id": tid,
                                    "conv_id": task.get("conv_id") or sub.get("conv_id"),
                                    "slot_name": task.get("slot_name") or sub.get("slot_name") or "",
                                    "state": st,
                                    "exit_code": res_page.get("code") or 1,
                                    "error": res_page.get("error") or "读取冻结结果快照失败",
                                    "result_path": task.get("result_snapshot_path"),
                                },
                                is_error=True,
                            )
                        final_payload = {
                            "ok": st in ("completed", "partial"),
                            "task_id": tid,
                            "conv_id": task.get("conv_id") or sub.get("conv_id"),
                            "slot_name": task.get("slot_name") or sub.get("slot_name") or "",
                            "state": st,
                            "exit_code": task.get("exit_code"),
                            "error": task.get("error"),
                            "result_path": task.get("result_snapshot_path"),
                            "result": (res_page.get("result") or {}).get("content", ""),
                            "truncated": (res_page.get("result") or {}).get("truncated", False),
                        }
                        return _tool_result(final_payload, is_error=(st not in ("completed", "partial")))
                    tick += 1
                    await self._send_progress(progress_token, float(tick), None, f"{tid} state={st}")
                    await asyncio.sleep(min(2.0, max(0.1, self.config.poll_interval_sec)))
            except asyncio.CancelledError:
                # 仅当本请求被客户端显式 notifications/cancelled 取消（绝不用全局 _eof_reached 否决已显式取消的请求！）
                if req_id is not None and req_id in self._explicitly_cancelled:
                    if not tid:
                        try:
                            sub_done = await asyncio.wait_for(asyncio.shield(submit_task), timeout=10.0)
                            if isinstance(sub_done, dict) and sub_done.get("ok") and sub_done.get("task_id"):
                                tid = str(sub_done["task_id"])
                        except Exception:
                            pass
                    if tid:
                        try:
                            await self.client.call("cancel", {"task_id": tid, "caller_id": self.caller_id}, timeout_sec=10.0)
                        except Exception:
                            pass
                raise

        raise ValueError(f"Unsupported tool: {name}")

    async def _run_item_for_response(
        self,
        req: Any,
        *,
        valid_id: Any = None,
        has_valid_id: bool = False,
        release_inflight_on_exit: bool = True,
    ) -> Optional[dict[str, Any]]:
        try:
            return await self.handle_message(req)
        except asyncio.CancelledError:
            # 仅在显式取消（非 stdin EOF 断连关闭）时回发 -32800
            if has_valid_id and valid_id in self._explicitly_cancelled:
                return {"jsonrpc": "2.0", "id": valid_id, "error": {"code": -32800, "message": "Request cancelled"}}
            return None
        finally:
            if has_valid_id and release_inflight_on_exit:
                self._inflight.pop(valid_id, None)
                self._explicitly_cancelled.discard(valid_id)

    async def _finalize_single_request(
        self,
        inner_task: asyncio.Task[Optional[dict[str, Any]]],
        *,
        valid_id: Any = None,
        has_valid_id: bool = False,
    ) -> None:
        resp: Optional[dict[str, Any]] = None
        try:
            try:
                resp = await inner_task
            except asyncio.CancelledError:
                if not inner_task.cancelled():
                    raise
                # 覆盖“任务已登记但尚未步进即被 notifications/cancelled 取消”的时序：仍回发 -32800！
                if has_valid_id and valid_id in self._explicitly_cancelled:
                    resp = {"jsonrpc": "2.0", "id": valid_id, "error": {"code": -32800, "message": "Request cancelled"}}
                else:
                    resp = None
            if resp is not None:
                await self._send_json(resp)
        finally:
            if has_valid_id:
                self._inflight.pop(valid_id, None)
                self._explicitly_cancelled.discard(valid_id)

    async def serve_streams(self, reader: asyncio.StreamReader, writer: Optional[asyncio.StreamWriter] = None) -> None:
        self._writer = writer
        self._eof_reached = False
        while True:
            try:
                raw = await reader.readline()
            except ValueError as exc:
                await self._send_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Message too large: {exc}"}})
                continue
            if not raw:
                break
            try:
                line = raw.decode("utf-8", errors="strict").strip()
            except UnicodeDecodeError as exc:
                await self._send_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Invalid UTF-8 in JSON-RPC message: {exc}"}})
                continue
            if not line:
                continue
            try:
                req = _strict_json_loads(line)
            except Exception as exc:
                await self._send_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}})
                continue

            if isinstance(req, list):
                if self._negotiated_protocol_version in BATCH_UNSUPPORTED_VERSIONS:
                    await self._send_json(
                        {
                            "jsonrpc": "2.0",
                            "id": None,
                            "error": {
                                "code": -32600,
                                "message": f"Invalid Request: JSON-RPC batching is not supported in protocolVersion {self._negotiated_protocol_version}",
                            },
                        }
                    )
                    continue
                if not req:
                    await self._send_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request: empty batch"}})
                    continue

                # 第一阶段同步在主循环创建子任务并注册 _inflight，且由 _finish_batch 统一释放 ID，
                # 彻底消除：1) 首次步进前取消丢 -32800/泄漏 ID；2) 快速成员提前释放 ID 被复用；3) initialize 阻塞后续取消行。
                seen_ids: set[Any] = set()
                batch_registered_ids: list[Any] = []
                batch_init_tasks: list[asyncio.Task[Optional[dict[str, Any]]]] = []
                ordered_entries: list[tuple[int, Any, Any, bool]] = []
                pending_non_id: list[tuple[int, Any]] = []

                for idx, item in enumerate(req):
                    if isinstance(item, dict) and "id" in item and _is_valid_jsonrpc_id(item.get("id")):
                        vid = item.get("id")
                        if vid in self._inflight or vid in seen_ids:
                            ordered_entries.append(
                                (
                                    idx,
                                    {"jsonrpc": "2.0", "id": vid, "error": {"code": -32600, "message": f"Duplicate inflight request id: {vid!r}"}},
                                    vid,
                                    False,
                                )
                            )
                            continue
                        seen_ids.add(vid)
                        it = asyncio.create_task(
                            self._run_item_for_response(
                                item,
                                valid_id=vid,
                                has_valid_id=True,
                                release_inflight_on_exit=False,
                            )
                        )
                        self._inflight[vid] = it
                        batch_registered_ids.append(vid)
                        self._all_tasks.add(it)
                        it.add_done_callback(self._all_tasks.discard)
                        if item.get("method") == "initialize":
                            batch_init_tasks.append(it)
                        ordered_entries.append((idx, it, vid, True))
                    else:
                        pending_non_id.append((idx, item))

                for idx, item in pending_non_id:
                    it = asyncio.create_task(
                        self._run_item_for_response(
                            item,
                            valid_id=None,
                            has_valid_id=False,
                            release_inflight_on_exit=False,
                        )
                    )
                    self._all_tasks.add(it)
                    it.add_done_callback(self._all_tasks.discard)
                    ordered_entries.append((idx, it, None, False))

                ordered_entries.sort(key=lambda pair: pair[0])

                async def _finish_batch(
                    entries: list[tuple[int, Any, Any, bool]],
                    reg_ids: list[Any],
                ) -> None:
                    resps: list[dict[str, Any]] = []
                    try:
                        for _idx, handle, vid, has_vid in entries:
                            if isinstance(handle, dict):
                                resps.append(handle)
                                continue
                            try:
                                r = await handle
                            except asyncio.CancelledError:
                                if not handle.cancelled():
                                    raise
                                # 覆盖批成员在首次步进前即被 notifications/cancelled 取消的时序
                                if has_vid and vid in self._explicitly_cancelled:
                                    r = {"jsonrpc": "2.0", "id": vid, "error": {"code": -32800, "message": "Request cancelled"}}
                                else:
                                    r = None
                            except BaseException:
                                r = None
                            if isinstance(r, dict):
                                resps.append(r)
                        if resps:
                            await self._send_json(resps)
                    finally:
                        # 仅在整批结果收齐并完成发包（或批任务退出）后统一释放全部批内 ID
                        for vid in reg_ids:
                            self._inflight.pop(vid, None)
                            self._explicitly_cancelled.discard(vid)

                tb = asyncio.create_task(_finish_batch(ordered_entries, batch_registered_ids))
                self._all_tasks.add(tb)
                tb.add_done_callback(self._all_tasks.discard)
                # 若批内含 initialize，仅等待 initialize 成员自身完成协商，绝不阻塞读循环等待同批慢请求！
                for init_t in batch_init_tasks:
                    try:
                        await init_t
                    except BaseException:
                        pass
                continue

            # 通知优先即时生效（特别是 notifications/cancelled 需立即取消 _inflight）
            if isinstance(req, dict) and "id" not in req and req.get("method") == "notifications/cancelled":
                await self.handle_message(req)
                continue

            # 并发调度前先校验 id 合法性与去重（防止数组/对象/null/小数 id 问题！）
            req_id = req.get("id") if isinstance(req, dict) else None
            if isinstance(req, dict) and "id" in req and not _is_valid_jsonrpc_id(req_id):
                await self._send_json(
                    {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request: id must be string or integer (not null/float/bool/array/object)"}}
                )
                continue
            if isinstance(req, dict) and "id" in req and req_id in self._inflight:
                await self._send_json(
                    {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32600, "message": f"Duplicate inflight request id: {req_id!r}"}}
                )
                continue

            has_valid_id = isinstance(req, dict) and ("id" in req) and _is_valid_jsonrpc_id(req_id)
            inner_t = asyncio.create_task(
                self._run_item_for_response(
                    req,
                    valid_id=req_id,
                    has_valid_id=has_valid_id,
                    release_inflight_on_exit=False,
                )
            )
            self._all_tasks.add(inner_t)
            inner_t.add_done_callback(self._all_tasks.discard)
            if has_valid_id:
                self._inflight[req_id] = inner_t
            outer_t = asyncio.create_task(
                self._finalize_single_request(inner_t, valid_id=req_id, has_valid_id=has_valid_id)
            )
            self._all_tasks.add(outer_t)
            outer_t.add_done_callback(self._all_tasks.discard)
            if has_valid_id and isinstance(req, dict) and req.get("method") == "initialize":
                await outer_t

        # stdin EOF：先等待已入队的轻量请求完成并回包（兼容批量管道输入），
        # 超时仍未结束的仅结束本地等待协程，绝不触发 Daemon 任务取消！
        self._eof_reached = True
        pending = [t for t in list(self._all_tasks) if not t.done()]
        if pending:
            _done, still_pending = await asyncio.wait(pending, timeout=2.0)
            for t in still_pending:
                t.cancel()
            if still_pending:
                await asyncio.gather(*still_pending, return_exceptions=True)

    async def serve_stdio(self) -> None:
        loop = asyncio.get_running_loop()
        reader = asyncio.StreamReader(limit=MAX_IPC_LINE_BYTES)
        protocol = asyncio.StreamReaderProtocol(reader)
        await loop.connect_read_pipe(lambda: protocol, sys.stdin.buffer)
        await self.serve_streams(reader, writer=None)


def main() -> int:
    cfg = AgentConfig.load()
    server = AsyncMcpServer(cfg)
    try:
        asyncio.run(server.serve_stdio())
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
