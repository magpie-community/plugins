import test from "node:test";
import assert from "node:assert/strict";
import { createPlugin } from "../lib/plugin.mjs";
import { agentPolicy, configuration } from "../lib/config.mjs";
import { bankVerifier } from "../lib/banks.mjs";
import { CLOSE, memoryBlock, OPEN, utf8Prefix } from "../lib/protocol.mjs";
import { conversationIdentity, createConversationStore, hash, injected, userText } from "../lib/turns.mjs";

const request = text => ({ messages: [{ role: "user", content: text }] });
const answer = { id: "chatcmpl-fixture", choices: [{ finish_reason: "stop", message: { content: "Final answer" } }] };
const context = extra => ({ origin: "local", agent: "claude", protocol: "chat",
  session: "session", success: true, state: {}, options: { agents: ["claude"] }, ...extra });

function stub({ result = query => query, service = null } = {}) {
  const calls = [];
  const events = [];
  const plugin = createPlugin({
    fetcher: async (url, init) => {
      const input = JSON.parse(init.body);
      calls.push(input);
      if (service) return await service(url, input);
      return url.endsWith("/recall")
        ? Response.json({ results: [{ text: await result(input.query) }] })
        : Response.json({ success: true, operation_id: input.operation_id });
    },
    observe: event => events.push(event)
  });
  return { plugin, calls, events };
}

test("anonymous option reuse respects nested mutation, invalid numbers and live native policy", async () => {
  const { plugin, calls, events } = stub();
  const options = { agent_mode: "manual", agent_policies: { claude: { recall: "gateway" } },
    recall_max_tokens: null };
  await plugin.onRequest(request("one"), context({ options }));
  await plugin.onRequest(request("two"), context({ options: structuredClone(options) }));
  const seen = () => events.filter(e => e.action === "request").map(e => e.revision);
  assert.equal(seen().length, 2);
  assert.equal(seen()[0], seen()[1]);
  await plugin.onRequest(request("invalid"), context({ options: { ...options, recall_max_tokens: NaN } }));
  assert.equal(events.at(-1).code, "invalid");
  await plugin.onRequest(request("three"), context({ options }));
  options.agent_policies.claude.recall = "off";
  await plugin.onRequest(request("four"), context({ options }));
  assert.notEqual(seen()[0], seen().at(-1));
  assert.deepEqual(calls.map(call => call.query), ["one", "two", "three"]);

  let owner = "active", reads = 0;
  const auto = createPlugin({ nativePolicy: () => ({ recall: owner }),
    fetcher: async () => { reads++; return Response.json({ results: [] }); } });
  for (owner of ["active", "inactive", "active"]) {
    await auto.onRequest(request(owner), context({ options: { agent_mode: "auto" } }));
  }
  assert.equal(reads, 1);
});

test("automatic ownership is evidence-based for all agents; legacy options preserve exact choices", () => {
  const legacy = configuration({ agents: ["dsh"] });
  assert.equal(agentPolicy(legacy, "dsh").recall.owner, "gateway");
  assert.equal(agentPolicy(legacy, "codex").recall.owner, "off");
  const auto = configuration({ capture: true, agent_mode: "auto" });
  for (const agent of ["dsh", "hermes", "opencode"]) {
    assert.equal(agentPolicy(auto, agent).recall.owner, "pending");
    assert.equal(agentPolicy(auto, agent, { recall: "inactive" }).recall.owner, "gateway");
    assert.equal(agentPolicy(auto, agent, { recall: "active", capture: "inactive" }).recall.owner, "native");
    assert.equal(agentPolicy(auto, agent, { recall: "active", capture: "inactive" }).capture.owner, "gateway");
  }
  const explicit = configuration({ agent_mode: "manual", agent_policies: { "Claude Code": { recall: "gateway", capture: "gateway" } } });
  assert.equal(agentPolicy(explicit, "claude", { recall: "active" }).recall.reason, "native-conflict");
  assert.equal(agentPolicy(explicit, "claude", { capture: "inactive" }).capture.reason, "capture-off");
  assert.equal(agentPolicy(explicit, "dsh").recall.owner, "off");
});

