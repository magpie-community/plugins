import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createCache, normalizeSiteUrl, startServer } from "../lib/server.mjs";

describe("page-contributors server", () => {
  test("normalizeSiteUrl rejects non-http protocols and trims trailing slashes", () => {
    expect(normalizeSiteUrl("https://usemagpie.ai/")).toBe("https://usemagpie.ai");
    expect(normalizeSiteUrl("file:///etc/passwd")).toBe("https://usemagpie.ai");
    expect(normalizeSiteUrl("")).toBe("https://usemagpie.ai");
  });

  test("serves UI assets, proxies and caches /contributors/* with ETag, and blocks traversal", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "page-contributors-test-"));
    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url, inm: init.headers?.["if-none-match"] || "" });
      if (url.endsWith("/contributors/replay.json")) {
        if (init.headers?.["if-none-match"] === '"r1"') return new Response(null, { status: 304, headers: { etag: '"r1"' } });
        return new Response(JSON.stringify({ t0: 1750000000, v: ["0.1.1"], t: [0], p: [["Alice", "", "alice"]], e: [[0, 0]] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"r1"' },
        });
      }
      if (url.endsWith("/contributors/wall.json")) {
        if (init.headers?.["if-none-match"] === '"w1"') return new Response(null, { status: 304, headers: { etag: '"w1"' } });
        return new Response(JSON.stringify({ rows: [["alice", "Alice", "", "", 1, 0, "", "", ""]] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"w1"' },
        });
      }
      if (url.endsWith("/contributors/deck.json")) {
        if (init.headers?.["if-none-match"] === '"d1"') return new Response(null, { status: 304, headers: { etag: '"d1"' } });
        return new Response(JSON.stringify([{ id: "alice", no: 1, name: "Alice", n: 1, t: ["Builder"] }]), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"d1"' },
        });
      }
      if (url.endsWith("/contributors/c/alice.json")) {
        return new Response(JSON.stringify({ id: "alice", items: [] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"c1"' },
        });
      }
      if (url.endsWith("/contributors/c/" + encodeURIComponent("煮酒") + ".json")) {
        return new Response(JSON.stringify({ id: "煮酒", lines: [{ v: "v0.1.1", href: "https://example.test", t: "zhujiu" }] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"c-zj"' },
        });
      }
      if (url.endsWith("/contributors/c/" + encodeURIComponent("蓝猫") + ".json")) {
        return new Response(JSON.stringify({ id: "蓝猫", lines: [{ v: "v0.1.2", href: "https://example.test", t: "lanmao" }] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"c-lm"' },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const srv = await startServer({ cacheDir: tmp, options: { port: 0, siteUrl: "https://example.test" }, fetchImpl: fakeFetch });
    try {
      const base = `http://127.0.0.1:${srv.port}`;

      // Ping
      const ping = await (await fetch(`${base}/api/ping`)).json();
      expect(ping.ok).toBe(true);

      // Static HTML + relative asset links + split layout (B10)
      const rootRes = await fetch(`${base}/`, { headers: { origin: "null" } });
      expect(rootRes.headers.get("access-control-allow-origin")).toBe("*");
      const html = await rootRes.text();
      expect(html).toContain('data-wall="contributors/wall.json"');
      expect(html).toContain('class="cw-split"');
      expect(html).toContain('class="bird-sec"');
      expect(html).toContain('src="contributors-replay.js"');
      expect(html).not.toContain('src="/contributors-replay.js"');

      // CORS preflight OPTIONS works for opaque sandbox iframe origin (B9)
      const opt = await fetch(`${base}/api/refresh`, { method: "OPTIONS", headers: { origin: "null" } });
      expect(opt.status).toBe(204);
      expect(opt.headers.get("access-control-allow-origin")).toBe("*");
      expect(opt.headers.get("access-control-allow-methods")).toContain("POST");
      expect(opt.headers.get("access-control-allow-headers")).toContain("content-type");

      // Replay, Wall & Deck JSON fetched with CORS headers & cached (B9 + B11)
      const r1Res = await fetch(`${base}/contributors/replay.json`, { headers: { origin: "null" } });
      expect(r1Res.headers.get("access-control-allow-origin")).toBe("*");
      const r1 = await r1Res.json();
      expect(r1.p[0][0]).toBe("Alice");
      const r2 = await (await fetch(`${base}/contributors/replay.json`)).json();
      expect(r2.p[0][0]).toBe("Alice");
      // Second request served from fresh cache without refetching
      expect(calls.filter((c) => c.url.endsWith("replay.json")).length).toBe(1);

      const wRes = await fetch(`${base}/contributors/wall.json`, { headers: { origin: "null" } });
      expect(wRes.headers.get("access-control-allow-origin")).toBe("*");

      const dRes = await fetch(`${base}/contributors/deck.json`, { headers: { origin: "null" } });
      expect(dRes.status).toBe(200);
      expect(dRes.headers.get("access-control-allow-origin")).toBe("*");
      const deckData = await dRes.json();
      expect(deckData[0].id).toBe("alice");

      // Embedded /cards/ page & module assets (B11)
      const cardsRedir = await fetch(`${base}/cards?lang=zh&wall=1`, { redirect: "manual" });
      expect(cardsRedir.status).toBe(302);
      expect(cardsRedir.headers.get("location")).toBe("cards/?lang=zh&wall=1");

      const cardsPage = await fetch(`${base}/cards/?lang=zh`, { headers: { origin: "null" } });
      expect(cardsPage.status).toBe(200);
      expect(cardsPage.headers.get("access-control-allow-origin")).toBe("*");
      const cardsHtml = await cardsPage.text();
      expect(cardsHtml).toContain('id="dkBack"');
      expect(cardsHtml).toContain('id="dkSound"');
      expect(cardsHtml).toContain('src="deck.js"');
      expect(cardsHtml).toContain('href="../"');

      const bootJsRes = await fetch(`${base}/cards/cards-boot.js`, { headers: { origin: "null" } });
      expect(bootJsRes.status).toBe(200);
      const bootJs = await bootJsRes.text();
      expect(bootJs).toContain("../contributors/deck.json");
      expect(bootJs).toContain("../api/prefs");

      const deckJsRes = await fetch(`${base}/cards/deck.js`, { headers: { origin: "null" } });
      expect(deckJsRes.status).toBe(200);
      expect(deckJsRes.headers.get("access-control-allow-origin")).toBe("*");

      // The card's serif: every font card.js names is served, and a page of
      // opaque origin may use it.
      const cardJs = await (await fetch(`${base}/cards/card.js`)).text();
      const fonts = [...new Set(cardJs.match(/newsreader[a-z-]*\.woff2/g))];
      expect(fonts.sort()).toEqual(["newsreader-light.woff2", "newsreader.woff2"]);
      for (const f of fonts) {
        const r = await fetch(`${base}/cards/fonts/${f}`, { headers: { origin: "null" } });
        expect(r.status).toBe(200);
        expect(r.headers.get("content-type")).toBe("font/woff2");
        expect(r.headers.get("access-control-allow-origin")).toBe("*");
        expect(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString()).toBe("wOF2");
      }

      // Persistent cross-version deck sound preference via /api/prefs (B21)
      const pref0 = await (await fetch(`${base}/api/prefs`, { headers: { origin: "null" } })).json();
      expect(pref0).toEqual({ deckSound: false, deckVolume: 0.5, wallSort: "count" });
      const prefSet = await fetch(`${base}/api/prefs`, {
        method: "POST",
        headers: { origin: "null", "content-type": "application/json" },
        body: JSON.stringify({ deckSound: true }),
      });
      expect(prefSet.status).toBe(200);
      expect(prefSet.headers.get("access-control-allow-origin")).toBe("*");
      expect(await prefSet.json()).toEqual({ deckSound: true, deckVolume: 0.5, wallSort: "count" });
      const pref1 = await (await fetch(`${base}/api/prefs`, { headers: { origin: "null" } })).json();
      expect(pref1).toEqual({ deckSound: true, deckVolume: 0.5, wallSort: "count" });
      // so is how loud, and never as nothing, too much or a word
      for (const [deckVolume, kept] of [[0.8, 0.8], [0, 0.8], [1.5, 0.8], ["1", 0.8], [null, 0.8], [0.35, 0.35]]) {
        const r = await fetch(`${base}/api/prefs`, { method: "POST", body: JSON.stringify({ deckVolume }) });
        expect(await r.json()).toEqual({ deckSound: true, deckVolume: kept, wallSort: "count" });
      }
      // the list's order is kept beside it, and only one the page knows
      for (const [wallSort, kept] of [["time", "time"], ["sideways", "time"], [7, "time"], ["name", "name"]]) {
        const r = await fetch(`${base}/api/prefs`, { method: "POST", body: JSON.stringify({ wallSort }) });
        expect(await r.json()).toEqual({ deckSound: true, deckVolume: 0.35, wallSort: kept });
      }

      // Contributor detail works with CORS for safe ID and rejects traversal
      const cOk = await fetch(`${base}/contributors/c/alice.json`, { headers: { origin: "null" } });
      expect(cOk.status).toBe(200);
      expect(cOk.headers.get("access-control-allow-origin")).toBe("*");
      const cBad1 = await fetch(`${base}/contributors/c/..%2F..%2Fetc%2Fpasswd.json`);
      expect(cBad1.status).toBe(400);
      const cBad2 = await fetch(`${base}/contributors/c/a%2Fb.json`);
      expect(cBad2.status).toBe(400);
      // Unicode (CJK) contributor IDs succeed and do not collide in disk cache (B19-5)
      const cZh1 = await fetch(`${base}/contributors/c/${encodeURIComponent("煮酒")}.json`, { headers: { origin: "null" } });
      expect(cZh1.status).toBe(200);
      expect((await cZh1.json()).lines[0].t).toBe("zhujiu");
      const cZh2 = await fetch(`${base}/contributors/c/${encodeURIComponent("蓝猫")}.json`, { headers: { origin: "null" } });
      expect(cZh2.status).toBe(200);
      expect((await cZh2.json()).lines[0].t).toBe("lanmao");

      // Force refresh sends If-None-Match ETag, includes CORS header, and keeps cached body on 304
      const ref = await fetch(`${base}/api/refresh`, { method: "POST", headers: { origin: "null" } });
      expect(ref.status).toBe(200);
      expect(ref.headers.get("access-control-allow-origin")).toBe("*");
      expect(calls.some((c) => c.url.endsWith("replay.json") && c.inm === '"r1"')).toBe(true);

      // Disk cache survives a fresh cache instance even if upstream fails
      const offlineCache = createCache({
        cacheDir: tmp,
        siteUrl: "https://example.test",
        fetchImpl: async () => { throw new Error("offline"); },
        ttlMs: 0,
      });
      const cachedReplay = await offlineCache.get("replay", "/contributors/replay.json", { force: true });
      expect(JSON.parse(cachedReplay.body.toString("utf8")).p[0][0]).toBe("Alice");

      // Preference persists in cacheDir across server restarts / plugin upgrades (B21)
      const srv2 = await startServer({ cacheDir: tmp, options: { port: 0, siteUrl: "https://example.test" }, fetchImpl: fakeFetch });
      try {
        const prefAfterUpgrade = await (await fetch(`http://127.0.0.1:${srv2.port}/api/prefs`)).json();
        expect(prefAfterUpgrade).toEqual({ deckSound: true, deckVolume: 0.35, wallSort: "name" });
      } finally {
        await srv2.close();
      }
    } finally {
      await srv.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // magpie calls the plugin's server() once a host, so a service that stops
  // trying for its port stays unanswered until the next restart.
  test("takes its port however long the host before it holds it", async () => {
    const holder = http.createServer((_req, res) => res.end("old host"));
    await new Promise((r) => holder.listen(0, "127.0.0.1", r));
    const { port } = holder.address();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "contrib-busy-"));
    const svc = await startServer({ cacheDir, options: { port }, retryMs: 5 });
    let failed;
    svc.ready.catch((e) => { failed = e; });
    try {
      await new Promise((r) => setTimeout(r, 600));
      expect(svc.listening).toBe(false);
      expect(failed).toBeUndefined();
      await new Promise((r) => { holder.close(r); holder.closeAllConnections(); });
      expect(await svc.ready).toBe(port);
      const page = await fetch(`http://127.0.0.1:${port}/`);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).toBe(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`);
    } finally {
      await svc.close();
      holder.close();
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  test("closed while its port is taken, it never takes it", async () => {
    const holder = http.createServer();
    await new Promise((r) => holder.listen(0, "127.0.0.1", r));
    const { port } = holder.address();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "contrib-busy-"));
    const svc = await startServer({ cacheDir, options: { port }, retryMs: 5 });
    await svc.close();
    expect(await svc.ready).toBe(0);
    await new Promise((r) => holder.close(r));
    await new Promise((r) => setTimeout(r, 50));
    expect(svc.listening).toBe(false);
    fs.rmSync(cacheDir, { recursive: true, force: true });
  });
});
