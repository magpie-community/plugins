import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addressesOf, createAvatars, imageType, sized } from "../lib/avatars.mjs";
import { startServer } from "../lib/server.mjs";

const png = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tag.padEnd(12, "."))]);
const gh = (n) => `https://avatars.githubusercontent.com/user${n}?s=96`;
const x = (n) => `https://pbs.twimg.com/profile_images/${n}/pic_bigger.jpg`;
const replayOf = (addrs) => ({ t0: 1, v: ["0.1.1"], t: [0], p: addrs.map((a, i) => [`P${i}`, a, `p${i}`]), e: [[0, ...addrs.map((_, i) => i)]] });
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "page-contributors-avatars-"));

function parse(buf) {
  const out = [];
  for (let at = 0; at < buf.length;) {
    const an = buf.readUInt16BE(at), a = buf.toString("utf8", at + 2, at + 2 + an), n = buf.readUInt32BE(at + 2 + an);
    out.push([a, buf.subarray(at + 6 + an, at + 6 + an + n)]);
    at += 6 + an + n;
  }
  return out;
}

async function serve(addrs, answer) {
  const tmp = tmpDir(), asked = [];
  const fetchImpl = async (url, init) => {
    if (url.endsWith("/contributors/replay.json")) return new Response(JSON.stringify(replayOf(addrs)));
    asked.push(url);
    return answer(url, init);
  };
  const start = () => startServer({ cacheDir: tmp, options: { port: 0, siteUrl: "https://example.test" }, fetchImpl });
  return { tmp, asked, start };
}

