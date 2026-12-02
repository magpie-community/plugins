import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequestHandler, startServer } from "../lib/server.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, "..");

const ENV_KEYS = [
  "HOME",
  "USERPROFILE",
  "MAGPIE_CONFIG_DIR",
  "MAGPIE_CONTEXT_STATE_DIR",
  "ANTIGRAVITY_APP_DATA_DIR",
  "ANTIGRAVITY_BRAIN_DIR",
  "ANTIGRAVITY_ACTIVE_STATE",
  "PLUGIN_DATA",
];

async function withIsolatedServer({ usageLines = [], conversations = {}, activeState = null, options = {} }, fn) {
  const tmp = mkdtempSync(join(tmpdir(), "mcw-srv-"));
  const cfgDir = join(tmp, "magpie-cfg");
  const stateDir = join(cfgDir, "context-window");
  const brainDir = join(tmp, "brain");
  const activeStatePath = join(tmp, "active_state.json");

  mkdirSync(stateDir, { recursive: true });
  mkdirSync(brainDir, { recursive: true });

  if (usageLines.length) {
    writeFileSync(join(cfgDir, "usage.jsonl"), `${usageLines.join("\n")}\n`, "utf-8");
  }
  for (const [cid, lines] of Object.entries(conversations)) {
    const logsDir = join(brainDir, cid, ".system_generated", "logs");
    mkdirSync(logsDir, { recursive: true });
    if (lines !== null) {
      writeFileSync(join(logsDir, "transcript_full.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
    }
  }
  if (activeState) {
    writeFileSync(activeStatePath, JSON.stringify(activeState), "utf-8");
  }

  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.HOME = tmp;
  process.env.USERPROFILE = tmp;
  process.env.MAGPIE_CONFIG_DIR = cfgDir;
  process.env.MAGPIE_CONTEXT_STATE_DIR = stateDir;
  process.env.ANTIGRAVITY_APP_DATA_DIR = join(tmp, "agy");
  process.env.ANTIGRAVITY_BRAIN_DIR = brainDir;
  process.env.ANTIGRAVITY_ACTIVE_STATE = activeStatePath;
  delete process.env.PLUGIN_DATA;

  let srv;
  try {
    srv = await startServer({ port: 0, configDir: cfgDir, options });
    await fn({ srv, base: `http://127.0.0.1:${srv.port}`, tmp, cfgDir, stateDir, brainDir });
  } finally {
    if (srv) await srv.stop();
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

function rawHttpRequest(port, { method = "GET", path = "/api/health", headers = {}, body = null } = {}) {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-json
          }
          resolveReq({ status: res.statusCode || 0, headers: res.headers, text, json });
        });
      },
    );
    req.on("error", rejectReq);
    if (body !== null) req.write(body);
    req.end();
  });
}

function sendEmptyHostSocket(port) {
  return new Promise((resolveReq, rejectReq) => {
    const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
      sock.write("GET /api/health HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n");
    });
    const chunks = [];
    sock.on("data", (c) => chunks.push(c));
    sock.on("error", rejectReq);
    sock.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8");
      const m = raw.match(/^HTTP\/\d\.\d\s+(\d+)/);
      resolveReq(m ? Number(m[1]) : 0);
    });
  });
}

