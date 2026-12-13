// Native Magpie page plugin host entry for Magpie Council.
// Magpie's Bun host imports this module and invokes default.server(input, options) on load.
// It starts `magpie-council ui` on 127.0.0.1:<port> through supervise.mjs, so the
// service dies with this host even when Magpie stops the host with SIGKILL.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_PORT = 3493;
// 0.2.14 is the first release that rejects *.localhost and requires the token everywhere.
const MIN_VERSION = [0, 2, 14];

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

function versionParts(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  if (!pa || !pb) return String(a || "").localeCompare(String(b || ""));
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function expandHome(p) {
  return String(p).replace(/^~(?=$|[\\/])/, os.homedir());
}

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findCachedBinary(binName) {
  const cacheRoot = path.join(os.homedir(), ".cache", "magpie-council");
  if (!fs.existsSync(cacheRoot)) return null;
  try {
    const versions = fs
      .readdirSync(cacheRoot)
      .filter((v) => versionParts(v))
      .sort((a, b) => compareVersions(b, a));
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

// An explicitly configured binary is used as given or not at all: falling
// through to PATH would run something the user did not ask for.
function resolveBinary(explicit) {
  const isWin = process.platform === "win32";
  const binName = isWin ? "magpie-council.exe" : "magpie-council";
  const home = os.homedir();

  const wanted = explicit || process.env.MAGPIE_COUNCIL_BIN;
  if (wanted) {
    const p = expandHome(String(wanted).trim());
    if (!isExecutableFile(p)) {
      throw new Error(`binary ${p} not found or not executable`);
    }
    return p;
  }

  const candidates = [
    ...(isWin
      ? []
      : [
          "/opt/homebrew/bin/magpie-council",
          "/usr/local/bin/magpie-council",
          path.join(home, "go", "bin", binName),
          path.join(home, ".local", "bin", binName),
        ]),
    findCachedBinary(binName),
  ].filter(Boolean);

  for (const cand of candidates) {
    if (isExecutableFile(cand)) return cand;
  }
  // Last resort: let the OS resolve it on PATH; a missing binary then fails
  // the startup immediately instead of waiting out the health timeout.
  return binName;
}

function requestHealth(port, hostHeader) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/health",
        method: "GET",
        headers: { Host: hostHeader },
        timeout: 900,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          let data = null;
          try {
            data = JSON.parse(body);
          } catch {}
          resolve({ status: res.statusCode, data });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ status: 0, data: null });
    });
    req.on("error", () => resolve({ status: 0, data: null }));
    req.end();
  });
}

// A healthy Council answers /api/health on loopback. Anything else on the port
// is a stranger's service, and a stranger is never adopted.
async function probePort(port) {
  const { status, data } = await requestHealth(port, `127.0.0.1:${port}`);
  if (status === 200 && data && data.ok && data.service === "magpie-council") {
    return "council";
  }
  if (status === 0) return "down";
  return "occupied";
}

async function waitForHealth(port, failed) {
  const deadline = Date.now() + 4500;
  while (Date.now() < deadline) {
    if (failed()) return false;
    if ((await probePort(port)) === "council") return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

async function startService(options = {}) {
  const port = parsePort(options.port);
  const url = `http://127.0.0.1:${port}`;

  const state = await probePort(port);
  if (state === "council") {
    throw new Error(
      `a magpie-council service is already listening on ${url}; stop it or set a different "port" via Magpie Plugin Options`
    );
  }
  if (state === "occupied") {
    throw new Error(
      `port ${port} is already used by another local service; set a different "port" via Magpie Plugin Options`
    );
  }

  const bin = resolveBinary(options.binary);
  const supervisor = path.join(HERE, "supervise.mjs");
  const token = crypto.randomBytes(32).toString("hex");
  const childEnv = { ...process.env, MAGPIE_COUNCIL_UI_TOKEN: token };
  const gw = typeof options.gatewayUrl === "string" ? options.gatewayUrl.trim() : "";
  if (gw) childEnv.MAGPIE_BASE_URL = gw;

  let startupFailure = null;
  let restartAllowed = true;
  const child = spawn(process.execPath, [supervisor, bin, "ui", "--addr", `127.0.0.1:${port}`], {
    stdio: ["pipe", "ignore", "pipe"],
    env: childEnv,
  });
  childProc = child;

  // Always drain stderr so the 64KB OS pipe buffer can never deadlock the service.
  if (child.stderr) {
    child.stderr.on("data", (chunk) => {
      const msg = String(chunk || "").trim();
      if (msg) console.error(`[magpie-council ui] ${msg}`);
    });
  }

  child.on("error", (err) => {
    startupFailure = err;
    console.error(`[magpie-council] failed to spawn ${bin}: ${err?.message || err}`);
  });

  child.on("exit", (code, signal) => {
    if (childProc === child) {
      childProc = null;
      service = null;
      if (!shuttingDown && !startupFailure && restartAllowed && restartCount < 5) {
        restartCount += 1;
        const delayMs = Math.min(1500 * restartCount, 8000);
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          if (!shuttingDown) ensureStarted(lastOptions);
        }, delayMs);
      }
    }
  });

  const stopChild = () => {
    restartAllowed = false;
    try {
      if (child.stdin) child.stdin.end();
    } catch {}
    setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill("SIGTERM");
      } catch {}
    }, 1000).unref();
  };

  const ready = await waitForHealth(port, () => startupFailure !== null);
  if (!ready) {
    stopChild();
    const why = startupFailure ? `: ${startupFailure.message}` : "";
    throw new Error(
      `magpie-council ui failed to start on ${url} (binary: ${bin})${why}. Install magpie-council (npm install -g magpie-council) or set "binary" in plugin options.`
    );
  }

  // The service must reject a forged *.localhost Host (DNS rebinding) and
  // require the token on every route (fixed in 0.2.14). An older binary would
  // hand its page token to such a request or accept a local page's POST.
  const health = await requestHealth(port, `127.0.0.1:${port}`);
  const version = String((health.data && health.data.version) || "");
  const guard = await requestHealth(port, `magpie-council.localhost:${port}`);
  if (guard.status !== 403 || !version || compareVersions(version, MIN_VERSION.join(".")) < 0) {
    stopChild();
    throw new Error(
      `magpie-council ${version || "(unknown version)"} on ${url} predates the token/Host-header fixes; upgrade to >= ${MIN_VERSION.join(".")} (npm install -g magpie-council@latest)`
    );
  }

  restartCount = 0;
  return { url, port, owned: true, version };
}

function ensureStarted(options = {}) {
  lastOptions = options || lastOptions;
  if (service) return Promise.resolve(service);
  if (starting) return starting;
  starting = startService(options)
    .then((info) => {
      service = info;
      console.log(`[magpie-council] listening on ${info.url}`);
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

// Magpie kills the plugin host with SIGKILL, so this runs only on a clean exit.
// The service is tied to the host by supervise.mjs, which sees stdin close.
process.on("exit", () => {
  shuttingDown = true;
  clearTimeout(restartTimer);
  if (childProc && childProc.stdin) {
    try {
      childProc.stdin.end();
    } catch {}
  }
});

export default {
  id: "magpie-council",
  async server(_input, options = {}) {
    await ensureStarted(options);
    return {};
  },
};
