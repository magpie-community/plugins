import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getPluginStateDir } from "./config.mjs";

export const HUD_SUPPORTED = process.platform === "win32";

let inFlightStart = null;
let inFlightStop = null;

function getPidFilePath() {
  return join(getPluginStateDir(), "hud.pid");
}

function readRecordedPid() {
  try {
    const p = getPidFilePath();
    if (!existsSync(p)) return 0;
    const raw = readFileSync(p, "utf-8").trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}

function writeRecordedPid(pid) {
  try {
    const dir = getPluginStateDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(getPidFilePath(), String(pid), "utf-8");
  } catch {
    // 忽略 PID 文件写入失败
  }
}

function clearRecordedPid() {
  try {
    const p = getPidFilePath();
    if (existsSync(p)) rmSync(p, { force: true });
  } catch {
    // 忽略清理失败
  }
}

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function spawnHudExecutable(exe, scriptPath) {
  return new Promise((resolve) => {
    try {
      const child = spawn(exe, ["-B", scriptPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      let settled = false;
      const finish = (pidVal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(pidVal);
      };
      child.once("error", () => finish(0));
      child.once("exit", () => finish(0));
      const timer = setTimeout(() => {
        const pid = child.pid || 0;
        child.unref();
        finish(pid);
      }, 250);
    } catch {
      resolve(0);
    }
  });
}

/**
 * 零子进程开销：通过精确 PID 文件 + process.kill(pid, 0) 检查 HUD 是否存活，
 * 避免轮询拉起 PowerShell 及命令行自匹配误判。
 */
export async function getHudStatus() {
  const pidFile = getPidFilePath();
  if (!HUD_SUPPORTED) {
    return { supported: false, running: false, pid: null, pidFile, reason: "unsupported" };
  }
  const pid = readRecordedPid();
  if (!pid) {
    return { supported: true, running: false, pid: null, pidFile, reason: "stopped" };
  }
  if (isPidAlive(pid)) {
    return { supported: true, running: true, pid, pidFile, reason: "running" };
  }
  clearRecordedPid();
  return { supported: true, running: false, pid: null, pidFile, reason: "stopped" };
}

async function startHudImpl(pluginRoot) {
  const pidFile = getPidFilePath();
  if (!HUD_SUPPORTED) {
    return {
      supported: false,
      running: false,
      pid: null,
      pidFile,
      reason: "unsupported",
      error: "unsupported_platform",
    };
  }
  const hudScript = join(pluginRoot, "hud", "context_hud.pyw");
  if (!existsSync(hudScript)) {
    return {
      supported: true,
      running: false,
      pid: null,
      pidFile,
      reason: "stopped",
      error: "hud_script_missing",
    };
  }
  const cur = await getHudStatus();
  if (cur.running) return cur;

  const pid = (await spawnHudExecutable("pythonw", hudScript)) || (await spawnHudExecutable("python", hudScript));
  if (!pid) {
    return {
      supported: true,
      running: false,
      pid: null,
      pidFile,
      reason: "stopped",
      error: "spawn_failed",
    };
  }
  writeRecordedPid(pid);
  await new Promise((r) => setTimeout(r, 300));
  const status = await getHudStatus();
  if (!status.running) {
    return { ...status, error: "spawn_exited" };
  }
  return status;
}

async function stopHudImpl() {
  const pidFile = getPidFilePath();
  if (!HUD_SUPPORTED) {
    return { supported: false, running: false, pid: null, pidFile, reason: "unsupported" };
  }
  const pid = readRecordedPid();
  if (pid && isPidAlive(pid)) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // 忽略已退出
    }
    await new Promise((r) => setTimeout(r, 150));
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // 忽略强杀失败
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!pid || !isPidAlive(pid)) {
    clearRecordedPid();
  }
  const status = await getHudStatus();
  if (status.running) {
    return { ...status, error: "stop_failed" };
  }
  return status;
}

export async function startHud(pluginRoot) {
  if (inFlightStart) {
    return inFlightStart;
  }
  const run = (async () => {
    if (inFlightStop) {
      await inFlightStop.catch(() => {});
    }
    return startHudImpl(pluginRoot);
  })();
  inFlightStart = run;
  try {
    return await run;
  } finally {
    if (inFlightStart === run) {
      inFlightStart = null;
    }
  }
}

export async function stopHud() {
  if (inFlightStop) {
    return inFlightStop;
  }
  const run = (async () => {
    if (inFlightStart) {
      await inFlightStart.catch(() => {});
    }
    return stopHudImpl();
  })();
  inFlightStop = run;
  try {
    return await run;
  } finally {
    if (inFlightStop === run) {
      inFlightStop = null;
    }
  }
}
