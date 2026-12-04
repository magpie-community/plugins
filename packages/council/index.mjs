// Native Magpie page plugin host entry for Magpie Council.
// Magpie's Bun host imports this module and invokes default.server(input, options) on load.
// It adopts an existing `magpie-council ui` daemon or spawns one on 127.0.0.1:<port>.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_PORT = 3493;

let starting = null;
let service = null;
let childProc = null;
let shuttingDown = false;
let lastOptions = {};
let restartCount = 0;
let restartTimer = null;

function parsePort(raw) {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_PORT;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  return DEFAULT_PORT;
}

function findCachedBinary(binName) {
  const cacheRoot = path.join(os.homedir(), ".cache", "magpie-council");
  if (!fs.existsSync(cacheRoot)) return null;
  try {
    const versions = fs
      .readdirSync(cacheRoot)
      .filter((v) => v.startsWith("v"))
      .sort()
      .reverse();
    const goos =
      process.platform === "darwin"
        ? "darwin"
        : process.platform === "linux"
          ? "linux"
          : process.platform === "win32"
            ? "windows"
            : "";
    const goarch =
      process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : "";
    if (!goos || !goarch) return null;
    for (const ver of versions) {
      const candidate = path.join(cacheRoot, ver, `${goos}_${goarch}`, binName);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {}
  return null;
}

function resolveBinary(explicit) {
  const isWin = process.platform === "win32";
  const binName = isWin ? "magpie-council.exe" : "magpie-council";
  const home = os.homedir();
  const candidates = [
    explicit,
    process.env.MAGPIE_COUNCIL_BIN,
    ...(isWin
      ? []
      : [
          "/opt/homebrew/bin/magpie-council",
          "/usr/local/bin/magpie-council",
          path.join(home, "go", "bin", binName),
          path.join(home, ".local", "bin", binName),
        ]),
    findCachedBinary(binName),
    binName,
  ].filter(Boolean);

  for (const cand of candidates) {
    if (cand === binName) return cand;
    if (fs.existsSync(cand)) return cand;
  }
  return binName;
}

// Returns "council" if our service is healthy, "occupied" if another HTTP server answered,
// or "down" if nothing is listening on port.
async function probePort(port) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      try {
        const data = await res.json();
        if (data && data.ok && data.service === "magpie-council") return "council";
      } catch {}
    }
    return "occupied";
  } catch {
    return "down";
  }
}

async function waitForHealth(port, timeoutMs = 4500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await probePort(port)) === "council") return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function startService(options = {}) {
  const port = parsePort(options.port);
  const url = `http://127.0.0.1:${port}`;

  const state = await probePort(port);
  if (state === "council") {
    return { url, port, owned: false };
  }
  if (state === "occupied") {
    throw new Error(
      `port ${port} is already used by another local service; set a different "port" via Magpie Plugin Options`
    );
  }

  const bin = resolveBinary(options.binary);
  const childEnv = { ...process.env };
  const gw = typeof options.gatewayUrl === "string" ? options.gatewayUrl.trim() : "";
  if (gw) childEnv.MAGPIE_BASE_URL = gw;

  const child = spawn(bin, ["ui", "--addr", `127.0.0.1:${port}`], {
    stdio: ["ignore", "ignore", "pipe"],
    env: childEnv,
  });
  childProc = child;

  // Always drain stderr so the 64KB OS pipe buffer can never deadlock the long-running UI daemon.
  if (child.stderr) {
    child.stderr.on("data", (chunk) => {
      const msg = String(chunk || "").trim();
      if (msg) console.error(`[magpie-council ui] ${msg}`);
    });
  }

  child.on("error", (err) => {
    console.error(`[magpie-council] failed to spawn ${bin}: ${err?.message || err}`);
  });

  child.on("exit", () => {
    if (childProc === child) {
      childProc = null;
      service = null;
      if (!shuttingDown && restartCount < 5) {
        restartCount += 1;
        const delayMs = Math.min(1500 * restartCount, 8000);
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          if (!shuttingDown) ensureStarted(lastOptions);
        }, delayMs);
      }
    }
  });

  const ready = await waitForHealth(port, 4500);
  if (!ready) {
    try {
      child.kill("SIGTERM");
    } catch {}
    throw new Error(
      `magpie-council ui failed to start on ${url} (binary: ${bin}). Install magpie-council (npm install -g magpie-council) or set "binary" in plugin options.`
    );
  }
  restartCount = 0;
  return { url, port, owned: true };
}

function ensureStarted(options = {}) {
  lastOptions = options || lastOptions;
  if (service) return Promise.resolve(service);
  if (starting) return starting;
  starting = startService(options)
    .then((info) => {
      service = info;
      console.log(
        `[magpie-council] listening on ${info.url}${info.owned === false ? " (adopted)" : ""}`
      );
      return info;
    })
    .catch((err) => {
      console.error("[magpie-council] could not start UI service:", err?.message || err);
      return null;
    })
    .finally(() => {
      starting = null;
    });
  return starting;
}

for (const sig of ["SIGINT", "SIGTERM", "exit"]) {
  process.on(sig, () => {
    shuttingDown = true;
    clearTimeout(restartTimer);
    if (childProc && !childProc.killed) {
      try {
        childProc.kill("SIGTERM");
      } catch {}
    }
  });
}

export default {
  id: "magpie-council",
  async server(_input, options = {}) {
    await ensureStarted(options);
    return {};
  },
};
