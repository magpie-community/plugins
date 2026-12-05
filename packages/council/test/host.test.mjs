// The host part spawns an external `magpie-council ui`. These tests run it
// against a stand-in binary, so they check ownership, token handling and the
// binary policy without the real Go binary.

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const dir = join(import.meta.dirname, "..");
const moduleUrl = pathToFileURL(join(dir, "index.mjs")).href;
const runner = join(import.meta.dirname, "host-runner.mjs");

const FAKE = `#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";

const args = process.argv.slice(2);
const addr = args[args.indexOf("--addr") + 1];
const port = Number(String(addr).split(":").pop());
const strict = process.env.TEST_STRICT_HOST !== "0";
const version = process.env.TEST_VERSION || "0.2.14";

if (process.env.TEST_TOKEN_FILE) {
  fs.writeFileSync(process.env.TEST_TOKEN_FILE, process.env.MAGPIE_COUNCIL_UI_TOKEN || "");
}
if (process.env.TEST_PID_FILE) {
  fs.writeFileSync(process.env.TEST_PID_FILE, String(process.pid));
}

const loopback = /^(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?$/;
const server = http.createServer((req, res) => {
  if (strict && !loopback.test(String(req.headers.host || "").toLowerCase())) {
    res.writeHead(403);
    res.end("invalid host");
    return;
  }
  if (req.url === "/api/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "magpie-council", version }));
    return;
  }
  res.writeHead(200);
  res.end("ok");
});
server.listen(port, "127.0.0.1");

const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 300).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
`;

function tempDir() {
  return mkdtempSync(join(tmpdir(), "council-host-"));
}

function fakeBinary(dirPath, name = "magpie-council") {
  const file = join(dirPath, name);
  writeFileSync(file, FAKE);
  chmodSync(file, 0o755);
  return file;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function startHost(options, env) {
  // A plain Node runtime: the test runner may be Bun, and nesting Bun inside
  // Bun hides which runtime a timeout came from.
  const proc = spawn(process.env.COUNCIL_TEST_NODE || "node", [runner, moduleUrl, JSON.stringify(options)], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (c) => {
    stderr += String(c);
  });
  const ready = new Promise((resolve) => {
    let out = "";
    const timer = setTimeout(() => resolve(false), 15000);
    timer.unref?.();
    proc.stdout.on("data", (c) => {
      out += String(c);
      if (out.includes("READY")) {
        clearTimeout(timer);
        resolve(true);
      }
    });
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  return { proc, ready, stderr: () => stderr };
}

async function waitFor(predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readIf(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

test("the service stops when the plugin host is SIGKILLed", { timeout: 30000 }, async () => {
  const tmp = tempDir();
  const bin = fakeBinary(tmp);
  const tokenFile = join(tmp, "token");
  const pidFile = join(tmp, "pid");
  const port = await freePort();
  const host = startHost({ port, binary: bin }, { TEST_TOKEN_FILE: tokenFile, TEST_PID_FILE: pidFile });
  try {
    assert.ok(await host.ready, host.stderr());
    assert.ok(await waitFor(() => existsSync(pidFile)), "stand-in service did not start");
    const pid = Number(readIf(pidFile));
    assert.match(readIf(tokenFile), /^[0-9a-f]{64}$/);
    host.proc.kill("SIGKILL");
    assert.ok(await waitFor(() => !alive(pid)), "service outlived a SIGKILLed host");
  } finally {
    host.proc.kill("SIGKILL");
  }
});

test("each start gets its own page token", { timeout: 30000 }, async () => {
  const tmp = tempDir();
  const bin = fakeBinary(tmp);
  const port = await freePort();
  const tokens = [];
  for (let i = 0; i < 2; i += 1) {
    const tokenFile = join(tmp, `token-${i}`);
    const host = startHost({ port: await freePort(), binary: bin }, { TEST_TOKEN_FILE: tokenFile });
    try {
      assert.ok(await host.ready, host.stderr());
      assert.ok(await waitFor(() => existsSync(tokenFile)), "no token written");
      tokens.push(readIf(tokenFile));
    } finally {
      host.proc.kill("SIGKILL");
    }
  }
  assert.match(tokens[0], /^[0-9a-f]{64}$/);
  assert.match(tokens[1], /^[0-9a-f]{64}$/);
  assert.notEqual(tokens[0], tokens[1]);
});

test("a binary that trusts *.localhost Host headers is refused", { timeout: 30000 }, async () => {
  const tmp = tempDir();
  const bin = fakeBinary(tmp);
  const port = await freePort();
  const host = startHost({ port, binary: bin }, { TEST_STRICT_HOST: "0", TEST_VERSION: "0.2.12" });
  try {
    assert.ok(await host.ready, host.stderr());
    assert.ok(await waitFor(() => host.stderr().includes("predates the token/Host-header fixes")), host.stderr());
  } finally {
    host.proc.kill("SIGKILL");
  }
});

test("a strict 0.2.13 that passes the Host probe is still refused by version", { timeout: 30000 }, async () => {
  const tmp = tempDir();
  const bin = fakeBinary(tmp);
  const port = await freePort();
  const host = startHost({ port, binary: bin }, { TEST_VERSION: "0.2.13" });
  try {
    assert.ok(await waitFor(() => host.stderr().includes("predates the token/Host-header fixes")), host.stderr());
  } finally {
    host.proc.kill("SIGKILL");
  }
});

test("an explicit binary path is never replaced by PATH", { timeout: 30000 }, async () => {
  const tmp = tempDir();
  const binDir = join(tmp, "bin");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(binDir);
  fakeBinary(binDir);
  const missing = join(tmp, "no-such-magpie-council");
  const port = await freePort();
  const host = startHost(
    { port, binary: missing },
    { PATH: `${binDir}${process.env.PATH ? `:${process.env.PATH}` : ""}` }
  );
  try {
    assert.ok(await host.ready, host.stderr());
    assert.ok(
      await waitFor(() => host.stderr().includes(`binary ${missing} not found or not executable`)),
      host.stderr()
    );
    assert.doesNotMatch(host.stderr(), /listening on/);
  } finally {
    host.proc.kill("SIGKILL");
  }
});
