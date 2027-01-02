import test from "node:test";
import assert from "node:assert/strict";
import { createPlugin } from "../lib/plugin.mjs";
import { memoryBlock, OPEN } from "../lib/protocol.mjs";
import { createConversationStore, hash, historyText, turnKeys, userText } from "../lib/turns.mjs";
import { createHash } from "node:crypto";

const user = content => ({ role: "user", content });
const summary = { role: "system", content: "summary of removed messages" };
const prefix = [user("earlier question"), { role: "assistant", content: "earlier response" }];
const current = user("question with private attachment");
const tool = id => [{ role: "assistant", tool_calls: [{ id }] }, { role: "tool", tool_call_id: id, content: "tool output" }];
const toolReply = { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "tc-1" }] } }] };
const answer = { id: "final", choices: [{ finish_reason: "stop", message: { content: "answer" } }] };
const compact = { type: "compaction", encrypted_content: "opaque" };

function fixture(options = {}, result = q => "memory " + q) {
  const reads = [], writes = [];
  const plugin = createPlugin({ fetcher: async (url, init) => {
    const payload = JSON.parse(init.body);
    if (url.endsWith("/recall")) {
      reads.push(payload.query);
      return Response.json({ results: [{ text: result(payload.query) }] });
    }
    writes.push(payload);
    return Response.json({ success: true });
  } });
  async function send(body, extra = {}) {
    const ctx = { protocol: "chat", origin: "local", agent: "claude", session: "current", state: {},
      options: { agents: ["claude"], capture: true, ...options }, success: true, ...extra };
    const wire = structuredClone(body);
    await plugin.onRequest(wire, ctx);
    return { wire, ctx, reply: msg => plugin.onResponse(msg, ctx) };
  }
  return { reads, writes, send };
}

test("dropping history mid-tool restores only the linked prompt, then full history is stable again", async () => {
  const { reads, writes, send } = fixture();
  await send({ messages: [prefix[0]] });
  const first = await send({ messages: [...prefix, current] }, { query: "clean" });
  await first.reply(toolReply);
  const question = first.wire.messages.at(-1);
  for (const before of [[], [summary], [user("synthetic summary"), summary]]) {
    const next = await send({ messages: [...before, current, ...tool("tc-1")] }, { query: "tool output" });
    assert.deepEqual(next.wire.messages, [...before, question, ...tool("tc-1")]);
    assert.equal(next.ctx.state.hindsight.query, "clean");
    await next.reply(answer);
  }
  const restored = await send({ messages: [...prefix, current, ...tool("tc-1")] });
  assert.deepEqual(restored.wire.messages.slice(0, prefix.length + 1), first.wire.messages);
  await restored.reply(answer);
  assert.deepEqual(reads, ["earlier question", "clean"]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].items[0].content, "User:\nclean\n\nAssistant:\nanswer");
  await send({ messages: [summary, current] }, { query: "new question" });
  assert.deepEqual(reads, ["earlier question", "clean", "new question"]);
});

test("a tool link cannot reattach memory to a summary, another call, another agent or another session", async () => {
  const { reads, writes, send } = fixture();
  const first = await send({ messages: [...prefix, current] }, { query: "clean" });
  await first.reply(toolReply);
  for (const [turn, id, extra] of [[user("summary"), "tc-1"], [current, "unknown"],
    [current, "tc-1", { session: "other" }], [current, "tc-1", { kind: "subagent" }],
    [current, "tc-1", { options: { bank: "another", agents: ["claude"], capture: true } }]]) {
    const body = { messages: [summary, turn, ...tool(id)] };
    const next = await send(body, extra);
    assert.deepEqual(next.wire, body);
    assert.equal(next.ctx.state.hindsight, undefined);
    await next.reply(answer);
  }
  assert.deepEqual(reads, ["clean"]);
  assert.equal(writes.length, 0);
});

