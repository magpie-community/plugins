import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "./options.mjs";
import { startPageService } from "./page-service.mjs";

const packageSpec = /^(?:magpie-call-compact|@magpie-community\/middleware-call-compact)(?:@[^/]+)?$/;

// A one-shot Magpie CLI process replaces pagePort with a free port. Only
// the host bound to the saved port may publish provider routes on disk.
async function savedOptions() {
  const config = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "magpie");
  const { plugins } = JSON.parse(await readFile(join(config, "plugins.json"), "utf8"));
  const ownDirectory = await realpath(fileURLToPath(new URL("../", import.meta.url)));
  for (const { spec, options, off } of plugins) {
    if (off) continue;
    const path = spec.replace(/^file:\/\//, "");
    if (isAbsolute(path) || path.startsWith(".")) {
      const target = await realpath(resolve(path)).catch(() => null);
      if (!target || relative(ownDirectory, target) !== "") continue;
    } else if (!packageSpec.test(spec)) continue;
    return options ?? {};
  }
}

async function serveOnSavedPort(hostPort) {
  try {
    const options = await savedOptions();
    if (options && hostPort === (options.pagePort ?? DEFAULTS.pagePort)) await startPageService(options, true);
  } catch (error) {
    if (error.code === "EADDRINUSE") {
      // The retiring host may still own the port while Magpie loads this one.
      // Return the hooks now and claim the same port when it becomes available.
      setTimeout(() => serveOnSavedPort(hostPort), 1000).unref();
      return;
    }
    console.error(`[call-compact] 管理页未启动：${error.message}；计数钩子仍然加载。`);
  }
}

export default async function CallCompactPage(_input, options = {}) {
  await serveOnSavedPort(options.pagePort ?? DEFAULTS.pagePort);
  return {};
}
