"""Swift AX 助手编译、并发安全替换、哈希/架构校验与结构化 JSON 调用封装。"""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
import platform
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Optional

from gemini_agent.config import AgentConfig, ensure_private_dir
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

    def ensure_binary(self) -> Path:
        if self.config.helper_bin_override is not None:
            return self.config.helper_bin_override

        expected_digest = compute_native_source_digest()

        def _up_to_date(target: Path) -> bool:
            if not target.is_file():
                return False
            if not _matches_host_arch(target):
                return False
            if _is_quarantined(target):
                return False
            df = target.with_suffix(".sha256")
            if df.is_file():
                try:
                    return df.read_text(encoding="utf-8").strip() == expected_digest
                except OSError:
                    return False
            return False

        # 优先直接复用已是最新版本的默认助手二进制（即使包目录为只读）
        if _up_to_date(DEFAULT_HELPER_BIN):
            return DEFAULT_HELPER_BIN

        bin_path = DEFAULT_HELPER_BIN
        use_private_state_bin = False
        try:
            bin_path.parent.mkdir(parents=True, exist_ok=True)
            if not os.access(str(bin_path.parent), os.W_OK):
                use_private_state_bin = True
        except OSError:
            use_private_state_bin = True
        if use_private_state_bin:
            bin_path = self.config.state_dir / "bin" / "gemini-agent-ax"
            if _up_to_date(bin_path):
                return bin_path

        digest_file = bin_path.with_suffix(".sha256")

        ensure_private_dir(self.config.build_lock_path.parent, 0o700)
        with self.config.build_lock_path.open("a+") as lf:
            fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
            try:
                if _up_to_date(DEFAULT_HELPER_BIN):
                    return DEFAULT_HELPER_BIN
                if _up_to_date(bin_path):
                    return bin_path
                swiftc = shutil.which("swiftc")
                if not swiftc:
                    raise RuntimeError("未检测到 swiftc，请先安装 Xcode Command Line Tools：xcode-select --install")
                if use_private_state_bin:
                    ensure_private_dir(bin_path.parent, 0o700)
                else:
                    bin_path.parent.mkdir(parents=True, exist_ok=True)
                fd, tmp_name = tempfile.mkstemp(prefix=".gemini-agent-ax.", suffix=".tmp", dir=str(bin_path.parent))
                os.close(fd)
                tmp_bin = Path(tmp_name)
                try:
                    mod_cache = Path("/tmp/gemini-agent-swift-module-cache")
                    mod_cache.mkdir(parents=True, exist_ok=True)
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
                        timeout=120,
                    )
                    if res.returncode != 0:
                        raise RuntimeError(f"编译 gemini-agent-ax 失败：\n{(res.stderr or res.stdout).strip()}")
                    os.chmod(tmp_bin, 0o755)
                    os.replace(str(tmp_bin), str(bin_path))
                    digest_file.write_text(expected_digest + "\n", encoding="utf-8")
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
                "error": f"gemini-agent-ax {args[0] if args else ''} 超时（>{eff_timeout:.1f}s）",
            }
        except OSError as exc:
            return int(ExitCode.HELPER_BUILD_OR_EXEC_ERROR), {
                "ok": False,
                "code": int(ExitCode.HELPER_BUILD_OR_EXEC_ERROR),
                "error": f"执行 gemini-agent-ax 失败：{exc}",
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
                "error": (res.stderr or raw or f"helper 异常退出（code={res.returncode}）").strip(),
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

    def prepare_slot(self, *, mount_dir: str, project_dir: str) -> tuple[int, dict[str, Any]]:
        """显式建槽维护接口：唯一允许传 explicit-setup 策略的入口。"""
        return self.invoke(
            [
                "prepare-slot",
                "--policy",
                RunPolicy.EXPLICIT_SETUP.value,
                "--mount-dir",
                mount_dir,
                "--project-dir",
                project_dir,
            ],
            timeout_sec=60.0,
        )