test("recovery honors capture-only and recall-only policies independently", async () => {
  for (const capture of [false, true]) {
    const options = { capture, agent_mode: "manual", agent_policies: {
      claude: { recall: capture ? "native" : "gateway", capture: "gateway" }
    } };
    const { reads, writes, send } = fixture(options);
    const first = await send({ messages: [...prefix, current] }, { query: "clean" });
    await first.reply(toolReply);
    const next = await send({ messages: [current, ...tool("tc-1")] });
    assert.equal(next.wire.messages[0].content.includes(OPEN), !capture);
    await next.reply(answer);
    assert.equal(reads.length, capture ? 0 : 1);
    assert.equal(writes.length, capture ? 1 : 0);
    if (capture) assert.doesNotMatch(JSON.stringify(writes), /attachment|tool output/);
  }
});

test("a replaced query and a different tool ID cannot inherit the same visible text's old binding", async () => {
  const { reads, writes, send } = fixture();
  const first = await send({ messages: [current] }, { query: "first clean question" });
  await first.reply(toolReply);
  const second = await send({ messages: [current] }, { query: "second clean question" });
  await second.reply({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "tc-2" }] } }] });
  for (const id of ["tc-1", "unknown", "tc-2"]) {
    const next = await send({ messages: [current, ...tool(id)] }, { query: "private result" });
    assert.equal(next.wire.messages[0].content.includes(OPEN), id === "tc-2");
    await next.reply(answer);
  }
  assert.deepEqual(reads, ["first clean question", "second clean question"]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].items[0].content, "User:\nsecond clean question\n\nAssistant:\nanswer");
});

test("Anthropic and Gemini tool result identifiers survive truncated history without forwarding tool content", async () => {
  for (const protocol of ["anthropic", "gemini"]) {
    const { send, reads, writes } = fixture();
    const gemini = protocol === "gemini";
    const field = gemini ? "contents" : "messages";
    const question = text => gemini ? { role: "user", parts: [{ text }] } : user(text);
    const raw = question("private attachment");
    const first = await send({ [field]: [question("old"), raw] }, { protocol, query: "clean" });
    await first.reply(gemini
      ? { candidates: [{ content: { parts: [{ functionCall: { id: "a" } }] } }] }
      : { stop_reason: "tool_use", content: [{ type: "tool_use", id: "a" }] });
    const output = gemini ? { role: "user", parts: [{ functionResponse: { id: "a", response: "private" } }] }
      : { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "private" }] };
    const next = await send({ [field]: [raw, output] }, { protocol, query: "private" });
    assert.deepEqual(next.wire[field], [first.wire[field][1], output]);
    await next.reply(gemini
      ? { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "answer" }] } }] }
      : { stop_reason: "end_turn", content: [{ type: "text", text: "answer" }] });
    assert.deepEqual(reads, ["clean"]);
    assert.equal(writes[0].items[0].content, "User:\nclean\n\nAssistant:\nanswer");
  }
});

