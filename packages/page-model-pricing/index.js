import { SERVICE_BUILD, startFeesService } from "./src/service.js";

// Magpie owns this host process. The service stays in-process and uses the
// port Magpie assigns through the second server() argument.
const started = new Map();

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// startFeesService waits five seconds for a taken port, then gives up. The
// plugin host this one replaces holds it until its last request is done,
// which can take minutes, and magpie calls server() only once: go on trying
// behind it until the port is free or close() is called.
async function takeOver(entry, port, options) {
  console.warn(`[model-pricing] port ${port} is still taken, waiting for it`);
  while (!entry.closed) {
    await pause(options.retryMs ?? 1000);
    if (entry.closed) return null;
    try {
      const service = await startFeesService({ ...options, port, portWaitMs: 0 });
      if (entry.closed) {
        await service.close();
        return null;
      }
      entry.service = service;
      console.log(`[model-pricing] listening on 127.0.0.1:${service.port}`);
      return service;
    } catch (error) {
      if (error?.code !== "EADDRINUSE") {
        console.error(`[model-pricing] could not start: ${error?.message || error}`);
        return null;
      }
    }
  }
  return null;
}

export default {
  id: "model-pricing",
  server: async (_input = {}, options = {}) => {
    const value = Number(options.port);
    const port = Number.isInteger(value) && value > 0 && value < 65536 ? value : 8793;
    let entry = started.get(port);
    if (!entry || entry.closed) {
      const created = { promise: null, service: null, closed: false, closePromise: null };
      const settings = {
        intervalMs: options.refreshMs,
        magpieDir: options.magpieDir,
        hiddenFile: options.hiddenFile,
        snapshotFile: options.snapshotFile,
        gateway: options.gateway,
        gatewayUrl: options.gatewayUrl,
      };
      created.promise = startFeesService({ ...settings, port, portWaitMs: options.portWaitMs }).then((service) => {
        created.service = service;
        return service;
      }).catch((error) => {
        if (error?.code === "EADDRINUSE") {
          created.takeOver = takeOver(created, port, { ...settings, retryMs: options.retryMs });
          return null;
        }
        if (started.get(port) === created) started.delete(port);
        throw error;
      });
      entry = created;
      started.set(port, entry);
    }
    await entry.promise;
    return {
      ok: Boolean(entry.service),
      port: entry.service?.port ?? port,
      build: SERVICE_BUILD,
      close: () => {
        if (!entry.closePromise) {
          entry.closed = true;
          if (started.get(port) === entry) started.delete(port);
          entry.closePromise = entry.service ? entry.service.close() : Promise.resolve(entry.takeOver);
        }
        return entry.closePromise;
      },
    };
  },
};