test("a tool continuation without a session or a warm cache does not recall again", async () => {
  const { plugin, calls } = stub();
  const extra = { session: undefined };
  await plugin.onRequest(request("New question"), context(extra));
  const body = request("New question");
  body.messages.push({ role: "assistant", tool_calls: [{ id: "fixture" }] }, { role: "tool", content: "done" },
    { role: "developer", content: "Use the tool results" });
  assert.equal(await plugin.onRequest(body, context(extra)), undefined);
  assert.equal(calls.length, 1);
});

test("trailing system and developer instructions preserve a new user turn", async () => {
  const { plugin, calls } = stub();
  for (const [protocol, field] of [["chat", "messages"], ["responses", "input"]]) {
    const body = { [field]: [
      { role: "user", content: "Find my preference" },
      { role: "developer", content: "Keep the answer short" },
      { role: "system", content: "Reply in Markdown" }
    ] };
    const result = await plugin.onRequest(body, context({ protocol, session: undefined }));
    assert.match(result[field][0].content, /\[1\] Find my preference/);
    assert.equal(result[field][1].content, "Keep the answer short");
  }
  assert.deepEqual(calls.map(call => call.query), ["Find my preference", "Find my preference"]);
});

test("changed effective queries and subagents do not reuse other recalled content", async () => {
  const { plugin, calls } = stub();
  await plugin.onRequest(request("same"), context({ query: "First" }));
  const changed = await plugin.onRequest(request("same"), context({ query: "Second" }));
  const worker = await plugin.onRequest(request("same"), context({ query: "Second", kind: "subagent" }));
  assert.deepEqual(calls.map(call => call.query), ["First", "Second", "Second"]);
  assert.match(changed.messages[0].content, /\[1\] Second/);
  assert.match(worker.messages[0].content, /\[1\] Second/);
});

test("a credential rotation isolates recall, retention and cooldown without exposing credentials in state", async t => {
  const env = process.env;
  process.env = { ...env, MAGPIE_HINDSIGHT_API_URL: "http://127.0.0.1:8888", MAGPIE_HINDSIGHT_API_KEY: "fixture-one" };
  t.after(() => { process.env = env; });
  const calls = [];
  const events = [];
  const plugin = createPlugin({
    fetcher: async (url, init) => {
      const body = JSON.parse(init.body);
      const auth = new Headers(init.headers).get("authorization");
      calls.push({ auth, body });
      if (body.query === "outage") return Response.json({}, { status: 429 });
      return body.items ? Response.json({ success: true })
        : Response.json({ results: [{ text: "result " + calls.length }] });
    },
    observe: event => events.push(event)
  });
  const options = { agents: ["claude"], capture: true, api_key_env: "MAGPIE_HINDSIGHT_API_KEY" };
  const first = context({ options });
  await plugin.onRequest(request("same"), first);
  assert.doesNotMatch(JSON.stringify(first.state), /api_key|fixture-one/);
  assert.equal(events[0].revision, hash(configuration(options)).slice(0, 12));
  process.env.MAGPIE_HINDSIGHT_API_KEY = "fixture-two";
  await plugin.onResponse(answer, first);
  const second = context({ options });
  const changed = await plugin.onRequest(request("same"), second);
  assert.match(changed.messages[0].content, /result 3/);
  await plugin.onResponse(answer, second);
  assert.deepEqual(calls.map(c => c.auth), ["Bearer fixture-one", "Bearer fixture-one", "Bearer fixture-two", "Bearer fixture-two"]);
  assert.notEqual(calls[1].body.operation_id, calls[3].body.operation_id);
  await plugin.onRequest(request("outage"), context({ options }));
  await plugin.onRequest(request("next"), context({ options }));
  assert.equal(calls.length, 5);
  process.env.MAGPIE_HINDSIGHT_API_KEY = "fixture-one";
  await plugin.onRequest(request("next"), context({ options }));
  assert.equal(calls.length, 6);
  assert.doesNotMatch(JSON.stringify(events), /fixture-one|fixture-two/);
});

