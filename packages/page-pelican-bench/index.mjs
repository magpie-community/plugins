import { startServer } from "./lib/server.mjs";
import { homedir } from "node:os";
import { join } from "node:path";

let started;
let retryTimer;
let lastOptions;

function ensureServer(options) {
  lastOptions = options;
  if (started) return started;
  const port = options?.port === undefined ? 3490 : Number(options.port);
  const configDir = process.env.MAGPIE_CONFIG_DIR || (process.env.XDG_CONFIG_HOME
    ? join(process.env.XDG_CONFIG_HOME, "magpie") : join(homedir(), ".config", "magpie"));
  started = startServer({ port, bindTries: Infinity, dataDir: join(configDir, "pelican-bench") }).then((info) => {
    console.log(`[pelican-lab] listening on 127.0.0.1:${info.port}`);
    return info;
  }).catch((error) => {
    console.error(`[pelican-lab] ${error.message}`);
    started = undefined;
    // A transient filesystem/startup error must not leave the native page
    // permanently orphaned: retry without requiring a manual Magpie restart.
    if (!retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void ensureServer(lastOptions);
      }, 5000);
      retryTimer.unref?.();
    }
  });
  return started;
}

// Importing this package has no side effects. Magpie's native plugin host invokes
// this OpenCode-v1 server hook on activation. No DSH API or provider is registered.
export default {
  id: "magpie-pelican-bench",
  server: async (_input, options) => {
    void ensureServer(options);
    return {};
  },
};
