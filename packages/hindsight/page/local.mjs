import { createServer } from "node:net";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
      process.kill(info.pid, 0); // Existence check only.
      live ??= { ...info, marker };
    } catch (error) {
      // Windows can terminate the plugin's process tree without exit hooks.
      if (error.code === "ESRCH") await rm(marker, { force: true }).catch(() => {});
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

async function installWeb(onProgress) {
  const npm = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const staging = join(directory, "pending-" + Date.now());
  emitProgress(onProgress, 5, 5, "安装 Web 控制台", "正在从 npm 下载 @vectorize-io/hindsight-control-plane@latest…");
  await run(process.execPath, [npm, "install", "--prefix", staging,
    "--no-audit", "--no-fund", "--ignore-scripts", "--registry=https://registry.npmjs.org", packageName + "@latest"],
    { windowsHide: true, timeout: 180000 });
  const root = join(staging, "node_modules", packageName);
  const pkg = await json(join(root, "package.json"));
  if (pkg.name !== packageName || !existsSync(join(root, "standalone", "server.js"))) throw Error("web-missing");
  const { rename } = await import("node:fs/promises");
  await rename(staging, join(directory, "web-" + Date.now()));
  return pkg.version;
}

export async function startWeb() {
  const state = await inspectWeb();
  if (state.online || state.managed) return state;
  if (!state.available) return { ...state, error: "no-port" };
  await mkdir(directory, { recursive: true });
  if (!state.installed) await installWeb();
  const pkg = await webPackage();
  if (!pkg) return { ...state, error: "web-missing" };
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
  for (let i = 0; i < 20; i++) {
    await delay(150);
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

export async function apiInstallation() {
  const root = await serverDirectory();
  if (!root) return;
  const python = join(root, ".venv", "Scripts", "python.exe");
  const sitePackages = join(root, ".venv", "Lib", "site-packages");
  const packages = await files(sitePackages);
  const version = packages.map(n => /^hindsight_api-([\d.]+)\.dist-info$/i.exec(n)?.[1]).find(Boolean);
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
    return { version: api?.version, root: api?.root, locked: Boolean(locked), broken: api?.broken ?? [] };
  }
  await mkdir(directory, { recursive: true });
  const lock = join(directory, "operation.lock");
  try { await writeFile(lock, String(process.pid), { flag: "wx" }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const pid = Number(await readFile(lock, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0) return { error: "busy" };
    try { process.kill(pid, 0); return { error: "busy" }; }
    catch (err) { if (err.code !== "ESRCH") throw err; }
    await rm(lock);
    await writeFile(lock, String(process.pid), { flag: "wx" });
  }
  try {
    if (action === "start") {
      emitProgress(onProgress, 1, 2, "检查端口与安装包", "正在准备本机 Web 控制台…");
      return await startWeb();
    }
    if (action === "stop") {
      emitProgress(onProgress, 1, 1, "正在停止 Web 控制台", "等待进程释放端口…");
      return await stopWeb();
    }
    if (action === "update") return await update(onProgress);
    return { error: "invalid-action" };
  } finally { await rm(lock, { force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv[2];
  const stream = process.argv.includes("--stream");
  const onProgress = stream ? event => console.log(JSON.stringify({ type: "progress", ...event })) : undefined;
  const result = await command(action, onProgress).catch(error => ({ error: "local-failed", detail: cleanError(error) }));
  console.log(JSON.stringify(stream ? { type: "result", result } : result));
}
