import assert from "node:assert/strict";
import test from "node:test";
import { V0Plugin } from "./opencode.mjs";
import { chatFetch } from "./chat.mjs";

const input = (body) => ({
  method: "POST",
  body: JSON.stringify({ model: "v0-max", messages: [{ role: "user", content: "Hi" }], ...body }),
});
const url = "https://api.v0.dev/v1/chat/completions";
const answer = { id: "chat_1", messages: [
  { role: "user", content: "Hi" },
  { role: "assistant", content: "OK", finishReason: "stop" },
] };

test("registers the four v0 models and API key sign-in", async () => {
  const plugin = await V0Plugin();
  const config = {};
  await plugin.config(config);
  assert.deepEqual(Object.keys(config.provider.v0.models), ["v0-mini", "v0-pro", "v0-max", "v0-max-fast"]);
  assert.equal(plugin.auth.methods[0].type, "api");
});

test("creates a private chat and returns only the assistant answer", async () => {
  const signal = new AbortController().signal;
  const response = await chatFetch("test-key", async (target, options) => {
    assert.equal(target, "https://api.v0.dev/v1/chats");
    assert.equal(options.headers.authorization, "Bearer test-key");
    assert.equal(options.redirect, "error");
    assert.equal(options.signal, signal);
    assert.deepEqual(JSON.parse(options.body), {
      privacy: "private", modelConfiguration: { modelId: "v0-max" },
      message: '[{"role":"system","content":"Be concise"},{"role":"user","content":"Hi"}]',
    });
    return Response.json(answer);
  })(url, { ...input({ messages: [{ role: "system", content: "Be concise" }, { role: "user", content: "Hi" }] }), signal });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).choices, [
    { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
  ]);
});

test("returns completed text in Chat Completions SSE when requested", async () => {
  const response = await chatFetch("key", async () => Response.json(answer))(url, input({ stream: true }));
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const events = (await response.text()).trim().split("\n\n").map((e) => e.slice(6));
  assert.equal(JSON.parse(events[0]).choices[0].delta.content, "OK");
  assert.equal(JSON.parse(events[1]).choices[0].finish_reason, "stop");
  assert.equal(events[2], "[DONE]");
});

test("rejects unsupported inputs and preserves the vendor status", async () => {
  let calls = 0;
  const proxy = chatFetch("key", async () => {
    calls++;
    return new Response(null, { status: 429, headers: { "retry-after": "10" } });
  });
  assert.equal((await proxy(url, input({ model: "unknown" }))).status, 400);
  assert.equal((await proxy(url, input({ tool_choice: "required" }))).status, 400);
  assert.equal((await proxy(url, input({ messages: [{ role: "user", content: [{ type: "image_url" }] }] }))).status, 400);
  assert.equal((await proxy("https://example.com/v1/chat/completions", input())).status, 404);
  assert.equal(calls, 0);
  const response = await proxy(url, input());
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "10");
  assert.equal(calls, 1);
});

test("reports monthly and gift credits as separate quota windows", async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.v0.dev/v1/user/billing");
    assert.equal(options.headers.Authorization, "Bearer test-key");
    return Response.json({ billingType: "token", data: {
      plan: "premium", role: "owner",
      balance: { remaining: 12, total: 20 },
      billingCycle: { start: 1796083200, end: 1798761600 },
      onDemand: { balance: 4, blocks: [
        { effectiveDate: 946684800000, originalBalance: 1, currentBalance: 1, expirationDate: 978307200000 },
        { effectiveDate: 946684800000, originalBalance: 1, currentBalance: 0, expirationDate: 4102444800000 },
        { effectiveDate: 946684800000, originalBalance: 3, currentBalance: 2 },
        { effectiveDate: 946684800000, originalBalance: 3, currentBalance: 1, expirationDate: 4133980800000 },
        { effectiveDate: 946684800000, originalBalance: 2, currentBalance: 1, expirationDate: 4165516800000 },
      ] },
    } });
  };
  const plugin = await V0Plugin();
  const result = await plugin.auth.usage(async () => ({ type: "api", key: "test-key" }));
  assert.equal(result.balance, "$12.00");
  assert.equal(result.windows[1].runsOut, 1);
  assert.deepEqual(result.windows.map(({ name, display, resetsAt, runsOutAt, aside }) =>
    ({ name, display, resetsAt, runsOutAt, aside })), [
    { name: "Monthly credits", display: "$12.00 / $20.00 remaining",
      resetsAt: "2027-01-01T00:00:00.000Z", runsOutAt: undefined, aside: true },
    { name: "Gift credits", display: "$4.00 / $9.00 remaining · Next expiration 2101-01-01 00:00 UTC",
      resetsAt: undefined, runsOutAt: "2101-01-01T00:00:00.000Z", aside: true },
  ]);
});

