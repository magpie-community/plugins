"""Codex app-server JSON-RPC 与标题路由：CLI RPC 或桌面本地工具桥接。"""

import json
import os
import queue
import shutil
import subprocess
import threading
import time
from pathlib import Path

CLIENT_INFO = {"name": "codex-smart-title", "title": "codex-smart-title", "version": "0.3.0"}
DEFAULT_RPC_TIMEOUT = 25


class RpcError(RuntimeError):
    pass


class RpcDisconnected(RpcError):
    """The stdio peer closed the connection."""


class RpcResponseError(RpcError):
    def __init__(self, method, error):
        self.detail = error.get("message", "") if isinstance(error, dict) else ""
        super().__init__("%s: %s" % (method, json.dumps(error, ensure_ascii=False)[:300]))


def codex_bin():
    candidates = [
        os.environ.get("CODEX_BIN"),
        os.environ.get("CODEX_CLI_PATH"),
    ]
    if os.name == "nt":
        candidates.extend(["codex.exe", "codex.cmd", "codex.bat", "codex"])
    else:
        candidates.append("codex")
    for candidate in candidates:
        if not candidate:
            continue
        p = Path(candidate)
        if p.is_file():
            if os.name == "nt" and p.suffix.lower() not in (".exe", ".cmd", ".bat", ".com"):
                for ext in (".exe", ".cmd", ".bat"):
                    alt = p.with_suffix(ext)
                    if alt.is_file():
                        return str(alt)
                continue
            return str(p)
        found = shutil.which(candidate)
        if found:
            fp = Path(found)
            if os.name == "nt" and fp.suffix.lower() not in (".exe", ".cmd", ".bat", ".com"):
                for ext in (".exe", ".cmd", ".bat"):
                    alt = fp.with_suffix(ext)
                    if alt.is_file():
                        return str(alt)
                continue
            return str(fp)
    raise RpcError("找不到可执行的 Codex CLI；检查 PATH、CODEX_BIN 或 CODEX_CLI_PATH")


def codex_argv():
    binary = codex_bin()
    args = ["app-server", "--disable", "plugins", "--disable", "hooks"]
    if os.name == "nt" and Path(binary).suffix.lower() in (".cmd", ".bat"):
        return ["cmd.exe", "/c", binary, *args]
    return [binary, *args]


