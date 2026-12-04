import { test } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { fetchFreeTokens, SOURCE } from "../src/aihot.js";

const REAL = fs.readFileSync(fileURLToPath(new URL("./fixtures/free-tokens.md", import.meta.url)), "utf8");
// AIHOT 2026-11-28 对 free-tokens.data 的原话
const REFUSED = '{"error":"use_open_interfaces","message":"网页和网页自用的数据不给程序批量读取，请改用开放入口"}';

test("reads AIHOT's open entry with the honest UA", async () => {
  let seen = null;
  const fake = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, text: async () => REAL }; };
  const d = await fetchFreeTokens(fake);
  assert.equal(d.deals.length, 19);
  assert.equal(seen.url, "https://aihot.news/free-tokens.md");
  assert.equal(SOURCE, seen.url);
  const headers = new Headers(seen.init.headers);
  const ua = headers.get("User-Agent");
  assert.equal(ua, "magpie-free-tokens/0.1 (+local-desktop-plugin)");
  assert.ok(!/Mozilla|Chrome|Safari/i.test(ua), "never a browser's UA");
  assert.match(headers.get("Accept"), /text\/markdown/);
  assert.match(headers.get("Accept-Encoding"), /\bgzip\b/);
});
test("403 use_open_interfaces throws with AIHOT's reason", async () => {
  const fake = async () => ({ ok: false, status: 403, statusText: "Forbidden", text: async () => REFUSED });
  await assert.rejects(() => fetchFreeTokens(fake), /AIHOT 403 Forbidden use_open_interfaces/);
});
test("567 blocked is reported without retrying with a different identity", async () => {
  let calls = 0;
  const fake = async () => {
    calls++;
    return new Response('{"error":"blocked"}', { status: 567 });
  };
  await assert.rejects(() => fetchFreeTokens(fake), /AIHOT 567 blocked/);
  assert.equal(calls, 1);
});
test("567 blocked carries AIHOT's requestId when present", async () => {
  const fake = async () => new Response('{"error":"blocked","code":567,"requestId":"abc123"}', { status: 567 });
  await assert.rejects(() => fetchFreeTokens(fake), /AIHOT 567 blocked \(requestId abc123\)/);
});
test("Bun's 'Unknown Status' on 567 is left out of the message", async () => {
  const fake = async () => ({ ok: false, status: 567, statusText: "Unknown Status", text: async () => '{"error":"blocked","code":567,"requestId":"abc123"}' });
  await assert.rejects(() => fetchFreeTokens(fake), (e) => /AIHOT 567 blocked \(requestId abc123\)/.test(e.message) && !/Unknown Status/.test(e.message));
});
test("non-ok without a JSON body throws", async () => {
  const fake = async () => ({ ok: false, status: 500, text: async () => "<html>oops</html>" });
  await assert.rejects(() => fetchFreeTokens(fake), /^Error: AIHOT 500$/);
});
test("200 with an empty or cut body throws", async () => {
  await assert.rejects(() => fetchFreeTokens(async () => ({ ok: true, status: 200, text: async () => "" })), /内容异常/);
  await assert.rejects(() => fetchFreeTokens(async () => ({ ok: true, status: 200, text: async () => REAL.slice(0, 6000) })), /不完整/);
});