test("keyless sessions retain the previous identity", () => {
  const ctx = context();
  const config = configuration(ctx.options);
  const original = hash([ctx.origin, ctx.protocol, undefined, undefined, ctx.agent,
    ctx.session, undefined, undefined, config.hindsight_api, config.bank, config.recall_max_tokens,
    config.recall_budget, config.recall_types, config.recall_tags_match, config.recall_prefer_observations,
    config.injection_max_bytes, config.recall_tags]);
  assert.equal(conversationIdentity(ctx, config), original);
  assert.equal(conversationIdentity(ctx, { ...config, api_key: "" }), original);
});

test("tool continuations retain only the cleaned query even without a successful gateway recall", async () => {
  for (const recall of ["native", "gateway"]) {
    const options = { capture: true, agent_mode: "manual", agent_policies: { claude: { recall, capture: "gateway" } } };
    const { plugin, calls } = stub({ service: (_url, body) => body.items
      ? Response.json({ success: true }) : Response.json({}, { status: 503 }) });
    const body = request("question with private attachment");
    await plugin.onRequest(body, context({ options, query: "clean question" }));
    const follow = structuredClone(body);
    follow.messages.push({ role: "assistant", tool_calls: [{ id: "fixture" }] }, { role: "tool", content: "private result" });
    const final = context({ options, query: "private result" });
    await plugin.onRequest(follow, final);
    await plugin.onResponse(answer, final);
    assert.equal(calls.at(-1).items[0].content, "User:\nclean question\n\nAssistant:\nFinal answer");
    assert.equal(calls.length, recall === "native" ? 1 : 2);
    // Query-only entries cannot suppress a later legitimate retry.
    await plugin.onRequest(body, context({ options, query: "clean question" }));
    assert.equal(calls.length, recall === "native" ? 1 : 3);
    const cold = context({ options, session: "unrelated", query: "private result" });
    await plugin.onRequest(follow, cold);
    assert.equal(cold.state.hindsight, undefined);
  }
});

test("literal tags survive while gateway blocks never feed back into recall or capture", async () => {
  const literal = `Explain ${OPEN}\n[1] example\n${CLOSE}`;
  const block = memoryBlock(["private fixture"], 128);
  assert.equal(injected({ text: literal }), false);
  assert.equal(userText(block + "\n" + literal + "\n" + block), literal);
  assert.equal(userText("question\n" + block.slice(0, -CLOSE.length)), "question");
  const { plugin, calls } = stub({ result: () => "private fixture" });
  const ctx = context({ options: { agents: ["claude"], capture: true }, query: literal });
  const raw = literal + "\nprivate attachment";
  const body = await plugin.onRequest(request(raw), ctx);
  assert.equal(calls[0].query, literal);
  assert.equal(body.messages[0].content, raw + "\n\n" + block);
  ctx.query = body.messages[0].content;
  await plugin.onRequest(body, ctx);
  await plugin.onResponse({ choices: [{ finish_reason: "stop", message: { content: "answer\n\n" + block } }] }, ctx);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].items[0].content, "User:\n" + literal + "\n\nAssistant:\nanswer");
});

test("cancelling the first waiter leaves its shared recall alive", async () => {
  let complete;
  const { plugin, calls } = stub({ result: query => new Promise(resolve => { complete = () => resolve(query); }) });
  const cancel = new AbortController();
  const first = plugin.onRequest(request("Need memory"), context({ signal: cancel.signal }));
  const second = plugin.onRequest(request("Need memory"), context());
  cancel.abort();
  assert.equal(await first, undefined);
  complete();
  assert.match((await second).messages[0].content, /Need memory/);
  assert.equal(calls.length, 1);
});