test("an explicitly empty cleaned query does not fall back to private attachments", async () => {
  const { reads, writes, send } = fixture();
  for (const query of ["", "   ", memoryBlock(["injected only"], 128)]) {
    const next = await send({ messages: [current] }, { query });
    assert.deepEqual(next.wire.messages, [current]);
    await next.reply(answer);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
});

test("Responses compaction keeps the old prefix untouched and correlates incremental results by ID", async () => {
  const { reads, writes, send } = fixture();
  const extra = { protocol: "responses", query: "clean" };
  const first = await send({ input: [current] }, extra);
  await first.reply({ id: "response1", status: "completed", output: [{ type: "function_call", call_id: "tc-1" }] });
  const old = [current, compact];
  for (const call_id of [null, "wrong", "tc-1"]) {
    const input = [...old, { type: "reasoning" }];
    if (call_id) input.push({ type: "function_call_output", call_id, output: "private" });
    const next = await send({ previous_response_id: "response1", input }, { protocol: "responses", query: "tool output" });
    assert.deepEqual(next.wire.input, input);
    assert.equal(next.ctx.state.hindsight?.query, call_id === "tc-1" ? "clean" : undefined);
    await next.reply({ status: "completed", output_text: "answer" });
  }
  assert.equal(writes.length, 1);
  assert.equal(writes[0].items[0].content, "User:\nclean\n\nAssistant:\nanswer");
  const fresh = await send({ input: [...old, { ...current }] }, extra);
  assert.deepEqual(fresh.wire.input.slice(0, 2), old);
  assert.match(fresh.wire.input[2].content, /memory clean/);
  assert.deepEqual(reads, ["clean", "clean"]);
});

test("bounded replay starts a new batch only on overflow and keeps the entire in-batch prefix stable", async () => {
  for (const max of [1, 3, 8]) {
    const { reads, send } = fixture(max === 8 ? {} : { max_replay_blocks: max });
    const history = [];
    let previous = [];
    for (let i = 0; i < 2 * max + 3; i++) {
      history.push(user("turn " + i));
      const { wire } = await send({ messages: history });
      const blocks = wire.messages.filter(m => m.content.includes(OPEN));
      assert.equal(blocks.length, i % max + 1);
      assert.deepEqual(wire.messages.slice(0, -1), i % max ? previous : history.slice(0, -1));
      const again = await send({ messages: [...history, ...tool("x")] });
      assert.deepEqual(again.wire.messages.slice(0, -2), wire.messages);
      previous = wire.messages;
    }
    assert.equal(reads.length, history.length);
  }
});

test("existing host blocks consume the block budget and are never overwritten", async () => {
  const { send } = fixture({ max_replay_blocks: 2 });
  const old = [user("old\n\n" + memoryBlock(["one"], 128)), user("prior\n\n" + memoryBlock(["two"], 128))];
  const messages = [...old, user("fresh")];
  const { wire } = await send({ messages });
  assert.deepEqual(wire.messages, messages);
  const input = [...old, compact, user("fresh")];
  const response = await send({ input }, { protocol: "responses" });
  assert.deepEqual(response.wire.input, input);
});

test("UTF-8 byte overflow batches independently; empty hits preserve the previous prefix", async () => {
  const { send } = fixture({ injection_max_bytes: 1024 }, q => q === "empty" ? "" : "记".repeat(70));
  const history = [user("one"), user("two")];
  await send({ messages: history.slice(0, 1) });
  const second = await send({ messages: history });
  assert.equal(second.wire.messages.filter(m => m.content.includes(OPEN)).length, 2);
  history.push(user("empty"));
  const empty = await send({ messages: history });
  assert.deepEqual(empty.wire.messages.slice(0, 2), second.wire.messages);
  history.push(user("three"));
  const third = await send({ messages: history });
  assert.deepEqual(third.wire.messages.slice(0, -1), history.slice(0, -1));
  assert.ok(third.wire.messages.at(-1).content.includes(OPEN));
  const full = user("existing\n\n" + memoryBlock(["记".repeat(250)], 1024));
  const capped = await send({ messages: [full, user("fresh")] });
  assert.deepEqual(capped.wire.messages, [full, user("fresh")]);
});

test("history-trim whitespace folding preserves the tool link and replay without altering user text", async () => {
  const { reads, writes, send } = fixture();
  const prompt = "title  \n\n\nparagraph\n  keep indent";
  const folded = "title\n\nparagraph\n  keep indent";
  const initial = await send({ messages: [user(prompt)] });
  assert.ok(initial.wire.messages[0].content.startsWith(prompt));
  await initial.reply(toolReply);
  const next = await send({ messages: [user(folded), ...tool("tc-1")] }, { query: "tool output" });
  assert.ok(next.wire.messages[0].content.startsWith(folded));
  assert.ok(next.wire.messages[0].content.includes(OPEN));
  await next.reply(answer);
  const fresh = await send({ messages: [user(folded), ...tool("tc-1"), user("follow-up")] });
  assert.equal(fresh.wire.messages[0].content, next.wire.messages[0].content);
  assert.deepEqual(reads, [prompt, "follow-up"]);
  assert.equal(writes[0].items[0].content, "User:\n" + prompt + "\n\nAssistant:\nanswer");
  const changed = await send({ messages: [user(folded.replace("  keep", " keep")), ...tool("tc-1")] });
  assert.equal(changed.ctx.state.hindsight, undefined);
});

test("blank lines containing spaces normalize once, without changing indentation or original capture", async () => {
  const text = "a \n \n\t\n  b";
  const clean = "a\n\n  b";
  assert.equal(historyText(text), clean);
  assert.equal(historyText(historyText(text)), clean);
  const { send, reads, writes } = fixture();
  const first = await send({ messages: [...prefix, user(text)] });
  await first.reply(toolReply);
  const continued = await send({ messages: [user(clean), ...tool("tc-1")] });
  assert.ok(continued.wire.messages[0].content.startsWith(clean + "\n\n" + OPEN));
  await continued.reply(answer);
  assert.deepEqual(reads, [text]);
  assert.equal(writes[0].items[0].content, "User:\n" + text + "\n\nAssistant:\nanswer");
});

test("a shortened repeated prompt rejects missing and conflicting IDs, then suppresses stale history", async () => {
  const { reads, writes, send } = fixture();
  const first = await send({ messages: [current] }, { query: "first" });
  await first.reply(toolReply);
  const second = await send({ messages: [current, { role: "assistant", content: "ok" }, current] }, { query: "second" });
  await second.reply({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "tc-2" }] } }] });
  const output = id => ({ role: "tool", tool_call_id: id, content: "private result" });
  for (const ids of [[undefined], [""], ["x".repeat(257)], ["tc-1", "tc-2"], ["tc-2", "tc-1"],
    ["wrong", "tc-2"], ["tc-2", "wrong"], [undefined, "tc-2"]]) {
    const messages = [summary, current, ...ids.map(output)];
    const next = await send({ messages }, { query: "tool output" });
    assert.deepEqual(next.wire.messages, messages);
    assert.equal(next.ctx.state.hindsight, undefined);
    await next.reply(answer);
  }
  assert.equal(writes.length, 0);
  const recovered = await send({ messages: [summary, current, output("tc-2")] });
  assert.match(recovered.wire.messages[1].content, /memory second/);
  await recovered.reply(answer);
  const follow = await send({ messages: [summary, current, { role: "assistant", content: "answer" }, user("new")] });
  assert.doesNotMatch(JSON.stringify(follow.wire), /memory first/);
  assert.match(follow.wire.messages.at(-1).content, /memory new/);
  assert.equal(writes[0].items[0].content, "User:\nsecond\n\nAssistant:\nanswer");
  assert.deepEqual(reads, ["first", "second", "new"]);
});

