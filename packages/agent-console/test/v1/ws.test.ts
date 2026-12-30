// WS gateway tests: hello authentication, app.info, wrong token 4401, subscription push
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { createHttpServer } from "../../daemon/src/http.js";
import { AttachmentStore } from "../../daemon/src/store/attachments.js";
import { SettingsStore } from "../../daemon/src/store/settings.js";
import { ProjectsStore } from "../../daemon/src/store/projects.js";
import { ThreadsStore } from "../../daemon/src/store/threads.js";
import { Gateway, MAX_BEFORE_HELLO, MAX_FRAME } from "../../daemon/src/ws/gateway.js";
import { registerMethods } from "../../daemon/src/ws/methods.js";
import { GitService } from "../../daemon/src/git/service.js";
import { FileService } from "../../daemon/src/files/service.js";
import { TerminalService } from "../../daemon/src/terminal/service.js";
import { PreviewProxy } from "../../daemon/src/preview/proxy.js";
import { previewHost } from "../../daemon/src/preview/host.js";
import type { Config } from "../../daemon/src/config.js";

const TOKEN = "testtoken123";
let dir = "";
let server: Server;
let port = 0;
let gateway: Gateway;
let preview: PreviewProxy;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "ac-ws-"));
  const appDir = join(dir, "app");
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(appDir, "index.html"), "x");
  const cfg: Config = { port: 0, dataDir: dir, token: TOKEN, version: "9.9.9", idleExitMinutes: 60, buildStamp: "0" };
  gateway = new Gateway(cfg);
  const settings = new SettingsStore(dir);
  preview = new PreviewProxy({ deniedPorts: () => [] });
  registerMethods(gateway, { cfg, settings, gateway, projects: new ProjectsStore(dir), threads: new ThreadsStore(dir), git: new GitService(), files: new FileService(), terminals: new TerminalService(gateway), preview });
  server = createHttpServer(cfg, appDir, new AttachmentStore(join(dir, "attachments")), {
    onUpgrade: (req, socket, head) => gateway.handleUpgrade(req, socket, head),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  cfg.port = port;
});

afterAll(() => {
  preview.closeAll();
  gateway.closeAll();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function connect(): Promise<WebSocket> {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on("open", () => res(ws));
    ws.on("error", rej);
  });
}

/** The connection's end: 1006 when it was cut off without a goodbye */
function ended(ws: WebSocket): Promise<number> {
  ws.on("error", () => {}); // a write to a connection that was cut off
  return new Promise((res) => ws.on("close", (code) => res(code)));
}

