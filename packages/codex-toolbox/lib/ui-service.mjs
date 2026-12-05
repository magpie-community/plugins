import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, "..", "index.mjs");
const TASK_NAME = "codex-toolbox-ui";

function configuredPort() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
    const value = Number(pkg?.magpie?.options?.port ?? pkg?.magpie?.page?.service?.port);
    if (Number.isFinite(value) && value > 0 && value < 65536) return Math.round(value);
  } catch {}
  return 4399;
}

export const PANEL_PORT = configuredPort();

function task(args) {
  try {
    execFileSync("schtasks", args, { stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export async function portAlive(port = PANEL_PORT) {
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/", { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

// 找出「跑着本插件 index.mjs 的其它进程」——旧版本会把面板做成计划任务里的常驻进程，
// magpie 卸载插件时不会管它，于是它继续占着端口、继续提供旧代码（实测 4399 被占、
// 重装后只能走 reused、页面还是旧的）。
// 命令行的中文路径交给 JS 匹配：把 PowerShell 的匹配条件写成中文常量，在 PS 5.1 下
// 会因编码被改写而匹配不到，所以只让它按 index.mjs 取回行，匹配放这里做。
const OUR_ENTRY_HINTS = /codex-toolbox|codex工具箱|page-codex-toolbox/i;

function stalePanelProcesses() {
  try {
    const script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::UTF8; "
      + "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine -match 'index\\.mjs' } "
      + "| ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }";
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 8000
    });
    return String(out || "")
      .split(/\r?\n/)
      .map((line) => {
        const tab = line.indexOf("\t");
        if (tab <= 0) return null;
        const pid = Number(line.slice(0, tab).trim());
        const commandLine = line.slice(tab + 1);
        if (!Number.isInteger(pid) || pid <= 0) return null;
        return OUR_ENTRY_HINTS.test(commandLine) ? { pid, commandLine } : null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 清掉旧版本留下的面板常驻进程。只杀命令行指向本插件（ASCII 名或中文名）、且在跑
 * index.mjs 的进程，不会碰自己（process.pid）。dryRun 只返回命中的 pid。
 */
export function evictStalePanelProcesses(options = {}) {
  const own = process.pid;
  const matches = stalePanelProcesses();
  const targets = matches.map((item) => item.pid).filter((pid) => pid !== own);
  if (options.dryRun) return { killed: [], matched: targets, detail: matches };
  const killed = [];
  for (const pid of targets) {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/F", "/T"], { stdio: "ignore", windowsHide: true });
      killed.push(pid);
    } catch {}
  }
  return { killed, matched: targets, detail: matches };
}

/**
 * 面板由 magpie 插件宿主里 start() 起的服务直接提供（server() 会 await start()），
 * 不再另外创建常驻计划任务——否则插件被 magpie 卸载后进程还活着、端口不放。
 * 旧版本留下的任务与常驻进程在这里清掉，并等端口松手，避免自己被 EADDRINUSE 挡住。
 */
export async function ensureUiService() {
  const hadTask = uiServiceStatus().present;
  if (hadTask) task(["/Delete", "/TN", TASK_NAME, "/F"]);
  const evicted = evictStalePanelProcesses();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (!(await portAlive())) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { task: TASK_NAME, reused: false, port: PANEL_PORT, removedLegacyTask: hadTask, evicted };
}

export function uiServiceStatus() {
  const query = (() => {
    try {
      return execFileSync("schtasks", ["/Query", "/TN", TASK_NAME, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    } catch { return ""; }
  })();
  return { task: TASK_NAME, present: query.includes(TASK_NAME), port: PANEL_PORT, entry: ENTRY };
}