describe("http server security perimeter (Host / Origin / X-CW-Token / CSP)", () => {
  test("validates Host and Origin headers including loopback proxy ports, null iframe origin, and rejections", async () => {
    await withIsolatedServer({}, async ({ srv }) => {
      // Valid loopback Hosts
      for (const host of [`127.0.0.1:${srv.port}`, `localhost:${srv.port}`, `[::1]:${srv.port}`]) {
        const r = await rawHttpRequest(srv.port, { headers: { Host: host } });
        expect(r.status).toBe(200);
      }

      // Invalid Hosts
      for (const badHost of ["evil.com:3489", "127.0.0.1:9999", `127.0.0.1.evil.com:${srv.port}`]) {
        const r = await rawHttpRequest(srv.port, { headers: { Host: badHost } });
        expect(r.status).toBe(403);
        expect(r.json?.error).toBe("forbidden_host");
      }
      expect(await sendEmptyHostSocket(srv.port)).toBe(403);

      // Valid Origins: missing, sandbox "null", loopback proxy ports
      for (const origin of [
        undefined,
        "null",
        "http://127.0.0.1:3425",
        "http://localhost:3425",
        "http://[::1]:3425",
      ]) {
        const headers = { Host: `127.0.0.1:${srv.port}` };
        if (origin !== undefined) headers.Origin = origin;
        const r = await rawHttpRequest(srv.port, { headers });
        expect(r.status).toBe(200);
      }

      // Rejected Origins: external, https, backslash, userinfo, subpath, subdomain trick
      for (const badOrigin of [
        "http://evil.com",
        "https://127.0.0.1:3425",
        "http://127.0.0.1.evil.com",
        "http://127.0.0.1\\",
        "http://user@127.0.0.1:3425",
        "http://127.0.0.1:3425/subpath",
        "http://127.0.0.1:3425?a=1",
      ]) {
        const r = await rawHttpRequest(srv.port, {
          headers: { Host: `127.0.0.1:${srv.port}`, Origin: badOrigin },
        });
        expect(r.status).toBe(403);
        expect(r.json?.error).toBe("forbidden_origin");
      }
    });
  });

  test("enforces strict CSP, no ACAO on HTML, and X-CW-Token on /api/* endpoints", async () => {
    await withIsolatedServer({}, async ({ srv, base }) => {
      const htmlRes = await fetch(`${base}/`, { headers: { Origin: "http://127.0.0.1:3425" } });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("access-control-allow-origin")).toBeNull();
      expect(htmlRes.headers.get("cache-control")).toBe("no-store");
      expect(htmlRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");

      const csp = htmlRes.headers.get("content-security-policy") || "";
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src 'self'");
      expect(csp).toContain("connect-src 'self'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("form-action 'none'");

      const html = await htmlRes.text();
      const m = html.match(/<meta\s+name="cw-token"\s+content="([^"]+)"/);
      expect(m).not.toBeNull();
      expect(m[1]).toBe(srv.sessionToken);

      // /api/health does not require token
      const healthRes = await fetch(`${base}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ ok: true });

      // /api/overview & /api/hud reject missing or wrong token
      for (const ep of ["/api/overview", "/api/hud"]) {
        const noTok = await fetch(`${base}${ep}`);
        expect(noTok.status).toBe(403);
        expect((await noTok.json()).error).toBe("forbidden_token");

        const badTok = await fetch(`${base}${ep}`, { headers: { "X-CW-Token": "wrong-token" } });
        expect(badTok.status).toBe(403);
      }

      // OPTIONS preflight succeeds for loopback & sandbox null origins
      const preflight = await rawHttpRequest(srv.port, {
        method: "OPTIONS",
        path: "/api/overview",
        headers: {
          Host: `127.0.0.1:${srv.port}`,
          Origin: "null",
          "Access-Control-Request-Private-Network": "true",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe("null");
      expect(preflight.headers["access-control-allow-headers"]).toContain("X-CW-Token");
      expect(preflight.headers["access-control-allow-private-network"]).toBe("true");
    });
  });

  test("serves overview with per-row gateway limits and empty new-session preservation", async () => {
    const usageLines = [
      JSON.stringify({
        route_id: 1,
        t: "2026-11-30T04:00:00Z",
        agent: "codex",
        ep: "/v1/responses",
        model: "gpt-4o",
        in: 12800,
        cache_read: 51200,
        out: 0,
      }),
      JSON.stringify({
        route_id: 2,
        t: "2026-11-30T04:01:00Z",
        agent: "antigravity",
        ep: "/v1/gemini:generateContent",
        model: "gemini-2.5-pro",
        in: 50000,
        cache_read: 150000,
        out: 0,
      }),
    ];

    const conversations = {
      "conv-with-logs": [
        { type: "USER_INPUT", content: "Old active session" },
        {
          type: "PLANNER_RESPONSE",
          step_index: 1,
          model: "claude-sonnet-4-5",
          input_tokens: 4000,
          cache_read_tokens: 16000,
          output_tokens: 500,
        },
      ],
      "conv-empty-new": null, // logs dir exists, no transcript file yet
    };

    await withIsolatedServer({ usageLines, conversations }, async ({ srv, base }) => {
      const headers = { "X-CW-Token": srv.sessionToken };

      const ov1 = await (await fetch(`${base}/api/overview`, { headers })).json();
      expect(ov1.gateway.totalRequests).toBe(2);
      expect(ov1.gateway.recent[0].limitTokens).toBe(1000000);
      expect(ov1.gateway.recent[1].limitTokens).toBe(128000);
      expect(ov1.antigravity.hasLogs).toBe(true);
      expect(ov1.antigravity.conversationId).toBe("conv-with-logs");

      // Selecting empty new session preserves hasLogs:false and never falls back to conv-with-logs
      const ovEmpty = await (await fetch(`${base}/api/overview?conv=conv-empty-new`, { headers })).json();
      expect(ovEmpty.antigravity.source).toBe("selected_empty");
      expect(ovEmpty.antigravity.hasLogs).toBe(false);
      expect(ovEmpty.antigravity.conversationId).toBe("conv-empty-new");
      expect(ovEmpty.antigravity.latest).toBeNull();
      expect(ovEmpty.antigravity.history).toEqual([]);
      expect(ovEmpty.antigravity.comfortExceeded).toBe(false);
      expect(ovEmpty.antigravity.totalSteps).toBe(0);
    });
  });

  test("validates POST /api/hud body limits, JSON errors, action allowlist, and missing static assets", async () => {
    await withIsolatedServer({}, async ({ srv, base }) => {
      const headers = {
        "X-CW-Token": srv.sessionToken,
        "Content-Type": "application/json",
      };

      const badJson = await fetch(`${base}/api/hud`, { method: "POST", headers, body: "{broken" });
      expect(badJson.status).toBe(400);
      expect((await badJson.json()).error).toBe("invalid_json");

      const badAct = await fetch(`${base}/api/hud`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "rm -rf" }),
      });
      expect(badAct.status).toBe(400);
      expect((await badAct.json()).error).toBe("invalid_action");

      const tooBig = await fetch(`${base}/api/hud`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "toggle", pad: "x".repeat(20 * 1024) }),
      });
      expect(tooBig.status).toBe(413);
      expect((await tooBig.json()).error).toBe("payload_too_large");

      // GET /api/hud returns well-formed status
      const hudStatus = await fetch(`${base}/api/hud`, { headers: { "X-CW-Token": srv.sessionToken } });
      expect(hudStatus.status).toBe(200);
      const hudJson = await hudStatus.json();
      expect(hudJson.ok).toBe(true);
      expect(typeof hudJson.supported).toBe("boolean");
      expect(typeof hudJson.running).toBe("boolean");
    });

    // Missing static assets return clean 404 instead of throwing 500
    const emptyRoot = mkdtempSync(join(tmpdir(), "mcw-missing-web-"));
    try {
      let boundPort = 0;
      const handler = createRequestHandler({
        pluginRoot: emptyRoot,
        sessionToken: "tok",
        getPort: () => boundPort,
      });
      const srv = http.createServer((req, res) => {
        void handler(req, res);
      });
      await new Promise((r) => srv.listen(0, "127.0.0.1", r));
      boundPort = srv.address().port;
      try {
        const res = await rawHttpRequest(boundPort, {
          path: "/app.js",
          headers: { Host: `127.0.0.1:${boundPort}` },
        });
        expect(res.status).toBe(404);
        expect(res.json?.error).toBe("not_found");
      } finally {
        await new Promise((r) => srv.close(r));
      }
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  test("uses relative paths for Magpie _magpie/service/ proxy subpath compatibility", () => {
    const webHtml = readFileSync(join(PLUGIN_ROOT, "web", "index.html"), "utf-8");
    const pageHtml = readFileSync(join(PLUGIN_ROOT, "page", "index.html"), "utf-8");
    const webApp = readFileSync(join(PLUGIN_ROOT, "web", "app.js"), "utf-8");
    const bootJs = readFileSync(join(PLUGIN_ROOT, "page", "boot.js"), "utf-8");

    expect(webHtml).toContain('href="style.css"');
    expect(webHtml).toContain('src="i18n.js"');
    expect(webHtml).toContain('src="app.js"');
    expect(webHtml).not.toMatch(/(?:href|src)="\/(?!\/)/);

    expect(pageHtml).toContain('href="boot.css"');
    expect(pageHtml).toContain('src="_magpie/bridge.js"');
    expect(pageHtml).toContain('src="boot.js"');
    expect(pageHtml).not.toMatch(/(?:href|src)="\/(?!\/)/);

    expect(webApp).toContain("api/overview?");
    expect(webApp).toContain('"api/hud"');
    expect(bootJs).not.toMatch(/\bfetch\s*\(/);
    expect(bootJs).toContain("location.replace(targetUrl.href)");
    expect(bootJs).toContain("5000");

    // Verify URL resolution under Magpie proxy subpath /_magpie/plugin/<tok>/_magpie/service/
    const proxyPageHref = "http://127.0.0.1:3425/_magpie/plugin/abc123/page/index.html";
    const serviceUrl = new URL("/_magpie/plugin/abc123/_magpie/service/", proxyPageHref);
    expect(serviceUrl.href).toBe("http://127.0.0.1:3425/_magpie/plugin/abc123/_magpie/service/");
    const targetUrl = new URL(serviceUrl.href);
    targetUrl.searchParams.set("theme", "dark");
    targetUrl.searchParams.set("lang", "zh");
    expect(targetUrl.href).toBe(
      "http://127.0.0.1:3425/_magpie/plugin/abc123/_magpie/service/?theme=dark&lang=zh",
    );
  });
});
