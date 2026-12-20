import test from "node:test";
import assert from "node:assert/strict";
import { createPlugin } from "../lib/plugin.mjs";
import { agentPolicy, configuration } from "../lib/config.mjs";
import { bankVerifier } from "../lib/banks.mjs";
import { CLOSE, OPEN, utf8Prefix } from "../lib/protocol.mjs";
import { createConversationStore, injected, userText } from "../lib/turns.mjs";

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
  const wrapped = `Hello\n\n${OPEN}\n[1] fact\n${CLOSE}\n\n[trailing plugin note]`;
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