test("parallel calls, a second tool step, and legacy unbound full turns still replay", async () => {
  const { send, reads, writes } = fixture();
  const first = await send({ messages: [...prefix, current] }, { query: "clean" });
  const parallel = { role: "assistant", tool_calls: [{ id: "a" }, { id: "b" }] };
  await first.reply({ choices: [{ finish_reason: "tool_calls", message: parallel }] });
  const history = [summary, current, parallel, tool("b")[1], tool("a")[1]];
  const step = await send({ messages: history });
  assert.match(step.wire.messages[1].content, /memory clean/);
  await step.reply(toolReply);
  const last = await send({ messages: [...history, ...tool("tc-1")] });
  assert.equal(last.ctx.state.hindsight.query, "clean");
  await last.reply(answer);
  assert.equal(writes.length, 1);
  assert.deepEqual(reads, ["clean"]);
  await send({ messages: [user("legacy")] });
  const unbound = await send({ messages: [user("legacy"), ...tool(undefined)] });
  assert.match(unbound.wire.messages[0].content, /memory legacy/);
});

test("CRLF gateway blocks are neither recalled nor captured and consume replay slots", async () => {
  const { send, reads, writes } = fixture({ max_replay_blocks: 1 });
  const first = await send({ messages: [user("question")] });
  const crlf = first.wire.messages[0].content.replaceAll("\n", "\r\n");
  const repeated = await send({ messages: [user(crlf)] });
  assert.equal(repeated.wire.messages[0].content, crlf);
  const block = memoryBlock(["sensitive"], 128).replaceAll("\n", "\r\n");
  assert.equal(userText("a\r\nb\r\n" + block), "a\r\nb");
  await repeated.reply({ choices: [{ finish_reason: "stop", message: { content: "answer\r\n" + block } }] });
  assert.deepEqual(reads, ["question"]);
  assert.equal(writes[0].items[0].content, "User:\nquestion\n\nAssistant:\nanswer");
  const messages = [user(crlf), user("new")];
  const next = await send({ messages });
  assert.deepEqual(next.wire.messages, messages);
});