function nextMsg(ws: WebSocket, filter?: (o: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  return new Promise((res) => {
    const on = (d: WebSocket.RawData) => {
      try {
        const o = JSON.parse(String(d));
        if (!filter || filter(o)) {
          ws.off("message", on);
          res(o);
        }
      } catch {}
    };
    ws.on("message", on);
  });
}

describe("ws gateway", () => {
  it("hello with the right token → hello.ok; app.info succeeds", async () => {
    const ws = await connect();
    const hello = nextMsg(ws, (o) => o.t === "hello.ok");
    ws.send(JSON.stringify({ t: "hello", token: TOKEN, v: 1 }));
    const h = await hello;
    expect(h.version).toBe("9.9.9");
    const res = nextMsg(ws, (o) => o.t === "res" && o.id === 1);
    ws.send(JSON.stringify({ t: "req", id: 1, m: "app.info", p: {} }));
    const r = await res;
    expect(r.ok).toBe(true);
    expect((r.r as { port: number }).port).toBe(port);
    ws.close();
  });

  it("wrong token → closed with 4401", async () => {
    const ws = await connect();
    const closed = new Promise<number>((res) => ws.on("close", (code) => res(code)));
    ws.send(JSON.stringify({ t: "hello", token: "wrong" }));
    expect(await closed).toBe(4401);
  });

  // A connection may send before its hello. One that sends pings and never reads the pongs had every pong kept
  // in the daemon's memory (GHSA-37g9-w4hg-h9qr, ws before 8.23.0).
  it("pings whose pongs are never read → cut off, before any hello", async () => {
    const sock = net.connect(port, "127.0.0.1");
    let gone = false;
    sock.on("error", () => { gone = true; });
    await new Promise<void>((res) => {
      sock.once("data", (d) => {
        expect(String(d)).toContain(" 101 ");
        sock.pause(); // from here on nothing is read
        res();
      });
      sock.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`);
    });
    // a masked ping of 125 zero bytes, many to a write
    const ping = Buffer.concat([Buffer.from([0x89, 0x80 | 125, 0, 0, 0, 0]), Buffer.alloc(125)]);
    const pings = Buffer.concat(Array.from({ length: 8000 }, () => ping));
    // more than both sockets' own buffers can hold
    const most = 64 * 1024 * 1024;
    let sent = 0;
    while (!gone && sent < most) {
      sent += pings.length;
      // a write to a socket the daemon has ended fails, maybe before "close" is said
      await new Promise<void>((res) => sock.write(pings, (e) => { if (e) gone = true; res(); }));
    }
    sock.destroy();
    expect(sent).toBeLessThan(most);

    // and the daemon still answers the next one
    const ws = await connect();
    const hello = nextMsg(ws, (o) => o.t === "hello.ok");
    ws.send(JSON.stringify({ t: "hello", token: TOKEN }));
    expect((await hello).version).toBe("9.9.9");
    ws.close();
  });

  // Any website can open a connection (a sandboxed frame's Origin is null), so one without the token must cost nothing.
  it("more than a hello before the hello → cut off, a message at a time or one never finished", async () => {
    // every message is short and none is a hello
    const many = await connect();
    const manyEnd = ended(many);
    const ping = JSON.stringify({ t: "ping", pad: "x".repeat(1000) });
    for (let sent = 0; sent <= MAX_BEFORE_HELLO; sent += ping.length) many.send(ping);
    expect(await manyEnd).toBe(1006);

    // the first part of a message whose end never comes: it never reaches the message handler
    const part = await connect();
    const partEnd = ended(part);
    part.send("x".repeat(MAX_BEFORE_HELLO + 1), { fin: false });
    expect(await partEnd).toBe(1006);
  });

  it("with the token a long prompt still goes through; one over the limit is refused with 1009", async () => {
    const ws = await connect();
    const hello = nextMsg(ws, (o) => o.t === "hello.ok");
    ws.send(JSON.stringify({ t: "hello", token: TOKEN }));
    // sent without waiting for hello.ok, so it may share a packet with the hello
    const res = nextMsg(ws, (o) => o.t === "res" && o.id === 30);
    ws.send(JSON.stringify({ t: "req", id: 30, m: "no.such", p: { text: "字".repeat(1024 * 1024) } }));
    await hello;
    expect(((await res).e as { code: string }).code).toBe("not_found");
    const end = ended(ws);
    ws.send(Buffer.alloc(MAX_FRAME + 1));
    expect(await end).toBe(1009);
  });

  it("null is JSON but no message → bad_json, and the connection goes on", async () => {
    const ws = await connect();
    const bad = nextMsg(ws, (o) => o.t === "res");
    ws.send("null");
    expect(((await bad).e as { code: string }).code).toBe("bad_json");
    const hello = nextMsg(ws, (o) => o.t === "hello.ok");
    ws.send(JSON.stringify({ t: "hello", token: TOKEN }));
    expect((await hello).version).toBe("9.9.9");
    ws.close();
  });

  it("an upgrade whose path is no URL → 404 and closed", async () => {
    const sock = net.connect(port, "127.0.0.1");
    let said = "";
    sock.on("data", (d) => { said += String(d); });
    sock.on("error", () => {});
    const closed = new Promise<void>((res) => sock.on("close", () => res()));
    sock.write(`GET // HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`);
    await closed;
    expect(said).toContain(" 404 ");
  });

  it("terminal input before the hello never reaches the terminals", async () => {
    const before = gateway.onTerminalInput;
    const got: number[] = [];
    gateway.onTerminalInput = (_c, index) => { got.push(index); };
    try {
      const ws = await connect();
      ws.send(Buffer.from([2, 0, 1, 97]));
      const hello = nextMsg(ws, (o) => o.t === "hello.ok");
      ws.send(JSON.stringify({ t: "hello", token: TOKEN }));
      await hello;
      ws.send(Buffer.from([2, 0, 2, 97]));
      const pong = nextMsg(ws, (o) => o.t === "pong");
      ws.send(JSON.stringify({ t: "ping" }));
      await pong;
      expect(got).toEqual([2]);
      ws.close();
    } finally {
      gateway.onTerminalInput = before;
    }
  });

  it("unknown method → not_found; bad params → bad_params", async () => {
    const ws = await connect();
    const hello = nextMsg(ws, (o) => o.t === "hello.ok");
    ws.send(JSON.stringify({ t: "hello", token: TOKEN }));
    await hello;
    const r1 = nextMsg(ws, (o) => o.t === "res" && o.id === 10);
    ws.send(JSON.stringify({ t: "req", id: 10, m: "no.such", p: {} }));
    const res1 = await r1;
    expect(res1.ok).toBe(false);
    expect((res1.e as { code: string }).code).toBe("not_found");
    const r2 = nextMsg(ws, (o) => o.t === "res" && o.id === 11);
    ws.send(JSON.stringify({ t: "req", id: 11, m: "sub.add", p: {} }));
    const res2 = await r2;
    expect(res2.ok).toBe(false);
    expect((res2.e as { code: string }).code).toBe("bad_params");
    ws.close();
  });

  it("subscribe → publish is pushed to that connection", async () => {
    const ws = await connect();
    const hello = nextMsg(ws, (o) => o.t === "hello.ok");
    ws.send(JSON.stringify({ t: "hello", token: TOKEN }));
    await hello;
    const sub = nextMsg(ws, (o) => o.t === "res" && o.id === 20);
    ws.send(JSON.stringify({ t: "req", id: 20, m: "sub.add", p: { ch: "sidebar" } }));
    await sub;
    const evt = nextMsg(ws, (o) => o.t === "evt");
    gateway.publish("sidebar", { type: "thread.upsert", id: "t_1" });
    const e = await evt;
    expect(e.ch).toBe("sidebar");
    ws.close();
  });

  // #582 review: methods.ts rewrites host via previewHost(); bare `return r;` must make this red
  it("preview.open returns host from previewHost()", async () => {
    const up = http.createServer((_q, s) => { s.end("dev"); });
    await new Promise<void>((r) => up.listen(0, "127.0.0.1", () => r()));
    const upPort = (up.address() as AddressInfo).port;
    try {
      const ws = await connect();
      const hello = nextMsg(ws, (o) => o.t === "hello.ok");
      ws.send(JSON.stringify({ t: "hello", token: TOKEN }));
      await hello;
      const res = nextMsg(ws, (o) => o.t === "res" && o.id === 30);
      ws.send(JSON.stringify({ t: "req", id: 30, m: "preview.open", p: { url: `http://localhost:${upPort}/` } }));
      const r = await res;
      expect(r.ok).toBe(true);
      const body = r.r as { host?: unknown; proxyOrigin?: string };
      expect(body.host).toEqual(previewHost());
      if (body.proxyOrigin) {
        const rel = nextMsg(ws, (o) => o.t === "res" && o.id === 31);
        ws.send(JSON.stringify({ t: "req", id: 31, m: "preview.release", p: { url: `http://localhost:${upPort}/` } }));
        await rel;
      }
      ws.close();
    } finally {
      up.close();
    }
  });
});
