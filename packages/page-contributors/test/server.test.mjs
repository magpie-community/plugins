import { describe, expect, test } from "bun:test";
import fs from "node:fs";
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
      if (url.endsWith("/contributors/c/alice.json")) {
        return new Response(JSON.stringify({ id: "alice", items: [] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"c1"' },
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

      // Static HTML + relative asset links (required for Docker magpie web _service/ proxy)
      const html = await (await fetch(`${base}/`)).text();
      expect(html).toContain('data-wall="contributors/wall.json"');
      expect(html).toContain('src="contributors-replay.js"');
      expect(html).not.toContain('src="/contributors-replay.js"');

      // Replay & Wall JSON fetched & cached
      const r1 = await (await fetch(`${base}/contributors/replay.json`)).json();
      expect(r1.p[0][0]).toBe("Alice");
      const r2 = await (await fetch(`${base}/contributors/replay.json`)).json();
      expect(r2.p[0][0]).toBe("Alice");
      // Second request served from fresh cache without refetching
      expect(calls.filter((c) => c.url.endsWith("replay.json")).length).toBe(1);

      // Contributor detail works for safe ID and rejects traversal
      const cOk = await fetch(`${base}/contributors/c/alice.json`);
      expect(cOk.status).toBe(200);
      const cBad1 = await fetch(`${base}/contributors/c/..%2F..%2Fetc%2Fpasswd.json`);
      expect(cBad1.status).toBe(400);
      const cBad2 = await fetch(`${base}/contributors/c/a%2Fb.json`);
      expect(cBad2.status).toBe(400);

      // Force refresh sends If-None-Match ETag and keeps cached body on 304
      const ref = await fetch(`${base}/api/refresh`, { method: "POST" });
      expect(ref.status).toBe(200);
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
    } finally {
      await srv.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
