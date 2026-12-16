import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Search1APIPlugin } from "../index.mjs";
import { DEEPCRAWL_POLLING } from "../src/more.ts";
import { TOPUP_URL } from "../src/request.ts";
import { context } from "./helpers.mjs";

const baseUrl = "https://search1api.invalid";
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

async function stub(t, handler) {
  const directory = await mkdtemp(join(tmpdir(), "search1api-more-test-"));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const call = { url: String(url), ...init };
    calls.push(call);
    assert.equal(new URL(call.url).origin, baseUrl);
    return handler(call, calls.length);
  };
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await rm(directory, { recursive: true, force: true });
  });
  const plugin = await Search1APIPlugin({ directory, client: { auth: { set: async () => {} } } }, { baseUrl, apiKey: "fixture-key" });
  return { calls, plugin };
}

test("a 402 tells the agent the account is out of credits and where to top up, without reading the body", async (t) => {
  const f = await stub(t, () => json({ message: "fixture-secret-must-not-leak" }, 402));
  for (const [name, args] of [["search", { query: "q" }], ["crawl", { url: "https://example.com" }], ["social", { platform: "x", endpoint: "profile", handle: "a" }]]) {
    await assert.rejects(f.plugin.tool[name].execute(args, context()), (error) => {
      assert.equal(error.status, 402);
      assert.match(error.message, /\(402\)/);
      assert.match(error.message, /out of credits/);
      assert.ok(error.message.includes(TOPUP_URL));
      assert.doesNotMatch(error.message, /fixture-secret/);
      return true;
    });
  }
  // the same text reaches magpie's web search, which also keeps the status
  await assert.rejects(f.plugin.search.search1api.execute({ query: "q" }, { abort: new AbortController().signal, getAuth: async () => ({ type: "api", key: "k" }) }),
    (error) => error.status === 402 && error.message.includes(TOPUP_URL));
});

test("other refusals do not mention credits", async (t) => {
  const f = await stub(t, () => json({}, 429));
  await assert.rejects(f.plugin.tool.search.execute({ query: "q" }, context()), (error) => {
    assert.doesNotMatch(error.message, /credits/);
    return true;
  });
});

test("social and ecommerce GET the platform endpoint with its params as the query string", async (t) => {
  const payload = { success: true, platform: "x", endpoint: "profile", data: { profile: { handle: "a" } } };
  const f = await stub(t, () => json(payload));
  const cases = [
    ["social", { platform: "x", endpoint: "profile", handle: " @a " }, "/social/x/profile?handle=%40a"],
    ["social", { platform: "x", endpoint: "trends", woeid: 2459115 }, "/social/x/trends?woeid=2459115"],
    ["social", { platform: "reddit", endpoint: "subreddit", name: "rust", sort: "top", time: "week", url: " " }, "/social/reddit/subreddit?sort=top&time=week&name=rust"],
    ["ecommerce", { platform: "amazon", endpoint: "search", query: "usb c", country: "de", page: 2 }, "/ecommerce/amazon/search?query=usb+c&country=de&page=2"],
    ["ecommerce", { platform: "google_shopping", endpoint: "search", query: "tv" }, "/ecommerce/google_shopping/search?query=tv"],
  ];
  for (const [name, args, path] of cases) {
    assert.deepEqual(JSON.parse(await f.plugin.tool[name].execute(args, context())), payload);
    const call = f.calls.at(-1);
    assert.equal(call.url, `${baseUrl}${path}`);
    assert.equal(call.method, "GET");
    assert.equal(call.body, undefined);
    assert.equal(call.headers["Content-Type"], undefined);
    assert.equal(call.headers.Authorization, "Bearer fixture-key");
  }
  await assert.rejects(f.plugin.tool.social.execute({ platform: "instagram", endpoint: "search", query: "q" }, context()),
    /instagram has no "search" endpoint.*"search" exists for: x, youtube, reddit.*nothing was charged/);
  assert.equal(f.calls.length, cases.length);
  const social = f.plugin.tool.social;
  assert.match(social.description, /Costs 1 credit per call, except 3 for any instagram call/);
  assert.ok(social.args.properties.platform.enum.includes("youtube"));
  assert.ok(f.plugin.tool.ecommerce.args.properties.endpoint.enum.includes("product/offers"));
});

