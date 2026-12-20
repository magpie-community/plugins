import { createServer } from "node:net";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, dirname, isAbsolute, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { processStatus } from "./proc.mjs";

const run = promisify(execFile);
const directory = join(process.env.LOCALAPPDATA || ".", "Magpie", "hindsight-runtime");
const packageName = "@vectorize-io/hindsight-control-plane";
const ports = [9999, 19999];
const files = path => readdir(path).catch(() => []);
const json = async file => JSON.parse(await readFile(file, "utf8"));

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

async function managed() {
  let live;
  for (const name of await files(directory)) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/.test(name)) continue;
    const marker = join(directory, name);
    try {
      const info = await json(marker);
      if (!ports.includes(info.port) || !Number.isSafeInteger(info.pid) || info.pid <= 0) continue;
      const status = processStatus(info.pid);
      if (status.state === "dead") {
        // Windows can terminate the plugin's process tree without exit hooks.
        await rm(marker, { force: true }).catch(() => {});
        continue;
      }
      if (status.state === "alive" || status.state === "permission") live ??= { ...info, marker };
    } catch {
      /* Ignore unreadable marker files. */
    }
  }
  return live;
}

export function binding(port) {
  return new Promise(resolve => {
    const server = createServer();
    server.once("error", error => resolve(error.code));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve("free")));
  });
}

export async function probe(port, fetcher = fetch) {
  const base = "http://127.0.0.1:" + port;
  const get = path => fetcher(base + path, { redirect: "error", signal: AbortSignal.timeout(2500) });
  try {
    const home = await get("/dashboard");
    if (!home.ok || !home.headers.get("content-type")?.includes("text/html") ||
        !/<title[^>]*>Hindsight Control Plane/i.test((await home.text()).slice(0, 65536))) return null;
    try {
      const health = await get("/api/health");
      const data = await health.json();
      if (data.service !== "hindsight-control-plane") return null;
      return { port, connected: health.ok && data.status === "ok" && data.dataplane?.status === "connected" };
    } catch { return { port, connected: false }; }
  } catch { return null; }
}

export async function inspectWeb() {
  const [owner, installed, checks] = await Promise.all([managed(), webPackage(), Promise.all(ports.map(async port => {
    const code = await binding(port);
    const web = code === "free" ? null : await probe(port);
    return { port, code, web };
  }))]);
  const web = owner ? checks.find(c => c.port === owner.port).web : checks.find(c => c.web)?.web;
  return {
    port: web?.port ?? owner?.port, online: !!web, connected: !!web?.connected, managed: !!owner,
    primary: checks[0].code, available: checks.find(c => c.code === "free")?.port,
    version: owner?.version, installed: installed?.version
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

function isLockError(text) {
  return /(?:WinError\s+(?:5|32)|EBUSY|being used by another process|Access is denied|PermissionError)/i.test(text || "");
}

function emitProgress(onProgress, step, total, label, detail = "") {
  onProgress?.({ step, total, label, detail });
}

export function parseLocalApiUrl(value = "http://127.0.0.1:8888") {
  const match = /^http:\/\/(127\.0\.0\.1|localhost)(?::(\d{1,5}))?\/?$/i.exec(String(value ?? "").trim());
  if (!match) return { localApi: false, port: 8888 };
  const port = match[2] ? Number(match[2]) : 8888;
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
    { timeout: 8000, windowsHide: true });
  return stdout.trim() === "True";
}

async function defaultInspectTask() {
  const scriptText = [
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
    "$t = Get-ScheduledTask -TaskName 'Hindsight_Server' -ErrorAction SilentlyContinue",
    "if (-not $t) { @{ exists = $false; state = ''; enabled = $false } | ConvertTo-Json -Compress }",
    "else { $s = [string]$t.State; @{ exists = $true; state = $s; enabled = ($s -ne 'Disabled') } | ConvertTo-Json -Compress }"
  ].join("; ");
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", scriptText],
    { timeout: 8000, windowsHide: true });
  const parsed = JSON.parse(stdout.trim() || "{}");
  return { exists: Boolean(parsed.exists), state: String(parsed.state || ""), enabled: Boolean(parsed.enabled) };
}

