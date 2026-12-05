import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");
const WINDOWS = process.env.SystemRoot || "C:\\Windows";
const POWERSHELL = path.join(WINDOWS, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// Both features are "wait for the Codex CDP port :9229 -> attach -> inject a payload"
// hosts. They ship as battle-tested, self-healing resident scripts; folding them into
// the plugin's single CDP connection would mean re-porting TokenLens' binding RPC
// (rollout-history) and the skin update binding, so we supervise them as child
// processes instead: magpie owns their lifecycle, the payloads stay untouched.
//
//   skin      -> powershell -File <皮肤>\skin-host.ps1 -Watch
//   dashboard -> node <仪表盘>\standalone\tokenlens-host.mjs
const HOSTS = {
  skin: {
    label: "皮肤",
    dir: (env) => path.resolve(env.SKIN_DIR || path.join(PLUGIN_ROOT, "hosts", "skin")),
    script: (dir) => path.join(dir, "skin-host.ps1"),
    args: (dir) => ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(dir, "skin-host.ps1"), "-Watch"],
    exe: (env) => env.SKIN_POWERSHELL || POWERSHELL,
    match: "skin-host[.]ps1"
  },
  dashboard: {
    label: "任务仪表盘",
    dir: (env) => path.resolve(env.TOKENLENS_DIR || path.join(PLUGIN_ROOT, "hosts", "tokenlens")),
    script: (dir) => path.join(dir, "standalone", "tokenlens-host.mjs"),
    args: (dir) => [path.join(dir, "standalone", "tokenlens-host.mjs")],
    exe: (env) => env.NODE_EXE || process.execPath,
    match: "tokenlens-host[.]mjs"
  }
};

function magpieDir(env) {
  return env.MAGPIE_CONFIG_DIR || path.join(os.homedir(), ".config", "magpie");
}

function safeExists(file) {
  try { return fs.existsSync(file); } catch { return false; }
}

function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return { skin: parsed.skin === true, dashboard: parsed.dashboard === true };
  } catch {
    return { skin: false, dashboard: false };
  }
}

function writeState(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + ".tmp-" + process.pid + "-" + Math.random().toString(16).slice(2);
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(temp, file);
}

function alive(child) {
  return !!child && child.exitCode === null && child.signalCode === null && child.killed !== true;
}

export function createHosts(options = {}) {
  const env = options.env || process.env;
  const spawnImpl = options.spawnImpl || spawn;
  const stateFile = path.join(magpieDir(env), "codex-toolbox-hosts.json");
  const actual = { skin: null, dashboard: null };
  const lastError = { skin: null, dashboard: null };
  let timer = null;

  function killTreeImpl(pid) {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch { /* already gone */ }
  }

  function killMatchImpl(pattern) {
    // Only ever targets the two host payloads, never Codex. The [.] keeps the
    // running powershell's own command line from matching itself.
    const script =
      "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match '" +
      pattern + "' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }";
    try {
      execFileSync(POWERSHELL, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true, stdio: "ignore" });
    } catch { /* best effort */ }
  }

  const killTree = options.killTreeImpl || killTreeImpl;
  const killMatch = options.killMatchImpl || killMatchImpl;
  // Legacy standalone installers registered their own scheduled tasks. magpie is the
  // carrier now, so drop them (best effort) or the old task would relaunch a second host.
  const legacyTasks = options.legacyTaskNames || ["TokenLens Host", "Codex Skin Host"];
  const unregisterTask = options.unregisterTaskImpl || ((name) => {
    try { execFileSync("schtasks", ["/Delete", "/TN", name, "/F"], { windowsHide: true, stdio: "ignore" }); } catch { /* absent */ }
  });

  function defOf(name) {
    const def = HOSTS[name];
    if (!def) throw new Error("unknown host: " + name);
    return def;
  }

  function spawnHost(name) {
    const def = defOf(name);
    const dir = def.dir(env);
    const script = def.script(dir);
    if (!safeExists(script)) {
      throw new Error("找不到 " + def.label + " 宿主脚本：" + script);
    }
    const exe = def.exe(env);
    let child;
    try {
      child = spawnImpl(exe, def.args(dir), { cwd: dir, windowsHide: true, stdio: "ignore" });
    } catch (error) {
      throw new Error("启动 " + def.label + " 宿主失败：" + String((error && error.message) || error));
    }
    if (child && typeof child.on === "function") {
      child.on("error", (error) => {
        lastError[name] = String((error && error.message) || error);
        if (actual[name] === child) actual[name] = null;
      });
      child.on("exit", () => {
        if (actual[name] === child) actual[name] = null;
      });
    }
    actual[name] = child;
    lastError[name] = null;
    return child;
  }

  function ensureHost(name) {
    const desired = readState(stateFile)[name];
    if (desired && !alive(actual[name])) return spawnHost(name);
    if (!desired && alive(actual[name])) killHost(name);
    return actual[name];
  }

  function killHost(name) {
    const child = actual[name];
    actual[name] = null;
    if (child && child.pid) killTree(child.pid);
  }

  function status() {
    const stored = readState(stateFile);
    const out = {};
    for (const name of Object.keys(HOSTS)) {
      const def = HOSTS[name];
      const dir = def.dir(env);
      const script = def.script(dir);
      out[name] = {
        label: def.label,
        enabled: stored[name] === true,
        running: alive(actual[name]),
        pid: actual[name] && actual[name].pid ? actual[name].pid : null,
        dir,
        script,
        exists: safeExists(script),
        lastError: lastError[name] || null
      };
    }
    return out;
  }

  function set(name, on) {
    defOf(name);
    const stored = readState(stateFile);
    stored[name] = !!on;
    writeState(stateFile, stored);
    if (on) {
      try {
        ensureHost(name);
      } catch (error) {
        const revert = readState(stateFile);
        revert[name] = false;
        writeState(stateFile, revert);
        throw error;
      }
    } else {
      killHost(name);
    }
    return status();
  }

  function reconcile() {
    // A fresh plugin service may be starting while an older run left an orphan or a
    // killed task left a live host. Clear any matching process first, then respawn the
    // ones whose switch is on.
    for (const name of Object.keys(HOSTS)) killMatch(HOSTS[name].match);
    for (const name of legacyTasks) {
      try { unregisterTask(name); } catch { /* best effort */ }
    }
    for (const name of Object.keys(actual)) actual[name] = null;
    const stored = readState(stateFile);
    for (const name of Object.keys(HOSTS)) {
      if (stored[name]) {
        try { ensureHost(name); } catch (error) { lastError[name] = String((error && error.message) || error); }
      }
    }
    return status();
  }

  function startWatchdog(intervalMs = 20000) {
    if (timer) return;
    timer = setInterval(() => {
      const stored = readState(stateFile);
      for (const name of Object.keys(HOSTS)) {
        if (!stored[name]) continue;
        try { if (!alive(actual[name])) spawnHost(name); }
        catch (error) { lastError[name] = String((error && error.message) || error); }
      }
    }, intervalMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  function stopWatchdog() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { stateFile, set, status, reconcile, ensureHost, killHost, startWatchdog, stopWatchdog };
}

export const hosts = createHosts();
export const hostStatus = () => hosts.status();
export const setHost = (name, on) => hosts.set(name, on);
export const reconcileHosts = () => hosts.reconcile();
export const startHostWatchdog = (intervalMs) => hosts.startWatchdog(intervalMs);
