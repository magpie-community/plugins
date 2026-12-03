import { startServer } from "./lib/server.mjs";

let started = null;

export default {
  id: "magpie-one-click-checkin",
  server: async (_input, options) => {
    if (!started) {
      started = startServer({
        port: options?.port,
      }).catch((error) => {
        started = null;
        throw error;
      });
    }
    await started;
    return {};
  },
};
