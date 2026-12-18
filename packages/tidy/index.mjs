// magpie-tidy — the page that tells you what piled up, and lets you put it back.
//
// A page plugin: magpie opens page/index.html, which asks this server for the
// report. Nothing here holds a provider or signs anyone in.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "./package.json" with { type: "json" };
import { startServer } from "./src/server.mjs";

const defaultPort = manifest.magpie.options.port;
let serverPromise;

export default {
  id: "magpie-tidy",
  async server(_host, options) {
    const port = Number(options?.port ?? defaultPort);
    if (!serverPromise) {
      serverPromise = startServer({ port }).catch((error) => {
        serverPromise = undefined;
        throw error;
      });
    }
    const server = await serverPromise;
    return { ok: true, port: server.address().port };
  },
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await startServer({ port: Number(process.argv[2] ?? defaultPort) });
  console.info(`Tidy listening on http://127.0.0.1:${server.address().port}/`);
}
