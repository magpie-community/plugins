// Magpie page plugin entrypoint (zero side effects on import; starts local service on server()).
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const started = new Map();

const plugin = {
  id: "magpie-fleet",
  server: async (input, options) => {
    const rawPort = options?.port;
    const n = rawPort === undefined || rawPort === null || rawPort === "" ? NaN : Number(rawPort);
    const port = Number.isInteger(n) && n >= 0 && n < 65536 ? n : undefined;
    const listenLan = Boolean(options?.listenLan);
    const stringOption = (name) =>
      typeof options?.[name] === "string" && options[name].trim() ? options[name].trim() : undefined;
    const mcpServersOption = Array.isArray(options?.mcpServers)
      ? options.mcpServers
      : stringOption("mcpServers");
    const configDir =
      typeof input?.directory === "string" && input.directory.trim()
        ? input.directory.trim()
        : undefined;

    const key = port === 0 ? Symbol("ephemeral") : (port ?? "default");
    let entry = started.get(key);
    if (!entry || entry.closed) {
      const created = { promise: null, service: null, closed: false, closePromise: null };
      created.promise = import(pathToFileURL(path.join(here, "src", "index.ts")).href)
        .then((m) =>
          m.startFleetServer({
            port,
            listenLan,
            configDir,
            magpieLocalUrl: stringOption("magpieLocalUrl"),
            magpiePublicUrl: stringOption("magpiePublicUrl"),
            fleetPublicUrl: stringOption("fleetPublicUrl"),
            mcpServers: mcpServersOption,
            tlsCertFile: stringOption("tlsCertFile"),
            tlsKeyFile: stringOption("tlsKeyFile"),
          }),
        )
        .then((service) => {
          created.service = service;
          return service;
        })
        .catch((err) => {
          if (started.get(key) === created) started.delete(key);
          console.error("[page-fleet] server failed to start:", err?.message || err);
          throw err;
        });
      entry = created;
      started.set(key, entry);
    }

    const service = await entry.promise;
    return {
      ok: true,
      port: service.port,
      close: () => {
        if (!entry.closePromise) {
          entry.closed = true;
          if (started.get(key) === entry) started.delete(key);
          entry.closePromise = service.close();
        }
        return entry.closePromise;
      },
    };
  },
};

export default plugin;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  plugin.server().catch((err) => {
    console.error(`[page-fleet] failed to start: ${err?.message || err}`);
    process.exit(1);
  });
}