class AppServer:
    """顺序请求共享一个阶段的时间预算。"""

    def __init__(self, timeout=DEFAULT_RPC_TIMEOUT, argv=None):
        self.timeout = timeout
        self.argv = argv
        self.proc = None
        self.reader = None
        self.responses = queue.Queue()
        self.turn_events = queue.Queue()
        self.send_lock = threading.Lock()
        self.next_id = 0

    def reset_deadline(self, timeout=DEFAULT_RPC_TIMEOUT):
        self.deadline = time.monotonic() + timeout
        return self.deadline

    def __enter__(self):
        self.reset_deadline(self.timeout)
        try:
            popen_kwargs = {
                "stdin": subprocess.PIPE,
                "stdout": subprocess.PIPE,
                "stderr": subprocess.DEVNULL,
                "text": True,
                "encoding": "utf-8",
                "bufsize": 1,
            }
            if os.name == "nt":
                popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            self.proc = subprocess.Popen(
                self.argv or codex_argv(),
                **popen_kwargs,
            )
            self.reader = threading.Thread(target=self._read, daemon=True)
            self.reader.start()
            self.call("initialize", {"clientInfo": CLIENT_INFO,
                                     "capabilities": {"experimentalApi": True}})
            self._send({"method": "initialized", "params": {}})
            return self
        except Exception as exc:
            self.close()
            if isinstance(exc, RpcError):
                raise
            raise RpcError("app-server 启动失败: %s" % exc) from exc

    def __exit__(self, *_exc):
        self.close()

    def close(self):
        if self.proc is None:
            return
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
        except (OSError, ValueError):
            pass
        for action, timeout in ((None, 0.2), ("terminate", 0.5), ("kill", 1)):
            try:
                if action and self.proc.poll() is None:
                    getattr(self.proc, action)()
                if action != "kill":
                    timeout = min(timeout, max(0, self.deadline - time.monotonic()))
                self.proc.wait(timeout=timeout)
                break
            except subprocess.TimeoutExpired:
                continue
            except ProcessLookupError:
                self.proc.wait(timeout=1)
                break
        if self.reader:
            self.reader.join(timeout=1)
        if self.proc.stdout and (not self.reader or not self.reader.is_alive()):
            self.proc.stdout.close()

    def _read(self):
        try:
            for line in self.proc.stdout:
                try:
                    message = json.loads(line)
                except (ValueError, TypeError):
                    continue
                if not isinstance(message, dict):
                    continue
                if "id" in message and "method" in message:
                    self._send({"id": message["id"], "error": {"code": -32601, "message": "Unsupported request"}})
                elif type(message.get("id")) is int:
                    self.responses.put(message)
                elif message.get("method") in ("item/completed", "turn/completed"):
                    self.turn_events.put(message)
        except (OSError, UnicodeError, ValueError, RpcError):
            pass
        finally:
            self.responses.put(None)
            self.turn_events.put(None)

    def _send(self, message):
        try:
            with self.send_lock:
                self.proc.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
                self.proc.stdin.flush()
        except (OSError, ValueError) as exc:
            raise RpcDisconnected("app-server 连接已关闭") from exc

    def _receive(self, mailbox, method, deadline, *, still_needed=None):
        while True:
            if still_needed is not None and not still_needed():
                return None
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise RpcError("app-server 请求超时: " + method)
            try:
                message = mailbox.get(timeout=remaining if still_needed is None else min(0.5, remaining))
                break
            except queue.Empty:
                continue
        if message is None:
            mailbox.put(None)
            raise RpcDisconnected("app-server 在响应前退出: " + method)
        return message

    def call(self, method, params=None, *, timeout=None):
        self.next_id += 1
        rid = self.next_id
        now = time.monotonic()
        deadline = self.deadline if timeout is None else min(self.deadline, now + timeout)
        if now >= deadline:
            raise RpcError("app-server 请求超时: " + method)
        self._send({"method": method, "id": rid, "params": params or {}})
        while True:
            response = self._receive(self.responses, method, deadline)
            if response["id"] != rid:
                continue
            if "error" in response:
                raise RpcResponseError(method, response["error"])
            if "result" not in response:
                raise RpcError("app-server 响应缺少 result: " + method)
            return response["result"]

    def read_thread(self, thread_id):
        ready_by = min(self.deadline, time.monotonic() + 10)
        pause = 0.1
        while True:
            try:
                result = self.call("thread/read", {"threadId": thread_id, "includeTurns": False})
                break
            except RpcResponseError as exc:
                detail = (exc.detail or "").lower()
                if not (detail.startswith("thread not loaded") or detail.startswith("thread not found")):
                    raise
                remaining = ready_by - time.monotonic()
                if remaining <= 0:
                    raise
                time.sleep(min(pause, remaining))
                pause = min(0.5, pause * 2)
        thread = result.get("thread") if isinstance(result, dict) else None
        if not isinstance(thread, dict) or thread.get("id") != thread_id:
            raise RpcError("thread/read 返回无效的 thread")
        if thread.get("name") is not None and not isinstance(thread["name"], str):
            raise RpcError("thread/read 返回无效的 name")
        return thread

    def read_name(self, thread_id):
        return self.read_thread(thread_id).get("name") or None

    def set_name(self, thread_id, name, turn_id=None):
        if not isinstance(name, str) or not name.strip():
            raise ValueError("empty title")
        from codex_desktop import DesktopTitleError, available, set_title
        if available():
            try:
                return set_title(thread_id, name, turn_id)
            except DesktopTitleError as exc:
                # Do not silently persist through another server: Desktop would
                # again display its stale title until a restart.
                raise RpcError(str(exc)) from exc
        self.call("thread/name/set", {"threadId": thread_id, "name": name})
        return "app-server"

    def _fork_at_turn(self, source, turn_id, model):
        cwd = source.get("cwd")
        result = self.call("config/read", {"cwd": cwd, "includeLayers": False})
        settings = result.get("config") if isinstance(result, dict) else None
        servers = settings.get("mcp_servers", {}) if isinstance(settings, dict) else None
        if not isinstance(servers, dict):
            raise RpcError("Cannot read the fork's MCP configuration")
        config = {"features." + flag: False for flag in (
            "hooks", "plugins", "apps", "goals", "enable_fanout", "multi_agent_v2",
            "code_mode", "code_mode_only", "shell_tool", "unified_exec", "image_generation",
            "request_permissions_tool", "standalone_web_search", "shell_snapshot",
        )}
        config.update({"agents.enabled": False, "web_search": "disabled",
                       "mcp_servers": {name: {"enabled": False} for name in servers}})
        params = {"threadId": source["id"], "lastTurnId": turn_id, "ephemeral": True,
                  "excludeTurns": True, "approvalPolicy": "never", "permissions": ":read-only",
                  "runtimeWorkspaceRoots": [], "config": config, "cwd": cwd,
                  "model": model or source.get("model"), "modelProvider": source.get("modelProvider")}
        ready_by = min(self.deadline, time.monotonic() + 20)
        pause = 0.05
        while True:
            try:
                result = self.call("thread/fork", params)
                break
            except RpcResponseError as exc:
                if exc.detail not in ("turn not found: " + turn_id,
                                      "lastTurnId '%s' identifies an in-progress turn" % turn_id):
                    raise
                remaining = ready_by - time.monotonic()
                if remaining <= 0:
                    raise
                time.sleep(min(pause, remaining))
                pause = min(0.5, pause * 2)
        child = result.get("thread") if isinstance(result, dict) else None
        if (not isinstance(child, dict) or child.get("ephemeral") is not True
                or child.get("forkedFromId") != source["id"]
                or not isinstance(child.get("id"), str) or not child["id"] or child["id"] == source["id"]):
            raise RpcError("Codex did not return an ephemeral fork of the requested thread")
        return child["id"], result.get("sandbox")

    def generate_title(self, source, turn_id, model, prompt, *, still_needed, effort=None):
        if not still_needed():
            return None
        child, sandbox = self._fork_at_turn(source, turn_id, model)
        try:
            if not isinstance(sandbox, dict) or sandbox.get("type") != "readOnly":
                raise RpcError("Title fork did not start with read-only permissions")
            if not still_needed():
                return None
            turn_effort = effort if effort else source.get("reasoningEffort")
            result = self.call("turn/start", {
                "threadId": child,
                "input": [{"type": "text", "text": prompt}],
                "effort": turn_effort,
                "environments": [],
            })
            turn = result.get("turn") if isinstance(result, dict) else None
            if not isinstance(turn, dict) or not isinstance(turn.get("id"), str) or not turn["id"]:
                raise RpcError("turn/start returned no title turn")
            text = ""
            while True:
                event = self._receive(self.turn_events, "title turn", self.deadline, still_needed=still_needed)
                if event is None:
                    try:
                        self.call("turn/interrupt", {"threadId": child, "turnId": turn["id"]}, timeout=1)
                    except RpcError:
                        pass
                    return None
                data = event.get("params")
                if not isinstance(data, dict) or data.get("threadId") != child:
                    continue
                if event["method"] == "turn/completed":
                    done = data.get("turn")
                    if isinstance(done, dict) and done.get("id") == turn["id"]:
                        if done.get("status") != "completed":
                            raise RpcError("Title turn did not complete")
                        return text
                elif data.get("turnId") == turn["id"]:
                    item = data.get("item")
                    if (isinstance(item, dict) and item.get("type") == "agentMessage"
                            and item.get("phase") in (None, "final_answer")):
                        text = item.get("text") or ""
        finally:
            try:
                self.call("thread/unsubscribe", {"threadId": child}, timeout=1)
            except RpcError:
                pass
