import { readJson } from "../lib/hindsight.mjs";
import { createServer } from "node:net";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdir, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, dirname, isAbsolute, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { processStatus } from "./proc.mjs";

const run = promisify(execFile);
const directory = join(process.env.LOCALAPPDATA || ".", "Magpie", "hindsight-runtime");
const packageName = "@vectorize-io/hindsight-control-plane";
const ports = [9999, 19999];
const files = path => readdir(path).catch(() => []);
const json = async file => JSON.parse(await readFile(file, "utf8"));

// Windows environment names are case-insensitive. Keep the host environment
// intact, including the configuration needed by the plugin's API client.
export function maintenanceEnv(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => key.toUpperCase() !== "MAGPIE_HINDSIGHT_API_KEY"));
}

export async function webPackage() {
  const cache = join(process.env.npm_config_cache || join(process.env.LOCALAPPDATA, "npm-cache"), "_npx");
  const releases = (await files(directory)).filter(n => /^web-\d+$/.test(n)).sort().reverse();
  const candidates = [...releases.map(name => join(directory, name)), ...(await files(cache)).map(name => join(cache, name))];
  for (const base of candidates) {
    try {
      const root = join(base, "node_modules", packageName);
      const { name, version } = await json(join(root, "package.json"));
      const server = join(root, "standalone", "server.js");
      if (name === packageName && existsSync(server)) return { server, version };
    } catch { /* Ignore unrelated npx caches. */ }
  }
}

const ticketPath = join(directory, "web-session.json");

function processState(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  const { state } = processStatus(pid);
  return state === "alive" || state === "dead" ? state : "unknown";
}

// A live PID may have been reused. Check each new marker against the actual
// wrapper, not just the port. CLI actions run in fresh processes and recheck.
const verified = new Map();
async function ownerState(name, pid, port) {
  const state = processState(pid);
  if (state !== "alive" || process.platform !== "win32") return state;
  if (verified.get(name) === pid) return "alive";
  const check = "$p=Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "' -ErrorAction Stop;" +
    "if ($p.Name -eq 'node.exe' -and $p.CommandLine -match '[\\\\/]web-process\\.mjs\"?\\s' " +
    "-and $p.CommandLine -match '[\\\\/]hindsight-runtime\"?\\s+\"?" + port + "\"?\\s') { 'owned' }";
  try {
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", check],
      { env: maintenanceEnv(), timeout: 4000, windowsHide: true });
    if (stdout.trim() !== "owned") return "unknown";
    if (verified.size >= 4) verified.clear();
    verified.set(name, pid);
    return "alive";
  } catch { return "unknown"; }
}

async function webRecords() {
  const records = [];
  for (const name of await files(directory)) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/.test(name)) continue;
    const marker = join(directory, name);
    try {
      const { port, pid, version } = await json(marker);
      if (ports.includes(port) && Number.isSafeInteger(pid) && pid > 0)
        records.push({ name, marker, port, pid, version, state: await ownerState(name, pid, port) });
    } catch { /* Ignore incomplete markers. Only a control action can remove one. */ }
  }
  return records;
}

// Withdraw recovery intent before acknowledging Stop to a browser. A host
// reload can interrupt the worker before it removes the actual stop marker.
export function cancelRecovery(instance) {
  try {
    if (JSON.parse(readFileSync(ticketPath, "utf8")).name === instance)
      rmSync(ticketPath, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}

// A detached Node process still belongs to the Magpie plugin host's Windows
// job. Bind recovery to the lifetime of the *app*, not just a reusable PID.
async function appSession() {
  const arg = process.argv.find(a => /^--app=\d+$/.test(a));
  const pid = Number(arg?.slice(6));
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0) return "";
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "$p=Get-Process -Id " + pid + " -ErrorAction Stop; if ($p.ProcessName -eq 'magpie') { $p.StartTime.ToUniversalTime().Ticks }"],
    { windowsHide: true, env: maintenanceEnv(), timeout: 4000 }).catch(() => ({ stdout: "" }));
  return /^\d+$/.test(stdout.trim()) ? pid + "@" + stdout.trim() : "";
}

export async function resumeWeb({
  session = appSession, ticket = () => json(ticketPath).catch(() => null), records = webRecords,
  hostGone = pid => processState(pid) === "dead", consume = () => rm(ticketPath),
  start = startWeb
} = {}) {
  const last = await ticket();
  if (!last?.session || !hostGone(last.host)) return {};
  const marker = (await records()).find(m => m.name === last.name && m.pid === last.pid && m.port === last.port);
  if (marker?.state !== "dead" || await session() !== last.session) return {};
  await consume();
  return start(undefined, { resume: true, port: last.port, session: last.session });
}

export function binding(port) {
  return new Promise(resolve => {
    const server = createServer();
    server.once("error", error => resolve(error.code));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve("free")));
  });
}

async function dashboard(response) {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html") || !response.body) {
    void response.body?.cancel().catch(() => {});
    return false;
  }
  // Only the head identifies the control plane. A dashboard can be hundreds
  // of KB; never buffer a full arbitrary response from an occupied port.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = "";
  try {
    while (html.length < 65536) {
      const { value, done } = await reader.read();
      if (done) break;
      html += decoder.decode(value.subarray(0, 65536 - html.length), { stream: true });
      if (/<title[^>]*>Hindsight Control Plane/i.test(html)) return true;
      if (/<\/head>/i.test(html)) break;
    }
    return false;
  } finally { void reader.cancel().catch(() => {}); }
}

export async function probe(port, fetcher = fetch, light = false) {
  const base = "http://127.0.0.1:" + port;
  const get = path => fetcher(base + path, { redirect: "error", signal: AbortSignal.timeout(2500) });
  let result;
  try {
    const health = await get("/api/health");
    const data = await readJson(health, 65536);
    if (data.service !== "hindsight-control-plane") return null;
    const otherApi = data.dataplane?.url && !/^http:\/\/(?:localhost|127\.0\.0\.1):8888\/?$/i.test(data.dataplane.url);
    result = { port, connected: !otherApi && health.ok && data.status === "ok" && data.dataplane?.status === "connected",
      ...(otherApi ? { otherApi: true } : {}) };
    if (light) return result;
  } catch { /* A slow API must not make a working dashboard look stopped. */ }
  try {
    if (await dashboard(await get("/dashboard"))) return result ?? { port, connected: false, healthUnknown: true };
  } catch { /* Still listening, but not a verified dashboard. */ }
  return null;
}

