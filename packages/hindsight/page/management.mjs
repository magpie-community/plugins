import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = fileURLToPath(new URL("local.mjs", import.meta.url));

async function local(action) {
  const { stdout } = await run("node.exe", [script, action], {
    windowsHide: true, timeout: action === "update" ? 1100000 : action === "start" ? 300000 : 12000
  });
  return JSON.parse(stdout);
}

export function createManagement(execute = local, platform = process.platform) {
  let job;
  let version;
  let pending;
  return async function manage(input, options) {
    const { action } = input;
    if (!["status", "start", "stop", "open", "update"].includes(action) || Object.keys(input).length !== 1)
      return { error: "invalid-action" };
    if (platform !== "win32") return { error: "unsupported" };
    const localApi = /^http:\/\/(127\.0\.0\.1|localhost):8888\/?$/.test(options.hindsight_api ?? "http://127.0.0.1:8888");
    if (action === "status") {
      version ??= execute("version").catch(() => ({}));
      pending ??= execute("status").finally(() => { pending = undefined; });
      const [api, web] = await Promise.all([version, pending]);
      return { ...web, localApi, apiVersion: api.version, job };
    }
    if (job?.running) return { error: "busy" };
    if (action === "update" && !localApi) return { error: "not-local" };
    job = { action, running: true };
    void execute(action).then(result => {
      if (action === "update") version = undefined;
      job = { action, running: false, error: result.error, changed: result.changed, web: result.web };
    }).catch(() => { job = { action, running: false, error: "local-failed" }; });
    return { job };
  };
}