test("bounded prefix reuse keeps the original digests across edits, branches and compaction", () => {
  const cache = new Map();
  const all = Array.from({ length: 225 }, (_, i) => ({ text: "非 ASCII question " + i + " \r\n\n\nreply" }));
  function compare(turns, previous = "") {
    const expected = [];
    for (const [i, turn] of turns.entries()) {
      const id = typeof turn.id === "string" && turn.id ? turn.id :
        i ? expected[i - 1] : turn.compaction ?? previous;
      const value = [id, historyText(userText(turn.text))];
      const digest = createHash("sha256").update(JSON.stringify(value)).digest("hex");
      assert.equal(hash(value), digest);
      expected.push(digest);
    }
    for (let retry = 0; retry < 2; retry++) assert.deepEqual(turnKeys(turns, previous, cache), expected);
    const prefix = cache.get("prefix");
    if (prefix) {
      assert.ok(prefix.keys.length <= 192);
      assert.ok([prefix.digest, ...prefix.keys].every(key => /^[a-f0-9]{64}$/.test(key)));
    }
  }
  for (const n of [1, 15, 16, 17, 32, 192, 225, 33, 17]) compare(all.slice(0, n));
  compare(all, "previous-response");
  all[0].compaction = "changed";
  compare(all, "previous-response");
  all[10].text += "\n" + memoryBlock(["secret"], 64);
  compare(all);
  all[11].id = "specific id";
  compare(all);
  all[13].text = "changed";
  compare(all);
  all[15].text = "长".repeat(65537);
  compare(all);
});

test("a prefix snapshot cannot evict a real turn or survive TTL and scope changes", () => {
  let now = 0;
  const store = createConversationStore({ clock: () => now });
  const scope = { session: "one" };
  const cache = store(scope, { bank: "a" });
  const history = Array.from({ length: 16 }, (_, i) => ({ text: String(i) }));
  cache.set("live", { text: "keep" });
  const keys = turnKeys(history, "", cache);
  assert.deepEqual(cache.get("prefix").keys, keys);
  assert.equal(store(scope, { bank: "b" }).get("prefix"), undefined);
  assert.equal(store(scope, { bank: "a", api_key: "different" }).get("prefix"), undefined);
  for (let i = 0; i < 199; i++) cache.set(i, {});
  assert.equal(cache.get("live").text, "keep");
  assert.equal(cache.get("prefix"), undefined);
  cache.delete(1);
  assert.deepEqual(turnKeys(history, "", cache), keys);
  assert.ok(cache.get("prefix"));
  now += 30 * 60 * 1000;
  assert.equal(cache.get("prefix"), undefined);
});
