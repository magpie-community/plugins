import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuMateBridgePlugin } from "../index.mjs";
import { createChatFetch } from "../lib/bridge.mjs";
import { cachedModelCatalog } from "../lib/catalog.mjs";
import { DEFAULT_CONTEXT, DumateApi, modelCatalog } from "../lib/dumate.mjs";

const sampleKey = "test-key-for-mock-only";
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const event = (value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`;

function mockDuMate({ tool = false, toolName = "magpie_get_weather", splitSse = false } = {}) {
  const calls = [];
  const sessions = [];
  let controller;
  let nextSession = 0;
  const emit = (...values) => {
    for (const value of values) {
      const frame = splitSse ? event(value).replace(/\n/g, "\r\n") : event(value);
      if (splitSse) {
        const split = frame.lastIndexOf("\r\n") + 1;
        controller.enqueue(new TextEncoder().encode(frame.slice(0, split)));
        controller.enqueue(new TextEncoder().encode(frame.slice(split)));
      } else controller.enqueue(new TextEncoder().encode(frame));
    }
  };
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/api/dma/v1", "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method: init.method ?? "GET", body, redirect: init.redirect });
    if (path === "/models") return json({ data: [{ id: "qwen4-max", display_name: "Qwen-4 Max" }, { id: "claude-haiku-5-5", display_name: "BC-5.5-H" }], next_page: null });
    if (path === "/agents" && init.method === "GET") return json({ data: [], next_page: null });
    if (path === "/agents" && init.method === "POST") return json({ id: "agt_mock" });
    if (path === "/environments" && init.method === "GET") return json({ data: [], next_page: null });
    if (path === "/environments" && init.method === "POST") return json({ id: "env_mock" });
    if (path === "/sessions" && init.method === "POST") {
      sessions.push(body);
      return json({ id: `ses_mock${++nextSession}` });
    }
    if (path.endsWith("/events/stream")) {
      return new Response(new ReadableStream({ start(c) { controller = c; } }), { headers: { "content-type": "text/event-stream" } });
    }
    if (path.endsWith("/events") && init.method === "POST") {
      if (body.events[0].type === "user.message" && tool) {
        emit(
          { type: "session.status_running" },
          { type: "agent.custom_tool_use", id: "sevt_mocktool", name: toolName, input: { city: "Wenzhou" } },
          { type: "session.status_idle", stop_reason: { type: "requires_action" } },
        );
      } else {
        emit(
          { type: "session.status_running" },
          { type: "event_delta", event_id: "sevt_msg", delta: { type: "content_delta", content: { type: "text", text: "Hello" } } },
          { type: "agent.message", id: "sevt_msg", content: [{ type: "text", text: "Hello world" }] },
          { type: "session.usage", usage: { input_tokens: 12, output_tokens: 2 } },
          { type: "session.status_idle", stop_reason: { type: "end_turn" } },
        );
      }
      return json({ data: [{ id: "user_event" }] });
    }
    if (path.startsWith("/sessions/") && init.method === "DELETE") return new Response(null, { status: 204 });
    throw Error(`Unexpected ${init.method} ${path}`);
  };
  return { fetcher, calls, sessions };
}

function request(body) {
  return ["https://api.dumate.cn/api/dma/v1/chat/completions", { method: "POST", body: JSON.stringify(body) }];
}

test("Magpie hooks and account-scoped model list", async () => {
  const plugin = await DuMateBridgePlugin();
  const config = {};
  await plugin.config(config);
  assert.equal(config.provider["dumate-bridge"].npm, "@ai-sdk/openai-compatible");
  assert.equal(plugin.auth.provider, "dumate-bridge");
  const fallback = await plugin.provider.models(config.provider["dumate-bridge"]);
  assert.ok(fallback["qwen4-max"]);
  assert.equal(fallback["qwen4-max"].name, "qwen4-max");
  const discovered = await modelCatalog(new DumateApi(sampleKey, mockDuMate().fetcher));
  assert.equal(discovered["qwen4-max"].name, "qwen4-max");
  assert.equal(discovered["claude-haiku-5-5"].name, "claude-haiku-5-5");
  assert.equal(discovered["qwen4-max"].limit.context, DEFAULT_CONTEXT);
});

test("model catalog snapshot is account-scoped and contains only model IDs", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "dumate-bridge-models-"));
  try {
    const live = mockDuMate();
    const models = await cachedModelCatalog(new DumateApi(sampleKey, live.fetcher), { cacheDir });
    assert.deepEqual(Object.keys(models), ["qwen4-max", "claude-haiku-5-5"]);
    const file = join(cacheDir, readdirSync(cacheDir)[0]);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { schema: 1, ids: ["qwen4-max", "claude-haiku-5-5"] });
    const offline = async () => { throw new Error("offline"); };
    const saved = await cachedModelCatalog(new DumateApi(sampleKey, offline), { cacheDir });
    assert.equal(saved["claude-haiku-5-5"].name, "claude-haiku-5-5");
    assert.equal(saved["claude-haiku-5-5"].limit.context, DEFAULT_CONTEXT);
    const unauthorized = async () => json({ message: "expired" }, 401);
    await assert.rejects(cachedModelCatalog(new DumateApi(sampleKey, unauthorized), { cacheDir }), /DuMate 401/);
    await assert.rejects(cachedModelCatalog(new DumateApi("other-key", offline), { cacheDir }), /offline/);
    writeFileSync(file, JSON.stringify({ schema: 1, ids: ["__proto__"] }));
    await assert.rejects(cachedModelCatalog(new DumateApi(sampleKey, offline), { cacheDir }), /offline/);
  } finally { rmSync(cacheDir, { recursive: true, force: true }); }
});

test("nonstream completion deduplicates deltas and cleans session", async () => {
  const mock = mockDuMate();
  const fetchBridge = createChatFetch({ getKey: async () => sampleKey, fetcher: mock.fetcher });
  const response = await fetchBridge(...request({ model: "qwen4-max", messages: [{ role: "user", content: "hi" }] }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.choices[0].message.content, "Hello world");
  assert.equal(result.choices[0].finish_reason, "stop");
  assert.equal(result.usage.total_tokens, 14);
  assert.equal(mock.sessions[0].agent.model, "qwen4-max");
  assert.equal(mock.sessions[0].agent.tools[0].default_config.enabled, false);
  assert.ok(mock.calls.every((call) => call.redirect === "error"));
  assert.ok(mock.calls.some((call) => call.method === "DELETE" && call.path === "/sessions/ses_mock1"));
});

test("streaming completion emits OpenAI chunks", async () => {
  const mock = mockDuMate();
  const fetchBridge = createChatFetch({ getKey: async () => sampleKey, fetcher: mock.fetcher });
  const response = await fetchBridge(...request({ model: "qwen4-max", stream: true, messages: [{ role: "user", content: "hi" }] }));
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const body = await response.text();
  assert.match(body, /"content":"Hello"/);
  assert.match(body, /"content":" world"/);
  assert.match(body, /"finish_reason":"stop"/);
  assert.match(body, /data: \[DONE\]/);
});

test("streaming completion parses CRLF frames split across chunks", async () => {
  const mock = mockDuMate({ splitSse: true });
  const fetchBridge = createChatFetch({ getKey: async () => sampleKey, fetcher: mock.fetcher });
  const response = await fetchBridge(...request({ model: "qwen4-max", stream: true, messages: [{ role: "user", content: "hi" }] }));
  const body = await response.text();
  assert.match(body, /"content":"Hello"/);
  assert.match(body, /data: \[DONE\]/);
});

test("custom tool result resumes the same session", async () => {
  const mock = mockDuMate({ tool: true });
  const fetchBridge = createChatFetch({ getKey: async () => sampleKey, fetcher: mock.fetcher });
  const first = await fetchBridge(...request({
    model: "qwen4-max",
    messages: [{ role: "user", content: "weather" }],
    tools: [{ type: "function", function: { name: "get_weather", description: "Weather", parameters: { type: "object", properties: { city: { type: "string" } } } } }],
  }));
  const firstBody = await first.json();
  const call = firstBody.choices[0].message.tool_calls[0];
  assert.equal(firstBody.choices[0].finish_reason, "tool_calls");
  assert.equal(call.function.name, "get_weather");
  assert.equal(mock.sessions[0].agent.tools[1].type, "custom");
  assert.equal(mock.sessions[0].agent.tools[1].name, "magpie_get_weather");
  const second = await fetchBridge(...request({
    model: "qwen4-max",
    messages: [
      { role: "user", content: "weather" },
      { role: "assistant", tool_calls: [call] },
      { role: "tool", tool_call_id: call.id, content: "Sunny" },
    ],
  }));
  assert.equal((await second.json()).choices[0].message.content, "Hello world");
  assert.equal(mock.sessions.length, 1);
  const resultEvent = mock.calls.find((item) => item.body?.events?.[0]?.type === "user.custom_tool_result");
  assert.equal(resultEvent.body.events[0].custom_tool_use_id, "sevt_mocktool");
});

test("reserved tool names round-trip through streaming calls", async () => {
  const mock = mockDuMate({ tool: true, toolName: "magpie_bash" });
  const fetchBridge = createChatFetch({ getKey: async () => sampleKey, fetcher: mock.fetcher });
  const response = await fetchBridge(...request({
    model: "qwen4-max",
    stream: true,
    messages: [{ role: "user", content: "run a command" }],
    tools: [
      { type: "function", function: { name: "read", parameters: { type: "object", properties: {} } } },
      { type: "function", function: { name: "bash", parameters: { type: "object", properties: {} } } },
    ],
    tool_choice: { type: "function", function: { name: "bash" } },
  }));
  assert.equal(response.status, 200);
  assert.equal(mock.sessions[0].agent.tools.length, 2);
  assert.equal(mock.sessions[0].agent.tools[1].name, "magpie_bash");
  assert.match(await response.text(), /"name":"bash"/);
});

test("bad tool IDs and remote image URLs fail before contacting DuMate", async () => {
  const mock = mockDuMate();
  const fetchBridge = createChatFetch({ getKey: async () => sampleKey, fetcher: mock.fetcher });
  const badTool = await fetchBridge(...request({ model: "qwen4-max", messages: [{ role: "tool", tool_call_id: "fake", content: "ok" }] }));
  assert.equal(badTool.status, 400);
  const badImage = await fetchBridge(...request({ model: "qwen4-max", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }] }] }));
  assert.equal(badImage.status, 400);
  assert.equal(mock.calls.length, 0);
});
