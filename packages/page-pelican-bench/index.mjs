import { startServer } from "./lib/server.mjs";
import { homedir } from "node:os";
import { join } from "node:path";
import { activate } from "./lib/lifecycle.mjs";
import { createGateway, normalizeRequestMode } from "./lib/gateway.mjs";

const revision = Symbol("pelican-module");

// Importing this package has no side effects. Magpie's native plugin host invokes
// this OpenCode-v1 server hook on activation. No DSH API or provider is registered.
export default {
  id: "magpie-pelican-bench",
  server: async (_input, options) => {
    const port = options?.port === undefined ? 3490 : Number(options.port);
    const configDir = process.env.MAGPIE_CONFIG_DIR || (process.env.XDG_CONFIG_HOME
      ? join(process.env.XDG_CONFIG_HOME, "magpie") : join(homedir(), ".config", "magpie"));
    // Whitelist neutral options: upgrade the legacy mode and never forward an
    // old User-Agent override. The persistent monitor directory is unchanged.
    const gateway = createGateway({ configDir, requestMode: normalizeRequestMode(options?.requestMode),
      gatewayKeyName: options?.gatewayKeyName });
    activate({ revision, startServer, options: { port, dataDir: join(configDir, "pelican-bench"), gateway } });
    return {};
  },
};
