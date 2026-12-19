import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = fileURLToPath(new URL("local.mjs", import.meta.url));
const LATEST_TTL = 10 * 60 * 1000;

async function local(action, onProgress) {
  if (!onProgress) {
    const { stdout } = await run("node.exe", [script, action], {
      windowsHide: true, timeout: action === "update" ? 1100000 : action === "start" ? 300000 : 12000
    });
    return JSON.parse(stdout);
  }
  return new Promise((resolve, reject) => {
    const child = spawn("node.exe", [script, action, "--stream"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const timeout = setTimeout(() => { child.kill(); reject(Error("timeout")); },
      action === "update" ? 1100000 : action === "start" ? 300000 : 12000);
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

export function createManagement(execute = local, platform = process.platform) {
  let job;
  let version;
  let versionAt = 0;
  let pending;
  let cachedLatest;
  let latestAt = 0;
  return async function manage(input, options) {
    const { action } = input;
    if (!["status", "start", "stop", "open", "update"].includes(action) || Object.keys(input).length !== 1)
      return { error: "invalid-action" };
    if (platform !== "win32") return { error: "unsupported" };
    const localApi = /^http:\/\/(127\.0\.0\.1|localhost):8888\/?$/.test(options.hindsight_api ?? "http://127.0.0.1:8888");
    if (action === "status") {
      const now = Date.now();
      if (!version || now - versionAt > 30000) {
        versionAt = now;
        version = execute("version").catch(() => ({}));
      }
      if (now - latestAt > LATEST_TTL) {
        latestAt = now;
        void execute("latest").then(data => {
          if (data?.api || data?.web) cachedLatest = data;
        }).catch(() => {});
      }
      pending ??= execute("status").finally(() => { pending = undefined; });
      const [api, web] = await Promise.all([version, pending]);
      const maintenanceCommand = api.locked
        ? `Get-Process hindsight-api -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep -Seconds 2; node "${script}" update --stream; Start-ScheduledTask -TaskName Hindsight_Server; Start-Sleep -Seconds 5; (Invoke-RestMethod http://127.0.0.1:8888/version).api_version`
        : "";
      return { ...web, localApi, apiVersion: api.version, apiRoot: api.root || "", apiLocked: !!api.locked, apiBroken: api.broken ?? [], maintenanceCommand, latest: cachedLatest, job };
    }
    if (job?.running) return { error: "busy" };
    if (action === "update" && !localApi) return { error: "not-local" };
    job = { action, running: true, startedAt: Date.now(), step: 0, total: action === "update" ? 5 : action === "start" ? 2 : 1,
      label: action === "update" ? "正在准备更新…" : action === "start" ? "正在启动 Web…" : action === "stop" ? "正在停止 Web…" : "正在打开浏览器…", detail: "" };
    const onProgress = progress => {
      if (!job?.running) return;
      job = { ...job, step: progress.step, total: progress.total, label: progress.label, detail: progress.detail || "" };
    };
    void execute(action, onProgress).then(result => {
      if (action === "update") { version = undefined; versionAt = 0; }
      job = {
        action, running: false, startedAt: job.startedAt, finishedAt: Date.now(),
        step: result.error ? job.step : job.total, total: job.total,
        error: result.error, detail: result.detail || "",
        changed: result.changed, pins: result.pins, web: result.web, webSkipped: result.webSkipped
      };
    }).catch(error => {
      job = { action, running: false, startedAt: job.startedAt, finishedAt: Date.now(),
        step: job.step, total: job.total, error: "local-failed", detail: String(error?.message || "").slice(0, 240) };
    });
    return { job };
  };
}
