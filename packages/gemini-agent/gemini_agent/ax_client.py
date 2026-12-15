"""Swift AX 助手编译、并发安全替换、哈希/架构校验与结构化 JSON 调用封装。"""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Optional

from gemini_agent.config import AgentConfig, atomic_write_bytes, ensure_private_dir
from gemini_agent.models import ExitCode, RunPolicy

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
NATIVE_DIR = PACKAGE_ROOT / "native"
DEFAULT_HELPER_BIN = PACKAGE_ROOT / "bin" / "gemini-agent-ax"
SWIFT_SOURCES = (
    "Models.swift",
    "AccountAndFolders.swift",
    "AXCore.swift",
    "WindowAndSidebar.swift",
    "Submission.swift",
    "PolicyAndConfirm.swift",
    "Main.swift",
)

_MACOS_TOOLCHAIN_SWIFTC_CANDIDATES = (
    "/var/db/xcode_select_link/usr/bin/swiftc",
    "/Library/Developer/CommandLineTools/usr/bin/swiftc",
    "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
    "/Applications/Xcode.app/Contents/Developer/usr/bin/swiftc",
)


def resolve_working_swiftc() -> Optional[str]:
    """解析真正可用的 swiftc 路径（避免未安装 Xcode CLT 时 /usr/bin/swiftc xcselect 占位桩假阳性并触发系统弹窗）。"""
    swiftc = shutil.which("swiftc")
    if not swiftc:
        return None
    if sys.platform != "darwin" or os.path.normpath(swiftc) != "/usr/bin/swiftc":
        return swiftc
    dev_dir = os.environ.get("DEVELOPER_DIR", "").strip()
    if dev_dir:
        cand = Path(dev_dir) / "usr" / "bin" / "swiftc"
        cand_tc = Path(dev_dir) / "Toolchains" / "XcodeDefault.xctoolchain" / "usr" / "bin" / "swiftc"
        if cand.is_file() or cand_tc.is_file():
            return swiftc
    for raw_cand in _MACOS_TOOLCHAIN_SWIFTC_CANDIDATES:
        if os.path.isfile(raw_cand):
            return swiftc
    return None


def compute_native_source_digest() -> str:
    h = hashlib.sha256()
    for name in SWIFT_SOURCES:
        p = NATIVE_DIR / name
        if p.is_file():
            h.update(name.encode("utf-8"))
            h.update(b"\x00")
            h.update(p.read_bytes())
            h.update(b"\x00")
    return h.hexdigest()


def _matches_host_arch(binary: Path) -> bool:
    host_arch = platform.machine()
    lipo = shutil.which("lipo")
    if not host_arch or not lipo:
        return True
    try:
        res = subprocess.run([lipo, "-archs", str(binary)], capture_output=True, text=True, timeout=5)
        return res.returncode == 0 and (host_arch in res.stdout.split())
    except Exception:
        return True


def _is_quarantined(binary: Path) -> bool:
    xattr = shutil.which("xattr")
    if not xattr:
        return False
    try:
        res = subprocess.run([xattr, "-p", "com.apple.quarantine", str(binary)], capture_output=True, text=True, timeout=5)
        return res.returncode == 0
    except Exception:
        return False