export async function inspectWeb({ records = webRecords, installed = webPackage, bind = binding, check = probe, light = false } = {}) {
  const [markers, pkg, checks, ticket] = await Promise.all([records(), light ? undefined : installed(), Promise.all(ports.map(async port => {
    const code = await bind(port);
    const web = code === "free" ? null : await check(port, fetch, light);
    return { port, code, web };
  })), records === webRecords ? json(ticketPath).catch(() => null) : null]);
  // The wrapper writes its marker before the dashboard starts listening.
  // Keep it stoppable during startup, but prefer a verified online dashboard.
  for (const item of checks) {
    item.owner = markers.find(m => m.port === item.port && m.state === "alive");
  }
  const selected = checks.find(c => c.web && c.owner) ?? checks.find(c => c.web)
    ?? checks.find(c => c.owner && c.code !== "free") ?? checks.find(c => c.owner);
  const { web, owner } = selected ?? {};
  const uncertain = !selected && checks.some(c => c.code !== "free");
  const available = checks.find(c => !c.owner && c.code === "free")?.port;
  const interrupted = !selected && markers.some(m => m.state === "dead");
  const instance = owner?.name || (web ? "external-" + web.port : available ? "free-" + available : undefined);
  return {
    port: selected?.port, online: !!web, connected: !!web?.connected, managed: !!owner,
    ...(uncertain ? { uncertain } : {}), ...(web?.otherApi ? { otherApi: true } : {}),
    ...(web?.healthUnknown ? { healthUnknown: true } : {}),
    primary: checks[0].code, available, instance,
    ...(interrupted ? { interrupted } : {}),
    ...(owner && ticket?.name !== owner.name ? { resumeUnavailable: true } : {}),
    version: owner?.version, installed: pkg?.version
  };
}

function cleanError(error) {
  const raw = [error?.stderr, error?.stdout, error?.message].filter(Boolean).join("\n")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^WARNING:\s+Ignoring invalid distribution/i.test(line));
  const preferred = raw.find(line => /(?:error|exception|failed|locked|permission|timeout|requires|winerror)/i.test(line)) || raw.at(-1) || "";
  return preferred.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 260);
}

function upgradeFailure(error) {
  const detail = cleanError(error);
  if (isLockError(detail)) return { error: "api-running", detail };
  if (error?.killed || /timed? ?out/i.test(error?.message || "")) return { error: "api-timeout", detail };
  return { error: "api-update", detail };
}

function isLockError(text) {
  return /(?:WinError\s+(?:5|32)|EBUSY|being used by another process|Access is denied|PermissionError)/i.test(text || "");
}

function emitProgress(onProgress, step, total, label, detail = "") {
  onProgress?.({ step, total, label, detail });
}

export function parseLocalApiUrl(value = "http://127.0.0.1:8888") {
  const match = typeof value === "string" && /^http:\/\/(127\.0\.0\.1|localhost)(?::(\d{1,5}))?\/?$/i.exec(value.trim());
  if (!match) return { localApi: false, port: 8888 };
  const port = match[2] ? Number(match[2]) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { localApi: false, port: 8888 };
  return { localApi: true, port };
}

export function formatMaintainProgress({ step, total, label, detail = "" } = {}) {
  const prefix = step && total ? `[${step}/${total}] ` : "";
  return `${prefix}${label || ""}${detail ? " — " + detail : ""}`.trim();
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return sec < 10 ? (Math.max(0, ms) / 1000).toFixed(1) + "s" : sec + "s";
  return Math.floor(sec / 60) + "m " + String(sec % 60).padStart(2, "0") + "s";
}

export function formatMaintainSummary(summary = {}) {
  const bar = "─".repeat(48);
  const statusLabel = summary.status || (summary.exitCode === 0 ? "成功" : summary.exitCode === 130 ? "已中止（退出码 130）" : `失败（退出码 ${summary.exitCode ?? 1}）`);
  const lines = [bar, `状态：${statusLabel}`];
  if (summary.elapsedMs != null) lines.push(`耗时：${formatDuration(summary.elapsedMs)}`);
  if (summary.api) lines.push(`API ：${summary.api}`);
  if (summary.web) lines.push(`Web ：${summary.web}`);
  if (summary.task) lines.push(`任务：${summary.task}`);
  if (summary.health) lines.push(`健康：${summary.health}`);
  if (summary.detail) lines.push(`详情：${summary.detail}`);
  if (summary.nextStep) lines.push(`下一步：${summary.nextStep}`);
  lines.push(bar);
  return lines.join("\n");
}

function parseMaintainArgs(argv) {
  let port = 8888;
  let seenPort = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" || arg.startsWith("--port=")) {
      if (seenPort) return { error: "参数 --port 不能重复指定。" };
      seenPort = true;
      const raw = arg === "--port" ? argv[++i] : arg.slice(7);
      if (!/^\d{1,5}$/.test(raw || "")) return { error: "无效端口：" + String(raw ?? "") + "（需为 1-65535 的整数）。" };
      const parsed = Number(raw);
      if (parsed < 1 || parsed > 65535) return { error: "无效端口：" + raw + "（需为 1-65535 的整数）。" };
      port = parsed;
      continue;
    }
    return { error: "不支持的参数：" + arg };
  }
  return { port };
}

function psSingleQuote(value) {
  return "'" + String(value ?? "").replaceAll("'", "''") + "'";
}

async function defaultIsAdmin() {
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"],
    { env: maintenanceEnv(), timeout: 8000, windowsHide: true });
  return stdout.trim() === "True";
}