test("long UTF-8 conversations retain the current turn within one whole-request budget", async () => {
  const { plugin } = stub({ result: query => query + " " + "记".repeat(150) });
  const history = [];
  for (let i = 0; i < 12; i++) {
    history.push({ role: "user", content: "turn " + i });
    const original = structuredClone(history);
    const options = { agents: ["claude"], injection_max_bytes: 1100 };
    const changed = await plugin.onRequest({ messages: original }, context({ options }));
    assert.ok(changed.messages.at(-1).content.includes(OPEN));
    assert.doesNotMatch(changed.messages.at(-1).content, /\uFFFD/);
    assert.ok(Buffer.byteLength(JSON.stringify(changed.messages)) - Buffer.byteLength(JSON.stringify(history)) <= 1110);
    const continued = structuredClone(history).concat([{ role: "assistant", tool_calls: [{ id: "tool" }] }, { role: "tool", content: "done" }]);
    await plugin.onRequest({ messages: continued }, context({ options }));
    assert.deepEqual(continued.slice(0, history.length), changed.messages);
    history.push({ role: "assistant", content: "completed" });
  }
});

test("stateless histories recall the latest question once per request without replaying earlier users or capturing tools", async () => {
  const { plugin, calls } = stub();
  const extra = { session: undefined, options: { agents: ["claude"], capture: true } };
  const history = Array.from({ length: 192 }, (_, i) => ({ role: "user", content: "old " + i }));
  for (let i = 0; i < 2; i++) {
    const body = { messages: [...history, ...request("visible").messages] };
    const run = context({ ...extra, query: "clean " + i });
    await plugin.onRequest(body, run);
    assert.ok(body.messages.at(-1).content.includes("clean " + i));
    assert.ok(history.every((msg, n) => msg.content === "old " + n));
    await plugin.onResponse({ ...answer, id: "final-" + i }, run);
  }
  const follow = { messages: [...history, { role: "tool", content: "secret tool output", tool_call_id: "gone" }] };
  const run = context({ ...extra, query: "secret tool output" });
  assert.equal(await plugin.onRequest(follow, run), undefined);
  await plugin.onResponse({ ...answer, id: "unmatched" }, run);
  assert.deepEqual(calls.filter(x => x.query).map(x => x.query), ["clean 0", "clean 1"]);
  assert.deepEqual(calls.filter(x => x.items).map(x => x.items[0].content),
    ["User:\nclean 0\n\nAssistant:\nFinal answer", "User:\nclean 1\n\nAssistant:\nFinal answer"]);
});

test("a repeated final callback enqueues one stable async operation, including stateless reply IDs", async () => {
  const { plugin, calls, events } = stub();
  const options = { agents: ["claude"], capture: true };
  const run = context({ session: undefined, options });
  await plugin.onRequest(request("Capture this"), run);
  await Promise.all([plugin.onResponse(answer, run), plugin.onResponse(answer, run)]);
  const writes = calls.filter(input => input.items);
  assert.equal(writes.length, 1);
  assert.match(writes[0].operation_id, /^[a-f0-9-]{36}$/);
  assert.equal(events.find(event => event.code === "submitted").operation, writes[0].operation_id);
  assert.ok(events.some(event => event.code === "duplicate"));
  assert.ok(!events.some(event => event.code === "completed"));
});

test("cooldown avoids serial delays during an outage and a short host budget avoids dispatch", async () => {
  const { plugin, calls, events } = stub({ service: () => Response.json({}, { status: 503 }) });
  for (let i = 0; i < 6; i++) assert.equal(await plugin.onRequest(request("new " + i), context()), undefined);
  assert.equal(calls.length, 3);
  assert.ok(events.some(event => event.code === "cooldown"));
  const budget = stub();
  await budget.plugin.onRequest(request("short budget"), context({ options: { agents: ["claude"], gatewayTimeoutMs: 200 } }));
  assert.equal(budget.calls.length, 0);
  assert.ok(budget.events.some(event => event.code === "budget"));
});

test("tags are optional and a scoped request uses the same tags for recall and retain", async () => {
  const { plugin, calls } = stub();
  const run = context({ options: { agents: ["claude"], capture: true, recall_tags: ["project:fixture"] } });
  await plugin.onRequest(request("for this workspace"), run);
  await plugin.onResponse(answer, run);
  assert.deepEqual(calls[0].tags, ["project:fixture"]);
  assert.equal(calls[0].tags_match, "any_strict");
  assert.deepEqual(calls[1].items[0].tags, calls[0].tags);
});

