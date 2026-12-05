// Ties `magpie-council ui` to the plugin host: Magpie stops the host with
// SIGKILL, so the host cannot clean up itself. When the host dies its end of
// our stdin closes, we stop the service, and exit. The host holds this
// process's stdin open for as long as it lives.

import { spawn } from "node:child_process";

const [bin, ...args] = process.argv.slice(2);
if (!bin) {
  console.error("[magpie-council] supervise: missing binary");
  process.exit(127);
}

const child = spawn(bin, args, { stdio: ["ignore", "ignore", "inherit"] });
let stopping = false;

function stop(signal) {
  if (stopping) return;
  stopping = true;
  try {
    child.kill(signal);
  } catch {}
}

child.on("error", (err) => {
  console.error(`[magpie-council] supervise: ${bin}: ${err?.message || err}`);
  process.exit(127);
});

child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});

process.stdin.on("end", () => {
  stop("SIGTERM");
  setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
  }, 3000).unref();
});
process.stdin.on("error", () => {
  stop("SIGTERM");
});
process.stdin.resume();