test("omits the Gift total and expiration when all grants expired", async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => Response.json({ billingType: "token", data: {
    plan: "premium", role: "owner",
    balance: { remaining: 12, total: 20 },
    billingCycle: { start: 1796083200, end: 1798761600 },
    onDemand: { balance: 0, blocks: [
      { effectiveDate: 946684800000, originalBalance: 5, currentBalance: 0, expirationDate: 978307200000 },
    ] },
  } });
  const plugin = await V0Plugin();
  const result = await plugin.auth.usage(async () => ({ type: "api", key: "test-key" }));
  assert.deepEqual(result.windows[1], {
    name: "Gift credits", display: "$0.00 remaining", aside: true,
  });
});

test("omits the Gift total when the reported balance exceeds unexpired grants", async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => Response.json({ billingType: "token", data: {
    plan: "premium", role: "owner",
    balance: { remaining: 12, total: 20 },
    billingCycle: { start: 1796083200, end: 1798761600 },
    onDemand: { balance: 8, blocks: [
      { effectiveDate: 946684800000, originalBalance: 5, currentBalance: 5, expirationDate: 978307200000 },
      { effectiveDate: 946684800000, originalBalance: 3, currentBalance: 3, expirationDate: 4102444800000 },
    ] },
  } });
  const plugin = await V0Plugin();
  const result = await plugin.auth.usage(async () => ({ type: "api", key: "test-key" }));
  assert.deepEqual(result.windows[1], {
    name: "Gift credits",
    display: "$8.00 remaining · Next expiration 2100-01-01 00:00 UTC",
    runsOutAt: "2100-01-01T00:00:00.000Z", runsOut: 3, unit: "USD", aside: true,
  });
});

test("shows the Gift total when the balance and grant sum display the same amount", async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => Response.json({ billingType: "token", data: {
    plan: "premium", role: "owner",
    balance: { remaining: 12, total: 20 },
    billingCycle: { start: 1796083200, end: 1798761600 },
    onDemand: { balance: 0.90, blocks: [
      { effectiveDate: 946684800000, originalBalance: 0.30, currentBalance: 0.30 },
      { effectiveDate: 946684800000, originalBalance: 0.60, currentBalance: 0.60 },
    ] },
  } });
  const plugin = await V0Plugin();
  const result = await plugin.auth.usage(async () => ({ type: "api", key: "test-key" }));
  assert.equal(result.windows[1].display, "$0.90 / $0.90 remaining");
});

test("supports the legacy billing shape without inventing Gift credits", async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => Response.json({
    billingType: "legacy", data: { remaining: 0, limit: 20 },
  });
  const plugin = await V0Plugin();
  const result = await plugin.auth.usage(async () => ({ type: "api", key: "test-key" }));
  assert.equal(result.balance, "0");
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].used, 100);
  assert.equal(result.windows[0].display, "0 / 20 remaining");
  assert.equal("resetsAt" in result.windows[0], false);
});

test("reports unavailable billing without displaying a zero balance", async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  const plugin = await V0Plugin();
  const auth = async () => ({ type: "api", key: "test-key" });

  globalThis.fetch = async () => new Response("upstream unavailable", { status: 503 });
  assert.deepEqual(await plugin.auth.usage(auth), { plan: "Vercel v0", error: "v0 billing HTTP 503" });

  globalThis.fetch = async () => Response.json({
    billingType: "legacy", data: { limit: 20 },
  });
  assert.deepEqual(await plugin.auth.usage(auth), { plan: "Vercel v0", error: "Unable to read v0 billing" });
  globalThis.fetch = async () => Response.json({
    billingType: "legacy", data: { remaining: 21, limit: 20 },
  });
  assert.deepEqual(await plugin.auth.usage(auth), { plan: "Vercel v0", error: "Unable to read v0 billing" });
});
