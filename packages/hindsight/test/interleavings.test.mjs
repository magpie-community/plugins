import test from "node:test";
import assert from "node:assert/strict";
import { createPlugin } from "../lib/plugin.mjs";
import { createConversationStore } from "../lib/turns.mjs";

const user = content => ({ role: "user", content });
const question = user("identical wire with attachment");
const summary = { role: "system", content: "summary of removed turns" };
const results = ids => [
  { role: "assistant", tool_calls: ids.map(id => ({ id })) },
  ...ids.map(tool_call_id => ({ role: "tool", tool_call_id, content: "private output" }))
];
const call = (...ids) => ({ choices: [{ finish_reason: "tool_calls", message: results(ids)[0] }] });
const answer = { id: "final", choices: [{ finish_reason: "stop", message: { content: "answer" } }] };
const hit = text => Response.json({ results: [{ text }] });

function fixture(fetcher, options = {}) {
  const writes = [];
  const plugin = createPlugin({ fetcher: async (_url, init) => {
    const body = JSON.parse(init.body);
    const authorization = new Headers(init.headers).get("authorization");
    if (body.items) {
      writes.push([authorization, body.items[0].content]);
      return Response.json({ success: true });
    }
    return fetcher(body.query, authorization);
  } });
  async function send(messages, query, signal) {
    const ctx = { origin: "local", agent: "claude", session: "same", protocol: "chat", state: {},
      options: { agents: ["claude"], capture: true, ...options }, success: true, query, signal };
    const body = structuredClone({ messages });
    const changed = await plugin.onRequest(body, ctx);
    return { changed, capture: ctx.state.hindsight?.query, reply: reply => plugin.onResponse(reply, ctx) };
  }
  return { send, writes };
}

test("compacted parallel tools cannot take an unrelated unbound prompt after a credential switch", async () => {
  const original = process.env;
  const reads = [];
  const { send, writes } = fixture((query, auth) => {
    reads.push([auth, query]);
    return hit("recalled " + query);
  }, { api_key_env: "MAGPIE_HINDSIGHT_API_KEY" });
  try {
    process.env = { MAGPIE_HINDSIGHT_API_URL: "http://127.0.0.1:8888", MAGPIE_HINDSIGHT_API_KEY: "fixture-B" };
    await send([question], "unrelated B");
    process.env.MAGPIE_HINDSIGHT_API_KEY = "fixture-A";
    const earlier = await send([question], "first A");
    const latest = await send([question, { role: "assistant", content: "ok" }, question], "second A");
    await latest.reply(call("b1", "b2"));
    await earlier.reply(call("a1", "a2"));
    const compacted = [summary, question, ...results(["b2", "b1"])];
    process.env.MAGPIE_HINDSIGHT_API_KEY = "fixture-B";
    const wrong = await send(compacted, "private output");
    await wrong.reply(answer);
    assert.equal(wrong.capture, undefined);
    assert.equal(wrong.changed, undefined);
    assert.deepEqual(writes, []);
    process.env.MAGPIE_HINDSIGHT_API_KEY = "fixture-A";
    const restored = await send(compacted, "private output");
    assert.equal(restored.capture, "second A");
    assert.match(restored.changed.messages[1].content, /recalled second A/);
    process.env.MAGPIE_HINDSIGHT_API_KEY = "fixture-B";
    await restored.reply(answer);
    assert.deepEqual(writes, [["Bearer fixture-A", "User:\nsecond A\n\nAssistant:\nanswer"]]);
    assert.deepEqual(reads, [["Bearer fixture-B", "unrelated B"], ["Bearer fixture-A", "first A"], ["Bearer fixture-A", "second A"]]);
  } finally {
    process.env = original;
  }
});

