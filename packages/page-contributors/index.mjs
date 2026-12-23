// @magpie-community/page-contributors: Magpie official Contributors Wall page plugin.
// Starts a tiny loopback HTTP server on 127.0.0.1:<port> that serves the
// interactive magpie bird replay + virtualized contributors wall UI and caches
// the read-only JSON feeds from https://usemagpie.ai/contributors/*.
import { startServer } from "./lib/server.mjs";

let started = null;
function start(options) {
  if (!started) {
    const port = Number(options?.port);
    const siteUrl = typeof options?.siteUrl === "string" ? options.siteUrl : "";
    started = startServer({
      options: {
        ...(Number.isFinite(port) && port > 0 ? { port } : {}),
        ...(siteUrl ? { siteUrl } : {}),
      },
    })
      .then((info) => {
        if (info.listening) console.log(`[page-contributors] listening on http://127.0.0.1:${info.port}`);
        else {
          info.ready.then(
            (p) => p && console.log(`[page-contributors] listening on http://127.0.0.1:${p}`),
            (err) => console.error("[page-contributors] could not start:", err?.message || err),
          );
        }
        return info;
      })
      .catch((err) => {
        console.error("[page-contributors] could not start:", err?.message || err);
        return null;
      });
  }
  return started;
}

export default {
  id: "magpie-contributors",
  server: async (_input, options) => {
    await start(options);
    return {};
  },
};