describe("the bird's avatars", () => {
  test("an address has a small, a full and a portrait size, and only GitHub's and X's have any", () => {
    expect(sized(gh(1), "small")).toBe("https://avatars.githubusercontent.com/user1?s=48");
    expect(sized(gh(1), "full")).toBe(gh(1));
    expect(sized(gh(1), "hd")).toBe("https://avatars.githubusercontent.com/user1?s=240");
    expect(sized("https://avatars.githubusercontent.com/u/7?v=4", "hd")).toBe("https://avatars.githubusercontent.com/u/7?v=4&s=240");
    expect(sized(x(1), "small")).toBe("https://pbs.twimg.com/profile_images/1/pic_normal.jpg");
    expect(sized(x(1), "hd")).toBe("https://pbs.twimg.com/profile_images/1/pic_400x400.jpg");
    for (const bad of [
      "", "nonsense", "http://avatars.githubusercontent.com/a", "https://avatars.githubusercontent.com:8443/a",
      "https://a:b@avatars.githubusercontent.com/a", "https://avatars.githubusercontent.com.evil.test/a",
      "https://pbs.twimg.com/media/a.jpg", "https://127.0.0.1/a", "file:///etc/passwd",
    ]) expect(sized(bad, "small")).toBe(null);
  });

  test("the list is everyone once, as the bird places them, the first 32 in full", () => {
    const addrs = Array.from({ length: 40 }, (_, i) => (i === 5 ? "" : i === 39 ? gh(0) : gh(i)));
    const r = replayOf(addrs);
    r.e = [[0, 39, 3], [1, 3, 2], [2, ...addrs.keys()]];
    const list = addressesOf(r);
    expect(list.slice(0, 3).map((a) => a.address)).toEqual([gh(0), gh(3), gh(2)]);
    expect(list.length).toBe(38); // one has no avatar, one is another's
    // 32 people placed: the one with no avatar and the one with another's
    // address are among them, so 30 addresses
    expect(list.filter((a) => a.size === "full").length).toBe(30);
    expect(list.at(-1).size).toBe("small");
  });

  test("the answer has every face, and a second visit reads them from the disk", async () => {
    const addrs = Array.from({ length: 60 }, (_, i) => (i % 3 ? gh(i) : x(i)));
    const s = await serve(addrs, async (url) => new Response(png(url.slice(-10))));
    const srv = await s.start();
    const base = `http://127.0.0.1:${srv.port}`;
    try {
      const res = await fetch(`${base}/api/avatars`, { headers: { origin: "null" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const got = parse(Buffer.from(await res.arrayBuffer()));
      expect(got.map((g) => g[0]).sort()).toEqual([...addrs].sort());
      expect(got.every((g) => imageType(Buffer.from(g[1])) === "image/png")).toBe(true);
      expect(s.asked.length).toBe(60);
      expect(s.asked.filter((u) => /s=96|_bigger/.test(u)).length).toBe(32);
      expect(s.asked.some((u) => /s=240|_400x400/.test(u))).toBe(false);
    } finally {
      await srv.close();
    }
    // another run of the plugin, the vendor out of reach
    s.asked.length = 0;
    const again = await s.start();
    try {
      const got = parse(Buffer.from(await (await fetch(`http://127.0.0.1:${again.port}/api/avatars`)).arrayBuffer()));
      expect(got.length).toBe(60);
      expect(got.every((g) => g[1].length > 0)).toBe(true);
      expect(s.asked).toEqual([]);
    } finally {
      await again.close();
      fs.rmSync(s.tmp, { recursive: true, force: true });
    }
  });

  test("a portrait is kept, and nothing but the wall's own avatars is fetched", async () => {
    const s = await serve([gh(1)], async (url) => new Response(png(url.includes("240") ? "hd" : "lo")));
    const srv = await s.start();
    const hd = (a) => fetch(`http://127.0.0.1:${srv.port}/api/avatars/hd?u=${encodeURIComponent(a)}`);
    try {
      const a = await hd(gh(1));
      expect(a.status).toBe(200);
      expect(a.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await a.arrayBuffer()).toString("latin1")).toContain("hd");
      expect((await hd(gh(1))).status).toBe(200);
      expect(s.asked).toEqual(["https://avatars.githubusercontent.com/user1?s=240"]);
      for (const other of [gh(2), "http://127.0.0.1:1/", "https://example.test/x.png", "", "../prefs.json"]) expect((await hd(other)).status).toBe(404);
      expect(s.asked.length).toBe(1);
    } finally {
      await srv.close();
      fs.rmSync(s.tmp, { recursive: true, force: true });
    }
  });

  test("what isn't a picture is neither served nor kept, and its face is said to be missing", async () => {
    const s = await serve([gh(1), gh(2), gh(3), gh(4)], async (url) => {
      if (url.includes("user1")) return new Response("<html>sign in to the network</html>");
      if (url.includes("user2")) return new Response("", { status: 404 });
      if (url.includes("user3")) throw new Error("reset");
      return new Response(png("ok"));
    });
    const srv = await s.start();
    try {
      const got = new Map(parse(Buffer.from(await (await fetch(`http://127.0.0.1:${srv.port}/api/avatars`)).arrayBuffer())));
      expect([1, 2, 3, 4].map((i) => got.get(gh(i)).length > 0)).toEqual([false, false, false, true]);
      expect(fs.readdirSync(path.join(s.tmp, "avatars")).length).toBe(1);
    } finally {
      await srv.close();
      fs.rmSync(s.tmp, { recursive: true, force: true });
    }
  });

  test("a host out of reach is given up on, the other one's faces still come", async () => {
    const addrs = Array.from({ length: 400 }, (_, i) => (i % 2 ? gh(i) : x(i)));
    const s = await serve(addrs, async (url) => {
      if (url.includes("twimg")) throw new Error("connect refused");
      return new Response(png("ok"));
    });
    const srv = await s.start();
    try {
      const got = parse(Buffer.from(await (await fetch(`http://127.0.0.1:${srv.port}/api/avatars`)).arrayBuffer()));
      expect(got.length).toBe(400);
      expect(got.filter((g) => g[1].length).length).toBe(200);
      expect(s.asked.filter((u) => u.includes("twimg")).length).toBeLessThan(100);
    } finally {
      await srv.close();
      fs.rmSync(s.tmp, { recursive: true, force: true });
    }
  });

  test("a week-old picture is served at once and fetched again, one of nobody's is removed", async () => {
    const dir = tmpDir(), asked = [];
    const av = createAvatars({ cacheDir: dir, fetchImpl: async (url) => { asked.push(url); return new Response(png(`v${asked.length}`)); } });
    try {
      expect((await av.get(gh(1), "small")).toString("latin1")).toContain("v1");
      await av.get(gh(2), "small");
      const long = new Date(Date.now() - 8 * 24 * 3600e3);
      for (const f of fs.readdirSync(path.join(dir, "avatars"))) fs.utimesSync(path.join(dir, "avatars", f), long, long);
      expect((await av.get(gh(1), "small")).toString("latin1")).toContain("v1");
      while (asked.length < 3) await new Promise((r) => setTimeout(r, 5));
      let now = "";
      while (!now.includes("v3")) { await new Promise((r) => setTimeout(r, 5)); now = (await av.get(gh(1), "small")).toString("latin1"); }
      await av.prune([{ address: gh(1), size: "small" }]);
      expect(fs.readdirSync(path.join(dir, "avatars")).length).toBe(1);
      expect((await av.get(gh(1), "small")).toString("latin1")).toContain("v3");
      expect(asked.length).toBe(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
