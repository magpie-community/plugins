import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { apiInstallation, cancelRecovery, checkApiLock, inspectWeb, maintenanceEnv, parseLocalApiUrl, runningApiVersion } from "./local.mjs";

const run = promisify(execFile);
const script = fileURLToPath(new URL("local.mjs", import.meta.url));
const ROOT_TTL = 5 * 60 * 1000;
const NODE_TTL = 5 * 60 * 1000;
const ALLOWED_ACTIONS = new Set(["web", "status", "latest", "start", "stop", "open", "update", "copy-maintenance"]);

let cachedNodePath = "";
let nodeAt = 0;

export async function resolveNodePath() {
  const now = Date.now();
  if (cachedNodePath && now - nodeAt < NODE_TTL) return cachedNodePath;
  if (basename(process.execPath).toLowerCase() === "node.exe" && existsSync(process.execPath)) {
    cachedNodePath = process.execPath;
    nodeAt = now;
    return cachedNodePath;
  }
  if (process.platform === "win32") {
    try {
      const { stdout } = await run("where.exe", ["node.exe"], { env: maintenanceEnv(), windowsHide: true, timeout: 3000 });
      const found = stdout.split(/\r?\n/).map(s => s.trim()).find(p => p && isAbsolute(p) && existsSync(p));
      if (found) {
        cachedNodePath = found;
        nodeAt = now;
        return cachedNodePath;
      }
    } catch { /* fallback below */ }
  }
  return "node.exe";
}

function psQuote(value) {
  return "'" + String(value ?? "").replaceAll("'", "''") + "'";
}

export function buildMaintenanceCommand({ root = "", script: scriptPath = script, broken = [], locked = false, sitePackages = "", nodePath = "node.exe", port = 8888 } = {}) {
  const diagnosticPath = sitePackages || (root ? join(root, ".venv", "Lib", "site-packages") : "");
  const diagnosticCommand = Array.isArray(broken) && broken.length && diagnosticPath
    ? `Get-ChildItem -LiteralPath ${psQuote(diagnosticPath)} -Filter '~indsight*' -ErrorAction SilentlyContinue | Select-Object FullName, LastWriteTime`
    : "";
  if (!locked) return { maintenanceCommand: "", diagnosticCommand };
  const validPort = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535 ? Number(port) : 8888;
  const portArg = validPort !== 8888 ? ` --port ${validPort}` : "";
  return {
    maintenanceCommand: `& ${psQuote(nodePath || "node.exe")} ${psQuote(scriptPath)} maintain${portArg}`,
    diagnosticCommand
  };
}

function copyClipboard(text) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-STA", "-Command",
      "[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())"
    ], { env: maintenanceEnv(), windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
    const timer = setTimeout(() => { child.kill(); reject(Error("timeout")); }, 6000);
    let stderr = "";
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-512); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(Error(stderr.trim() || "exit-" + code));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(Buffer.from(String(text), "utf8"));
  });
}

async function local(action, onProgress, instance) {
  if (action === "web" || action === "status") return inspectWeb({ light: action === "web" });
  const nodeExe = await resolveNodePath();
  const args = [script, action];
  if (instance) args.push("--instance=" + instance);
  if (action === "start" || action === "resume") args.push("--app=" + process.ppid);
  const limit = action === "update" ? 1100000 : action === "start" ? 300000 : action === "resume" ? 50000 : 20000;
  if (!onProgress) {
    const { stdout } = await run(nodeExe, args, {
      env: maintenanceEnv(), windowsHide: true, timeout: limit
    });
    return JSON.parse(stdout);
  }
  return new Promise((resolve, reject) => {
    const child = spawn(nodeExe, [...args, "--stream"], { env: maintenanceEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const timeout = setTimeout(() => { child.kill(); reject(Error("timeout")); }, limit);
    let finalResult;
    let stderr = "";
    const rl = createInterface({ input: child.stdout });
    rl.on("line", line => {
      try {
        const msg = JSON.parse(line);
        if (msg.type === "progress") onProgress(msg);
        else if (msg.type === "result") finalResult = msg.result;
      } catch { /* ignore non-JSON line */ }
    });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-1024); });
    child.once("error", error => { clearTimeout(timeout); reject(error); });
    child.once("close", code => {
      clearTimeout(timeout);
      rl.close();
      if (finalResult) resolve(finalResult);
      else reject(Error(stderr.trim() || "exit-" + code));
    });
  });
}

