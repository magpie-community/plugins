import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../hooks/desktop_title.mjs", import.meta.url));
const title = "(进行中) 测试标题";

async function runBridge(t, makeReply) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "smart-title-test-"));
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\smart-title-test-${randomUUID()}` : path.join(folder, "app.sock");
  const sockets = new Set();
  const requests = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length < 4 || pending.length < 4 + pending.readUInt32LE(0)) return;
      const request = JSON.parse(pending.subarray(4, 4 + pending.readUInt32LE(0)));
      requests.push(request);
      const reply = makeReply(request);
      if (reply === null) return socket.end();
      const body = Buffer.from(JSON.stringify(reply), "utf8");
      const frame = Buffer.alloc(4 + body.length);
      frame.writeUInt32LE(body.length);
      body.copy(frame, 4);
      // Split both the frame header and JSON payload across network chunks.
      socket.write(frame.subarray(0, 2));
      setTimeout(() => { if (!socket.destroyed) socket.write(frame.subarray(2, 9)); }, 5);
      setTimeout(() => { if (!socket.destroyed) socket.write(frame.subarray(9)); }, 15);
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipe, resolve);
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  });
  const child = spawn(process.execPath, [helper], {
    env: { ...process.env, CODEX_APP_TOOLS_PIPE_PATH: pipe, CODEX_APP_TOOLS_TOKEN: "test-token" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stdin.end(JSON.stringify({ threadId: "test-chat", title, turnId: "test-turn" }));
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { code, result: JSON.parse(stdout), requests };
}

test("fragmented Unicode confirmation updates exactly the requested chat", async (t) => {
  const { code, result, requests } = await runBridge(t, (request) => ({
    jsonrpc: "2.0", id: request.id,
    result: { success: true, contentItems: [{ type: "inputText", text: JSON.stringify({ threadId: "test-chat", title }) }] },
  }));
  assert.equal(code, 0);
  assert.deepEqual(result, { ok: true, channel: "desktop" });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].params.tool, "set_thread_title");
  assert.equal(requests[0].params.namespace, "codex_app");
  assert.deepEqual(requests[0].params.arguments, { source: "codex", threadId: "test-chat", title });
  assert.equal(requests[0].params.turnId, "test-turn");
  assert.equal(requests[0].token, "test-token");
});

test("a rejected RPC is not reported as success", async (t) => {
  const { code, result } = await runBridge(t, (request) => ({
    jsonrpc: "2.0", id: request.id, error: { code: -1, message: "rejected" },
  }));
  assert.equal(code, 1);
  assert.equal(result.ok, false);
  assert.match(result.error, /rejected/);
});

test("confirmation for another chat is rejected", async (t) => {
  const { code, result } = await runBridge(t, (request) => ({
    jsonrpc: "2.0", id: request.id,
    result: { success: true, contentItems: [{ type: "inputText", text: JSON.stringify({ threadId: "different-chat", title }) }] },
  }));
  assert.equal(code, 1);
  assert.equal(result.ok, false);
});

test("disconnect before reply is rejected", async (t) => {
  const { code, result } = await runBridge(t, () => null);
  assert.equal(code, 1);
  assert.equal(result.ok, false);
  assert.match(result.error, /closed before replying/);
});
