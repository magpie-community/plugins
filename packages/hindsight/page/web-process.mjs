// Run the standalone server in its own Node process. Only this process can
// stop itself. A stale file never authorizes killing a recycled PID.
import { randomUUID } from "node:crypto";
import { statSync, writeFileSync, rmSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [server, directory, port, version] = process.argv.slice(2);
if (!["9999", "19999"].includes(port) || (await lookup("localhost")).address !== "127.0.0.1")
  throw Error("Loopback binding unavailable");

// The official CLI uses localhost + ipv4first for Next's locale rewrites.
for (const key of Object.keys(process.env)) {
  if (key.toUpperCase() === "MAGPIE_HINDSIGHT_API_KEY") delete process.env[key];
}
process.env.HOSTNAME = "localhost";
process.env.PORT = port;
process.env.HINDSIGHT_CP_DATAPLANE_API_URL = "http://127.0.0.1:8888";
const id = randomUUID();
const marker = join(directory, id + ".json");
writeFileSync(marker, JSON.stringify({ port: Number(port), version, pid: process.pid }), { flag: "wx" });
process.on("exit", () => rmSync(marker, { force: true }));
setInterval(() => {
  try { statSync(marker); }
  catch (error) {
    // Antivirus scans and transient access denial are not requests to stop.
    if (error.code === "ENOENT") process.exit(0);
  }
}, 500).unref();
await import(pathToFileURL(server).href);
