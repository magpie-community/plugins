// The faces of the wall's bird, kept on this computer. GitHub lets a browser
// keep an avatar for five minutes, so every visit fetched all of them again.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
const KEEP = 7 * DAY; // an avatar older than this is served, then fetched again
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 << 20;
const FLIGHTS = 48;
const READS = 32;
const BIG = 32; // the first faces are drawn large (contributors-replay.js BIG)
const GIVE_UP = 12; // a host's refusals in a row, none answered: it can't be reached

// The picture of an address at a size: null for an address that isn't an
// avatar of GitHub or X, the only two hosts asked.
export function sized(address, size) {
  let u;
  try { u = new URL(address); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (u.hostname === "avatars.githubusercontent.com") {
    if (size !== "full") u.searchParams.set("s", size === "hd" ? "240" : "48");
    return u.href;
  }
  if (u.hostname === "pbs.twimg.com" && u.pathname.startsWith("/profile_images/")) {
    if (size !== "full") u.pathname = u.pathname.replace(/_(?:normal|bigger)(?=\.\w+$|$)/, size === "hd" ? "_400x400" : "_normal");
    return u.href;
  }
  return null;
}

// What a picture's own first bytes say it is; "" for anything else.
export function imageType(b) {
  if (b.length < 12) return "";
  if (b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.toString("latin1", 0, 4) === "GIF8") return "image/gif";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return "";
}

// Everyone's avatar address in the order the bird places them.
export function addressesOf(replay) {
  const people = Array.isArray(replay?.p) ? replay.p : [], out = [], seen = new Set();
  let placed = 0;
  const got = new Set();
  for (const ev of Array.isArray(replay?.e) ? replay.e : []) {
    for (const p of ev.slice(1)) {
      if (got.has(p) || !people[p]) continue;
      got.add(p);
      placed++;
      const a = people[p][1];
      if (typeof a !== "string" || seen.has(a) || !sized(a, "full")) continue;
      seen.add(a);
      out.push({ address: a, size: placed <= BIG ? "full" : "small" });
    }
  }
  return out;
}

// A record of the answer: the address's length, the address, the picture's
// length, the picture; no picture when it couldn't be had.
export function record(address, body) {
  const a = Buffer.from(address), head = Buffer.alloc(6 + a.length);
  head.writeUInt16BE(a.length, 0);
  a.copy(head, 2);
  head.writeUInt32BE(body ? body.length : 0, 2 + a.length);
  return body ? Buffer.concat([head, body]) : head;
}

export function createAvatars({ cacheDir, fetchImpl = fetch, now = Date.now }) {
  const dir = path.join(cacheDir, "avatars");
  const fileOf = (url) => path.join(dir, crypto.createHash("sha256").update(url).digest("hex").slice(0, 32));
  const inflight = new Map();

  // --- FLIGHTS at once, a portrait someone zoomed in on before the rest
  let busy = 0;
  const waiting = [];
  const next = () => { while (busy < FLIGHTS && waiting.length) { busy++; waiting.shift()(); } };
  const turn = (first) => new Promise((ok) => { if (first) waiting.unshift(ok); else waiting.push(ok); next(); });

  async function read(url) {
    try {
      const f = fileOf(url), [body, st] = await Promise.all([fs.promises.readFile(f), fs.promises.stat(f)]);
      return imageType(body) ? { body, old: now() - st.mtimeMs > KEEP } : null;
    } catch {
      return null;
    }
  }

  async function save(url, body) {
    const f = fileOf(url), tmp = `${f}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(tmp, body);
      await fs.promises.rename(tmp, f);
    } catch {
      fs.promises.rm(tmp, { force: true }).catch(() => {});
    }
  }

  // The picture from its host, or null; `went` false when the host never answered.
  function pull(url, first = false) {
    const on = inflight.get(url);
    if (on) return on;
    const job = (async () => {
      await turn(first);
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
      let went = false;
      try {
        const res = await fetchImpl(url, { redirect: "error", signal: ctl.signal, headers: { accept: "image/*" } });
        went = true;
        if (!res.ok || Number(res.headers.get("content-length")) > MAX_BYTES) { res.body?.cancel?.().catch?.(() => {}); return { body: null, went }; }
        const body = Buffer.from(await res.arrayBuffer());
        if (body.length > MAX_BYTES || !imageType(body)) return { body: null, went };
        await save(url, body);
        return { body, went };
      } catch {
        return { body: null, went };
      } finally {
        clearTimeout(timer);
        busy--;
        next();
      }
    })().finally(() => inflight.delete(url));
    inflight.set(url, job);
    return job;
  }

  // One picture, from the disk when it is there.
  async function get(address, size) {
    const url = sized(address, size);
    if (!url) return null;
    const hit = await read(url);
    if (hit) {
      if (hit.old) pull(url).catch(() => {});
      return hit.body;
    }
    return (await pull(url, true)).body;
  }

  const each = async (list, n, stopped, fn) => {
    let k = 0;
    await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
      while (k < list.length && !stopped()) await fn(list[k++]);
    }));
  };

  // Every face of the bird to `write`: the ones on the disk first, then the
  // others as they come.
  async function all(list, write, stopped = () => false) {
    const missing = [], old = [];
    await each(list, READS, stopped, async (it) => {
      const url = sized(it.address, it.size), hit = await read(url);
      if (!hit) { missing.push({ ...it, url }); return; }
      if (hit.old) old.push(url);
      await write(record(it.address, hit.body));
    });
    const silent = new Map();
    await each(missing, FLIGHTS, stopped, async (it) => {
      const host = new URL(it.url).hostname;
      let body = null;
      if ((silent.get(host) || 0) < GIVE_UP) {
        const got = await pull(it.url);
        body = got.body;
        silent.set(host, got.went ? -Infinity : (silent.get(host) || 0) + 1);
      }
      await write(record(it.address, body));
    });
    for (const url of old) { if (stopped()) break; pull(url).catch(() => {}); }
  }

  // Pictures of people who left the wall, or who have another picture now.
  async function prune(list) {
    const want = new Set();
    for (const { address } of list) for (const s of ["small", "full", "hd"]) want.add(path.basename(fileOf(sized(address, s))));
    let names = [];
    try { names = await fs.promises.readdir(dir); } catch { return; }
    for (const n of names) {
      if (want.has(n)) continue;
      const f = path.join(dir, n);
      try { if (now() - (await fs.promises.stat(f)).mtimeMs > DAY) await fs.promises.rm(f, { force: true }); } catch { /* gone already */ }
    }
  }

  return { get, all, prune };
}
