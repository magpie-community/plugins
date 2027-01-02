import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addressesOf, createAvatars, imageType } from "./avatars.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.resolve(HERE, "../ui");
const PKG = JSON.parse(fs.readFileSync(path.resolve(HERE, "../package.json"), "utf8"));

export const DEFAULT_PORT = 3498;
export const DEFAULT_SITE_URL = "https://usemagpie.ai";
const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
// Contributor ids may contain Unicode characters (e.g. CJK Discord names);
// reject path separators, URL control/meta chars, and traversal segments.
function isSafeContributorId(id) {
  return typeof id === "string" && id.length >= 1 && id.length <= 128 && id !== "." && id !== ".." && !/[\\/\x00-\x1f\x7f?#%]/.test(id);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

const STATIC_FILES = new Set([
  "index.html",
  "style.css",
  "app.js",
  "contributors-replay.js",
  "contributors-music.js",
  "wall.js",
  "magpie-small.svg",
  "cards/index.html",
  "cards/cards-boot.js",
  "cards/deck.css",
  "cards/deck.js",
  "cards/card.js",
  "cards/fonts/newsreader.woff2",
  "cards/fonts/newsreader-light.woff2",
]);

// How the contributors' list can be ordered (ui/wall.js SORTS)
const WALL_SORTS = ["count", "time", "name"];

function defaultCacheDir() {
  if (process.env.MAGPIE_CONTRIBUTORS_CACHE) return process.env.MAGPIE_CONTRIBUTORS_CACHE;
  const cfg = process.env.MAGPIE_CONFIG_DIR || path.join(os.homedir(), ".config", "magpie");
  return path.join(cfg, "contributors-wall-cache");
}

export function normalizeSiteUrl(raw) {
  const s = String(raw || "").trim() || DEFAULT_SITE_URL;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return DEFAULT_SITE_URL;
    return u.origin + u.pathname.replace(/\/+$/, "");
  } catch {
    return DEFAULT_SITE_URL;
  }
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp." + process.pid + "." + Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function createCache({ cacheDir, siteUrl, fetchImpl = fetch, ttlMs = CACHE_TTL_MS }) {
  const mem = new Map(); // key -> { body: Buffer, etag: string, fetchedAt: number, inflight?: Promise }

  function diskPaths(key) {
    const clean = key.replace(/[^A-Za-z0-9._-]/g, "_");
    const safe = clean === key
      ? clean
      : `${clean.slice(0, 48)}_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
    return {
      body: path.join(cacheDir, safe + ".json"),
      meta: path.join(cacheDir, safe + ".meta.json"),
    };
  }

  function loadDisk(key) {
    const p = diskPaths(key);
    try {
      const body = fs.readFileSync(p.body);
      let etag = "";
      let fetchedAt = 0;
      try {
        const m = JSON.parse(fs.readFileSync(p.meta, "utf8"));
        if (typeof m.etag === "string") etag = m.etag;
        if (typeof m.fetchedAt === "number") fetchedAt = m.fetchedAt;
      } catch { /* ignore missing meta */ }
      return { body, etag, fetchedAt };
    } catch {
      return null;
    }
  }

  function saveDisk(key, entry) {
    try {
      const p = diskPaths(key);
      writeAtomic(p.body, entry.body);
      writeAtomic(p.meta, JSON.stringify({ etag: entry.etag, fetchedAt: entry.fetchedAt }));
    } catch { /* disk cache is best-effort */ }
  }

  async function pull(key, remotePath, existing) {
    const url = siteUrl + remotePath;
    const headers = { accept: "application/json" };
    if (existing?.etag) headers["if-none-match"] = existing.etag;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, { headers, signal: ctl.signal });
      if (res.status === 304 && existing) {
        const next = { body: existing.body, etag: res.headers.get("etag") || existing.etag, fetchedAt: Date.now() };
        mem.set(key, next);
        saveDisk(key, next);
        return next;
      }
      if (!res.ok) {
        const err = new Error(`upstream ${res.status} for ${remotePath}`);
        err.status = res.status;
        throw err;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      // Sanity check: must be valid JSON so corrupt proxy HTML never poisons the cache.
      JSON.parse(buf.toString("utf8"));
      const next = { body: buf, etag: res.headers.get("etag") || "", fetchedAt: Date.now() };
      mem.set(key, next);
      saveDisk(key, next);
      return next;
    } finally {
      clearTimeout(timer);
    }
  }

  async function get(key, remotePath, { force = false } = {}) {
    let cur = mem.get(key);
    if (!cur) {
      cur = loadDisk(key);
      if (cur) mem.set(key, cur);
    }
    const fresh = cur && !force && Date.now() - cur.fetchedAt < ttlMs;
    if (fresh) return cur;

    if (cur && !force) {
      // Stale-while-revalidate: answer immediately with cached data and refresh in background.
      if (!cur.inflight) {
        cur.inflight = pull(key, remotePath, cur).catch(() => cur).finally(() => {
          const latest = mem.get(key);
          if (latest) delete latest.inflight;
        });
      }
      return cur;
    }

    try {
      return await pull(key, remotePath, cur);
    } catch (err) {
      if (cur) return cur;
      throw err;
    }
  }

  async function refreshMain() {
    const [replay, wall] = await Promise.all([
      get("replay", "/contributors/replay.json", { force: true }),
      get("wall", "/contributors/wall.json", { force: true }),
    ]);
    // Best-effort refresh of the card deck cache alongside replay & wall.
    get("deck", "/contributors/deck.json", { force: true }).catch(() => {});
    return { updatedAt: Math.max(replay.fetchedAt, wall.fetchedAt) };
  }

  return { get, refreshMain };
}

export function createHandler({ cacheDir = defaultCacheDir(), siteUrl = DEFAULT_SITE_URL, fetchImpl = fetch, uiDir = UI_DIR } = {}) {
  const origin = normalizeSiteUrl(siteUrl);
  const cache = createCache({ cacheDir, siteUrl: origin, fetchImpl });
  const avatars = createAvatars({ cacheDir, fetchImpl });
  const prefsFile = path.join(cacheDir, "prefs.json");

  // The addresses of the replay's people: only these are ever fetched, so the
  // server can't be made to ask for anything else.
  let known = { body: null, list: [], set: new Set() };
  async function faces() {
    const { body } = await cache.get("replay", "/contributors/replay.json");
    if (known.body !== body) {
      const list = addressesOf(JSON.parse(body.toString("utf8")));
      known = { body, list, set: new Set(list.map((x) => x.address)) };
    }
    return known;
  }
  let pruned = false;

  // The cards' volume is a share of the slider, above 0: at 0 the sound is off,
  // and the level it had is what turning it on again brings back.
  const isVolume = (v) => typeof v === "number" && v > 0 && v <= 1;

  function readPrefs() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
    } catch { /* none kept yet */ }
    return {
      deckSound: !!raw?.deckSound,
      deckVolume: isVolume(raw?.deckVolume) ? raw.deckVolume : 0.5,
      wallSort: WALL_SORTS.includes(raw?.wallSort) ? raw.wallSort : "count",
    };
  }

  function writePrefs(patch) {
    const cur = readPrefs();
    const next = { ...cur };
    if (typeof patch?.deckSound === "boolean") next.deckSound = patch.deckSound;
    if (isVolume(patch?.deckVolume)) next.deckVolume = patch.deckVolume;
    if (WALL_SORTS.includes(patch?.wallSort)) next.wallSort = patch.wallSort;
    writeAtomic(prefsFile, JSON.stringify(next));
    return next;
  }

  return async function handle(req, res) {
    // Magpie renders plugin pages inside a sandbox="allow-scripts" iframe
    // (opaque "null" origin), so even same-address fetches and ES module
    // scripts are cross-origin and require CORS headers (chen 2026-12-21-B9).
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
        "Access-Control-Allow-Headers": "content-type",
      });
      res.end();
      return;
    }

    const u = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = u.pathname;

    if (pathname === "/api/ping") {
      res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, version: PKG.version, siteUrl: origin }));
      return;
    }

    if (pathname === "/api/prefs") {
      if (req.method === "GET" || req.method === "HEAD") {
        const prefs = readPrefs();
        res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify(prefs));
        return;
      }
      if (req.method === "POST") {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 4096) {
            res.writeHead(413, { "content-type": MIME[".json"], "cache-control": "no-store" });
            res.end(JSON.stringify({ error: "payload too large" }));
            return;
          }
          chunks.push(chunk);
        }
        try {
          const patch = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const next = writePrefs(patch);
          res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
          res.end(JSON.stringify(next));
        } catch {
          res.writeHead(400, { "content-type": MIME[".json"], "cache-control": "no-store" });
          res.end(JSON.stringify({ error: "invalid json" }));
        }
        return;
      }
      res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
      res.end("method not allowed");
      return;
    }

    if (pathname === "/api/refresh" && req.method === "POST") {
      try {
        const info = await cache.refreshMain();
        res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: true, ...info }));
      } catch (err) {
        res.writeHead(502, { "content-type": MIME[".json"], "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: false, error: err?.message || "refresh failed" }));
      }
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
      res.end("method not allowed");
      return;
    }

    if (
      pathname === "/contributors/replay.json" ||
      pathname === "/contributors/wall.json" ||
      pathname === "/contributors/deck.json"
    ) {
      const key = pathname.endsWith("replay.json")
        ? "replay"
        : pathname.endsWith("deck.json")
          ? "deck"
          : "wall";
      try {
        const entry = await cache.get(key, pathname);
        res.writeHead(200, {
          "content-type": MIME[".json"],
          "cache-control": "no-cache",
          "x-contributors-cached-at": String(entry.fetchedAt),
        });
        res.end(req.method === "HEAD" ? undefined : entry.body);
      } catch (err) {
        res.writeHead(502, { "content-type": MIME[".json"], "cache-control": "no-store" });
        res.end(JSON.stringify({ error: err?.message || "failed to fetch contributors data" }));
      }
      return;
    }

    if (pathname === "/api/avatars" || pathname === "/api/avatars/hd") {
      let who;
      try {
        who = await faces();
      } catch (err) {
        res.writeHead(502, { "content-type": MIME[".json"], "cache-control": "no-store" });
        res.end(JSON.stringify({ error: err?.message || "failed to fetch contributors data" }));
        return;
      }
      if (pathname === "/api/avatars/hd") {
        const address = u.searchParams.get("u") || "";
        const body = who.set.has(address) ? await avatars.get(address, "hd") : null;
        if (!body) {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          res.end("not found");
          return;
        }
        res.writeHead(200, {
          "content-type": imageType(body),
          "content-length": body.length,
          "cache-control": "private, max-age=86400",
          "x-content-type-options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      // a proxy in front (nginx) must not hold it back until it is whole
      res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
      if (req.method === "HEAD") { res.end(); return; }
      let gone = false, full = null, go = () => {};
      const free = () => { full = null; go(); };
      res.on("drain", free);
      res.on("close", () => { gone = true; free(); });
      res.flushHeaders();
      await avatars.all(who.list, (rec) => {
        if (gone) return undefined;
        if (!res.write(rec) && !full) full = new Promise((ok) => { go = ok; });
        return full;
      }, () => gone);
      if (!gone) res.end();
      if (!pruned) { pruned = true; avatars.prune(who.list).catch(() => {}); }
      return;
    }

    if (pathname.startsWith("/contributors/c/") && pathname.endsWith(".json")) {
      const rawId = pathname.slice("/contributors/c/".length, -".json".length);
      let id = "";
      try { id = decodeURIComponent(rawId); } catch { id = ""; }
      if (!isSafeContributorId(id)) {
        res.writeHead(400, { "content-type": MIME[".json"] });
        res.end(JSON.stringify({ error: "invalid contributor id" }));
        return;
      }
      const remotePath = "/contributors/c/" + encodeURIComponent(id) + ".json";
      try {
        const entry = await cache.get("c_" + id, remotePath);
        res.writeHead(200, { "content-type": MIME[".json"], "cache-control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : entry.body);
      } catch (err) {
        const status = err?.status === 404 ? 404 : 502;
        res.writeHead(status, { "content-type": MIME[".json"], "cache-control": "no-store" });
        res.end(JSON.stringify({ error: err?.message || "failed to fetch contributor details" }));
      }
      return;
    }

    if (pathname === "/cards") {
      res.writeHead(302, { location: "cards/" + (u.search || "") });
      res.end();
      return;
    }

    // Static UI assets
    const rel =
      pathname === "/" || pathname === ""
        ? "index.html"
        : pathname === "/cards/"
          ? "cards/index.html"
          : pathname.replace(/^\/+/, "");
    if (!STATIC_FILES.has(rel)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    const full = path.join(uiDir, rel);
    try {
      const data = fs.readFileSync(full);
      const ext = path.extname(rel);
      res.writeHead(200, {
        "content-type": MIME[ext] || "application/octet-stream",
        "cache-control": "no-cache",
        // only magpie's window may put the page in a frame, not any website
        ...(ext === ".html" ? { "content-security-policy": `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}` } : {}),
      });
      res.end(req.method === "HEAD" ? undefined : data);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
    }
  };
}

export async function startServer({ cacheDir = defaultCacheDir(), options = {}, fetchImpl = fetch, uiDir = UI_DIR, retryMs = 1000 } = {}) {
  const port = Number.isFinite(Number(options.port)) && Number(options.port) >= 0 ? Number(options.port) : DEFAULT_PORT;
  const siteUrl = normalizeSiteUrl(options.siteUrl || DEFAULT_SITE_URL);
  const server = http.createServer(createHandler({ cacheDir, siteUrl, fetchImpl, uiDir }));

  let closed = false;
  let listening = false;
  let boundPort = port;
  let resolveReady, rejectReady;
  const ready = new Promise((ok, fail) => { resolveReady = ok; rejectReady = fail; });

  const tryListen = () => new Promise((ok, fail) => {
    const onErr = (err) => { server.off("listening", onOk); fail(err); };
    const onOk = () => { server.off("error", onErr); ok(); };
    server.once("error", onErr);
    server.once("listening", onOk);
    server.listen(port, "127.0.0.1");
  });

  try {
    await tryListen();
    listening = true;
    boundPort = server.address().port;
    resolveReady(boundPort);
  } catch (err) {
    if (err?.code !== "EADDRINUSE" || port === 0) {
      rejectReady(err);
      throw err;
    }
    // The port is held by the plugin host this one replaces. That host leaves
    // once its last request is done, which can take minutes, and this function
    // is asked only once: keep trying every second until the port is free.
    // Giving up after 30 of them left the wall unanswered until the next
    // restart (chen on Discord).
    const retry = async () => {
      for (let i = 0; !closed; i++) {
        if (i === 30) console.warn(`[page-contributors] port ${port} is still taken, waiting for it`);
        await new Promise((r) => setTimeout(r, retryMs));
        if (closed) break;
        try {
          await tryListen();
          listening = true;
          boundPort = server.address().port;
          resolveReady(boundPort);
          return;
        } catch (e) {
          if (e?.code !== "EADDRINUSE") { rejectReady(e); return; }
        }
      }
      if (!listening) resolveReady(0); // closed before the port was free
    };
    retry();
  }

  return {
    get port() { return boundPort; },
    get listening() { return listening; },
    ready,
    server,
    close: () => {
      closed = true;
      return new Promise((ok) => {
        if (!listening) return ok();
        server.close(() => ok());
      });
    },
  };
}