export async function defaultInspectTask(execute = run) {
  const scriptText = [
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
    "$t = Get-ScheduledTask -TaskName 'Hindsight_Server' -TaskPath '\\' -ErrorAction SilentlyContinue",
    "if (-not $t) { @{ exists = $false; state = ''; enabled = $false } | ConvertTo-Json -Compress }",
    "else { $s = [string]$t.State; $arg = if ($t.Actions.Count -eq 1) { [string]$t.Actions[0].Arguments } else { '' }; @{ exists = $true; state = $s; enabled = ($s -ne 'Disabled'); args = $arg } | ConvertTo-Json -Compress }"
  ].join("\n");
  const { stdout } = await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", scriptText],
    { env: maintenanceEnv(), timeout: 8000, windowsHide: true });
  const parsed = JSON.parse(stdout.trim() || "{}");
  const script = typeof parsed.args === "string" ? parsed.args.trim().replace(/^"|"$/g, "") : "";
  const root = isAbsolute(script) && /[\\/]start-hidden\.vbs$/i.test(script) ? dirname(script) : "";
  return { exists: Boolean(parsed.exists), state: String(parsed.state || ""), enabled: Boolean(parsed.enabled), root };
}

async function defaultStartTask() {
  await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Start-ScheduledTask -TaskName 'Hindsight_Server' -TaskPath '\\' -ErrorAction Stop"],
    { env: maintenanceEnv(), timeout: 10000, windowsHide: true });
}

async function defaultListProcesses(root, port) {
  const scriptText = [
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
    "$ErrorActionPreference = 'Stop'",
    "$all = @(Get-CimInstance Win32_Process -Filter \"Name LIKE 'python%' OR Name LIKE 'hindsight-api%'\")",
    "$named = @($all | ForEach-Object { @{ pid = [int]$_.ProcessId; path = ($_.ExecutablePath + ''); parent = [int]$_.ParentProcessId; born = $_.CreationDate.Ticks } })",
    "$listeners = @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq " + Number(port) + " | ForEach-Object { $p = Get-Process -Id $_.OwningProcess; @{ pid = $p.Id; name = $p.ProcessName; path = ($p.Path + ''); started = [string]$p.StartTime.Ticks } })",
    "@{ named = $named; listeners = $listeners } | ConvertTo-Json -Depth 4 -Compress"
  ].join("; ");
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", scriptText],
    { env: maintenanceEnv(), timeout: 10000, windowsHide: true });
  const parsed = JSON.parse(stdout);
  if (!Array.isArray(parsed.listeners) || !Array.isArray(parsed.named)) throw Error("无法确认本机 API 进程。");
  return parsed;
}

async function defaultStopProcesses(pids, snapshot) {
  const checks = pids.map(pid => {
    const { started } = snapshot.listeners.find(p => p.pid === pid);
    if (!/^\d+$/.test(started)) throw Error("无法确认 API 进程启动时间。");
    return "$p = Get-Process -Id " + pid + "; if ($p.StartTime.Ticks -ne " + started + ") { throw 'API process changed' }; $targets += $p";
  });
  await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    ["$ErrorActionPreference = 'Stop'", "$targets = @()", ...checks, "$targets | Stop-Process -Force"].join("; ")],
    { env: maintenanceEnv(), timeout: 10000, windowsHide: true });
}

function classifyTargets(snapshot, root) {
  const scripts = win32.join(root, ".venv", "Scripts").toLowerCase();
  const launchers = ["hindsight-api.exe", "hindsight-api-slim.exe"].map(name => win32.join(scripts, name));
  const py = win32.join(scripts, "python.exe");
  const processes = new Map(snapshot.named.map(p => [p.pid, p]));
  const pathOf = p => win32.normalize(p?.path || "").toLowerCase();
  const active = snapshot.named.some(p => launchers.includes(pathOf(p)));
  const pids = new Set();
  for (const listener of snapshot.listeners) {
    const { pid, name } = listener;
    // A Windows venv launcher may run the system python as a child. Require
    // ancestry back to this installation, never target a process by name.
    let current = processes.get(pid);
    let owned = launchers.includes(pathOf(listener));
    for (let depth = 0; !owned && current && depth < 4; depth++) {
      if (depth === 0 && pathOf(current) !== pathOf(listener)) break;
      if (!/\\python\.exe$/i.test(pathOf(current))) break;
      const parent = processes.get(current.parent);
      if (!parent || !(parent.born <= current.born)) break;
      owned = launchers.includes(pathOf(parent));
      if (pathOf(parent) !== py) break;
      current = parent;
    }
    if (!Number.isSafeInteger(pid) || pid <= 0 || !owned)
      return { targetPids: [], foreign: { pid, name: name || "未知进程" } };
    pids.add(pid);
  }
  return { targetPids: [...pids], active, foreign: null };
}

async function localJson(port, path, fetcher) {
  try {
    const res = await fetcher("http://127.0.0.1:" + port + path, { redirect: "error", signal: AbortSignal.timeout(2500) });
    if (!res.ok) { void res.body?.cancel().catch(() => {}); return null; }
    return await readJson(res, 65536);
  } catch { return null; }
}

export async function runningApiVersion(port, fetcher = fetch) {
  const info = await localJson(port, "/version", fetcher);
  return [info?.api_version, info?.version].find(v => typeof v === "string" && v.trim())?.trim() || "";
}

export async function defaultPollHealth(port, fetcher = fetch) {
  const [version, health] = await Promise.all([runningApiVersion(port, fetcher), localJson(port, "/health", fetcher)]);
  const status = typeof health?.status === "string" ? health.status : "";
  const database = typeof health?.database === "string" ? health.database : "";
  const ready = Boolean(version && status === "healthy" && (!database || database === "connected" || database === "healthy"));
  return { ready, version, status, database };
}

function formatHealthLine(h, port) {
  if (!h) return "未检查";
  if (h.ready) return `API ${h.version} · ${h.status}${h.database ? " · DB " + h.database : ""}（:${port}）`;
  const parts = [];
  parts.push(h.version ? `API ${h.version}` : "/version 无响应");
  parts.push(h.status ? `/health=${h.status}` : "/health 无响应");
  if (h.database) parts.push(`DB ${h.database}`);
  return parts.join(" · ") + `（:${port}）`;
}