async function defaultStartTask() {
  await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Start-ScheduledTask -TaskName 'Hindsight_Server' -ErrorAction Stop"],
    { timeout: 10000, windowsHide: true });
}

async function defaultListProcesses(root, port) {
  const venv = root ? join(root, ".venv") : "";
  const scriptText = [
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
    `$venv = ${psSingleQuote(venv)}`,
    "$named = @(Get-Process -Name 'hindsight-api','hindsight-api-slim' -ErrorAction SilentlyContinue | ForEach-Object { @{ pid = $_.Id; name = $_.ProcessName; path = ($_.Path + '') } })",
    "$venvPy = if ($venv) { @(Get-Process -Name 'python*' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($venv, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { @{ pid = $_.Id; name = $_.ProcessName; path = ($_.Path + '') } }) } else { @() }",
    `$listeners = @(Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; @{ pid = [int]$_.OwningProcess; name = ($p.ProcessName + ''); path = ($p.Path + '') } })`,
    "@{ named = $named; venvPython = $venvPy; listeners = $listeners } | ConvertTo-Json -Depth 4 -Compress"
  ].join("; ");
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", scriptText],
    { timeout: 10000, windowsHide: true });
  const parsed = JSON.parse(stdout.trim() || "{}");
  const asArray = v => Array.isArray(v) ? v : (v ? [v] : []);
  return { named: asArray(parsed.named), venvPython: asArray(parsed.venvPython), listeners: asArray(parsed.listeners) };
}

async function defaultStopProcesses(pids) {
  const valid = [...new Set(pids.filter(p => Number.isSafeInteger(p) && p > 0))];
  if (!valid.length) return;
  await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `${valid.join(",")} | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`],
    { timeout: 10000, windowsHide: true });
}

function classifyTargets(snapshot, root, locked) {
  const venvPrefix = root ? join(root, ".venv").toLowerCase() : "";
  const pids = new Set();
  for (const proc of [...(snapshot?.named || []), ...(snapshot?.venvPython || [])]) {
    if (Number.isSafeInteger(proc?.pid) && proc.pid > 0) pids.add(proc.pid);
  }
  for (const listener of snapshot?.listeners || []) {
    const pid = Number(listener?.pid);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    const name = String(listener?.name || "");
    const path = String(listener?.path || "");
    const isVenv = Boolean(venvPrefix && path && path.toLowerCase().startsWith(venvPrefix));
    const isKnownName = /^(python|hindsight-api)/i.test(name);
    const isHiddenLocked = !name && !path && Boolean(locked);
    if (isVenv || isKnownName || isHiddenLocked) pids.add(pid);
    else return { targetPids: [], foreign: { pid, name: name || "unknown", path } };
  }
  return { targetPids: [...pids], foreign: null };
}

