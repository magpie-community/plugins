import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ColabConsoleManager } from "./manager.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "ui.html");

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

function corsHeadersFor(req) {
  const origin = String(req.headers.origin || "");
  if (origin === "null" || LOOPBACK_ORIGIN_RE.test(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
    };
  }
  return {};
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function isAuthorized(req, urlObj, token) {
  const origin = String(req.headers.origin || "");
  // Always reject external non-loopback site origins, even if a token is supplied.
  if (origin && origin !== "null" && !LOOPBACK_ORIGIN_RE.test(origin)) {
    return false;
  }
  const headerToken = String(req.headers["x-console-token"] || "");
  const queryToken = String(urlObj?.searchParams?.get("token") || "");
  const hasValidToken = Boolean(token && (headerToken === token || queryToken === token));
  // Sandboxed iframes (e.g. Magpie magpie.page.service) send Origin: null and must present
  // the per-session token injected into GET /.
  if (origin === "null") {
    return hasValidToken;
  }
  return true;
}

export async function startConsoleServer({
  port = Number(process.env.MAGPIE_COLAB_CONSOLE_PORT || 17865),
  host = "127.0.0.1",
  manager = null,
  managerOptions = {},
  writeBridge = true,
} = {}) {
  const mgr = manager || new ColabConsoleManager(managerOptions);
  const bridgeToken = crypto.randomBytes(24).toString("hex");
  const sseClients = new Set();

  const unsubscribe = mgr.subscribe((snapshot) => {
    const data = `event: state\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://${host}`);
    const pathname = urlObj.pathname;
    const cors = corsHeadersFor(req);

    if (req.method === "OPTIONS" && pathname.startsWith("/api/")) {
      if (!Object.keys(cors).length) {
        sendJson(res, 403, { ok: false, error: "Forbidden cross-origin preflight" });
        return;
      }
      res.writeHead(204, {
        ...cors,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, x-console-token",
        "Access-Control-Max-Age": "600",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      try {
        const rawHtml = fs.readFileSync(UI_HTML_PATH, "utf8");
        const tokenScript = `<script>window.__CONSOLE_TOKEN__=${JSON.stringify(bridgeToken)};</script>`;
        const html = rawHtml.includes("</head>")
          ? rawHtml.replace("</head>", `${tokenScript}\n</head>`)
          : `${tokenScript}\n${rawHtml}`;
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(html);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || "UI unavailable" });
      }
      return;
    }

    if (req.method === "GET" && pathname === "/api/events") {
      if (!isAuthorized(req, urlObj, bridgeToken)) {
        sendJson(res, 403, { ok: false, error: "Forbidden cross-origin request" });
        return;
      }
      res.writeHead(200, {
        ...cors,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        Connection: "keep-alive",
      });
      res.write(`event: state\ndata: ${JSON.stringify(mgr.getSnapshot())}\n\n`);
      sseClients.add(res);
      const heartbeat = setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
          clearInterval(heartbeat);
          sseClients.delete(res);
        }
      }, 25_000);
      heartbeat.unref?.();
      req.on("close", () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/snapshot") {
      if (!isAuthorized(req, urlObj, bridgeToken)) {
        sendJson(res, 403, { ok: false, error: "Forbidden cross-origin request" });
        return;
      }
      sendJson(res, 200, mgr.getSnapshot(), cors);
      return;
    }

    if (req.method === "POST" && pathname.startsWith("/api/")) {
      if (!isAuthorized(req, urlObj, bridgeToken)) {
        sendJson(res, 403, { ok: false, error: "Forbidden cross-origin request" });
        return;
      }
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || "Bad request" }, cors);
        return;
      }

      try {
        switch (pathname) {
          case "/api/overview": {
            const refresh = body.refresh !== false;
            const payload = refresh
              ? await mgr.refreshOverview({
                  account: body.account || "all",
                  triggerKeepAlive: Boolean(body.trigger_keepalive),
                })
              : mgr.getSnapshot();
            sendJson(res, 200, payload, cors);
            return;
          }
          case "/api/accounts/reload": {
            mgr.listAccounts();
            sendJson(res, 200, mgr.getSnapshot(), cors);
            return;
          }
          case "/api/specs": {
            sendJson(res, 200, await mgr.getSpecs(body.account || "auto"), cors);
            return;
          }
          case "/api/keepalive": {
            sendJson(
              res,
              200,
              await mgr.setKeepAlive({
                enabled: body.enabled,
                trigger: Boolean(body.trigger),
                account: body.account || "",
              }),
              cors,
            );
            return;
          }
          case "/api/runtime/delete": {
            sendJson(
              res,
              200,
              await mgr.deleteRuntime({
                account: body.account || "",
                name: body.name || "",
              }),
              cors,
            );
            return;
          }
          case "/api/queue/start": {
            sendJson(res, 200, await mgr.startSniper(body), cors);
            return;
          }
          case "/api/queue/stop": {
            sendJson(res, 200, mgr.stopSniper(), cors);
            return;
          }
          case "/api/queue/status": {
            sendJson(res, 200, { ok: true, queue: mgr.getSnapshot().queue }, cors);
            return;
          }
          case "/api/proxy/status": {
            sendJson(res, 200, await mgr.getProxyStatus(), cors);
            return;
          }
          case "/api/proxy/save": {
            sendJson(res, 200, await mgr.saveProxyConfig(body), cors);
            return;
          }
          case "/api/proxy/detect": {
            sendJson(res, 200, await mgr.detectProxy(), cors);
            return;
          }
          case "/api/proxy/test": {
            sendJson(res, 200, await mgr.testProxy(body), cors);
            return;
          }
          case "/api/oauth/start": {
            sendJson(
              res,
              200,
              await mgr.startOAuthLogin({
                alias: body.alias || "",
                openBrowser: body.open_browser !== false,
              }),
              cors,
            );
            return;
          }
          case "/api/oauth/complete": {
            sendJson(
              res,
              200,
              await mgr.completeOAuthManual({
                callback_url: body.callback_url || body.code || "",
              }),
              cors,
            );
            return;
          }
          case "/api/oauth/cancel": {
            sendJson(res, 200, mgr.cancelOAuthLogin(), cors);
            return;
          }
          case "/api/oauth/status": {
            sendJson(res, 200, { ok: true, oauth: mgr.getOAuthState() }, cors);
            return;
          }
          default:
            sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${pathname}` }, cors);
            return;
        }
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || String(err) }, cors);
        return;
      }
    }

    sendJson(res, 404, { ok: false, error: "Not found" }, cors);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;
  if (writeBridge) {
    mgr.writeBridge({ url, token: bridgeToken });
  }

  return {
    url,
    port: actualPort,
    token: bridgeToken,
    manager: mgr,
    server,
    async close() {
      unsubscribe();
      for (const client of sseClients) {
        try {
          client.end();
        } catch {}
      }
      sseClients.clear();
      mgr.close();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
