import { SERVICE_BUILD, startFeesService } from "./src/service.js";

// Magpie owns this host process. The service stays in-process and uses the
// port Magpie assigns through the second server() argument.
const started = new Map();

export default {
  id: "model-pricing",
  server: async (_input = {}, options = {}) => {
    const value = Number(options.port);
    const port = Number.isInteger(value) && value > 0 && value < 65536 ? value : 8793;
    let entry = started.get(port);
    if (!entry || entry.closed) {
      const created = { promise: null, service: null, closed: false, closePromise: null };
      created.promise = startFeesService({
        port,
        intervalMs: options.refreshMs,
        magpieDir: options.magpieDir,
        hiddenFile: options.hiddenFile,
        snapshotFile: options.snapshotFile,
        gateway: options.gateway,
        gatewayUrl: options.gatewayUrl,
      }).then((service) => {
        created.service = service;
        return service;
      }).catch((error) => {
        if (started.get(port) === created) started.delete(port);
        throw error;
      });
      entry = created;
      started.set(port, entry);
    }
    const service = await entry.promise;
    return {
      ok: true,
      port: service.port,
      build: SERVICE_BUILD,
      close: () => {
        if (!entry.closePromise) {
          entry.closed = true;
          if (started.get(port) === entry) started.delete(port);
          entry.closePromise = service.close();
        }
        return entry.closePromise;
      },
    };
  },
};