class AXClient:
    """对原生 gemini-agent-ax 二进制的强类型封装。"""

    def __init__(self, config: AgentConfig):
        self.config = config
        self._bg_proc: Optional[subprocess.Popen[bytes]] = None

    def _target_binary_path(self) -> Path:
        if self.config.helper_bin_override is not None:
            return self.config.helper_bin_override
        return self.config.state_dir / "bin" / "gemini-agent-ax"

    def _build_status_path(self) -> Path:
        return self.config.state_dir / "build-status.json"

    def _write_build_status(
        self,
        state: str,
        *,
        error: str = "",
        reason: str = "",
        pid: Optional[int] = None,
    ) -> None:
        payload: dict[str, Any] = {
            "state": state,
            "updated_at": round(time.time(), 3),
        }
        if state == "building":
            payload["started_at"] = payload["updated_at"]
        if pid is not None:
            payload["pid"] = int(pid)
        if reason:
            payload["reason"] = reason
        if error:
            payload["error"] = error
        try:
            atomic_write_bytes(
                self._build_status_path(),
                (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"),
                mode=0o600,
                private_parent=True,
            )
        except Exception:
            pass

    @staticmethod
    def _is_pid_alive(pid: Any) -> bool:
        if not isinstance(pid, int) or pid <= 1:
            return False
        # 若该 PID 是当前进程的直接子进程且已退出，非阻塞回收其僵尸态并立即判定为已终止
        try:
            wpid, _ = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                return False
        except ChildProcessError:
            pass
        except OSError:
            pass
        try:
            os.kill(pid, 0)
            return True
        except PermissionError:
            return True
        except OSError:
            return False

    def read_build_status(self) -> Optional[dict[str, Any]]:
        """只读读取私有 state_dir 下的原生助手编译状态（顺带回收本实例持有的已退出后台编译子进程）。"""
        if self._bg_proc is not None:
            try:
                self._bg_proc.poll()
            except Exception:
                pass
        p = self._build_status_path()
        if not p.is_file() or p.is_symlink():
            return None
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            return None
        if not isinstance(data, dict):
            return None
        if data.get("state") == "building":
            if "pid" in data:
                data["process_alive"] = self._is_pid_alive(data.get("pid"))
            elif self._bg_proc is not None:
                data["process_alive"] = self._bg_proc.poll() is None
        return data

    def is_binary_ready(self) -> bool:
        """零副作用快速检查私有 state_dir 下的原生助手二进制是否已就绪且哈希匹配。"""
        if self.config.helper_bin_override is not None:
            return self.config.helper_bin_override.is_file()
        target = self._target_binary_path()
        if not target.is_file() or target.is_symlink():
            return False
        if not _matches_host_arch(target) or _is_quarantined(target):
            return False
        df = target.with_suffix(".sha256")
        if not df.is_file() or df.is_symlink():
            return False
        try:
            return df.read_text(encoding="utf-8").strip() == compute_native_source_digest()
        except OSError:
            return False

    def spawn_background_build(self) -> dict[str, Any]:
        """启动受 flock 单实例锁保护的后台编译进程，防止首次冷模块缓存在 55s 工具超时下中断。"""
        if self.is_binary_ready():
            return {"started": False, "ready": True}
        if not resolve_working_swiftc():
            msg = "Xcode Command Line Tools (swiftc) not found. Install it by running: xcode-select --install"
            self._write_build_status("failed", reason="missing_swiftc", error=msg)
            return {"started": False, "ready": False, "failed": True, "reason": "missing_swiftc", "error": msg}

        cur_status = self.read_build_status()
        if cur_status and cur_status.get("state") == "building":
            started_at = float(cur_status.get("started_at") or cur_status.get("updated_at") or 0.0)
            if cur_status.get("process_alive") is True and (time.time() - started_at) < 310.0:
                return {"started": True, "ready": False, "already_running": True, "pid": cur_status.get("pid")}

        ensure_private_dir(self.config.state_dir, 0o700)
        # 必须在 Popen 之前写入初始 building 状态，由子进程接管更新 pid/ready/failed，绝不在 Popen 之后覆盖子进程状态！
        self._write_build_status("building")
        env = os.environ.copy()
        pkg_root = str(PACKAGE_ROOT)
        existing_pp = env.get("PYTHONPATH", "")
        if existing_pp:
            parts = [p for p in existing_pp.split(os.pathsep) if p]
            if pkg_root not in parts:
                env["PYTHONPATH"] = os.pathsep.join([pkg_root, *parts])
        else:
            env["PYTHONPATH"] = pkg_root
        env["GEMINI_AGENT_STATE_DIR"] = str(self.config.state_dir)
        bg_code = (
            "import os; "
            "from gemini_agent.ax_client import AXClient; "
            "from gemini_agent.config import AgentConfig; "
            "ax = AXClient(AgentConfig.load()); "
            "\ntry:\n"
            "    ax._write_build_status('building', pid=os.getpid())\n"
            "    ax.ensure_binary()\n"
            "except Exception as exc:\n"
            "    ax._write_build_status('failed', reason='compile_failed', error=str(exc), pid=os.getpid())\n"
            "    raise\n"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", bg_code],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            env=env,
        )
        self._bg_proc = proc
        return {"started": True, "ready": False, "pid": proc.pid}

    def ensure_binary(self) -> Path:
        if self.config.helper_bin_override is not None:
            return self.config.helper_bin_override

        expected_digest = compute_native_source_digest()

        def _up_to_date(target: Path) -> bool:
            if not target.is_file() or target.is_symlink():
                return False
            if not _matches_host_arch(target):
                return False
            if _is_quarantined(target):
                return False
            df = target.with_suffix(".sha256")
            if df.is_file() and not df.is_symlink():
                try:
                    return df.read_text(encoding="utf-8").strip() == expected_digest
                except OSError:
                    return False
            return False

        # 安全红线：编译缓存与生成的 Mach-O 二进制一律严格隔离在用户私有 state_dir (0700) 内，
        # 绝不使用公共 /tmp 模块缓存，也绝不向已安装的包目录写入可执行文件。
        ensure_private_dir(self.config.state_dir, 0o700)
        bin_dir = self.config.state_dir / "bin"
        ensure_private_dir(bin_dir, 0o700)
        bin_path = bin_dir / "gemini-agent-ax"
        if _up_to_date(bin_path):
            return bin_path

        digest_file = bin_path.with_suffix(".sha256")
        mod_cache = self.config.state_dir / "swift-module-cache"

        ensure_private_dir(self.config.build_lock_path.parent, 0o700)
        with self.config.build_lock_path.open("a+") as lf:
            fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
            try:
                if _up_to_date(bin_path):
                    self._write_build_status("ready")
                    return bin_path
                swiftc = resolve_working_swiftc()
                if not swiftc:
                    msg = "Xcode Command Line Tools (swiftc) not found. Install it by running: xcode-select --install"
                    self._write_build_status("failed", reason="missing_swiftc", error=msg)
                    raise RuntimeError(msg)
                self._write_build_status("building", pid=os.getpid())
                ensure_private_dir(bin_dir, 0o700)
                ensure_private_dir(mod_cache, 0o700)
                fd, tmp_name = tempfile.mkstemp(prefix=".gemini-agent-ax.", suffix=".tmp", dir=str(bin_dir))
                os.close(fd)
                tmp_bin = Path(tmp_name)
                try:
                    src_files = [str(NATIVE_DIR / name) for name in SWIFT_SOURCES]
                    res = subprocess.run(
                        [
                            swiftc,
                            "-O",
                            "-module-cache-path",
                            str(mod_cache),
                            "-framework",
                            "Cocoa",
                            "-framework",
                            "ApplicationServices",
                            *src_files,
                            "-o",
                            str(tmp_bin),
                        ],
                        capture_output=True,
                        text=True,
                        timeout=300,
                    )
                    if res.returncode != 0:
                        detail = (res.stderr or res.stdout).strip()
                        msg = f"Failed to compile gemini-agent-ax:\n{detail}"
                        self._write_build_status("failed", reason="compile_failed", error=msg)
                        raise RuntimeError(msg)
                    os.chmod(tmp_bin, 0o700)
                    os.replace(str(tmp_bin), str(bin_path))
                    atomic_write_bytes(
                        digest_file,
                        (expected_digest + "\n").encode("utf-8"),
                        mode=0o600,
                        private_parent=True,
                    )
                    self._write_build_status("ready")
                finally:
                    if tmp_bin.exists():
                        try:
                            tmp_bin.unlink()
                        except OSError:
                            pass
            finally:
                fcntl.flock(lf.fileno(), fcntl.LOCK_UN)
        return bin_path

    def invoke(
        self,
        args: list[str],
        *,
        timeout_sec: Optional[float] = None,
        env_extra: Optional[dict[str, str]] = None,
    ) -> tuple[int, dict[str, Any]]:
        try:
            binary = self.ensure_binary()
        except Exception as exc:
            return int(ExitCode.HELPER_BUILD_OR_EXEC_ERROR), {
                "ok": False,
                "code": int(ExitCode.HELPER_BUILD_OR_EXEC_ERROR),
                "error": str(exc),
            }
        eff_timeout = max(0.5, float(timeout_sec if timeout_sec is not None else self.config.helper_timeout_sec))
        env = os.environ.copy()
        if env_extra:
            env.update(env_extra)
        try:
            res = subprocess.run(
                [str(binary)] + args,
                capture_output=True,
                text=True,
                timeout=eff_timeout,
                env=env,
            )
        except subprocess.TimeoutExpired:
            return int(ExitCode.TIMEOUT), {
                "ok": False,
                "code": int(ExitCode.TIMEOUT),
                "timeout": True,
                "error": f"gemini-agent-ax {args[0] if args else ''} timed out (>{eff_timeout:.1f}s)",
            }
        except OSError as exc:
            return int(ExitCode.HELPER_BUILD_OR_EXEC_ERROR), {
                "ok": False,
                "code": int(ExitCode.HELPER_BUILD_OR_EXEC_ERROR),
                "error": f"Failed to execute gemini-agent-ax: {exc}",
            }

        raw = (res.stdout or "").strip()
        data: dict[str, Any] = {}
        for line in reversed(raw.splitlines()):
            s = line.strip()
            if s.startswith("{") and s.endswith("}"):
                try:
                    parsed = json.loads(s)
                    if isinstance(parsed, dict):
                        data = parsed
                        break
                except json.JSONDecodeError:
                    pass
        if not data:
            data = {
                "ok": res.returncode == 0,
                "code": res.returncode,
                "error": (res.stderr or raw or f"Native helper exited unexpectedly (code={res.returncode}).").strip(),
            }
        return res.returncode, data

    def self_test(self) -> tuple[int, dict[str, Any]]:
        return self.invoke(["self-test"], timeout_sec=10.0)

    def check(self) -> tuple[int, dict[str, Any]]:
        return self.invoke(["check"], timeout_sec=15.0)

    def resolve_mount(self, project_dir: str) -> tuple[int, dict[str, Any]]:
        return self.invoke(["resolve-mount", "--dir", project_dir], timeout_sec=15.0)

    def conv_status(
        self,
        conv_id: str,
        *,
        policy: RunPolicy = RunPolicy.STRICT_BACKGROUND,
        allowed_tools: Optional[list[str]] = None,
        project_dir: str = "",
        expected_dev_ino: str = "",
        expected_account: str = "",
        verify_idle: bool = False,
        timeout_sec: Optional[float] = None,
    ) -> tuple[int, dict[str, Any]]:
        args = ["conv-status", "--policy", policy.value, "--conv-id", conv_id]
        if expected_account:
            args.extend(["--expected-account", expected_account])
        if verify_idle:
            args.append("--verify-idle")
        for t in (allowed_tools or []):
            args.extend(["--allow-tool", t])
        if allowed_tools and project_dir and expected_dev_ino:
            args.extend(["--project-dir", project_dir, "--expected-dev-ino", expected_dev_ino])
        return self.invoke(args, timeout_sec=timeout_sec)

    def send(
        self,
        *,
        conv_id: str,
        mount_dir: str,
        prompt: str,
        policy: RunPolicy = RunPolicy.STRICT_BACKGROUND,
        expected_account: str = "",
        skip_post_wait: bool = False,
        timeout_sec: Optional[float] = None,
    ) -> tuple[int, dict[str, Any]]:
        args = [
            "send",
            "--policy",
            policy.value,
            "--conv-id",
            conv_id,
            "--mount-dir",
            mount_dir,
            "--prompt",
            prompt,
        ]
        if expected_account:
            args.extend(["--expected-account", expected_account])
        if skip_post_wait:
            args.append("--skip-post-wait")
        rc, data = self.invoke(args, timeout_sec=timeout_sec)
        # 安全红线：send 的任何超时、信号崩溃、无 JSON 或无明确点击前失败证明，一律默认 submission_unknown！
        sub_state = str(data.get("submission_state") or "")
        if rc == 0 and data.get("ok") and sub_state == "confirmed":
            return rc, data
        if sub_state == "pre_send_failed":
            return rc, data
        if sub_state == "pending_send":
            return rc, data
        data = dict(data)
        data["ok"] = False
        data["submission_state"] = "submission_unknown"
        if not data.get("code") or data.get("code") == 0:
            data["code"] = int(ExitCode.SUBMISSION_UNKNOWN)
        return (rc if rc != 0 else int(ExitCode.SUBMISSION_UNKNOWN)), data

    def stop(
        self,
        conv_id: str,
        *,
        policy: RunPolicy = RunPolicy.STRICT_BACKGROUND,
        expected_account: str = "",
        wait_sec: float = 10.0,
    ) -> tuple[int, dict[str, Any]]:
        args = ["stop", "--policy", policy.value, "--conv-id", conv_id, "--wait-sec", f"{wait_sec:.1f}"]
        if expected_account:
            args.extend(["--expected-account", expected_account])
        return self.invoke(
            args,
            timeout_sec=max(self.config.stop_timeout_sec, wait_sec + 3.0),
        )

    def prepare_slot(
        self,
        *,
        mount_dir: str,
        project_dir: str,
        slot_name: str = "",
    ) -> tuple[int, dict[str, Any]]:
        """显式建槽维护接口：允许传 explicit-setup 策略并可选指定槽位显示名称。"""
        args = [
            "prepare-slot",
            "--policy",
            RunPolicy.EXPLICIT_SETUP.value,
            "--mount-dir",
            mount_dir,
            "--project-dir",
            project_dir,
        ]
        clean_name = str(slot_name or "").strip()
        if clean_name:
            args.extend(["--name", clean_name])
        return self.invoke(args, timeout_sec=60.0)

    def rename_slot(
        self,
        *,
        conv_id: str,
        name: str,
        expected_account: str = "",
    ) -> tuple[int, dict[str, Any]]:
        """显式维护接口：重命名指定槽位在 Gemini.app 侧边栏中的显示标题（仅 explicit-setup）。"""
        args = [
            "rename-slot",
            "--policy",
            RunPolicy.EXPLICIT_SETUP.value,
            "--conv-id",
            conv_id,
            "--name",
            name,
        ]
        if expected_account:
            args.extend(["--expected-account", expected_account])
        return self.invoke(args, timeout_sec=30.0)
