import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { optionsOf } from "./options.mjs";
import { listSessions, stateDirectory } from "./store.mjs";
import { editSession, sessionView } from "./activity.mjs";
import { modelCatalog, providersOf, summaryModelsOf } from "./catalog.mjs";
import { configureRelay, handleRelay, relayStatus } from "./provider-relay.mjs";

const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/host.js", ["host.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
]);

export async function startPageService(input = {}, manageProviders = false) {
  const options = optionsOf(input);
  const directory = stateDirectory(options.stateDir);
  // Keep the page valid across Bun host restarts, including a retired host
  // handing over while the user is editing a form.
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const tokenFile = join(directory, ".page-token");
  let token;
  try { token = (await readFile(tokenFile, "utf8")).trim(); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    token = randomBytes(24).toString("hex");
    try { await writeFile(tokenFile, token, { flag: "wx", mode: 0o600 }); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      token = (await readFile(tokenFile, "utf8")).trim();
    }
  }
  if (!/^[a-f0-9]{48}$/.test(token)) throw new Error("管理页本地令牌文件无效，请检查状态目录中的 .page-token");
  const page = new URL("../page/", import.meta.url);
  const origin = `http://127.0.0.1:${options.pagePort}`;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.headers.host !== `127.0.0.1:${options.pagePort}` && req.headers.host !== `localhost:${options.pagePort}`) {
      res.writeHead(403).end("Local service only"); return;
    }
    const path = new URL(req.url, origin).pathname;
    const json = (status, body) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(body)); };
    try {
      if (path.startsWith("/relay/")) {
        await handleRelay(req, res, options, directory); return;
      }
      if (path.startsWith("/api/")) {
        // A Magpie sandbox has an opaque origin. The token lives in the
        // served HTML, which has no cross-origin read permission.
        if (req.headers.origin && req.headers.origin !== "null" && req.headers.origin !== origin) {
          json(403, { error: "Local page only" }); return;
        }
        res.setHeader("Access-Control-Allow-Origin", req.headers.origin || origin);
        res.setHeader("Vary", "Origin");
        if (req.method === "OPTIONS") {
          res.setHeader("Access-Control-Allow-Methods", "GET, POST");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Call-Compact-Token");
          res.writeHead(204).end(); return;
        }
        if (req.headers["x-call-compact-token"] !== token) { json(403, { error: "page-reloaded" }); return; }
        if (path === "/api/sessions" && req.method === "GET") {
          const sessions = (await listSessions(directory)).map(s => sessionView(s, options));
          json(200, { options, directory, sessions, relays: await relayStatus(directory), relayError: server.relayError || "", at: new Date().toISOString(), version: "0.3.8" }); return;
        }
        if (path === "/api/providers" && req.method === "GET") {
          const models = await modelCatalog();
          json(200, { providers: providersOf(models), summaryModels: summaryModelsOf(models) }); return;
        }
        if (path === "/api/session" && req.method === "POST") {
          let data = "";
          for await (const chunk of req) {
            data += chunk;
            if (data.length > 4096) { json(413, { error: "请求过大" }); return; }
          }
          const { key, action, value } = JSON.parse(data);
          await editSession(directory, key, action, value);
          json(200, { ok: true }); return;
        }
        json(404, { error: "未知的接口" }); return;
      }
      const asset = assets.get(path);
      if (!asset || req.method !== "GET") { res.writeHead(404).end(); return; }
      let body = await readFile(new URL(asset[0], page), "utf8");
      if (path === "/") body = body.replace("__PAGE_TOKEN__", token);
      res.setHeader("Content-Security-Policy", `sandbox allow-scripts; default-src 'none'; script-src 'self' ${origin}; style-src 'self' ${origin} 'unsafe-inline'; connect-src 'self' ${origin}; img-src data:; base-uri 'none'; form-action 'none'`);
      res.writeHead(200, { "content-type": asset[1] }); res.end(body);
    } catch (error) {
      if (res.headersSent) res.destroy(error);
      else json(path.startsWith("/relay/") ? 502 : 400, { error: error.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.pagePort, "127.0.0.1", resolve);
  });
  server.unref();
  try { if (manageProviders) await configureRelay(options, directory); }
  catch (error) {
    // Keep the page available so a configuration problem is visible.
    server.relayError = error.message;
    console.error(`[call-compact] 供应商恢复接管未完成：${error.message}`);
  }
  return server;
}
