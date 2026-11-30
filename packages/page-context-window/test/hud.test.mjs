import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getHudStatus } from "../lib/hud.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, "..");
const HUD_PATH = join(PLUGIN_ROOT, "hud", "context_hud.pyw");

function detectPython() {
  const pyEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
  for (const cmd of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    const res = spawnSync(cmd, ["-B", "--version"], { encoding: "utf-8", timeout: 5000, env: pyEnv });
    if (res.status === 0) return cmd;
  }
  return null;
}

function runPythonProbe(sandboxEnv, body) {
  const py = detectPython();
  if (!py) throw new Error("Python interpreter not found for HUD unit tests");

  const preamble = `
import importlib.util, json, os, sys, types
sys.dont_write_bytecode = True
from pathlib import Path

class _DummyWidget:
    def __init__(self, *a, **kw):
        self._cfg = dict(kw)
        self._children = []
        self._state = "normal"
        self._x = 120
        self._y = 48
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
    def add_separator(self, *a): pass
    def tk_popup(self, *a, **kw): pass
    def grab_release(self): pass
    def clipboard_clear(self): pass
    def clipboard_append(self, *a): pass

tk_mod = types.ModuleType("tkinter")
for cls_name in ("Tk", "Toplevel", "Frame", "Label", "Canvas", "Menu", "Button"):
    setattr(tk_mod, cls_name, _DummyWidget)
tk_mod.Event = object
sys.modules["tkinter"] = tk_mod

spec = importlib.util.spec_from_file_location("context_hud_unit", ${JSON.stringify(HUD_PATH)})
hud = importlib.util.module_from_spec(spec)
sys.modules["context_hud_unit"] = hud
spec.loader.exec_module(hud)
`;

  const res = spawnSync(py, ["-B", "-c", `${preamble}\n${body}`], {
    cwd: PLUGIN_ROOT,
    env: { ...process.env, ...sandboxEnv, PYTHONDONTWRITEBYTECODE: "1" },
    encoding: "utf-8",
    timeout: 15000,
  });
  if (res.status !== 0) {
    throw new Error(`Python probe failed (exit=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  }
  const lines = (res.stdout || "").trim().split(/\r?\n/).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

describe("hud/context_hud.pyw unit tests", () => {
  test("has no personal hardcoding and passes --self-test in isolated sandbox without __pycache__", () => {
    const src = readFileSync(HUD_PATH, "utf-8");
    expect(src).not.toMatch(/原神|genshin|gateway-latest\.json|C:\\Users\\/i);

    const tmp = mkdtempSync(join(tmpdir(), "mcw-hud-selftest-"));
    try {
      const py = detectPython();
      expect(py).not.toBeNull();
      const cfgDir = join(tmp, "magpie-cfg");
      const stateDir = join(tmp, "state");
      const brainDir = join(tmp, "brain");
      mkdirSync(cfgDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(brainDir, { recursive: true });

      writeFileSync(
        join(cfgDir, "usage.jsonl"),
        `${JSON.stringify({
          t: "2026-11-30T05:00:00Z",
          agent: "codex",
          model: "gpt-5-codex",
          in: 10000,
          cache_read: 30000,
          out: 500,
        })}\n`,
        "utf-8",
      );

      const res = spawnSync(py, ["-B", HUD_PATH, "--self-test"], {
        cwd: PLUGIN_ROOT,
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          HOME: tmp,
          USERPROFILE: tmp,
          MAGPIE_CONFIG_DIR: cfgDir,
          MAGPIE_CONTEXT_STATE_DIR: stateDir,
          ANTIGRAVITY_BRAIN_DIR: brainDir,
          ANTIGRAVITY_ACTIVE_STATE: join(tmp, "active_state.json"),
        },
        encoding: "utf-8",
        timeout: 15000,
      });

      expect(res.status).toBe(0);
      const report = JSON.parse(res.stdout);
      expect(report.ok).toBe(true);
      expect(report.source).toBe("gateway");
      expect(report.snapshot.usedTokens).toBe(40500);
      expect(report.snapshot.limitTokens).toBe(400000);
      expect(report.paths.posFile).toBe(join(stateDir, "hud_pos.json"));
      expect(report.paths.pidFile).toBe(join(stateDir, "hud.pid"));
      expect(report.paths.usageFile).toBe(join(cfgDir, "usage.jsonl"));
      expect(existsSync(join(PLUGIN_ROOT, "hud", "__pycache__"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("guards against division by zero, reads/writes state paths, and clamps multi-monitor coords", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-hud-zero-"));
    try {
      const cfgDir = join(tmp, "magpie");
      const stateDir = join(cfgDir, "context-window");
      mkdirSync(cfgDir, { recursive: true });

      const result = runPythonProbe(
        {
          HOME: tmp,
          USERPROFILE: tmp,
          MAGPIE_CONFIG_DIR: cfgDir,
          MAGPIE_CONTEXT_STATE_DIR: stateDir,
          ANTIGRAVITY_BRAIN_DIR: join(tmp, "brain"),
          ANTIGRAVITY_ACTIVE_STATE: join(tmp, "active_state.json"),
        },
        `
out = {
    "ratio_zero_den": hud._safe_ratio(1000, 0),
    "ratio_neg_den": hud._safe_ratio(1000, -5),
    "ratio_nan": hud._safe_ratio(float("nan"), 100),
    "hit_zero": hud._safe_cache_hit_rate(50, 0),
    "bars_zero_max": hud.compute_bar_heights([0, 0, float("nan")], 30, min_bar=3),
    "bars_zero_h": hud.compute_bar_heights([100, 200], 0, min_bar=3),
    "clamp_neg_monitor": list(hud.clamp_window_position(-2000, -100, 260, 40, (-1920, 0, 0, 1080), margin=8)),
    "pos_file": str(hud.get_pos_file()),
    "pid_file": str(hud.get_pid_file()),
    "usage_file": str(hud.get_usage_file()),
}
app = hud.ContextHudApp()
app._save_position()
hud._write_own_pid_file()
out["pos_exists"] = hud.get_pos_file().is_file()
out["pid_text"] = hud.get_pid_file().read_text(encoding="utf-8").strip()
app.last_snap = {
    "model": "zero-test",
    "usedTokens": 100,
    "limitTokens": 0,
    "cacheReadTokens": 0,
    "cacheHitRate": 0.0,
    "uncachedInputTokens": 100,
    "outputTokens": 0,
    "recentSteps": [{"usedTokens": 0}],
}
app.detail_win = app.root
app._render_detail()
hud._remove_own_pid_file()
out["pid_removed"] = not hud.get_pid_file().exists()
print(json.dumps(out))
`,
      );

      expect(result.ratio_zero_den).toBe(0);
      expect(result.ratio_neg_den).toBe(0);
      expect(result.ratio_nan).toBe(0);
      expect(result.hit_zero).toBe(0);
      expect(result.bars_zero_max).toEqual([3, 3, 3]);
      expect(result.bars_zero_h).toEqual([0, 0]);
      expect(result.clamp_neg_monitor).toEqual([-1912, 8]);
      expect(result.pos_file).toBe(join(stateDir, "hud_pos.json"));
      expect(result.pid_file).toBe(join(stateDir, "hud.pid"));
      expect(result.usage_file).toBe(join(cfgDir, "usage.jsonl"));
      expect(result.pos_exists).toBe(true);
      expect(Number(result.pid_text)).toBeGreaterThan(0);
      expect(result.pid_removed).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("distinguishes transient file-sharing read error (preserves sig & retries) vs confirmed empty snapshot", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-hud-retry-"));
    try {
      const cfgDir = join(tmp, "magpie");
      const stateDir = join(cfgDir, "context-window");
      mkdirSync(cfgDir, { recursive: true });
      const usagePath = join(cfgDir, "usage.jsonl");
      writeFileSync(
        usagePath,
        `${JSON.stringify({
          t: "2026-11-30T05:00:00Z",
          agent: "codex",
          model: "gpt-4o",
          in: 1000,
          cache_read: 9000,
          out: 200,
        })}\n`,
        "utf-8",
      );

      const res = runPythonProbe(
        {
          HOME: tmp,
          USERPROFILE: tmp,
          MAGPIE_CONFIG_DIR: cfgDir,
          MAGPIE_CONTEXT_STATE_DIR: stateDir,
          ANTIGRAVITY_BRAIN_DIR: join(tmp, "brain"),
          ANTIGRAVITY_ACTIVE_STATE: join(tmp, "active_state.json"),
        },
        `
app = hud.ContextHudApp()
app._refresh_data()
sig_initial = app.last_sig
snap_initial = dict(app.last_snap or {})

# Append new record, then simulate transient PermissionError on Path.open
with open(${JSON.stringify(usagePath)}, "a", encoding="utf-8") as f:
    f.write(json.dumps({
        "t": "2026-11-30T05:01:00Z",
        "agent": "codex",
        "model": "gpt-4o",
        "in": 2000,
        "cache_read": 18000,
        "out": 400,
    }) + "\\n")

orig_open = Path.open
def locked_open(self, *a, **kw):
    if self.name == "usage.jsonl":
        raise PermissionError("sharing violation")
    return orig_open(self, *a, **kw)

Path.open = locked_open
try:
    app._refresh_data()
finally:
    Path.open = orig_open

sig_during_err = app.last_sig
snap_during_err = dict(app.last_snap or {})

# Next poll succeeds without needing manual cache clear because error did not overwrite last_sig
app._refresh_data()
sig_after_recover = app.last_sig
snap_after_recover = dict(app.last_snap or {})

# Confirmed empty snapshot (file removed) resets UI & caches empty sig
os.unlink(${JSON.stringify(usagePath)})
app._refresh_data()
sig_empty = app.last_sig
snap_empty = app.last_snap

print(json.dumps({
    "initial_used": snap_initial.get("usedTokens"),
    "sig_kept_on_err": sig_during_err == sig_initial,
    "used_kept_on_err": snap_during_err.get("usedTokens"),
    "recovered_used": snap_after_recover.get("usedTokens"),
    "sig_updated_on_recover": sig_after_recover != sig_initial,
    "empty_sig": list(sig_empty) if sig_empty else None,
    "empty_snap": snap_empty,
}))
`,
      );

      expect(res.initial_used).toBe(10200);
      expect(res.sig_kept_on_err).toBe(true);
      expect(res.used_kept_on_err).toBe(10200);
      expect(res.recovered_used).toBe(20400);
      expect(res.sig_updated_on_recover).toBe(true);
      expect(res.empty_sig).toEqual(["empty", 0]);
      expect(res.empty_snap).toBeNull();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("skips non-numeric token records, accepts Hook transcriptPath with Windows case tolerance, and rejects Junctions", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-hud-hook-"));
    try {
      const cfgDir = join(tmp, "magpie");
      const brainDir = join(tmp, "brain");
      const outsideDir = join(tmp, "outside");
      const activePath = join(tmp, "active_state.json");
      const convDir = join(brainDir, "conv-hook-01", ".system_generated", "logs");
      mkdirSync(cfgDir, { recursive: true });
      mkdirSync(convDir, { recursive: true });
      mkdirSync(join(outsideDir, "logs"), { recursive: true });

      const tp = join(convDir, "transcript_full.jsonl");
      const outsideTp = join(outsideDir, "logs", "transcript.jsonl");
      writeFileSync(
        tp,
        [
          JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: "NaN", output_tokens: 10 }),
          JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: true, output_tokens: 10 }),
          JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: -5, output_tokens: 10 }),
          JSON.stringify({
            type: "PLANNER_RESPONSE",
            step_index: 4,
            model: "gemini-2.5-pro",
            input_tokens: 5000,
            cache_read_tokens: 20000,
            output_tokens: 300,
          }),
        ].join("\n") + "\n",
        "utf-8",
      );
      writeFileSync(
        outsideTp,
        `${JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: 999, output_tokens: 1 })}\n`,
        "utf-8",
      );

      // Malformed + valid rows in usage.jsonl
      writeFileSync(
        join(cfgDir, "usage.jsonl"),
        [
          JSON.stringify({ model: "gpt-4o", in: "bad", out: 100 }),
          JSON.stringify({ model: "gpt-4o", in: null, cache_read: false, out: 100 }),
          JSON.stringify({
            t: "2026-11-30T05:00:00Z",
            agent: "codex",
            model: "gpt-4o",
            in: 2000,
            cache_read: 6000,
            out: 100,
          }),
        ].join("\n") + "\n",
        "utf-8",
      );

      // External junction inside brainDir must be rejected
      const linkType = process.platform === "win32" ? "junction" : "dir";
      symlinkSync(outsideDir, join(brainDir, "conv-junction"), linkType);

      const givenHookPath = process.platform === "win32" ? tp.toUpperCase() : tp;
      writeFileSync(
        activePath,
        JSON.stringify({
          activeConversationId: "conv-hook-01",
          activeTranscriptPath: givenHookPath,
          updatedTs: Date.now() / 1000 + 60,
        }),
        "utf-8",
      );

      const res = runPythonProbe(
        {
          HOME: tmp,
          USERPROFILE: tmp,
          MAGPIE_CONFIG_DIR: cfgDir,
          MAGPIE_CONTEXT_STATE_DIR: join(cfgDir, "context-window"),
          ANTIGRAVITY_BRAIN_DIR: brainDir,
          ANTIGRAVITY_ACTIVE_STATE: activePath,
        },
        `
pair, err = hud._find_active_transcript()
snap_res = hud.parse_transcript_snapshot(pair[0], pair[1]) if pair else None
gw_res = hud.read_gateway_usage()
junc_valid = hud._is_allowed_conv_dir(Path(${JSON.stringify(join(brainDir, "conv-junction"))}), Path(${JSON.stringify(brainDir)}))
outside_valid = hud._validate_transcript_path(${JSON.stringify(outsideTp)}, Path(${JSON.stringify(brainDir)}), "conv-junction")
print(json.dumps({
    "err": err,
    "conv_id": pair[0] if pair else None,
    "snap_status": snap_res.status if snap_res else None,
    "snap_used": snap_res.snapshot["usedTokens"] if (snap_res and snap_res.snapshot) else None,
    "gw_status": gw_res.status,
    "gw_used": gw_res.snapshot["usedTokens"] if gw_res.snapshot else None,
    "junc_valid": junc_valid,
    "outside_valid": outside_valid is not None,
}))
`,
      );

      expect(res.err).toBeNull();
      expect(res.conv_id).toBe("conv-hook-01");
      expect(res.snap_status).toBe("ok");
      expect(res.snap_used).toBe(25300);
      expect(res.gw_status).toBe("ok");
      expect(res.gw_used).toBe(8100);
      expect(res.junc_valid).toBe(false);
      expect(res.outside_valid).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("lib/hud.mjs lifecycle state in isolated sandbox", () => {
  test("getHudStatus cleans stale hud.pid and reports stopped", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-libhud-"));
    const prevState = process.env.MAGPIE_CONTEXT_STATE_DIR;
    process.env.MAGPIE_CONTEXT_STATE_DIR = tmp;
    try {
      const pidFile = join(tmp, "hud.pid");
      writeFileSync(pidFile, "9999999", "utf-8");
      const status = await getHudStatus();
      if (process.platform === "win32") {
        expect(status.supported).toBe(true);
        expect(status.running).toBe(false);
        expect(status.reason).toBe("stopped");
        expect(existsSync(pidFile)).toBe(false);
      } else {
        expect(status.supported).toBe(false);
        expect(status.reason).toBe("unsupported");
      }
    } finally {
      if (prevState === undefined) delete process.env.MAGPIE_CONTEXT_STATE_DIR;
      else process.env.MAGPIE_CONTEXT_STATE_DIR = prevState;
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