async function acquireOperationLock() {
  await mkdir(directory, { recursive: true });
  const lock = join(directory, "operation.lock");
  try { await writeFile(lock, String(process.pid), { flag: "wx" }); return lock; }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const pid = Number(await readFile(lock, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    const status = processStatus(pid);
    if (status.state === "alive" || status.state === "permission") return null;
    if (status.state === "unknown") throw status.error;
    await rm(lock);
    await writeFile(lock, String(process.pid), { flag: "wx" });
    return lock;
  }
}

export async function runMaintain(deps = {}, options = {}) {
  const port = options.port ?? 8888;
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? delay;
  const write = deps.write ?? (line => console.log(line));
  const fetcher = deps.fetcher ?? fetch;
  const getApi = deps.apiInstallation ?? apiInstallation;
  const getLock = deps.checkApiLock ?? checkApiLock;
  const getLatest = deps.latestVersions ?? (() => latestVersions(fetcher));
  const getWeb = deps.webPackage ?? webPackage;
  const doInstallWeb = deps.installWeb ?? installWeb;
  const runUpgrade = deps.upgradeApi ?? upgradeApi;
  const isAdmin = deps.isAdmin ?? defaultIsAdmin;
  const inspectTask = deps.inspectTask ?? defaultInspectTask;
  const startTask = deps.startTask ?? defaultStartTask;
  const listProcesses = deps.listProcesses ?? defaultListProcesses;
  const stopProcesses = deps.stopProcesses ?? defaultStopProcesses;
  const pollHealth = deps.pollHealth ?? (p => defaultPollHealth(p, fetcher));
  const acquireLock = deps.acquireLock ?? (async () => {
    const file = await acquireOperationLock();
    return file ? () => rm(file, { force: true }) : null;
  });
  const onSigint = deps.onSigint ?? (handler => {
    process.on("SIGINT", handler);
    return () => process.off("SIGINT", handler);
  });
  const lockTimeoutMs = options.lockTimeoutMs ?? 15000;
  const lockIntervalMs = options.lockIntervalMs ?? 500;
  const healthTimeoutMs = options.healthTimeoutMs ?? 90000;
  const healthIntervalMs = options.healthIntervalMs ?? 2000;
  const startTime = now();
  const progress = event => write(formatMaintainProgress(event));
  const finish = (exitCode, summary) => {
    write(formatMaintainSummary({ ...summary, exitCode, elapsedMs: now() - startTime }));
    return { exitCode, ...summary };
  };

  if (platform !== "win32") {
    return finish(1, { status: "失败（不支持的系统）", detail: "maintain 命令仅支持 Windows。", nextStep: "请在 Windows 环境中运行。" });
  }
  const releaseLock = await acquireLock();
  if (!releaseLock) {
    return finish(1, { status: "失败（操作繁忙）", detail: "另一项 Hindsight 更新或 Web 操作正在运行。", nextStep: "等待其结束后重试。" });
  }

  let aborted = false;
  let stoppedByUs = false;
  let stillLocked = false;
  let shouldRestart = false;
  let taskRestarted = false;
  let restartError = "";
  let taskInfo = { exists: false, state: "", enabled: false };
  const detachSigint = onSigint(() => {
    aborted = true;
    write("⚠ 收到中断信号（Ctrl+C），正在收尾并在必要时恢复 Hindsight_Server…");
  });

  try {
    progress({ step: 1, total: 5, label: "检查本机环境与文件锁", detail: `端口 ${port}` });
    const api = await getApi();
    if (!api) {
      return finish(1, {
        status: "失败（未检测到 API）",
        detail: "未找到 Hindsight_Server 虚拟环境。",
        nextStep: "请确认 Hindsight_Server 计划任务指向 start-hidden.vbs，或设置 HINDSIGHT_SERVER_DIR。"
      });
    }
    if (api.ambiguous) {
      return finish(1, { status: "失败（API 版本不明确）", detail: "检测到多个或不一致的 API 版本，未改动虚拟环境。" });
    }
    if (api.broken?.length) {
      const site = api.sitePackages || join(api.root, ".venv", "Lib", "site-packages");
      return finish(1, {
        status: "失败（检测到残留目录）",
        api: `${api.version}（残留：${api.broken.join(", ")}）`,
        detail: "上次中断更新留下了不完整目录，已拒绝自动改动。",
        nextStep: `请运行只读命令检查：Get-ChildItem -LiteralPath ${psSingleQuote(site)} -Filter '~indsight*' | Select-Object FullName, LastWriteTime`
      });
    }

    const [lockedPath, latest, installedWebPkg] = await Promise.all([
      getLock(api.root),
      getLatest(),
      getWeb()
    ]);
    const locked = Boolean(lockedPath);
    const installedWeb = installedWebPkg?.version || "";

    if (atLeast(api.version, latest?.api)) {
      if (!latest.web || atLeast(installedWeb, latest.web)) {
        const health = await pollHealth(port);
        return finish(0, {
          status: latest.web ? "已是最新" : "API 已是最新，未能确认 Web 版本",
          api: api.version + "（无需升级，未停止服务）",
          web: (installedWeb || "未安装") + (latest.web ? "（无需升级）" : "（未查询到 npm 最新版本）"),
          task: locked ? "保持运行" : "无需重启",
          health: formatHealthLine(health, port)
        });
      }
      progress({ step: 5, total: 5, label: "仅更新 Web 控制台", detail: `API ${api.version} 已是最新，不停止 ${port}` });
      try {
        const nextWeb = await doInstallWeb(progress, { step: 5, total: 5, version: latest.web });
        const health = await pollHealth(port);
        return finish(0, {
          status: "成功（仅更新 Web）",
          api: `${api.version}（已是最新，未停止服务）`,
          web: `${installedWeb || "未安装"} -> ${nextWeb}`,
          task: locked ? "保持运行" : "无需重启",
          health: formatHealthLine(health, port)
        });
      } catch (error) {
        return finish(1, {
          status: "失败（Web 更新失败）",
          api: `${api.version}（已是最新，未停止服务）`,
          web: `更新失败：${cleanError(error)}`,
          task: locked ? "保持运行" : "无需重启",
          nextStep: "现有 Web 仍可使用；请检查网络或 npm 缓存后重试。"
        });
      }
    }

    if (!latest?.api) {
      write("⚠ 无法连接 PyPI 获取最新版本，将继续通过 pip 校验。");
    }
    if (locked && !(await isAdmin())) {
      return finish(5, {
        status: "失败（需要管理员权限）",
        api: `${api.version}（文件被占用）`,
        detail: "API 文件被占用或不可写：" + lockedPath,
        nextStep: "请右键「以管理员身份运行」PowerShell 后重新执行同一行 maintain 命令。"
      });
    }

    taskInfo = await inspectTask();
    const procSnapshot = await listProcesses(api.root, port);
    const { targetPids, foreign, active } = classifyTargets(procSnapshot, api.root);
    if (foreign) {
      return finish(1, {
        status: "失败（端口被其他进程占用）",
        api: `${api.version}（未停止任何进程）`,
        detail: `无法核实端口 ${port} 的进程归属：${foreign.name} (PID ${foreign.pid})`,
        nextStep: `请确认端口 ${port} 配置是否正确，或手动处理占用进程后再试。`
      });
    }

    const wasRunning = targetPids.length > 0 || active || locked || taskInfo.state === "Running";
    const sameTask = taskInfo.root && win32.normalize(taskInfo.root).toLowerCase() === win32.normalize(api.root).toLowerCase();
    if (wasRunning && (!targetPids.length || !taskInfo.exists || !taskInfo.enabled || !sameTask)) {
      return finish(1, { status: "失败（无法安全恢复服务）", detail: "未找到可核实的 API 监听器或同一目录下已启用的 Hindsight_Server 任务，未停止任何进程。" });
    }
    shouldRestart = wasRunning;
    if (!wasRunning) write("ℹ 更新前 Hindsight_Server 未在运行，更新后保持停止状态。");

    let apiSummary = api.version;
    let expectedVersion;
    let webSummary = installedWeb || "未安装";
    let upgradeError = null;
    let webError = null;

    // The pip resolver and dependency checks must finish before any outage.
    const beforeInstall = async () => {
      if (aborted) return { error: "aborted" };
      const fresh = await listProcesses(api.root, port);
      const current = classifyTargets(fresh, api.root);
      if (current.foreign || current.targetPids.length !== targetPids.length ||
          targetPids.some(pid => !current.targetPids.includes(pid)) || (!wasRunning && (current.active || await getLock(api.root))))
        return { error: "api-unverified", detail: "更新计划生成期间服务状态已变化，已取消安装。" };
      if (!wasRunning) return;
      if (aborted) return { error: "aborted" };
      progress({ step: 3, total: 5, label: "停止已确认的 API 监听进程并等待锁释放", detail: "PID " + targetPids.join(", ") });
      await stopProcesses(targetPids, procSnapshot);
      stoppedByUs = true;
      stillLocked = true;
      const deadline = now() + lockTimeoutMs;
      while (now() < deadline) {
        const [curLock, curProcs] = await Promise.all([getLock(api.root), listProcesses(api.root, port)]);
        if (!curLock && !curProcs.listeners.length && !classifyTargets(curProcs, api.root).active) { stillLocked = false; break; }
        await sleep(lockIntervalMs);
      }
      if (stillLocked) return { error: "api-running", detail: "API 文件或端口仍被占用，已避免重复启动任务。" };
      if (aborted) return { error: "aborted" };
    };

    try {
      if (aborted) throw Object.assign(Error("aborted"), { code: "ABORTED" });
      const result = await runUpgrade(api.python, deps.execute ?? run, false, progress, api.distribution, beforeInstall).catch(upgradeFailure);
      if (result.error) {
        upgradeError = result;
        apiSummary = `${api.version}（更新失败：${result.error}）`;
      } else {
        const refreshed = await getApi(api.root).catch(() => null);
        const verified = verifyApiUpdate(api, result, refreshed, latest?.api);
        if (verified.error) upgradeError = verified;
        expectedVersion = verified.apiVersion;
        apiSummary = verified.error
          ? `${api.version}（更新未确认：${verified.error}）`
          : verified.changed
            ? `${api.version} -> ${expectedVersion}（pip check 通过）`
            : `${expectedVersion}（无可用更新）`;
        if (!aborted && !upgradeError) {
          progress({ step: 5, total: 5, label: "检查 Web 控制台版本", detail: "正在核对 npm 最新版本…" });
          if (!latest?.web) {
            webSummary += "（未查询到 npm 最新版本，跳过）";
          } else if (atLeast(installedWeb, latest.web)) {
            webSummary = `${installedWeb}（已是最新，跳过）`;
          } else {
            try {
              const nextWeb = await doInstallWeb(progress, { step: 5, total: 5, version: latest.web });
              webSummary = `${installedWeb || "未安装"} -> ${nextWeb}`;
            } catch (error) {
              webError = cleanError(error);
              webSummary = `更新失败：${webError}`;
            }
          }
        }
      }
    } finally {
      if (stoppedByUs && !stillLocked && shouldRestart) {
        try {
          await startTask();
          taskRestarted = true;
        } catch (error) {
          restartError = cleanError(error);
        }
      }
    }

    const taskSummary = taskRestarted
      ? "已重启（Hindsight_Server）"
      : restartError
        ? `重启失败：${restartError}`
        : !taskInfo.exists
          ? "未重启（任务不存在）"
          : !taskInfo.enabled
            ? "未重启（任务已禁用）"
            : !wasRunning
              ? "保持停止（更新前未运行）"
                : stillLocked ? "仍被占用，未重复启动" : "未停止服务";

    let health = null;
    if (!aborted && taskRestarted) {
      write(`正在等待 127.0.0.1:${port} /version 与 /health 就绪…`);
      const healthDeadline = now() + healthTimeoutMs;
      let lastLog = now();
      while (now() < healthDeadline && !aborted) {
        health = await pollHealth(port);
        if (health.ready && expectedVersion && health.version !== expectedVersion) {
          health = { ...health, ready: false, status: "运行版本不符，预期 " + expectedVersion };
        }
        if (health.ready) break;
        if (now() - lastLog >= 10000) {
          write(`  仍在等待服务启动（已等待 ${formatDuration(now() - (healthDeadline - healthTimeoutMs))}）…`);
          lastLog = now();
        }
        await sleep(healthIntervalMs);
      }
    }

    if (aborted) {
      return finish(130, {
        status: "已中止（退出码 130）",
        api: apiSummary,
        web: webSummary,
        task: taskSummary,
        health: formatHealthLine(health, port),
        nextStep: taskRestarted ? "已尝试恢复 Hindsight_Server，请稍后确认服务状态。" : "请检查 Hindsight_Server 状态。"
      });
    }
    if (restartError) {
      return finish(1, {
        status: "失败（任务重启失败）",
        api: apiSummary,
        web: webSummary,
        task: taskSummary,
        detail: restartError,
        nextStep: "请打开任务计划程序手动启动 Hindsight_Server。"
      });
    }
    if (upgradeError) {
      const hint = upgradeError.error === "dependency-change"
        ? "检测到不安全依赖变更，已保留原环境；请核对变更包后再决定是否升级。"
        : upgradeError.error === "api-timeout"
          ? "pip 下载或解析超时，请检查网络/代理后重试。"
          : "请查看上方错误详情，确认虚拟环境和网络正常后重试。";
      return finish(1, {
        status: `失败（${upgradeError.error}）`,
        api: apiSummary,
        web: webSummary,
        task: taskSummary,
        health: formatHealthLine(health, port),
        detail: upgradeError.detail || "",
        nextStep: hint
      });
    }
    if (webError) {
      return finish(1, {
        status: "失败（API 已处理，Web 更新失败）",
        api: apiSummary,
        web: webSummary,
        task: taskSummary,
        health: formatHealthLine(health, port),
        detail: webError,
        nextStep: "现有 Web 仍可使用；请检查网络或 npm 缓存后单独重试 Web 更新。"
      });
    }
    if (taskRestarted && !health?.ready) {
      return finish(1, {
        status: "失败（健康检查未通过）",
        api: apiSummary,
        web: webSummary,
        task: taskSummary,
        health: formatHealthLine(health, port),
        detail: `等待 ${Math.round(healthTimeoutMs / 1000)}s 后 /version 或 /health 仍未就绪。`,
        nextStep: "请检查 Hindsight_Server 计划任务日志及数据库状态。"
      });
    }
    return finish(0, {
      status: "成功",
      api: apiSummary,
      web: webSummary,
      task: taskSummary,
      health: formatHealthLine(health, port)
    });
  } catch (error) {
    if (aborted) {
      return finish(130, { status: "已中止（退出码 130）", nextStep: "请确认 Hindsight_Server 状态后重试。" });
    }
    return finish(1, { status: "失败（未预期错误）", detail: cleanError(error), nextStep: "请检查上方错误信息后重试。" });
  } finally {
    detachSigint();
    await releaseLock().catch(() => {});
  }
}

export async function runMaintainCli(argv, deps = {}) {
  const parsed = parseMaintainArgs(argv);
  if (parsed.error) {
    const write = deps.write ?? (line => console.error(line));
    write(`参数错误：${parsed.error}`);
    write(`用法：& '${process.execPath}' '${fileURLToPath(import.meta.url)}' maintain [--port <1-65535>]`);
    return { exitCode: 2 };
  }
  return runMaintain(deps, { port: parsed.port });
}

export async function latestVersions(fetcher = fetch) {
  const pick = async (url, select) => {
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } });
      if (!response.ok) return "";
      const value = select(await response.json());
      return typeof value === "string" && /^\d+(\.\d+)+([.-][a-z0-9]+)*$/i.test(value) ? value : "";
    } catch { return ""; }
  };
  const [api, web] = await Promise.all([
    pick("https://pypi.org/pypi/hindsight-api/json", data => data?.info?.version),
    pick("https://registry.npmjs.org/@vectorize-io/hindsight-control-plane/latest", data => data?.version)
  ]);
  return { api, web };
}

