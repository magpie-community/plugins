// Runs lib/bootstrap.py under Python the way `colab exec` does on a fresh
// runtime, with stand-ins for pip, llama_cpp.server and ollama. Nothing here
// reaches PyPI, abetlen's index or Hugging Face.
import "./network.mjs"
import { afterEach, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

const BOOTSTRAP = join(import.meta.dir, "../lib/bootstrap.py")
// Resolve the real interpreter once: a pyenv/asdf shim is a #!/usr/bin/env bash
// script, which fails with exit 127 when bootstrap() runs with PATH set to the
// fake bin directory alone (plugins#2773).
const PYTHON = (() => {
  const py = Bun.which("python3")
  if (!py) return py
  const out = Bun.spawnSync([py, "-c", "import sys; print(sys.executable)"])
  const resolved = out.exitCode === 0 ? out.stdout.toString().trim() : ""
  return resolved || py
})()

// A /v1/models server that answers once and exits, as llama_cpp.server and
// ollama would answer the bootstrap's readiness check.
const FAKE_SERVER = `
import http.server, json, os, threading

def serve(host, port):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps({"object": "list", "data": [{"id": "fake"}]}).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            threading.Thread(target=self.server.shutdown).start()

        def log_message(self, *args):
            pass

    timer = threading.Timer(30, lambda: os._exit(0))
    timer.daemon = True
    timer.start()
    http.server.HTTPServer((host, int(port)), Handler).serve_forever()

def log(entry):
    with open(os.environ["FAKE_LOG"], "a") as f:
        f.write(json.dumps(entry) + "\\n")
`

const FAKE_PIP = `
import os, sys
from fakeserver import log
log({"pip": sys.argv[1:]})
if os.environ.get("FAKE_PIP_FAIL"):
    print("ERROR: No matching distribution found for llama-cpp-python")
    sys.exit(1)
open(os.path.join(os.environ["FAKE_DIR"], "installed"), "w").close()
print("Successfully installed llama_cpp_python-0.3.37")
`

const FAKE_LLAMA_CPP = `
import os
if not os.path.exists(os.path.join(os.environ["FAKE_DIR"], "installed")):
    raise ImportError("No module named 'llama_cpp'")
`

const FAKE_LLAMA_SERVER = `
import sys
from fakeserver import log, serve
args = sys.argv[1:]
log({"server": args})
serve(args[args.index("--host") + 1], args[args.index("--port") + 1])
`

const FAILING_LLAMA_SERVER = `
import sys
print("address already in use", file=sys.stderr)
sys.exit(3)
`

const fakeOllama = (python) => `#!${python}
import os, sys
from fakeserver import log, serve
log({"ollama": sys.argv[1:], "OLLAMA_HOST": os.environ.get("OLLAMA_HOST")})
host, port = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434").rsplit(":", 1)
serve(host, port)
`

const roots = []
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function runtime({ ollama = false, llamaServer = FAKE_LLAMA_SERVER } = {}) {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-boot-"))
  roots.push(root)
  const fake = join(root, "fake")
  const bin = join(root, "bin")
  await mkdir(join(fake, "pip"), { recursive: true })
  await mkdir(join(fake, "llama_cpp", "server"), { recursive: true })
  await mkdir(bin)
  await writeFile(join(fake, "fakeserver.py"), FAKE_SERVER)
  await writeFile(join(fake, "pip", "__init__.py"), "")
  await writeFile(join(fake, "pip", "__main__.py"), FAKE_PIP)
  await writeFile(join(fake, "llama_cpp", "__init__.py"), FAKE_LLAMA_CPP)
  await writeFile(join(fake, "llama_cpp", "server", "__init__.py"), "")
  await writeFile(join(fake, "llama_cpp", "server", "__main__.py"), llamaServer)
  // A GPU runtime: nvidia-smi is there, so the bootstrap picks a CUDA index.
  await writeFile(join(bin, "nvidia-smi"), "#!/bin/sh\nexit 0\n")
  await chmod(join(bin, "nvidia-smi"), 0o755)
  if (ollama) {
    await writeFile(join(bin, "ollama"), fakeOllama(PYTHON))
    await chmod(join(bin, "ollama"), 0o755)
  }
  const model = join(root, "model.gguf")
  await writeFile(model, "GGUF")
  const port = await freePort()
  const log = join(root, "log.jsonl")
  await writeFile(log, "")

  async function bootstrap(env) {
    const proc = Bun.spawn([PYTHON, BOOTSTRAP], {
      cwd: root,
      env: {
        PATH: bin,
        HOME: root,
        PYTHONPATH: fake,
        FAKE_DIR: fake,
        FAKE_LOG: log,
        HF_HUB_OFFLINE: "1",
        MAGPIE_COLAB_HOST: "127.0.0.1",
        MAGPIE_COLAB_PORT: String(port),
        MAGPIE_COLAB_MODEL: model,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    const entries = (await readFile(log, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line))
    return { stdout, stderr, code, entries }
  }
  return { port, model, bootstrap }
}

const indexOf = (args) => args[args.indexOf("--extra-index-url") + 1]

test("a fresh runtime installs llama-cpp-python[server] from a prebuilt CUDA wheel and serves the GGUF", async () => {
  const { port, model, bootstrap } = await runtime()
  const run = await bootstrap({ MAGPIE_COLAB_ENGINE: "llamacpp" })
  expect(run.code, run.stdout + run.stderr).toBe(0)
  expect(run.stdout).toContain(`MAGPIE_COLAB_READY ${port}`)
  // pip's own lines reach `colab exec`'s output: the install log names the wheel.
  expect(run.stdout).toContain("Successfully installed llama_cpp_python-0.3.37")
  const installs = run.entries.filter((entry) => entry.pip).map((entry) => entry.pip)
  expect(installs).toHaveLength(1)
  expect(installs[0]).toEqual(expect.arrayContaining(["install", "llama-cpp-python[server]", "--only-binary=llama-cpp-python"]))
  expect(indexOf(installs[0])).toStartWith("https://abetlen.github.io/llama-cpp-python/whl/cu")
  const server = run.entries.find((entry) => entry.server).server
  expect(server).toEqual(expect.arrayContaining(["--host", "127.0.0.1", "--port", String(port), "--model", model]))
}, 30_000)

test("an engine that exits immediately fails fast with its log tail", async () => {
  const { bootstrap } = await runtime({ llamaServer: FAILING_LLAMA_SERVER })
  const started = Date.now()
  const run = await bootstrap({ MAGPIE_COLAB_ENGINE: "llamacpp" })
  expect(run.code).toBe(1)
  expect(Date.now() - started).toBeLessThan(10_000)
  expect(run.stdout).toContain("MAGPIE_COLAB_ENGINE_LOG /tmp/magpie-colab-engine.log")
  expect(run.stdout).toContain("address already in use")
}, 30_000)

test("with no prebuilt wheel the bootstrap fails instead of compiling llama.cpp", async () => {
  const { bootstrap } = await runtime()
  const run = await bootstrap({ MAGPIE_COLAB_ENGINE: "llamacpp", FAKE_PIP_FAIL: "1" })
  expect(run.code).toBe(1)
  expect(run.stdout).toContain("MAGPIE_COLAB_NEED_ENGINE")
  const installs = run.entries.filter((entry) => entry.pip).map((entry) => entry.pip)
  expect(installs.length).toBeGreaterThan(1)
  for (const args of installs) {
    expect(args).toContain("--only-binary=llama-cpp-python")
    expect(indexOf(args)).toStartWith("https://abetlen.github.io/llama-cpp-python/whl/")
  }
  expect(run.entries.some((entry) => entry.server)).toBe(false)
}, 30_000)

test("ollama is started on the port the tunnel forwards, not its default 11434", async () => {
  const { port, bootstrap } = await runtime({ ollama: true })
  const run = await bootstrap({ MAGPIE_COLAB_ENGINE: "ollama" })
  expect(run.code, run.stdout + run.stderr).toBe(0)
  expect(run.stdout).toContain(`MAGPIE_COLAB_READY ${port}`)
  expect(run.entries.find((entry) => entry.ollama)).toEqual({ ollama: ["serve"], OLLAMA_HOST: `127.0.0.1:${port}` })
  expect(run.entries.some((entry) => entry.pip)).toBe(false)
}, 30_000)
