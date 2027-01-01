// A fake shared host: unrelated pending work deliberately keeps the process
// alive after stdin EOF. Only its pelican service should retire, never the host.
import { createInterface } from "node:readline";
import { startServer } from "../../lib/server.mjs";
import { createBootstrap } from "../../lib/lifecycle.mjs";

const models = [{ id: "mock/a", name: "A", provider: "Mock" }];
const pendingRpc = setInterval(() => {}, 60_000);
const input = createInterface({ input: process.stdin, terminal: false });
let info;
const bootstrap = createBootstrap({ options: { port: Number(process.argv[2]), dataDir: process.argv[3], gateway: {
  listModels: async () => models,
  generate: async () => ({ text: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }),
} }, logger: { log() {}, error(message) { process.send?.({ error: message }); } },
startServer: async (options) => {
  info = await startServer(options);
  process.send?.({ ready: true, port: info.port });
  return info;
} });
process.on("message", async (message) => {
  if (message === "stop") {
    await bootstrap.stop();
    clearInterval(pendingRpc);
    input.close();
    process.disconnect();
  }
  if (message === "ping") process.send?.({ alive: true });
});