async function defaultPollHealth(port, fetcher = fetch) {
  const base = "http://127.0.0.1:" + port;
  const readJson = async path => {
    try {
      const res = await fetcher(base + path, { redirect: "error", signal: AbortSignal.timeout(2500) });
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  };
  const [ver, health] = await Promise.all([readJson("/version"), readJson("/health")]);
  const version = typeof ver?.api_version === "string" ? ver.api_version : "";
  const status = typeof health?.status === "string" ? health.status : "";
  const database = typeof health?.database === "string" ? health.database : "";
  const ready = Boolean(version && status === "healthy");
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

    if (latest?.api && api.version === latest.api) {
      if (!latest.web || installedWeb === latest.web) {
        const health = await pollHealth(port);
        return finish(0, {
          status: "已是最新",
          api: `${api.version}（已是最新，未停止服务）`,
          web: installedWeb ? `${installedWeb}（已是最新，跳过）` : "未安装（首次启动时安装）",
          task: locked ? "保持运行" : "无需重启",
          health: formatHealthLine(health, port)
        });
      }
      progress({ step: 5, total: 5, label: "仅更新 Web 控制台", detail: `API ${api.version} 已是最新，不停止 ${port}` });
      try {
        const nextWeb = await doInstallWeb(progress, { step: 5, total: 5 });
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
        detail: `hindsight-api.exe 被运行中的服务锁定：${lockedPath}`,
        nextStep: "请右键「以管理员身份运行」PowerShell 后重新执行同一行 maintain 命令。"
      });
    }

    taskInfo = await inspectTask();
    const procSnapshot = await listProcesses(api.root, port);
    const { targetPids, foreign } = classifyTargets(procSnapshot, api.root, locked);
    if (foreign) {
      return finish(1, {
        status: "失败（端口被其他进程占用）",
        api: `${api.version}（未停止任何进程）`,
        detail: `端口 ${port} 监听器不是 Hindsight 进程：${foreign.name} (PID ${foreign.pid})`,
        nextStep: `请确认端口 ${port} 配置是否正确，或手动处理占用进程后再试。`
      });
    }

    const wasRunning = targetPids.length > 0 || locked || taskInfo.state === "Running";
    shouldRestart = wasRunning && taskInfo.exists && taskInfo.enabled;
    if (!taskInfo.exists) write("⚠ 未找到计划任务 Hindsight_Server，更新后不会自动重启。");
    else if (!taskInfo.enabled) write("⚠ 计划任务 Hindsight_Server 已禁用，更新后不会自动启动。");
    else if (!wasRunning) write("ℹ 更新前 Hindsight_Server 未在运行，更新后保持停止状态。");

    let apiSummary = api.version;
    let webSummary = installedWeb || "未安装";
    let upgradeError = null;
    let webError = null;

    if (locked || targetPids.length > 0) {
      progress({ step: 1, total: 5, label: "停止占用进程并等待锁释放", detail: targetPids.length ? `PID: ${targetPids.join(", ")}` : `等待锁释放（:${port}）` });
      stoppedByUs = true;
      await stopProcesses(targetPids);
      const deadline = now() + lockTimeoutMs;
      while (now() < deadline) {
        const [curLock, curProcs] = await Promise.all([getLock(api.root), listProcesses(api.root, port)]);
        const hasListener = Boolean(curProcs?.listeners?.length);
        if (!curLock && !hasListener) { stillLocked = false; break; }
        stillLocked = true;
        if (aborted) break;
        await sleep(lockIntervalMs);
      }
      if (aborted) {
        return finish(130, {
          status: "已中止（退出码 130）",
          api: `${api.version}（未开始更新）`,
          task: stillLocked ? "端口或文件仍被占用，未重复启动任务" : "已按中断信号停止",
          nextStep: "请确认 Hindsight 服务状态后重试。"
        });
      }
      if (stillLocked) {
        return finish(1, {
          status: "失败（文件锁未释放）",
          api: `${api.version}（已中止更新）`,
          task: "仍被占用，已避免重复启动任务",
          detail: `等待 ${Math.round(lockTimeoutMs / 1000)}s 后 hindsight-api.exe 或端口 ${port} 仍被占用。`,
          nextStep: `请检查占用端口 ${port} 的进程是否退出后重试。`
        });
      }
    }

    try {
      if (aborted) throw Object.assign(Error("aborted"), { code: "ABORTED" });
      const result = await runUpgrade(api.python, run, false, progress).catch(error => {
        const detail = cleanError(error);
        if (isLockError(detail)) return { error: "api-running", detail };
        if (error?.killed || /timed? ?out/i.test(error?.message || "")) return { error: "api-timeout", detail };
        return { error: "api-update", detail };
      });
      if (result.error) {
        upgradeError = result;
        apiSummary = `${api.version}（更新失败：${result.error}）`;
      } else {
        const refreshed = await getApi(api.root).catch(() => null);
        const afterVersion = refreshed?.version || api.version;
        apiSummary = result.changed
          ? `${api.version} -> ${afterVersion}（pip check 通过）`
          : `${afterVersion}（无可用更新）`;
        if (!aborted) {
          progress({ step: 5, total: 5, label: "检查 Web 控制台版本", detail: "正在核对 npm 最新版本…" });
          if (installedWeb && latest?.web && installedWeb === latest.web) {
            webSummary = `${installedWeb}（已是最新，跳过）`;
          } else {
            try {
              const nextWeb = await doInstallWeb(progress, { step: 5, total: 5 });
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
              : "无需重启";

    let health = null;
    if (!aborted && taskRestarted) {
      write(`正在等待 127.0.0.1:${port} /version 与 /health 就绪…`);
      const healthDeadline = now() + healthTimeoutMs;
      let lastLog = now();
      while (now() < healthDeadline && !aborted) {
        health = await pollHealth(port);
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

export async function installWeb(onProgress, { step = 5, total = 5, runtimeDir = directory, runner = run } = {}) {
  const npm = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const staging = join(runtimeDir, "pending-" + Date.now());
  let promoted = false;
  try {
    emitProgress(onProgress, step, total, "安装 Web 控制台", "正在从 npm 下载 @vectorize-io/hindsight-control-plane@latest…");
    await runner(process.execPath, [npm, "install", "--prefix", staging,
      "--no-audit", "--no-fund", "--ignore-scripts", "--registry=https://registry.npmjs.org", packageName + "@latest"],
      { windowsHide: true, timeout: 180000 });
    const root = join(staging, "node_modules", packageName);
    const pkg = await json(join(root, "package.json"));
    if (pkg.name !== packageName || !existsSync(join(root, "standalone", "server.js"))) throw Error("web-missing");
    const { rename } = await import("node:fs/promises");
    await rename(staging, join(runtimeDir, "web-" + Date.now()));
    promoted = true;
    return pkg.version;
  } finally {
    if (!promoted) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

export async function startWeb(onProgress) {
  emitProgress(onProgress, 1, 2, "检查端口与安装包", "正在准备本机 Web 控制台…");
  const state = await inspectWeb();
  if (state.online || state.managed) return state;
  if (!state.available) return { ...state, error: "no-port" };
  await mkdir(directory, { recursive: true });
  if (!state.installed) {
    try { await installWeb(onProgress, { step: 1, total: 2 }); }
    catch (error) { return { ...state, error: "web-update", detail: cleanError(error) }; }
  }
  const pkg = await webPackage();
  if (!pkg) return { ...state, error: "web-missing" };
  emitProgress(onProgress, 2, 2, "启动 Web 控制台", "等待 http://127.0.0.1:" + state.available + "/dashboard 就绪…");
  const child = spawn(process.execPath, ["--dns-result-order=ipv4first", fileURLToPath(new URL("web-process.mjs", import.meta.url)),
    pkg.server, directory, String(state.available), pkg.version], {
    windowsHide: true, detached: true, stdio: "ignore", cwd: directory
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
  for (let i = 0; i < 30 && child.exitCode === null; i++) {
    await delay(350);
    if (await probe(state.available)) break;
  }
  const result = await inspectWeb();
  return result.managed && result.online ? result : { ...result, error: "start-failed" };
}

export async function stopWeb() {
  const owner = await managed();
  if (!owner) return { error: "not-managed" };
  await rm(owner.marker);
  for (let i = 0; i < 30; i++) {
    await delay(200);
    if (await binding(owner.port) === "free") return inspectWeb();
  }
  return { error: "stop-failed" };
}

export async function serverDirectory() {
  const configured = process.env.HINDSIGHT_SERVER_DIR;
  if (configured && isAbsolute(configured)) return configured;
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-ScheduledTask -TaskName Hindsight_Server -ErrorAction Stop).Actions.Arguments"],
    { timeout: 8000, windowsHide: true });
  const script = stdout.trim().replace(/^"|"$/g, "");
  if (isAbsolute(script) && /[\\/]start-hidden\.vbs$/i.test(script)) return dirname(script);
}

export async function apiInstallation(knownRoot) {
  const root = knownRoot && isAbsolute(knownRoot) && existsSync(join(knownRoot, ".venv", "Scripts", "python.exe"))
    ? knownRoot
    : await serverDirectory();
  if (!root) return;
  const python = join(root, ".venv", "Scripts", "python.exe");
  const sitePackages = join(root, ".venv", "Lib", "site-packages");
  const packages = await files(sitePackages);
  const version = packages.map(n => /^hindsight_api-([\d.]+(?:[.-]?[a-z0-9]+)*)\.dist-info$/i.exec(n)?.[1]).find(Boolean);
  const broken = packages.filter(n => /^~indsight/i.test(n));
  if (version && existsSync(python)) return { root, python, sitePackages, version, broken };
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

export async function upgradeApi(python, execute = run, dryRun = false, onProgress) {
  const pip = (...args) => execute(python, ["-I", "-X", "utf8", "-m", "pip", "--isolated", "--disable-pip-version-check",
    "--no-input", ...args], { windowsHide: true, timeout: 300000, maxBuffer: 8 * 1024 * 1024 });
  const args = ["install", "--upgrade", "--only-binary=:all:", "--index-url", "https://pypi.org/simple"];
  emitProgress(onProgress, 2, 5, "查询 PyPI 更新计划", "正在解析 hindsight-api 依赖，通常需要 20–90 秒…");
  const { stdout } = await pip(...args, "--quiet", "--dry-run", "--report", "-", "hindsight-api");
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
    return name === "hindsight-api" || name === "hindsight-api-slim" ||
      (!installed.has(name) && /-none-any\.whl$/i.test(download_info?.url));
  });
  if (!safe)
    return { error: "dependency-change", detail: changes.map(c => c.metadata.name + "==" + c.metadata.version).join(", ").slice(0, 220) };
  const pins = changes.map(({ metadata: p }) => p.name + "==" + p.version);
  if (dryRun) return { changed: false, pins };
  emitProgress(onProgress, 4, 5, "安装 API 并校验环境", pins.join(" · "));
  await pip(...args, "--no-deps", ...pins);
  await pip("check");
  return { changed: true, pins };
}

async function update(onProgress) {
  emitProgress(onProgress, 1, 5, "检查本机环境与文件锁", "正在核对 Hindsight_Server 虚拟环境是否可写…");
  const api = await apiInstallation();
  if (!api) return { error: "api-missing" };
  if (api.broken.length) {
    return { error: "api-corrupted", detail: "检测到上次中断留下的目录：" + api.broken.join(", ") };
  }
  const locked = await checkApiLock(api.root);
  if (locked) {
    return { error: "api-running", detail: "文件被运行中的服务占用：" + locked };
  }
  const result = await upgradeApi(api.python, run, false, onProgress).catch(error => {
    const detail = cleanError(error);
    if (isLockError(detail)) return { error: "api-running", detail };
    if (error?.killed || /timed? ?out/i.test(error?.message || "")) return { error: "api-timeout", detail };
    return { error: "api-update", detail };
  });
  if (result.error) return result;
  emitProgress(onProgress, 5, 5, "检查 Web 控制台版本", "正在查询 npm 最新版本…");
  const [installed, latest] = await Promise.all([webPackage(), latestVersions()]);
  if (installed?.version && latest.web && installed.version === latest.web) {
    return { ...result, web: installed.version, webSkipped: true };
  }
  try { return { ...result, web: await installWeb(onProgress) }; }
  catch (error) { return { ...result, error: "web-update", detail: cleanError(error) }; }
}

async function command(action, onProgress) {
  if (action === "status") return inspectWeb();
  if (action === "latest") return latestVersions();
  if (action === "open") {
    const web = await inspectWeb();
    if (!web.online || !ports.includes(web.port)) return { error: "offline" };
    await run(join(process.env.SystemRoot, "System32", "rundll32.exe"),
      ["url.dll,FileProtocolHandler", "http://127.0.0.1:" + web.port + "/dashboard"],
      { windowsHide: true, timeout: 8000 });
    return {};
  }
  if (action === "version") {
    const api = await apiInstallation();
    const locked = api ? await checkApiLock(api.root) : "";
    return { version: api?.version, root: api?.root, sitePackages: api?.sitePackages, locked: Boolean(locked), broken: api?.broken ?? [] };
  }
  const release = await acquireOperationLock();
  if (!release) return { error: "busy" };
  try {
    if (action === "start") {
      return await startWeb(onProgress);
    }
    if (action === "stop") {
      emitProgress(onProgress, 1, 1, "正在停止 Web 控制台", "等待进程释放端口…");
      return await stopWeb();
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
