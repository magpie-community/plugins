import { pathToFileURL } from "node:url";
import { DEFAULT_PORT, startServer } from "./lib/server.mjs";

let started = null;

function ensureStarted(options) {
  if (!started) {
    const port = Number(options?.port);
    started = startServer({
      port: Number.isFinite(port) && port > 0 ? port : DEFAULT_PORT,
      options: options || {},
    })
      .then((info) => {
        if (info.listening) {
          console.log(`[magpie-context-window] listening on http://127.0.0.1:${info.port}`);
        } else {
          info.ready.then(
            (p) => p && console.log(`[magpie-context-window] listening on http://127.0.0.1:${p}`),
            (err) => console.error("[magpie-context-window] failed:", err?.message || err),
          );
        }
        return info;
      })
      .catch((err) => {
        console.error("[magpie-context-window] failed:", err?.message || err);
        started = null;
        return null;
      });
  }
  return started;
}

export default {
  id: "magpie-context-window",
  async server(_input, options) {
    await ensureStarted(options);
    return {};
  },
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url && process.argv.includes("--standalone")) {
  const info = await ensureStarted({ port: Number(process.env.PORT || DEFAULT_PORT) });
  if (!info) process.exitCode = 1;
}
