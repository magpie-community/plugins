import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import http from "node:http";
import { createTakeover, selectPageTarget } from "../lib/takeover.mjs";

function acceptKey(key) {
  return crypto.createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
}

function encodeFrame(text) {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function readFrames(socket, onMessage) {
  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      let mask = null;
      if (masked) {
        if (buffer.length < offset + 4) return;
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      buffer = buffer.subarray(offset + length);
      if (mask) for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
      if (opcode === 1) onMessage(payload.toString("utf8"));
      if (opcode === 8) { socket.end(); return; }
    }
  });
}

function startFakeCdp() {
  const state = {
    targets: [{ targetId: "t1", type: "page", url: "app://-/index.html" }],
    calls: [],
    attachCount: 0,
    sockets: []
  };
  const server = http.createServer((req, res) => {
    if (req.url === "/json/version") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ webSocketDebuggerUrl: "ws://127.0.0.1:" + server.address().port + "/devtools/browser/fake" }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.on("upgrade", (req, socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
      + acceptKey(String(req.headers["sec-websocket-key"] || "")) + "\r\n\r\n");
    state.sockets.push(socket);
    readFrames(socket, (text) => {
      const message = JSON.parse(text);
      state.calls.push(message.method);
      let result = {};
      if (message.method === "Target.getTargets") result = { targetInfos: state.targets };
      if (message.method === "Target.attachToTarget") {
        state.attachCount += 1;
        result = { sessionId: "session-" + state.attachCount };
      }
      if (message.method === "Runtime.evaluate") result = { result: { value: "{}" } };
      socket.write(encodeFrame(JSON.stringify({ id: message.id, result })));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      port: server.address().port,
      state,
      dropSockets() { for (const socket of state.sockets) socket.destroy(); state.sockets = []; },
      close() { return new Promise((done) => server.close(done)); }
    }));
  });
}

async function waitFor(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

test("selectPageTarget picks the app:// page and ignores workers", () => {
  const targets = [
    { type: "worker", url: "", targetId: "w1" },
    { type: "page", url: "https://chatgpt.com/", targetId: "web" },
    { type: "page", url: "app://-/index.html", targetId: "app" }
  ];
  assert.equal(selectPageTarget(targets).targetId, "app");
  assert.equal(selectPageTarget([]), null);
  assert.equal(selectPageTarget(null), null);
});

test("returns null when no app:// page exists", () => {
  const targets = [
    { targetId: "worker-1", type: "worker", url: "app://-/sw.js" },
    { targetId: "page-1", type: "page", url: "", title: "设置" },
    { targetId: "page-2", type: "page", url: "https://chatgpt.com/", title: "web" }
  ];
  assert.equal(selectPageTarget(targets), null);
});

test("takeover starts idle with the Codex CDP port", () => {
  const takeover = createTakeover();
  const status = takeover.status();
  assert.equal(status.running, false);
  assert.equal(status.connected, false);
  assert.equal(status.port, 9229);
  assert.equal(status.targetId, null);
});

test("takeover attaches, re-attaches on a new target and reconnects after a drop", async () => {
  const cdp = await startFakeCdp();
  const takeover = createTakeover({ port: cdp.port, intervalMs: 50, callTimeoutMs: 2000 });
  try {
    takeover.start();
    assert.ok(await waitFor(() => takeover.status().targetId === "t1"), "should attach to the app page");
    assert.ok(cdp.state.calls.includes("Target.getTargets"));
    assert.ok(cdp.state.calls.includes("Page.addScriptToEvaluateOnNewDocument"));

    cdp.state.targets = [{ targetId: "t2", type: "page", url: "app://-/index.html" }];
    assert.ok(await waitFor(() => takeover.status().targetId === "t2"), "should follow the new target");
    assert.ok(cdp.state.attachCount >= 2, "should attach again for the new target");

    cdp.dropSockets();
    assert.ok(await waitFor(() => cdp.state.attachCount >= 3), "should attach again after the socket dropped");
    assert.ok(await waitFor(() => takeover.status().connected && takeover.status().targetId === "t2"), "should be connected again");
  } finally {
    await takeover.stop();
    await cdp.close();
  }
  assert.equal(takeover.status().running, false);
  assert.equal(takeover.status().connected, false);
});
