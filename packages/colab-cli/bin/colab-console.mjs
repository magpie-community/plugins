#!/usr/bin/env node
import { spawn } from "node:child_process";
import { startConsoleServer } from "../src/console/server.mjs";

const args = process.argv.slice(2);
let port = Number(process.env.MAGPIE_COLAB_CONSOLE_PORT || 17865);
let openBrowser = false;
let configDir = process.env.COLAB_CLI_CONFIG_DIR || "";

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--port" && args[i + 1]) {
    port = Number(args[++i]);
  } else if (args[i] === "--config-dir" && args[i + 1]) {
    configDir = args[++i];
  } else if (args[i] === "--open") {
    openBrowser = true;
  } else if (args[i] === "--help" || args[i] === "-h") {
    console.log("Usage: node bin/colab-console.mjs [--port 17865] [--config-dir <path>] [--open]");
    process.exit(0);
  }
}

function tryOpenBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {}
}

const instance = await startConsoleServer({
  port,
  managerOptions: { configDir },
});

console.log(`[colab-console] Listening on ${instance.url}`);
console.log(`[colab-console] Accounts dir: ${instance.manager.tokenStore.configDir} (${instance.manager.tokenStore.configSource})`);
console.log(`[colab-console] Discovered accounts: ${instance.manager.listAccounts().map((a) => a.id).join(", ") || "(none)"}`);
console.log(`[colab-console] Bridge written to: ${instance.manager.bridgePath}`);

// Warm initial overview in background
instance.manager.refreshOverview().catch((err) => {
  console.error(`[colab-console] Initial refresh warning: ${err?.message || err}`);
});

if (openBrowser) {
  tryOpenBrowser(instance.url);
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    console.log(`\n[colab-console] Shutting down (${sig})...`);
    await instance.close();
    process.exit(0);
  });
}
