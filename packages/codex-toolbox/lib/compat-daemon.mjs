import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startCompat } from "./chatgpt-compat.mjs";

const HEARTBEAT = path.join(os.homedir(), ".config", "magpie", "codex-toolbox-compat.heartbeat");
const status = await startCompat();
if (!status.running) {
  console.error("codex-toolbox-compat:", status.lastError || "failed to listen");
  process.exit(1);
}
fs.mkdirSync(path.dirname(HEARTBEAT), { recursive: true });
fs.writeFileSync(HEARTBEAT, String(Date.now()), "utf8");
const cleanup = () => { try { fs.unlinkSync(HEARTBEAT); } catch {} };
process.on("exit", cleanup);
process.on("SIGINT", () => { cleanup(); process.exit(0); });
process.on("SIGTERM", () => { cleanup(); process.exit(0); });
setInterval(() => {
  try { fs.writeFileSync(HEARTBEAT, String(Date.now()), "utf8"); } catch {}
}, 5000);
console.log("codex-toolbox-compat: https://localhost:8000/backend-api/");