function atLeast(installed, latest) {
  if (!installed || !latest) return false;
  if (installed === latest) return true;
  if (![installed, latest].every(v => /^\d+(?:\.\d+)+$/.test(v))) return false;
  const a = installed.split(".").map(Number), b = latest.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

export async function installWeb(onProgress, { step = 5, total = 5, runtimeDir = directory, runner = run, version = "latest" } = {}) {
  if (version !== "latest" && !/^\d+(\.\d+)+([.-][a-z0-9]+)*$/i.test(version)) throw Error("web-version");
  const npm = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const staging = join(runtimeDir, "pending-" + Date.now());
  let promoted = false;
  try {
    emitProgress(onProgress, step, total, "安装 Web 控制台", "正在从 npm 下载 " + packageName + "@" + version + "…");
    await runner(process.execPath, [npm, "install", "--prefix", staging,
      "--no-audit", "--no-fund", "--ignore-scripts", "--registry=https://registry.npmjs.org", packageName + "@" + version],
      { env: maintenanceEnv(), windowsHide: true, timeout: 180000 });
    const root = join(staging, "node_modules", packageName);
    const pkg = await json(join(root, "package.json"));
    if (pkg.name !== packageName || !pkg.version || (version !== "latest" && version !== pkg.version) ||
        !existsSync(join(root, "standalone", "server.js"))) throw Error("web-missing");
    const { rename } = await import("node:fs/promises");
    await rename(staging, join(runtimeDir, "web-" + Date.now()));
    promoted = true;
    return pkg.version;
  } finally {
    if (!promoted) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

export async function startWeb(onProgress, { resume = false, port, session, instance } = {}) {
  emitProgress(onProgress, 1, 2, "检查端口和安装包", "正在准备本机 Web 控制台…");
  const state = await inspectWeb();
  if (instance && instance !== state.instance) return { error: "instance-changed" };
  if (state.online) return state;
  if (state.managed) return { ...state, error: "web-pending" };
  if (!state.available) return { ...state, error: "no-port" };
  if (resume && (!state.installed || (port !== state.available && await binding(port) !== "free")))
    return { ...state, error: state.installed ? "port-changed" : "web-missing" };
  const target = resume ? port : state.available;
  await mkdir(directory, { recursive: true });
  for (const record of await webRecords()) {
    if (record.state === "dead") await rm(record.marker, { force: true }).catch(() => {});
  }
  if (!state.installed) {
    try { await installWeb(onProgress, { step: 1, total: 2 }); }
    catch (error) { return { ...state, error: "web-update", detail: cleanError(error) }; }
  }
  const pkg = await webPackage();
  if (!pkg) return { ...state, error: "web-missing" };
  emitProgress(onProgress, 2, 2, "启动 Web 控制台", "正在等待 http://127.0.0.1:" + target + "/dashboard …");
  // Installation may have taken minutes. Check both the original port and
  // the other dashboard again before creating a listener.
  const fresh = await inspectWeb({ light: true });
  if (fresh.managed || fresh.online || await binding(target) !== "free") return { error: "port-changed" };
  const child = spawn(process.execPath, ["--dns-result-order=ipv4first", fileURLToPath(new URL("web-process.mjs", import.meta.url)),
    pkg.server, directory, String(target), pkg.version], {
    env: maintenanceEnv(), windowsHide: true, detached: true, stdio: "ignore", cwd: directory
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
  const app = session || appSession();
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
    await delay(350);
    if (await probe(target)) break;
  }
  const [records, key] = await Promise.all([webRecords(), app]);
  const result = await inspectWeb({ records: async () => records });
  const owner = records.find(m => m.pid === child.pid && m.port === target && m.state === "alive");
  if (!owner || !result.managed || !result.online || result.port !== target) {
    return { ...result, error: owner ? "web-pending" : "start-failed",
      detail: child.exitCode === null ? "" : "Web 进程退出，退出码 " + child.exitCode + "。" };
  }
  if (key) {
    const ticket = { name: owner.name, pid: owner.pid, host: process.ppid, session: key, port: target };
    await writeFile(ticketPath, JSON.stringify(ticket)).then(() => { delete result.resumeUnavailable; }, () => {});
  }
  return result;
}

export async function stopWeb(instance) {
  const state = await inspectWeb({ light: true });
  if (instance && instance !== state.instance) return { error: "instance-changed" };
  if (!state.managed) return { error: "not-managed" };
  const owner = (await webRecords()).find(m => m.name === state.instance && m.port === state.port && m.state === "alive");
  if (!owner) return { error: "not-managed" };
  cancelRecovery(owner.name);
  // A marker is a request to this wrapper only. Never kill a PID or port owner.
  await rm(owner.marker);
  for (let i = 0; i < 30; i++) {
    await delay(200);
    if (processState(owner.pid) === "dead") return inspectWeb({ light: true });
  }
  return { error: "stop-failed" };
}

export async function serverDirectory() {
  const configured = process.env.HINDSIGHT_SERVER_DIR;
  if (configured && isAbsolute(configured)) return configured;
  return (await defaultInspectTask()).root || undefined;
}

export async function apiInstallation(knownRoot) {
  const root = knownRoot ?? await serverDirectory();
  if (!root || !isAbsolute(root)) return;
  const python = join(root, ".venv", "Scripts", "python.exe");
  const sitePackages = join(root, ".venv", "Lib", "site-packages");
  const packages = await files(sitePackages);
  const versions = prefix => packages.map(n => prefix.exec(n)?.[1]).filter(Boolean);
  const full = versions(/^hindsight_api-(\d+(?:\.\d+)+(?:[.-]?[a-z0-9]+)*)\.dist-info$/i);
  const slim = versions(/^hindsight_api_slim-(\d+(?:\.\d+)+(?:[.-]?[a-z0-9]+)*)\.dist-info$/i);
  const version = full[0] || slim[0];
  const broken = packages.filter(n => /^~indsight/i.test(n));
  if (version && existsSync(python)) return {
    root, python, sitePackages, version, broken,
    distribution: full.length ? "hindsight-api" : "hindsight-api-slim",
    ambiguous: full.length > 1 || slim.length > 1 || (full.length > 0 && slim.length > 0 && full[0] !== slim[0])
  };
}

export async function checkApiLock(root) {
  const executables = ["hindsight-api.exe", "hindsight-api-slim.exe"]
    .map(name => join(root, ".venv", "Scripts", name))
    .filter(existsSync);
  for (const exe of executables) {
    let handle;
    try {
      handle = await open(exe, "r+");
    } catch (error) {
      if (["EBUSY", "EPERM", "EACCES"].includes(error?.code)) return exe;
    } finally {
      await handle?.close().catch(() => {});
    }
  }
  return "";
}

export async function upgradeApi(python, execute = run, dryRun = false, onProgress, distribution = "hindsight-api", beforeInstall) {
  if (!["hindsight-api", "hindsight-api-slim"].includes(distribution)) return { error: "api-unverified" };
  const pip = (...args) => execute(python, ["-I", "-X", "utf8", "-m", "pip", "--isolated", "--disable-pip-version-check",
    "--no-input", ...args], { env: maintenanceEnv(), windowsHide: true, timeout: 300000, maxBuffer: 8 * 1024 * 1024 });
  const args = ["install", "--upgrade", "--only-binary=:all:", "--index-url", "https://pypi.org/simple"];
  emitProgress(onProgress, 2, 5, "查询 PyPI 更新计划", "正在解析 " + distribution + " 依赖，通常需要 20–90 秒…");
  const { stdout } = await pip(...args, "--quiet", "--dry-run", "--report", "-", distribution);
  const changes = JSON.parse(stdout).install;
  if (!changes.length) return { changed: false };
  emitProgress(onProgress, 3, 5, "校验依赖安全性", "检测到 " + changes.length + " 个变更包，正在核对是否仅含纯 Python 依赖…");
  const normalize = name => name.toLowerCase().replace(/[-_.]+/g, "-");
  const installed = new Set(JSON.parse((await pip("list", "--format=json")).stdout).map(p => normalize(p.name)));
  // Only add new pure Python dependencies. Don't replace the machine's GPU
  // stack or loaded DLLs, even if a future release requests a different version.
  const safe = changes.every(({ metadata: p, download_info }) => {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(p.name) || !/^\d+(\.\d+)+$/.test(p.version)) return false;
    const name = normalize(p.name);
    if (name === "hindsight-api") return distribution === "hindsight-api";
    if (name === "hindsight-api-slim") return true;
    if (/^(?:torch|torchvision|torchaudio|triton|pytorch|nvidia|cuda|cupy|onnxruntime|tensorflow)(?:-|$)/.test(name)) return false;
    return !installed.has(name) && /-none-any\.whl$/i.test(download_info?.url);
  });
  if (!safe)
    return { error: "dependency-change", detail: changes.map(c => c.metadata.name + "==" + c.metadata.version).join(", ").slice(0, 220) };
  const pins = changes.map(({ metadata: p }) => p.name + "==" + p.version);
  if (dryRun) return { changed: false, pins };
  const blocked = await beforeInstall?.();
  if (blocked) return blocked;
  emitProgress(onProgress, 4, 5, "安装 API 并校验环境", pins.join(" · "));
  await pip(...args, "--no-deps", ...pins);
  await pip("check");
  return { changed: true, pins };
}

function verifyApiUpdate(api, result, refreshed, latest) {
  const pins = (result.pins || []).filter(pin => /^hindsight[-_]api(?:[-_]slim)?==/i.test(pin));
  const version = refreshed?.version;
  if (!version || refreshed.root !== api.root || refreshed.distribution !== api.distribution ||
      refreshed.ambiguous || refreshed.broken?.length ||
      (result.changed
        ? !pins.length || pins.some(pin => pin.split("==")[1] !== version) || version === api.version || !atLeast(version, api.version)
        : version !== api.version)) {
    return { error: "api-unverified", detail: "安装目录或 API 版本与升级计划不一致，已暂停 Web 安装。" };
  }
  if (!result.changed && !atLeast(version, latest)) {
    if (atLeast(latest, version)) {
      return { error: "api-incompatible", apiVersion: version, detail: `当前 API ${version}，PyPI ${latest}，pip 未找到可用升级方案。` };
    }
    return { error: "api-version-unknown", apiVersion: version, detail: "pip 未提供升级方案，无法确认 PyPI 最新版本。" };
  }
  return { ...result, apiVersion: version };
}

export async function update(onProgress, deps = {}) {
  emitProgress(onProgress, 1, 5, "检查本机环境与文件锁", "正在核对 Hindsight_Server 虚拟环境是否可写…");
  const getApi = deps.apiInstallation ?? apiInstallation;
  const api = await getApi();
  if (!api) return { error: "api-missing" };
  if (api.ambiguous) return { error: "api-unverified", detail: "检测到多个或不一致的 API 版本，请先检查虚拟环境。" };
  if (api.broken.length) {
    return { error: "api-corrupted", detail: "检测到上次中断留下的目录：" + api.broken.join(", ") };
  }
  const checkIdle = async () => {
    const locked = await (deps.checkApiLock ?? checkApiLock)(api.root);
    if (locked) return { error: "api-running", detail: "API 文件被占用或不可写：" + locked };
    const snapshot = await (deps.listProcesses ?? defaultListProcesses)(api.root, 8888).catch(() => null);
    if (!snapshot) return { error: "api-unverified" };
    const { foreign, targetPids, active } = classifyTargets(snapshot, api.root);
    if (foreign) return { error: "api-unverified", detail: "无法确认 8888 端口的进程归属。" };
    if (active || targetPids.length) return { error: "api-running", detail: "检测到正在使用此虚拟环境的 API 服务。" };
  };
  const blocked = await checkIdle();
  if (blocked) return blocked;
  const plan = await upgradeApi(api.python, deps.execute ?? run, false, onProgress, api.distribution, checkIdle).catch(upgradeFailure);
  if (plan.error) return plan;
  emitProgress(onProgress, 5, 5, "核验 API 与 Web 控制台版本", "正在核对安装目录和 PyPI、npm 最新版本…");
  const refreshed = await getApi(api.root).catch(() => null);
  const latest = await (deps.latestVersions ?? latestVersions)().catch(() => ({}));
  const result = verifyApiUpdate(api, plan, refreshed, latest?.api);
  if (result.error) return result;
  const installed = await (deps.webPackage ?? webPackage)();
  if (!latest?.web) return { ...result, error: "web-update", detail: "未查询到 npm 最新版本，未改动 Web 控制台。" };
  if (atLeast(installed?.version, latest.web)) {
    return { ...result, web: installed.version, webSkipped: true };
  }
  try { return { ...result, web: await (deps.installWeb ?? installWeb)(onProgress, { version: latest.web }) }; }
  catch (error) { return { ...result, error: "web-update", detail: cleanError(error) }; }
}

async function command(action, onProgress) {
  if (action === "status" || action === "web") return inspectWeb({ light: action === "web" });
  if (action === "latest") return latestVersions();
  const instance = process.argv.find(a => a.startsWith("--instance="))?.slice(11);
  if (action === "open") {
    const web = await inspectWeb();
    if (instance && instance !== web.instance) return { error: "instance-changed" };
    if (!web.online || !ports.includes(web.port)) return { error: "offline" };
    await run(join(process.env.SystemRoot, "System32", "rundll32.exe"),
      ["url.dll,FileProtocolHandler", "http://127.0.0.1:" + web.port + "/dashboard"],
      { env: maintenanceEnv(), windowsHide: true, timeout: 8000 });
    return {};
  }
  if (action === "version") {
    const api = await apiInstallation();
    const locked = api ? await checkApiLock(api.root) : "";
    return { version: api?.version, ambiguous: api?.ambiguous, root: api?.root, sitePackages: api?.sitePackages, locked: Boolean(locked), broken: api?.broken ?? [] };
  }
  const release = await acquireOperationLock();
  if (!release) return { error: "busy" };
  try {
    if (action === "resume") return await resumeWeb();
    if (action === "start") {
      return await startWeb(onProgress, { instance });
    }
    if (action === "stop") {
      emitProgress(onProgress, 1, 1, "正在停止 Web 控制台", "等待进程释放端口…");
      return await stopWeb(instance);
    }
    if (action === "update") return await update(onProgress);
    return { error: "invalid-action" };
  } finally { await rm(release, { force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv[2];
  if (action === "maintain") {
    const result = await runMaintainCli(process.argv.slice(3));
    process.exitCode = result.exitCode;
  } else {
    const stream = process.argv.includes("--stream");
    const onProgress = stream ? event => console.log(JSON.stringify({ type: "progress", ...event })) : undefined;
    const result = await command(action, onProgress).catch(error => ({ error: "local-failed", detail: cleanError(error) }));
    console.log(JSON.stringify(stream ? { type: "result", result } : result));
  }
}
