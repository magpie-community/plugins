# Magpie pipes this to `colab exec`. A fresh Colab image has no llama.cpp,
# vLLM or Ollama (googlecolab/backend-info pip-freeze / apt-list). This
# script attaches to an already-running OpenAI-compatible server on
# 127.0.0.1, or installs llama-cpp-python (CUDA wheel from
# https://abetlen.github.io/llama-cpp-python/whl/…, extras from PyPI) plus
# huggingface-hub (PyPI), downloads the preset GGUF from Hugging Face, and
# starts the server bound to 127.0.0.1 only. A public bind is refused.
from __future__ import annotations

import os
import re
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
HF_REPO = os.environ.get("MAGPIE_COLAB_HF_REPO", "").strip()
HF_FILE = os.environ.get("MAGPIE_COLAB_HF_FILE", "").strip()
URL = f"http://{HOST}:{PORT}/v1/models"

# Same as packages/colab/lib/models.mjs t4-small — used when the JS side
# sent an empty model (session-current on a VM with nothing loaded).
DEFAULT_HF_REPO = "Qwen/Qwen2.5-1.5B-Instruct-GGUF"
DEFAULT_HF_FILE = "qwen2.5-1.5b-instruct-q4_k_m.gguf"

ABETLEN = "https://abetlen.github.io/llama-cpp-python/whl"
PIP_EXTRAS = [
    "huggingface-hub>=0.23.0",
    "uvicorn",
    "starlette",
    "sse-starlette",
    "pydantic-settings",
    "fastapi",
]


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


def spawn(argv: list[str], extra_env: dict[str, str] | None = None) -> None:
    env = os.environ.copy()
    if extra_env:
        env.update(extra_env)
    subprocess.Popen(
        argv,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        env=env,
    )


def ollama_host(host: str = HOST, port: int = PORT) -> str:
    return f"{host}:{port}"


def cuda_wheel_indexes() -> list[str]:
    roots = ("/usr/local/cuda/lib64", "/usr/lib/x86_64-linux-gnu", "/usr/local/cuda/targets/x86_64-linux/lib")
    if any(os.path.exists(os.path.join(root, "libcudart.so.13")) for root in roots):
        return [f"{ABETLEN}/cu130", f"{ABETLEN}/cu125"]
    if any(os.path.exists(os.path.join(root, "libcudart.so.12")) for root in roots) or shutil.which("nvidia-smi"):
        # llama-cpp-python's Colab notebook uses cu125; older images still
        # accept cu124 / cu122 wheels.
        return [f"{ABETLEN}/cu125", f"{ABETLEN}/cu124", f"{ABETLEN}/cu122"]
    return []


def pip_install(args: list[str]) -> None:
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "--no-cache-dir", *args])


def install_llama_cpp() -> None:
    extras_ok = False
    last_error: Exception | None = None
    for extra in cuda_wheel_indexes():
        try:
            print("MAGPIE_COLAB_INSTALL", "llama-cpp-python", extra, flush=True)
            pip_install([*PIP_EXTRAS, "llama-cpp-python", "--extra-index-url", extra])
            extras_ok = True
            break
        except (subprocess.CalledProcessError, OSError) as error:
            last_error = error
            print("MAGPIE_COLAB_INSTALL_RETRY", extra, error, flush=True)
    if extras_ok:
        return
    print("MAGPIE_COLAB_INSTALL", "llama-cpp-python", "pypi", flush=True)
    try:
        pip_install([*PIP_EXTRAS, "llama-cpp-python"])
    except (subprocess.CalledProcessError, OSError) as error:
        raise RuntimeError(f"pip install llama-cpp-python failed: {last_error or error}") from error


def hf_shard_pattern(filename: str) -> str | None:
    match = re.match(r"^(.*)-\d+-of-\d+\.gguf$", filename, re.I)
    if match:
        return f"{match.group(1)}-*-of-*.gguf"
    return None


def download_gguf(repo: str, filename: str) -> str:
    try:
        from huggingface_hub import hf_hub_download, snapshot_download
    except ImportError:
        pip_install(["huggingface-hub>=0.23.0"])
        from huggingface_hub import hf_hub_download, snapshot_download

    pattern = hf_shard_pattern(filename) if filename else None
    if pattern:
        print("MAGPIE_COLAB_HF", repo, pattern, flush=True)
        folder = snapshot_download(repo_id=repo, allow_patterns=[pattern, filename])
        first = os.path.join(folder, filename)
        if os.path.isfile(first):
            return first
        for name in sorted(os.listdir(folder)):
            if name.endswith(".gguf"):
                return os.path.join(folder, name)
        raise FileNotFoundError(f"no GGUF in {folder} for {repo}")
    if not filename:
        raise ValueError("Hugging Face GGUF download needs a filename")
    print("MAGPIE_COLAB_HF", repo, filename, flush=True)
    return hf_hub_download(repo_id=repo, filename=filename)