test("the hook injects and captures a synthetic final answer in all four wire formats", async () => {
  const text = "Find this fixture memory";
  const fixtures = {
    chat: [request(text), answer],
    responses: [{ input: [{ role: "user", content: [{ type: "input_text", text }] }] },
      { id: "resp_fixture", status: "completed", output_text: "Final answer" }],
    anthropic: [{ messages: [{ role: "user", content: [{ type: "text", text }] }] },
      { id: "msg_fixture", stop_reason: "end_turn", content: [{ type: "text", text: "Final answer" }] }],
    gemini: [{ contents: [{ role: "user", parts: [{ text }] }] },
      { responseId: "gem_fixture", candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Final answer" }] } }] }]
  };
  for (const [protocol, [body, reply]] of Object.entries(fixtures)) {
    const { plugin, calls } = stub({ result: () => "fixture recall marker" });
    const run = context({ protocol, options: { agents: ["claude"], capture: true } });
    assert.match(JSON.stringify(await plugin.onRequest(body, run)), /fixture recall marker/);
    await plugin.onResponse(reply, run);
    assert.equal(calls[0].query, text);
    assert.match(calls[1].items[0].content, /Final answer/);
    assert.equal(calls[1].items[0].metadata.protocol, protocol);
  }
});

test("agents can inherit or explicitly select an existing bank for both recall and capture", async () => {
  const calls = [];
  const catalog = [];
  const plugin = createPlugin({
    checkBank: bankVerifier({ fetcher: async url => {
      const id = new URL(url).searchParams.get("q");
      catalog.push(id);
      return Response.json({ banks: ["hermes", "fixture-bank"].includes(id) ? [{ bank_id: id }] : [] });
    } }),
    fetcher: async (url, init) => {
      calls.push(url);
      return url.endsWith("/recall") ? Response.json({ results: [{ text: "fixture context" }] })
        : Response.json({ success: true, operation_id: JSON.parse(init.body).operation_id });
    }
  });
  const options = { agent_mode: "manual", capture: true, agent_policies: {
    claude: { recall: "gateway", capture: "gateway", bank: "fixture-bank" },
    codex: { recall: "gateway", capture: "gateway" },
    dsh: { recall: "gateway", capture: "gateway", bank: "missing-bank" }
  } };
  for (const agent of ["claude", "codex", "dsh"]) {
    const run = context({ agent, options });
    await plugin.onRequest(request("question"), run);
    await plugin.onResponse(answer, run);
  }
  assert.deepEqual(catalog, ["fixture-bank", "hermes", "missing-bank"]);
  assert.deepEqual(calls.map(url => url.split("/banks/")[1]), [
    "fixture-bank/memories/recall", "fixture-bank/memories", "hermes/memories/recall", "hermes/memories"
  ]);
});

test("slow verification of an override respects the recall budget and leaves the request intact", async () => {
  const events = [];
  let finishVerification;
  let recalls = 0;
  const keepAlive = setTimeout(() => {}, 2000);
  try {
    const plugin = createPlugin({
      checkBank: () => new Promise(resolve => { finishVerification = resolve; }),
      fetcher: async () => { recalls++; return Response.json({ results: [{ text: "unexpected" }] }); },
      observe: event => events.push(event)
    });
    const body = request("question");
    const options = { agent_mode: "manual", gatewayTimeoutMs: 250, agent_policies: {
      claude: { recall: "gateway", bank: "slow-bank" }
    } };
    assert.equal(await plugin.onRequest(body, context({ options })), undefined);
    assert.deepEqual(body, request("question"));
    assert.equal(events.at(-1).code, "timeout");
    finishVerification(true);
    assert.equal(recalls, 0);
  } finally { clearTimeout(keepAlive); }
});

test("native recall and retain parity parameters pass through and bust cache on change", async () => {
  const { plugin, calls } = stub();
  const baseOpts = {
    agents: ["claude"], capture: true,
    recall_budget: "mid",
    recall_types: ["observation", "experience"],
    recall_prefer_observations: true,
    recall_tags: ["proj:a"],
    recall_tags_match: "all_strict",
    retain_observation_scopes: "shared"
  };
  const run = context({ options: baseOpts });
  await plugin.onRequest(request("parity check"), run);
  await plugin.onResponse(answer, run);
  assert.equal(calls[0].budget, "mid");
  assert.deepEqual(calls[0].types, ["observation", "experience"]);
  assert.equal(calls[0].prefer_observations, true);
  assert.deepEqual(calls[0].tags, ["proj:a"]);
  assert.equal(calls[0].tags_match, "all_strict");
  assert.equal(calls[1].items[0].observation_scopes, "shared");
  assert.ok(typeof calls[1].items[0].timestamp === "string" && calls[1].items[0].timestamp.includes("T"));

  // Changing recall_budget must not reuse the previous turn cache.
  await plugin.onRequest(request("parity check"), context({ options: { ...baseOpts, recall_budget: "high" } }));
  assert.equal(calls.filter(c => c.query === "parity check").length, 2);
  assert.equal(calls[2].budget, "high");
});

test("edge cases: null body, utf8Prefix bounds/surrogates, trailing-text injection, and transient bankVerifier", async () => {
  const { plugin } = stub();
  assert.equal(await plugin.onRequest(null, context()), undefined);
  assert.equal(await plugin.onRequest([], context()), undefined);

  // utf8Prefix handles <= 0 and emoji surrogate pairs without producing replacement characters.
  assert.equal(utf8Prefix("hello", 0), "");
  assert.equal(utf8Prefix("hello", -10), "");
  const emojis = "😀😃😄😁😆";
  const cut = utf8Prefix(emojis, 6);
  assert.equal(cut, "😀");
  assert.ok(!cut.includes("\uFFFD"));

  // userText / injected detects wrapped blocks even when trailing text is appended after </hindsight-memories>.
  const wrapped = `Hello\n\n${memoryBlock(["fact"], 128)}\n\n[trailing plugin note]`;
  assert.equal(injected({ text: wrapped }), true);
  assert.equal(userText(wrapped), "Hello\n\n[trailing plugin note]");

  // Transient bankVerifier failure must not poison negative cache.
  let attempts = 0;
  const verify = bankVerifier({
    fetcher: async () => {
      attempts++;
      if (attempts === 1) throw new Error("network blip");
      return Response.json({ banks: [{ bank_id: "hermes" }], total: 1 });
    }
  });
  const cfg = configuration();
  assert.equal(await verify(cfg), false);
  assert.equal(await verify(cfg), true);
  assert.equal(attempts, 2);
});

test("conversation cache sweeps expired entries and preserves the active conversation under pressure", () => {
  let now = 1000;
  const store = createConversationStore({ maxBytes: 1200, clock: () => now });
  const cfg = configuration();
  const c1 = store({ session: "s1" }, cfg);
  c1.set("k1", { query: "q1", text: "a".repeat(500) }, 500);
  // Advance past expiry; c2 should sweep expired c1 cleanly.
  now += 1000;
  const c2 = store({ session: "s2" }, cfg);
  c2.set("k2", { query: "q2", text: "b".repeat(500) }, 5000);
  assert.equal(c1.get("k1"), undefined);
  assert.equal(c2.get("k2")?.query, "q2");

  // Single conversation exceeding maxBytes sheds older entries inside itself instead of self-evicting its own handle.
  c2.set("k3", { query: "q3", text: "c".repeat(600) }, 5000);
  assert.equal(c2.get("k3")?.query, "q3");
  assert.equal(c2.get("k2"), undefined);
});

test("a late operation cannot displace a replacement conversation at the 64-session limit", () => {
  const store = createConversationStore();
  const cache = session => store({ session }, configuration());
  const first = cache("0");
  first.set("id", { query: "expired" });
  for (let i = 1; i <= 64; i++) cache(String(i)).set("id", { query: "active" });
  assert.equal(cache("64").get("id").query, "active");
  cache("0").set("id", { query: "replacement" });
  first.set("id", { query: "late" });
  assert.equal(cache("0").get("id").query, "replacement");
});
