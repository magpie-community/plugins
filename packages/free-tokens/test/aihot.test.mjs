import { test } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { fetchFreeTokens, makeUserAgent, INSTANCE_ID, USER_AGENT, SOURCE } from "../src/aihot.js";

const REAL = fs.readFileSync(fileURLToPath(new URL("./fixtures/free-tokens.md", import.meta.url)), "utf8");
// AIHOT 2026-11-28 对 free-tokens.data 的原话
const REFUSED = '{"error":"use_open_interfaces","message":"网页和网页自用的数据不给程序批量读取，请改用开放入口"}';

test("makeUserAgent builds a per-instance honest identifier", () => {
  assert.equal(makeUserAgent("7f3a2c1e"), "magpie-token-wool/0.1 (+local-desktop-plugin; instance/7f3a2c1e)");
  assert.notEqual(makeUserAgent("7f3a2c1e"), makeUserAgent("deadbeef"));
  assert.match(INSTANCE_ID, /^[0-9a-f]{8}$/);
  assert.equal(USER_AGENT, makeUserAgent(INSTANCE_ID));
  assert.ok(!/magpie-free-tokens/i.test(USER_AGENT), "never the blocklisted product prefix");
  assert.ok(!/Mozilla|Chrome|Safari/i.test(USER_AGENT), "never a browser's UA");
});
test("reads AIHOT's open entry with a per-instance honest User-Agent", async () => {
  let seen = null;
  const fake = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, text: async () => REAL }; };
  const d = await fetchFreeTokens(fake);
  assert.equal(d.deals.length, 19);
  assert.equal(seen.url, "https://aihot.news/free-tokens.md");
  assert.equal(SOURCE, seen.url);
  const headers = new Headers(seen.init.headers);
  const ua = headers.get("User-Agent");
  assert.match(ua, /^magpie-token-wool\/0\.1 \(\+local-desktop-plugin; instance\/[0-9a-f]{8}\)$/);
  assert.ok(!/magpie-free-tokens/i.test(ua), "never the blocklisted product prefix");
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
test("non-ok without a JSON body throws", async () => {
  const fake = async () => ({ ok: false, status: 500, text: async () => "<html>oops</html>" });
  await assert.rejects(() => fetchFreeTokens(fake), /^Error: AIHOT 500$/);
});
test("200 with an empty or cut body throws", async () => {
  await assert.rejects(() => fetchFreeTokens(async () => ({ ok: true, status: 200, text: async () => "" })), /内容异常/);
  await assert.rejects(() => fetchFreeTokens(async () => ({ ok: true, status: 200, text: async () => REAL.slice(0, 6000) })), /不完整/);
});
