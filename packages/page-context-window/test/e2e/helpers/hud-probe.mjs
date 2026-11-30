import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN_ROOT } from "./sandbox.mjs";

let cachedPythonInfo = null;

export function detectPython() {
  if (cachedPythonInfo) return cachedPythonInfo;

  const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  const pyEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
  for (const cmd of candidates) {
    try {
      const ver = spawnSync(cmd, ["-B", "--version"], { encoding: "utf-8", timeout: 5000, env: pyEnv });
      if (ver.status === 0) {
        const tkCheck = spawnSync(cmd, ["-B", "-c", "import tkinter; print('OK')"], {
          encoding: "utf-8",
          timeout: 5000,
          env: pyEnv,
        });
        cachedPythonInfo = {
          available: true,
          command: cmd,
          version: (ver.stdout || ver.stderr || "").trim(),
          hasTkinter: tkCheck.status === 0 && (tkCheck.stdout || "").includes("OK"),
        };
        return cachedPythonInfo;
      }
    } catch {
      // try next candidate
    }
  }

  cachedPythonInfo = { available: false, command: null, version: "", hasTkinter: false };
  return cachedPythonInfo;
}

export function runHudSelfTest(sandboxEnv, { pluginRoot = PLUGIN_ROOT, extraArgs = [] } = {}) {
  const py = detectPython();
  if (!py.available) {
    return { skipped: true, reason: "python_unavailable", status: -1, stdout: "", stderr: "", json: null };
  }
  const hudPath = join(pluginRoot, "hud", "context_hud.pyw");
  const res = spawnSync(py.command, ["-B", hudPath, "--self-test", ...extraArgs], {
    cwd: pluginRoot,
    env: { ...sandboxEnv, PYTHONDONTWRITEBYTECODE: "1" },
    encoding: "utf-8",
    timeout: 15000,
  });
  let json = null;
  try {
    json = JSON.parse((res.stdout || "").trim());
  } catch {
    // non-json output
  }
  return {
    skipped: false,
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    json,
  };
}

export function runHudPythonProbe(sandboxEnv, probeScript, { pluginRoot = PLUGIN_ROOT, stubTk = true } = {}) {
  const py = detectPython();
  if (!py.available) {
    return { skipped: true, reason: "python_unavailable", status: -1, stdout: "", stderr: "", json: null };
  }

  const hudPath = join(pluginRoot, "hud", "context_hud.pyw");
  const preamble = `
import dataclasses, importlib.util, json, os, sys, types
sys.dont_write_bytecode = True
from pathlib import Path

${stubTk ? `
class _DummyWidget:
    def __init__(self, *a, **kw):
        self._cfg = dict(kw)
        self._children = []
        self._state = "normal"
        self._x = 100
        self._y = 42
    def pack(self, *a, **kw): pass
    def bind(self, *a, **kw): pass
    def configure(self, **kw): self._cfg.update(kw)
    config = configure
    def cget(self, k): return self._cfg.get(k, "")
    def overrideredirect(self, *a): pass
    def attributes(self, *a): pass
    def geometry(self, *a): pass
    def after(self, *a): return 1
    def after_cancel(self, *a): pass
    def update_idletasks(self): pass
    def winfo_screenwidth(self): return 1920
    def winfo_screenheight(self): return 1080
    def winfo_width(self): return 260
    def winfo_height(self): return 32
    def winfo_x(self): return self._x
    def winfo_y(self): return self._y
    def winfo_children(self): return list(self._children)
    def destroy(self): pass
    def withdraw(self): self._state = "withdrawn"
    def deiconify(self): self._state = "normal"
    def state(self): return self._state
    def mainloop(self): pass
    def create_rectangle(self, *a, **kw): return 1
    def coords(self, *a): pass
    def itemconfig(self, *a, **kw): pass
    def add_command(self, *a, **kw): pass
    def add_separator(self, *a, **kw): pass
    def tk_popup(self, *a, **kw): pass
    def grab_release(self): pass
    def clipboard_clear(self): pass
    def clipboard_append(self, *a): pass

tk_mod = types.ModuleType("tkinter")
tk_mod.Tk = _DummyWidget
tk_mod.Toplevel = _DummyWidget
tk_mod.Frame = _DummyWidget
tk_mod.Label = _DummyWidget
tk_mod.Canvas = _DummyWidget
tk_mod.Menu = _DummyWidget
tk_mod.Button = _DummyWidget
tk_mod.Event = object
sys.modules["tkinter"] = tk_mod
` : ""}

spec = importlib.util.spec_from_file_location("context_hud_probe", ${JSON.stringify(hudPath)})
hud = importlib.util.module_from_spec(spec)
sys.modules["context_hud_probe"] = hud
spec.loader.exec_module(hud)
`;

  const fullScript = `${preamble}\n${probeScript}`;
  const res = spawnSync(py.command, ["-B", "-c", fullScript], {
    cwd: pluginRoot,
    env: { ...sandboxEnv, PYTHONDONTWRITEBYTECODE: "1" },
    encoding: "utf-8",
    timeout: 15000,
  });

  let json = null;
  const lines = (res.stdout || "").trim().split("\n").filter(Boolean);
  if (lines.length) {
    try {
      json = JSON.parse(lines[lines.length - 1]);
    } catch {
      // non-json
    }
  }
  return {
    skipped: false,
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    json,
  };
}

export function readHudSourceText(pluginRoot = PLUGIN_ROOT) {
  return readFileSync(join(pluginRoot, "hud", "context_hud.pyw"), "utf-8");
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export async function cleanupSandboxHudPid(stateDir) {
  const pidPath = join(stateDir, "hud.pid");
  if (!existsSync(pidPath)) return;
  try {
    const pid = Number.parseInt(readFileSync(pidPath, "utf-8").trim(), 10);
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 150));
      if (isPidAlive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  } finally {
    rmSync(pidPath, { force: true });
  }
}