def resolve_model_path() -> str | None:
    if MODEL and os.path.isfile(MODEL):
        return MODEL
    repo = HF_REPO or (MODEL if MODEL and "/" in MODEL and not MODEL.endswith(".gguf") else "") or DEFAULT_HF_REPO
    filename = HF_FILE or (os.path.basename(MODEL) if MODEL.endswith(".gguf") else "") or (
        DEFAULT_HF_FILE if repo == DEFAULT_HF_REPO else ""
    )
    if not filename:
        return MODEL or None
    return download_gguf(repo, filename)


def llama_server_argv(binary: str, model_path: str | None) -> list[str]:
    argv = [binary, "--host", HOST, "--port", str(PORT), "-ngl", "99"]
    if model_path:
        argv.extend(["-m", model_path])
    elif HF_REPO:
        argv.extend(["--hf-repo", HF_REPO])
        if HF_FILE:
            argv.extend(["--hf-file", HF_FILE])
    elif MODEL:
        argv.extend(["-m", MODEL])
    return argv


def start_llama_cpp_module(model_path: str) -> None:
    spawn(
        [
            sys.executable,
            "-m",
            "llama_cpp.server",
            "--host",
            HOST,
            "--port",
            str(PORT),
            "--model",
            model_path,
            "--n_gpu_layers",
            "-1",
        ]
    )


def selftest() -> None:
    repo = HF_REPO or DEFAULT_HF_REPO
    filename = HF_FILE or DEFAULT_HF_FILE
    print(
        "MAGPIE_COLAB_SELFTEST",
        f"OLLAMA_HOST={ollama_host()}",
        f"CUDA={' '.join(cuda_wheel_indexes()) or 'pypi'}",
        f"HF_REPO={repo}",
        f"HF_FILE={filename}",
        f"PIP=llama-cpp-python huggingface-hub extra-index-url {ABETLEN}",
        flush=True,
    )


def main() -> int:
    if os.environ.get("MAGPIE_COLAB_SELFTEST"):
        selftest()
        return 0

    if ready():
        print("MAGPIE_COLAB_READY", PORT, flush=True)
        return 0

    if ENGINE in ("auto", "ollama") and shutil.which("ollama"):
        # ollama serve listens on 11434 unless OLLAMA_HOST is set; Magpie's
        # tunnel is PORT (8080). Bind the daemon to that loopback address.
        spawn(["ollama", "serve"], extra_env={"OLLAMA_HOST": ollama_host()})
        if wait_ready(45):
            print("MAGPIE_COLAB_READY", PORT, flush=True)
            return 0

    gguf = HF_FILE.endswith(".gguf") if HF_FILE else MODEL.endswith(".gguf")
    if ENGINE in ("auto", "vllm") and MODEL and not gguf and not HF_FILE:
        try:
            import vllm  # noqa: F401
        except Exception:
            vllm = None
        if vllm is not None:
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
                return 0

    if ENGINE in ("auto", "llamacpp", "llama.cpp"):
        llama = shutil.which("llama-server") or shutil.which("llama-cpp-server")
        model_path = None
        try:
            model_path = resolve_model_path()
        except Exception as error:
            print("MAGPIE_COLAB_HF_FAIL", error, flush=True)
        if llama:
            spawn(llama_server_argv(llama, model_path))
            if wait_ready(180):
                print("MAGPIE_COLAB_READY", PORT, flush=True)
                return 0
        try:
            import llama_cpp  # noqa: F401
        except Exception:
            try:
                install_llama_cpp()
            except Exception as error:
                print("MAGPIE_COLAB_NEED_ENGINE", "install failed", error, flush=True)
                return 1
        if model_path is None:
            try:
                model_path = resolve_model_path()
            except Exception as error:
                print("MAGPIE_COLAB_NEED_ENGINE", "model download failed", error, flush=True)
                return 1
        if not model_path:
            print(
                "MAGPIE_COLAB_NEED_ENGINE "
                f"no GGUF to load for {URL}; pass MAGPIE_COLAB_HF_REPO and MAGPIE_COLAB_HF_FILE",
                flush=True,
            )
            return 1
        start_llama_cpp_module(model_path)
        if wait_ready(180):
            print("MAGPIE_COLAB_READY", PORT, flush=True)
            return 0

    print(
        "MAGPIE_COLAB_NEED_ENGINE "
        f"nothing served {URL}; install of llama-cpp-python + Hugging Face GGUF did not come up, "
        "or attach an already-running colabinet/ColabHive gateway",
        flush=True,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
