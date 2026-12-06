# Magpie pipes this to `colab exec`. It attaches to an already-running
# OpenAI-compatible server on 127.0.0.1, or starts llama.cpp / vLLM / Ollama
# bound to 127.0.0.1 only. A public bind is refused.
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

HOST = os.environ.get("MAGPIE_COLAB_HOST", "127.0.0.1")
if HOST not in ("127.0.0.1", "localhost", "::1"):
    print("MAGPIE_COLAB_REFUSED_HOST", HOST, flush=True)
    sys.exit(2)

PORT = int(os.environ.get("MAGPIE_COLAB_PORT", "8080"))
ENGINE = os.environ.get("MAGPIE_COLAB_ENGINE", "auto").strip().lower() or "auto"
MODEL = os.environ.get("MAGPIE_COLAB_MODEL", "").strip()
URL = f"http://{HOST}:{PORT}/v1/models"


def ready() -> bool:
    try:
        with urllib.request.urlopen(URL, timeout=3) as response:
            return 200 <= response.status < 300
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def wait_ready(seconds: float = 120.0) -> bool:
    deadline = time.time() + seconds
    while time.time() < deadline:
        if ready():
            return True
        time.sleep(1.5)
    return False


def spawn(argv: list[str]) -> None:
    subprocess.Popen(
        argv,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


if ready():
    print("MAGPIE_COLAB_READY", PORT, flush=True)
    sys.exit(0)

if ENGINE in ("auto", "ollama") and shutil.which("ollama"):
    spawn(["ollama", "serve"])
    # Ollama defaults to 11434; if MAGPIE asked for 8080, only succeed if that port answers.
    if wait_ready(30) or (PORT != 11434 and HOST == "127.0.0.1"):
        if ready():
            print("MAGPIE_COLAB_READY", PORT, flush=True)
            sys.exit(0)

if ENGINE in ("auto", "vllm"):
    try:
        import vllm  # noqa: F401
    except Exception:
        vllm = None
    if vllm is not None and MODEL:
        spawn(
            [
                sys.executable,
                "-m",
                "vllm.entrypoints.openai.api_server",
                "--host",
                HOST,
                "--port",
                str(PORT),
                "--model",
                MODEL,
            ]
        )
        if wait_ready(180):
            print("MAGPIE_COLAB_READY", PORT, flush=True)
            sys.exit(0)

if ENGINE in ("auto", "llamacpp", "llama.cpp"):
    llama = shutil.which("llama-server") or shutil.which("llama-cpp-server")
    if llama:
        argv = [llama, "--host", HOST, "--port", str(PORT)]
        if MODEL:
            argv.extend(["-m", MODEL])
        spawn(argv)
        if wait_ready(90):
            print("MAGPIE_COLAB_READY", PORT, flush=True)
            sys.exit(0)
    try:
        argv = [
            sys.executable,
            "-m",
            "llama_cpp.server",
            "--host",
            HOST,
            "--port",
            str(PORT),
        ]
        if MODEL:
            argv.extend(["--model", MODEL])
        spawn(argv)
        if wait_ready(90):
            print("MAGPIE_COLAB_READY", PORT, flush=True)
            sys.exit(0)
    except OSError:
        pass

print(
    "MAGPIE_COLAB_NEED_ENGINE "
    f"nothing served {URL}; install llama.cpp, vLLM or Ollama on the runtime, "
    "or attach an already-running colabinet/ColabHive gateway",
    flush=True,
)
sys.exit(1)