export function createManagement(execute = local, platform = process.platform, copyText = copyClipboard, getNodePath = resolveNodePath) {
  let job;
  let observed;
  let cachedRoot = "";
  let rootAt = 0;
  const pending = new Map();
  function inspect(action) {
    if (!pending.has(action)) {
      const request = execute(action).finally(() => {
        if (pending.get(action) === request) pending.delete(action);
      });
      pending.set(action, request);
    }
    return pending.get(action);
  }
  let cachedLatest;
  let latestCheckedAt = 0;
  let pendingLatest;

  async function readApi() {
    if (execute === local) {
      const now = Date.now();
      const useCache = cachedRoot && now - rootAt < ROOT_TTL;
      const api = await apiInstallation(useCache ? cachedRoot : undefined).catch(() => undefined);
      if (api?.root) {
        if (!useCache || api.root !== cachedRoot) rootAt = now;
        cachedRoot = api.root;
      } else {
        cachedRoot = "";
      }
      const locked = api ? await checkApiLock(api.root).catch(() => "") : "";
      return {
        version: api?.version,
        ambiguous: api?.ambiguous,
        root: api?.root || "",
        sitePackages: api?.sitePackages || "",
        locked: Boolean(locked),
        broken: api?.broken ?? []
      };
    }
    const api = await execute("version").catch(() => ({}));
    return {
      version: api?.version,
      ambiguous: api?.ambiguous,
      root: api?.root || "",
      sitePackages: api?.sitePackages || "",
      locked: Boolean(api?.locked),
      broken: Array.isArray(api?.broken) ? api.broken : []
    };
  }

  async function current(action) {
    const before = job;
    const status = await inspect(action);
    if (before !== job) return { error: "refresh-required" };
    observed = status.instance;
    return status;
  }

  function eligible(options) {
    if (platform !== "win32" || !options || options.api_key || options.api_key_env) return false;
    const { localApi, port } = parseLocalApiUrl(options.hindsight_api);
    return localApi && port === 8888;
  }

  async function manage(input, options = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "invalid-action" };
    const { action, instance } = input;
    if (!ALLOWED_ACTIONS.has(action) || Object.keys(input).some(key => key !== "action" && key !== "instance") ||
        (instance !== undefined && (!["start", "stop", "open"].includes(action) || typeof instance !== "string" ||
          !/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json|(?:external|free)-(?:9999|19999))$/.test(instance))))
      return { error: "invalid-action" };
    if (platform !== "win32") return { error: "unsupported" };
    // This helper controls a fixed unauthenticated loopback deployment. Refuse
    // even status/clipboard requests before discovering local paths or jobs.
    if (!eligible(options)) return { error: "not-local" };
    const localApi = true, port = 8888;
    if (action === "web") return { ...await current("web"), localApi, job };
    if (action === "copy-maintenance") {
      const [api, nodePath] = await Promise.all([readApi(), getNodePath()]);
      if (api.ambiguous) return { error: "api-unverified" };
      const commands = buildMaintenanceCommand({
        root: api.root,
        script,
        broken: api.broken,
        locked: api.locked,
        sitePackages: api.sitePackages,
        nodePath,
        port
      });
      const text = api.broken.length ? commands.diagnosticCommand : commands.maintenanceCommand;
      if (!text) return { error: "no-command" };
      try {
        await copyText(text);
        return { copied: true };
      } catch (error) {
        return { error: "copy-failed", detail: String(error?.message || "").slice(0, 200) };
      }
    }
    if (action === "status" || action === "latest") {
      // Only the explicit check contacts package registries. A failed retry
      // replaces both fields so stale results cannot pass as a fresh check.
      if (action === "latest") {
        pendingLatest ??= execute("latest").catch(() => null).then(data => {
          cachedLatest = { api: data?.api || "", web: data?.web || "" };
          latestCheckedAt = Date.now();
        }).finally(() => { pendingLatest = undefined; });
      }
      const previous = job;
      const [api, web, nodePath, running] = await Promise.all([
        readApi(), current("status"), getNodePath(), execute === local ? runningApiVersion(port) : undefined,
        action === "latest" ? pendingLatest : undefined
      ]);
      if (previous !== job) return { error: "refresh-required" };
      const { maintenanceCommand, diagnosticCommand } = buildMaintenanceCommand({
        root: api.root,
        script,
        broken: api.broken,
        locked: api.locked,
        sitePackages: api.sitePackages,
        nodePath,
        port
      });
      return {
        ...web,
        localApi,
        apiVersion: api.ambiguous ? undefined : api.version,
        apiRunning: running || undefined,
        apiAmbiguous: api.ambiguous,
        apiRoot: api.root,
        apiLocked: api.locked,
        apiBroken: api.broken,
        maintenanceCommand,
        diagnosticCommand,
        latest: cachedLatest,
        latestCheckedAt,
        checkingLatest: Boolean(pendingLatest),
        job
      };
    }
    if (job?.running) return { error: "busy" };
    // An old frame without an observed instance must refresh too. In
    // particular, never let it stop whatever happens to be running now.
    if (["start", "stop", "open"].includes(action) && (!instance || instance !== observed))
      return { error: "instance-changed" };
    if (instance && action === "stop" && execute === local) cancelRecovery(instance);
    return begin(action, instance);
  }

  function begin(action, instance) {
    pending.clear();
    const labels = { update: "正在准备更新…", start: "正在启动 Web…", stop: "正在停止 Web…",
      resume: "正在检查能否恢复 Web…", open: "正在打开浏览器…" };
    job = { action, running: true, startedAt: Date.now(), step: 0,
      total: action === "update" ? 5 : action === "start" ? 2 : 1, label: labels[action], detail: "" };
    const onProgress = progress => {
      if (!job?.running) return;
      job = { ...job, step: progress.step, total: progress.total, label: progress.label, detail: progress.detail || "" };
    };
    void execute(action, onProgress, instance).then(result => {
      pending.clear();
      observed = undefined;
      if (action === "update") { rootAt = 0; }
      job = {
        action, running: false, startedAt: job.startedAt, finishedAt: Date.now(),
        step: result.error ? job.step : job.total, total: job.total,
        error: result.error, detail: result.detail || "",
        resumed: action === "resume" && !!result.online && !!result.managed,
        changed: result.changed, apiVersion: result.apiVersion, pins: result.pins, web: result.web, webSkipped: result.webSkipped
      };
    }).catch(error => {
      pending.clear();
      job = { action, running: false, startedAt: job.startedAt, finishedAt: Date.now(),
        step: job.step, total: job.total, error: error.code === "ENOENT" ? "node-missing" :
          error.message === "timeout" ? "operation-timeout" : "local-failed", detail: "" };
    });
    return { job };
  }

  // Only a newly bound plugin host may resume an interrupted local session.
  // There is deliberately no corresponding action in the HTTP allowlist.
  function hasSession() {
    return !!process.env.LOCALAPPDATA && existsSync(join(process.env.LOCALAPPDATA, "Magpie", "hindsight-runtime", "web-session.json"));
  }

  manage.scheduleRecovery = (options, hasTicket = hasSession, delay = 1500) => {
    if (job || !eligible(options()) || !hasTicket()) return;
    // Report the handoff before the previous Windows job releases its port.
    // Otherwise the first visible status can invite another start for 15 s.
    const waiting = job = { action: "resume", running: true, startedAt: Date.now(), label: "正在检查上次运行…" };
    const timer = setTimeout(() => {
      job = undefined;
      if (eligible(options()) && hasTicket()) begin("resume");
    }, delay);
    timer.unref?.();
    return () => {
      clearTimeout(timer);
      if (job === waiting) job = undefined;
    };
  };
  return manage;
}