test("pre-cancelled replacements cannot displace a live tool binding during a 429 cooldown", async () => {
  const reads = [];
  const { send, writes } = fixture(query => {
    reads.push(query);
    return query === "limit" ? Response.json({}, { status: 429 }) : hit(query);
  });
  const live = await send([question], "live");
  await live.reply(call("active"));
  await send([user("different")], "limit");
  const cancelled = await send([question], "cancelled", AbortSignal.abort());
  const continued = await send([question, ...results(["active"])], "private output");
  await continued.reply(answer);
  assert.equal(continued.capture, "live");
  assert.match(continued.changed.messages[0].content, /\[1\] live/);
  assert.equal(cancelled.capture, undefined);
  assert.equal(cancelled.changed, undefined);
  assert.deepEqual(writes, [[null, "User:\nlive\n\nAssistant:\nanswer"]]);
  assert.deepEqual(reads, ["live", "limit"]);
});

test("cancelled waiters and an old failure cannot replace a successful post-429 probe", async () => {
  const originalNow = Date.now;
  let now = originalNow();
  const pending = new Map();
  const reads = [];
  const { send } = fixture(query => {
    reads.push(query);
    if (query === "limit") return Response.json({}, { status: 429 });
    if (query === "old" || query === "probe") return new Promise(resolve => pending.set(query, resolve));
    return hit(query);
  });
  try {
    Date.now = () => now;
    const cancel = new AbortController();
    const old = send([question], "old", cancel.signal);
    const survivor = send([question], "old");
    cancel.abort();
    assert.equal((await old).changed, undefined);
    await send([user("other")], "limit");
    now += 15000;
    const controller = new AbortController();
    const probe = send([question], "probe", controller.signal);
    const sharing = send([question], "probe");
    controller.abort();
    assert.equal((await probe).changed, undefined);
    pending.get("probe")(hit("recovered"));
    const recovered = await sharing;
    assert.match(recovered.changed.messages[0].content, /recovered/);
    await recovered.reply(call("confirmed"));
    pending.get("old")(Response.json({}, { status: 429 }));
    await survivor;
    const continued = await send([question, ...results(["confirmed"])], "tool");
    assert.equal(continued.capture, "probe");
    assert.equal(continued.changed.messages[0].content, recovered.changed.messages[0].content);
    assert.ok((await send([user("fresh")], "fresh")).changed);
    assert.deepEqual(reads, ["old", "limit", "probe", "fresh"]);
  } finally {
    Date.now = originalNow;
  }
});

test("expired recent entries cannot displace a live older entry within the sweep interval", () => {
  let now = 0;
  const cache = createConversationStore({ maxBytes: 512, clock: () => now })({ session: "tiny" }, {});
  cache.set("old", {});
  const hot = {};
  cache.set("hot", hot);
  cache.set("short", {}, 5);
  assert.equal(cache.get("old"), undefined);
  now = 6;
  cache.set("fresh", {});
  assert.equal(cache.get("hot"), hot);
  assert.equal(cache.get("short"), undefined);
  assert.ok(cache.get("fresh"));
});

test("an unknown call after successful compaction cannot reuse the older ambiguous unbound prompt", async () => {
  const { send, writes } = fixture(hit);
  await send([question], "unbound");
  const newer = await send([question, { role: "assistant", content: "ok" }, question], "bound");
  await newer.reply(call("known"));
  const compressed = id => send([summary, question, ...results([id])], "private output");
  const restored = await compressed("known");
  assert.equal(restored.capture, "bound");
  const unknown = await compressed("unknown");
  await unknown.reply(answer);
  assert.equal(unknown.capture, undefined);
  assert.equal(unknown.changed, undefined);
  assert.deepEqual(writes, []);
  assert.equal((await compressed("known")).capture, "bound");
});

test("missing tool IDs before recovery cannot attach an older unbound occurrence of a repeated prompt", async () => {
  const { send, writes } = fixture(hit);
  await send([question], "earlier");
  const second = await send([question, { role: "assistant", content: "ok" }, question], "current");
  await second.reply(call("current-id"));
  for (const id of [undefined, "does-not-match"]) {
    const wrong = await send([summary, question, ...results([id])], "private output");
    await wrong.reply(answer);
    assert.equal(wrong.capture, undefined);
    assert.equal(wrong.changed, undefined);
  }
  assert.deepEqual(writes, []);
  const recovered = await send([summary, question, ...results(["current-id"])]);
  assert.equal(recovered.capture, "current");
  assert.match(recovered.changed.messages[1].content, /current/);
});