test("deepcrawl starts a task, polls its status and returns the pages, shortened to bounds", async (t) => {
  DEEPCRAWL_POLLING.intervalMs = 1;
  const f = await stub(t, (call, n) => {
    if (call.method === "POST") return json({ taskId: "task 1", status: "queued" });
    if (n === 2) return json({}, 404); // not visible yet
    if (n === 3) return json({ taskId: "task 1", status: "processing" });
    return json({ taskId: "task 1", status: "completed", stats: { crawled: 2 }, failed: [],
      pages: [{ url: "https://example.com/a", title: "A", content: "x".repeat(9000) }, { url: "https://example.com/b", title: null, content: "b" }] });
  });
  const out = JSON.parse(await f.plugin.tool.deepcrawl.execute({ url: "https://example.com/docs", maxPages: 5, includePaths: ["/docs"] }, context()));
  assert.deepEqual(JSON.parse(f.calls[0].body), { url: "https://example.com/docs", max_pages: 5, include_paths: ["/docs"], format: "json" });
  assert.equal(f.calls[1].url, `${baseUrl}/deepcrawl/status/task%201`);
  assert.equal(f.calls[1].method, "GET");
  assert.equal(out.status, "completed");
  assert.equal(out.taskId, "task 1");
  assert.equal(out.pages[0].text.length, 8000);
  assert.equal(out.pages[0].truncated, true);
  assert.equal(out.pages[1].title, "https://example.com/b");
  assert.equal(out.truncated, true);
});

test("deepcrawl hands back a taskId while running, and resuming an unknown or failed task says so", async (t) => {
  DEEPCRAWL_POLLING.intervalMs = 1;
  DEEPCRAWL_POLLING.timeoutMs = 20;
  t.after(() => { DEEPCRAWL_POLLING.timeoutMs = 35_000; DEEPCRAWL_POLLING.intervalMs = 2_000; });
  let mode = "running";
  const f = await stub(t, (call) => {
    if (call.method === "POST") return json({ taskId: "t1" });
    if (mode === "missing") return json({}, 404);
    if (mode === "failed") return json({ taskId: "t1", status: "failed", error: "blocked" });
    return json({ taskId: "t1", status: "processing" });
  });
  const running = JSON.parse(await f.plugin.tool.deepcrawl.execute({ url: "https://example.com" }, context()));
  assert.equal(running.status, "running");
  assert.match(running.note, /"taskId": "t1"/);
  mode = "missing";
  const before = f.calls.length;
  await assert.rejects(f.plugin.tool.deepcrawl.execute({ taskId: "t1" }, context()), /not found/);
  assert.equal(f.calls.slice(before).every((call) => call.method === "GET"), true);
  mode = "failed";
  await assert.rejects(f.plugin.tool.deepcrawl.execute({ taskId: "t1" }, context()), /failed: blocked/);
});

test("deepcrawl's deadline counts the starting POST, so a slow start still hands back its taskId", async (t) => {
  DEEPCRAWL_POLLING.intervalMs = 5;
  DEEPCRAWL_POLLING.timeoutMs = 30;
  t.after(() => { DEEPCRAWL_POLLING.timeoutMs = 35_000; DEEPCRAWL_POLLING.intervalMs = 2_000; });
  const f = await stub(t, async (call) => {
    if (call.method === "POST") {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return json({ taskId: "slow" });
    }
    return json({ taskId: "slow", status: "processing" });
  });
  const out = JSON.parse(await f.plugin.tool.deepcrawl.execute({ url: "https://example.com" }, context()));
  assert.equal(out.status, "running");
  assert.equal(out.taskId, "slow");
  assert.equal(f.calls.length, 1); // no status poll once the start used up the time
});

test("blank values that would cost credits or poll nothing are refused before any request", async (t) => {
  const f = await stub(t, () => { throw new Error("must not fetch"); });
  await assert.rejects(f.plugin.tool.deepcrawl.execute({ taskId: "   " }, context()), /taskId must not be blank/);
  await assert.rejects(f.plugin.tool.crawl.execute({ url: "https://example.com", highlights: "  " }, context()), /highlights must not be blank/);
  await assert.rejects(f.plugin.tool.social.execute({ platform: "x", endpoint: "trends", woeid: 0 }, context()),
    (error) => error.message === "woeid must be an integer of at least 1.");
  await assert.rejects(f.plugin.tool.search.execute({ query: "q", maxResults: 0 }, context()), /maxResults must be an integer from 1 to 50\./);
  assert.equal(f.calls.length, 0);
});
