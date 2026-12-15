"""GeminiAgent 统一命令行入口（全子命令支持 --json 结构化输出）。"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any, Optional

from gemini_agent import __version__
from gemini_agent.config import AgentConfig
from gemini_agent.daemon import DaemonClient, SupervisorDaemon
from gemini_agent.models import ExitCode, IsolationMode, ToolApprovalMode

try:
    from gemini_agent.setup_agent import configure_agents as _configure_agents
except ImportError:
    _configure_agents = None  # type: ignore[assignment]


def _emit(payload: dict[str, Any], *, as_json: bool) -> None:
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return
    if not payload.get("ok", True):
        print(f"错误 (code={payload.get('code', 1)}): {payload.get('error', '未知错误')}", file=sys.stderr)
        return
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _read_brief(brief_arg: Optional[str], brief_text: Optional[str]) -> str:
    if brief_text is not None:
        return brief_text
    if brief_arg:
        p = Path(brief_arg).expanduser().resolve()
        return p.read_text(encoding="utf-8")
    raise ValueError("必须提供 --brief <文件> 或 --brief-text <内容>")


async def _run_async(args: argparse.Namespace) -> int:
    cfg = AgentConfig.load(args.state_dir or None)
    client = DaemonClient(cfg)
    caller_id = args.caller_id or os.environ.get("GEMINI_AGENT_CALLER_ID", "").strip() or "cli"

    cmd = args.command
    if cmd == "daemon":
        if args.daemon_action == "run":
            d = SupervisorDaemon(cfg)
            await d.serve_forever()
            return 0
        if args.daemon_action == "start":
            await client.ensure_running()
            info = await client.ping()
            _emit({"ok": info is not None, "code": 0 if info else 1, "daemon": info}, as_json=args.json)
            return 0 if info else 1
        if args.daemon_action == "stop":
            ping = await client.ping()
            if ping is None:
                _emit({"ok": True, "code": 0, "message": "守护进程未运行"}, as_json=args.json)
                return 0
            resp = await client.call("shutdown", {}, auto_start=False)
            _emit(resp, as_json=args.json)
            return 0 if resp.get("ok") else 1
        if args.daemon_action == "status":
            ping = await client.ping()
            _emit({"ok": ping is not None, "code": 0 if ping else 1, "running": ping is not None, "info": ping}, as_json=args.json)
            return 0 if ping else 1

    if cmd == "doctor":
        # doctor 允许直接通过守护进程或无侵入进程内执行（不拉常驻）
        ping = await client.ping(timeout_sec=1.0)
        if ping is not None:
            resp = await client.call("doctor", {}, auto_start=False)
        else:
            from gemini_agent.scheduler import TaskScheduler

            sched = TaskScheduler(cfg)
            resp = await sched.doctor()
            await sched.shutdown()
        _emit(resp, as_json=args.json)
        return 0 if resp.get("ok") else 1

    if cmd == "submit":
        try:
            text = _read_brief(args.brief, args.brief_text)
        except Exception as exc:
            _emit({"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": str(exc)}, as_json=args.json)
            return int(ExitCode.INVALID_ARGS)
        resp = await client.call(
            "submit",
            {
                "project_dir": args.dir,
                "brief_text": text,
                "caller_id": caller_id,
                "timeout_sec": args.timeout * 60.0,
                "reserve_sec": args.reserve * 60.0,
                "isolation": args.isolation,
                "allow_dirty_base": args.allow_dirty_base,
                "conv_id": args.conv_id or "",
                "auto_cleanup_worktree": not args.keep_worktree,
                "enable_quality_gate": args.quality_gate,
            },
        )
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "run":
        try:
            text = _read_brief(args.brief, args.brief_text)
        except Exception as exc:
            _emit({"ok": False, "code": int(ExitCode.INVALID_ARGS), "error": str(exc)}, as_json=args.json)
            return int(ExitCode.INVALID_ARGS)
        sub = await client.call(
            "submit",
            {
                "project_dir": args.dir,
                "brief_text": text,
                "caller_id": caller_id,
                "timeout_sec": args.timeout * 60.0,
                "reserve_sec": args.reserve * 60.0,
                "isolation": args.isolation,
                "allow_dirty_base": args.allow_dirty_base,
                "conv_id": args.conv_id or "",
                "auto_cleanup_worktree": not args.keep_worktree,
                "enable_quality_gate": args.quality_gate,
            },
        )
        if not sub.get("ok"):
            _emit(sub, as_json=args.json)
            return int(sub.get("code", 1))
        tid = str(sub["task_id"])
        waited = await client.call(
            "wait_task",
            {"task_id": tid, "caller_id": caller_id},
            timeout_sec=args.timeout * 60.0 + 30.0,
        )
        if not waited.get("ok") or not isinstance(waited.get("task"), dict):
            err_code = int(waited.get("code") or ExitCode.INTERNAL_ERROR)
            if err_code == 0:
                err_code = int(ExitCode.INTERNAL_ERROR)
            out_err = {
                "ok": False,
                "code": err_code,
                "task_id": tid,
                "error": waited.get("error") or "等待任务终态失败",
            }
            _emit(out_err, as_json=args.json)
            return err_code

        task_obj = waited["task"]
        res = await client.call(
            "get_result",
            {"task_id": tid, "caller_id": caller_id, "offset_chars": 0, "max_chars": 65536},
        )
        state_val = str(task_obj.get("state") or "")
        is_ok = state_val in ("completed", "partial") and bool(res.get("ok", False))
        exit_c = int(task_obj.get("exit_code") if task_obj.get("exit_code") is not None else (0 if is_ok else int(ExitCode.INTERNAL_ERROR)))
        if not is_ok and exit_c == 0:
            exit_c = int(res.get("code") or ExitCode.INTERNAL_ERROR) or int(ExitCode.INTERNAL_ERROR)
        combined = {
            "ok": is_ok,
            "code": exit_c,
            "task": task_obj,
            "result": res.get("result"),
            "error": task_obj.get("error") or ("" if res.get("ok") else res.get("error")),
        }
        _emit(combined, as_json=args.json)
        return exit_c

    if cmd == "status":
        if args.task_id:
            resp = await client.call("get_task", {"task_id": args.task_id, "caller_id": caller_id})
        elif args.all_callers:
            resp = await client.call(
                "admin_list_tasks",
                {"include_terminal": args.all, "limit": args.limit},
            )
        else:
            resp = await client.call(
                "list_tasks",
                {"caller_id": caller_id, "include_terminal": args.all, "limit": args.limit},
            )
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "result":
        resp = await client.call(
            "get_result",
            {
                "task_id": args.task_id,
                "caller_id": caller_id,
                "offset_chars": args.offset,
                "max_chars": args.max_chars,
                "include_patch": args.include_patch,
            },
        )
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "cancel":
        resp = await client.call("cancel", {"task_id": args.task_id, "caller_id": caller_id})
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "prepare-pool":
        resp = await client.call(
            "prepare_pool",
            {"project_dir": args.project, "count": args.count, "name": args.name or ""},
            timeout_sec=120.0 * max(1, args.count),
        )
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "rename-slot":
        resp = await client.call(
            "rename_slot",
            {
                "conv_id": args.conv_id,
                "name": args.name,
                "account_alias": args.account or "",
            },
            timeout_sec=45.0,
        )
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "pool-status":
        resp = await client.call("pool_status", {"project_dir": args.project or None})
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "pool-reset-quarantine":
        resp = await client.call("reset_quarantine", {"account_alias": args.account, "conv_id": args.conv_id})
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "policy":
        if args.policy_action == "get":
            resp = await client.call("policy_get", {"project_dir": args.project})
        else:
            resp = await client.call(
                "policy_set",
                {
                    "project_dir": args.project,
                    "mode": args.mode,
                    "allowed_tools": args.allow_tool or [],
                    "force_allow_unsafe": args.force_allow_unsafe,
                },
            )
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "guardrails":
        if args.guardrails_action == "reset":
            resp = await client.call("guardrails_reset", {})
        else:
            resp = await client.call("guardrails_status", {})
        _emit(resp, as_json=args.json)
        return int(resp.get("code", 0 if resp.get("ok") else 1))

    if cmd == "setup-agent" and _configure_agents is not None:
        resp = _configure_agents(args.agent, dry_run=args.dry_run, uninstall=args.uninstall)
        _emit(resp, as_json=args.json)
        return 0 if resp.get("ok") else 1

    return int(ExitCode.INVALID_ARGS)


def build_parser() -> argparse.ArgumentParser:
    # 共享全局参数：允许写在子命令前或子命令后（如 `gemini-agent doctor --json` 或 `gemini-agent --json doctor`）
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--state-dir", default=argparse.SUPPRESS, help="覆盖默认私有状态目录")
    common.add_argument("--caller-id", default=argparse.SUPPRESS, help="显式调用者身份（跨调用者隔离）")
    common.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="以 JSON 格式输出")

    p = argparse.ArgumentParser(prog="gemini-agent", description="Strict-background macOS Gemini.app subagent engine")
    p.add_argument("--version", action="version", version=f"gemini-agent {__version__}")
    p.add_argument("--state-dir", default="", help="覆盖默认私有状态目录")
    p.add_argument("--caller-id", default="", help="显式调用者身份（跨调用者隔离）")
    p.add_argument("--json", action="store_true", help="以 JSON 格式输出")

    sub = p.add_subparsers(dest="command", required=True)

    for name in ("submit", "run"):
        sp = sub.add_parser(name, parents=[common], help="异步提交任务" if name == "submit" else "同步提交并等待完成")
        sp.add_argument("--dir", required=True, help="目标项目绝对路径")
        sp.add_argument("--brief", help="任务书 Markdown 文件路径")
        sp.add_argument("--brief-text", help="直接传入任务书文本")
        sp.add_argument("--conv-id", default="", help="已有会话 ID（用于同项目追问）")
        sp.add_argument("--timeout", type=float, default=15.0, help="总超时（分钟），默认 15")
        sp.add_argument("--reserve", type=float, default=0.0, help="完成后保留槽位分钟数，默认 0")
        sp.add_argument("--isolation", choices=[m.value for m in IsolationMode], default="none")
        sp.add_argument("--allow-dirty-base", action="store_true", help="worktree 模式下允许基于脏主仓 HEAD 创建")
        sp.add_argument("--keep-worktree", action="store_true", help="完成后保留工作树不自动清理")
        sp.add_argument("--quality-gate", action="store_true", help="启用五段式交付质量门禁")

    sp_st = sub.add_parser("status", parents=[common], help="查看任务状态")
    sp_st.add_argument("--task-id", default="", help="指定任务 ID")
    sp_st.add_argument("--all", action="store_true", help="包含已结束历史任务")
    sp_st.add_argument("--all-callers", action="store_true", help="查看全部调用者（仅本地排障）")
    sp_st.add_argument("--limit", type=int, default=50)

    sp_res = sub.add_parser("result", parents=[common], help="分页读取已结束任务的不可变结果快照")
    sp_res.add_argument("--task-id", required=True)
    sp_res.add_argument("--offset", type=int, default=0)
    sp_res.add_argument("--max-chars", type=int, default=32768)
    sp_res.add_argument("--include-patch", action="store_true")

    sp_can = sub.add_parser("cancel", parents=[common], help="取消指定任务")
    sp_can.add_argument("--task-id", required=True)

    sp_prep = sub.add_parser("prepare-pool", parents=[common], help="显式维护命令：为指定项目预建专属后台槽位")
    sp_prep.add_argument("--project", required=True, help="目标项目目录")
    sp_prep.add_argument("--count", type=int, default=1)
    sp_prep.add_argument("--name", default="", help="自定义侧边栏会话名称（留空则自动命名为 [GA] <项目名>）")

    sp_ren = sub.add_parser("rename-slot", parents=[common], help="显式维护命令：重命名指定槽位在 Gemini.app 侧边栏中的显示名称")
    sp_ren.add_argument("--conv-id", required=True, help="目标槽位会话 ID（如 sidebar.conversation.c_...）")
    sp_ren.add_argument("--name", required=True, help="新的侧边栏显示名称（如 [GA] MyProject）")
    sp_ren.add_argument("--account", default="", help="槽位所属账号别名（留空则自动使用当前活跃账号）")

    sp_ps = sub.add_parser("pool-status", parents=[common], help="查看会话槽位池状态")
    sp_ps.add_argument("--project", default="")

    sp_rq = sub.add_parser("pool-reset-quarantine", parents=[common], help="人工核实后解除被隔离的槽位")
    sp_rq.add_argument("--account", required=True)
    sp_rq.add_argument("--conv-id", required=True)

    sp_pol = sub.add_parser("policy", parents=[common], help="管理用户私有状态目录中的项目工具确认策略")
    pol_sub = sp_pol.add_subparsers(dest="policy_action", required=True)
    pol_get = pol_sub.add_parser("get", parents=[common])
    pol_get.add_argument("--project", required=True)
    pol_set = pol_sub.add_parser("set", parents=[common])
    pol_set.add_argument("--project", required=True)
    pol_set.add_argument("--mode", choices=[m.value for m in ToolApprovalMode], required=True)
    pol_set.add_argument("--allow-tool", action="append", default=[])
    pol_set.add_argument("--force-allow-unsafe", action="store_true")

    sp_gr = sub.add_parser("guardrails", parents=[common], help="查看或重置反刷量护栏与熔断器")
    sp_gr.add_argument("guardrails_action", choices=["status", "reset"])

    sp_dm = sub.add_parser("daemon", parents=[common], help="管理独立本地任务托管守护进程")
    sp_dm.add_argument("daemon_action", choices=["run", "start", "stop", "status"])

    sub.add_parser("doctor", parents=[common], help="纯只读环境与观测器体检")

    if _configure_agents is not None:
        sp_sa = sub.add_parser("setup-agent", parents=[common], help="幂等接入本机 AI 宿主 MCP（自动备份，支持预览与回滚）")
        sp_sa.add_argument("--agent", action="append", required=True, choices=["all", "antigravity", "claude", "codex", "cursor"])
        sp_sa.add_argument("--dry-run", action="store_true")
        sp_sa.add_argument("--uninstall", action="store_true")

    return p


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return asyncio.run(_run_async(args))
    except KeyboardInterrupt:
        return int(ExitCode.CANCELLED)


if __name__ == "__main__":
    raise SystemExit(main())
