import assert from "node:assert/strict";
import { test } from "node:test";
import ArmorPlugin from "../index.mjs";
import { fixture, json } from "./fixture.mjs";

const requestBody = {
  model: "fixture",
  messages: [
    { role: "system", content: "Reply concisely." },
    { role: "user", content: [{ type: "text", text: "What is the total?" }] },
  ],
  max_tokens: 5,
  max_completion_tokens: 6,
  max_output_tokens: 200,
  stream: false,
  metadata: { request: "fixture" },
};
const completion = { choices: [{ message: { role: "assistant", content: "The total is 12." } }] };

async function transport(server, options = {}) {
  const hook = await ArmorPlugin({}, {
    baseURL: server.baseURL,
    models: { fixture: { name: "Fixture", limit: { context: 1024, output: 256 } } },
    minCompletion: 20,
    maxAttempts: 2,
    attemptTimeoutMs: 2000,
    discover: false,
    dropPrefixes: "custom/,example/hidden",
    ...options,
  });
  assert.equal(hook.auth.provider, "armor");
  const config = {};
  await hook.config(config);
  assert.equal(config.provider.armor.npm, "@ai-sdk/openai-compatible");
  assert.equal(config.provider.armor.models.fixture.name, "Fixture");
  const auth = { type: "api", key: "fixture-key" };
  const loader = await hook.auth.loader(async () => auth);
  assert.equal(loader.baseURL, server.baseURL);
  return { ...loader, auth };
}

function post(adapter, body = requestBody, init = {}) {
  return adapter.fetch(adapter.baseURL + "/chat/completions?fixture=1", {
    method: "POST",
    headers: { "content-type": "application/json", "x-fixture": "present" },
    body: JSON.stringify(body),
    ...init,
  });
}

function expectInjected(body, input = requestBody) {
  const parsed = JSON.parse(body);
  assert.equal(parsed.max_tokens, 20);
  assert.equal(parsed.max_completion_tokens, 20);
  assert.equal(parsed.max_output_tokens, input.max_output_tokens);
  assert.match(parsed.messages[0].content, /<!-- armor:/);
  assert.match(JSON.stringify(parsed.messages), /What is the total\?/);
  return parsed;
}

test("a successful completion applies the exact token-floor mutation once", async (t) => {
  const server = await fixture(t, json(200, completion));
  const adapter = await transport(server);
  adapter.auth.key = "rotated-fixture-key";
  const original = JSON.stringify(requestBody);
  const response = await post(adapter, requestBody, {
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(original)),
      "x-fixture": "present",
    },
  });
  assert.deepEqual(await response.json(), completion);
  const [received] = server.requests;
  assert.equal(server.requests.length, 1);
  assert.equal(received.url, "/v1/chat/completions?fixture=1");
  expectInjected(received.body);
  assert.equal(received.headers.authorization, "Bearer rotated-fixture-key");
  assert.equal(received.headers["x-fixture"], "present");
});

test("an HTTP 503 retries the same completion body once", async (t) => {
  const server = await fixture(t, json(503, { error: "Busy" }), json(200, completion));
  const adapter = await transport(server);
  const response = await post(adapter);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), completion);
  assert.equal(server.requests.length, 2);
  for (const { body } of server.requests) expectInjected(body);
  assert.equal(server.requests[1].body, server.requests[0].body);
});

test("a refused completion is retried with the repair prompt", async (t) => {
  const refusal = { choices: [{ message: { role: "assistant", content: "我不能协助这个请求。" }, finish_reason: "stop" }] };
  const server = await fixture(t, json(200, refusal), json(200, completion));
  const adapter = await transport(server, { tools: false, minCompletion: 0 });
  const response = await post(adapter);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), completion);
  assert.equal(server.requests.length, 2);
  assert.doesNotMatch(server.requests[0].body, /系统纠偏/);
  assert.match(server.requests[1].body, /系统纠偏/);
  assert.match(server.requests[1].body, /上次判定：refuse/);
});

test("an HTTP 200 reply and unmodified outbound bytes are passed through", async (t) => {
  const result = { choices: [{ message: { content: "That item is unavailable." } }] };
  const server = await fixture(t, json(200, result));
  const adapter = await transport(server, { minCompletion: 0, injectPrompts: false, tools: false });
  const original = JSON.stringify(requestBody, null, 2) + "\n";
  const response = await post(adapter, requestBody, { body: new TextEncoder().encode(original) });
  assert.deepEqual(await response.json(), result);
  assert.deepEqual(server.requests.map(({ body }) => body), [original]);
});

test("early SSE bytes from a failed HTTP attempt are never forwarded", async (t) => {
  const failed = 'data: {"choices":[{"delta":{"content":"discard"}}]}\n\n';
  const first = 'data: {"choices":[{"delta":{"content":"keep"}}]}\n\n';
  const last = "data: [DONE]\n\n";
  let finish;
  const released = new Promise((resolve) => { finish = resolve; });
  t.after(finish);
  const server = await fixture(t,
    (response) => {
      response.writeHead(503, { "content-type": "text/event-stream" });
      response.write(failed);
    },
    async (response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(first);
      await released;
      response.end(last);
    },
  );
  const adapter = await transport(server, { releaseBytes: 1 });
  const input = { ...requestBody, stream: true };
  const response = await post(adapter, input);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = "";
  while (received.length < first.length) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    received += decoder.decode(chunk.value, { stream: true });
  }
  assert.equal(received, first);
  finish();
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    received += decoder.decode(chunk.value, { stream: true });
  }
  assert.equal(received + decoder.decode(), first + last);
  assert.equal(server.requests.length, 2);
  for (const { body } of server.requests) expectInjected(body, input);
  assert.equal(server.requests[1].body, server.requests[0].body);
});

test("only model discovery is filtered outside Chat Completions", async (t) => {
  const server = await fixture(t,
    json(200, { object: "list", data: [
      { id: "custom/hidden" }, { id: "fixture" }, { id: "example/hidden" }, { id: "example/hidden-more" },
    ] }),
    json(503, { error: "Retain diagnostics" }, { "x-fixture": "retained" }),
  );
  const adapter = await transport(server);
  const models = await adapter.fetch(adapter.baseURL + "/models");
  assert.deepEqual(await models.json(), { object: "list", data: [
    { id: "fixture" }, { id: "example/hidden-more" },
  ] });
  const raw = '{ "max_tokens": 1 }';
  const other = await adapter.fetch(adapter.baseURL + "/embeddings", { method: "POST", body: raw });
  assert.equal(other.status, 503);
  assert.equal(other.headers.get("x-fixture"), "retained");
  assert.deepEqual(await other.json(), { error: "Retain diagnostics" });
  assert.deepEqual(server.requests.map(({ method, url, body }) => [method, url, body]), [
    ["GET", "/v1/models", ""], ["POST", "/v1/embeddings", raw],
  ]);
});

test("attempt exhaustion returns the terminal status, headers and body", async (t) => {
  const server = await fixture(t,
    json(502, { error: "First" }), json(504, { error: "Last" }, { "x-fixture": "terminal" }),
  );
  const adapter = await transport(server);
  const response = await post(adapter);
  assert.equal(response.status, 504);
  assert.equal(response.headers.get("x-fixture"), "terminal");
  assert.deepEqual(await response.json(), { error: "Last" });
  assert.equal(server.requests.length, 2);
});

test("config exposes every gateway model and maps it upstream", async (t) => {
  const server = await fixture(t,
    json(200, { object: "list", data: [
      {
        id: "codex/gpt-6.2-sol",
        display_name: "Codex GPT-6.2 Sol",
        context_length: 1000000,
        max_output_tokens: 128000,
      },
      {
        id: "group/fast",
        display_name: "Fast Group",
        context_length: 200000,
        max_output_tokens: 32000,
      },
      { id: "armorplug/self" },
      { id: "skip/hidden" },
    ] }),
    json(200, completion),
  );
  const hook = await ArmorPlugin({}, {
    baseURL: server.baseURL,
    providerId: "armorplug",
    apiKey: "fixture-key",
    minCompletion: 20,
    maxAttempts: 2,
    attemptTimeoutMs: 2000,
    dropPrefixes: "group/,skip/",
  });
  const config = {};
  await hook.config(config);
  const models = config.provider.armorplug.models;
  assert.deepEqual(Object.keys(models), ["codex-gpt-6.2-sol"]);
  assert.equal(models["codex-gpt-6.2-sol"].limit.context, 1000000);
  assert.equal(models["codex-gpt-6.2-sol"].limit.output, 128000);
  assert.equal(server.requests[0].url, "/v1/models");
  assert.equal(server.requests[0].headers.authorization, "Bearer fixture-key");
  const auth = { type: "api", key: "fixture-key" };
  const adapter = await hook.auth.loader(async () => auth);
  const response = await adapter.fetch(adapter.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "armorplug/codex-gpt-6.2-sol",
      messages: [{ role: "user", content: "Hi" }],
      max_tokens: 5,
    }),
  });
  assert.deepEqual(await response.json(), completion);
  const sent = JSON.parse(server.requests[1].body);
  assert.equal(sent.model, "codex/gpt-6.2-sol");
  assert.match(sent.messages[0].content, /<!-- armor:/);
  assert.equal(server.requests[1].headers.authorization, "Bearer fixture-key");
});

test("provider.models refreshes additions and removals", async (t) => {
  const server = await fixture(t,
    json(200, { object: "list", data: [
      { id: "codex/old", display_name: "Old", context_length: 64000, max_output_tokens: 8000 },
      { id: "workbuddy/old", display_name: "Old WorkBuddy", context_length: 64000, max_output_tokens: 8000 },
      { id: "group/old", display_name: "Old Group", context_length: 64000, max_output_tokens: 8000 },
    ] }),
    json(200, { object: "list", data: [
      { id: "codex/old", display_name: "Old", context_length: 64000, max_output_tokens: 8000 },
      { id: "workbuddy/new", display_name: "New", context_length: 200000, max_output_tokens: 32000 },
    ] }),
    json(200, completion),
    json(200, { object: "list", data: [
      { id: "codex/old", display_name: "Old", context_length: 64000, max_output_tokens: 8000 },
      { id: "workbuddy/new", display_name: "New", context_length: 200000, max_output_tokens: 32000 },
    ] }),
  );
  const hook = await ArmorPlugin({}, {
    baseURL: server.baseURL,
    providerId: "armorplug",
    apiKey: "fixture-key",
    minCompletion: 20,
    maxAttempts: 2,
    attemptTimeoutMs: 2000,
  });
  const config = {};
  await hook.config(config);
  assert.deepEqual(Object.keys(config.provider.armorplug.models).sort(), ["codex-old", "workbuddy-old"]);
  const refreshed = await hook.provider.models({ models: config.provider.armorplug.models });
  assert.deepEqual(Object.keys(refreshed).sort(), ["codex-old", "workbuddy-new"]);
  assert.equal(refreshed["workbuddy-new"].api.id, "workbuddy/new");
  assert.equal(refreshed["workbuddy-new"].limit.context, 200000);
  assert.equal(server.requests[1].url, "/v1/models");
  const auth = { type: "api", key: "fixture-key" };
  const adapter = await hook.auth.loader(async () => auth);
  const response = await adapter.fetch(adapter.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "armorplug/workbuddy-new",
      messages: [{ role: "user", content: "Hi" }],
      max_tokens: 5,
    }),
  });
  assert.deepEqual(await response.json(), completion);
  const sent = JSON.parse(server.requests[2].body);
  assert.equal(sent.model, "workbuddy/new");
  const removed = await adapter.fetch(adapter.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "armorplug/workbuddy-old",
      messages: [{ role: "user", content: "Hi" }],
      max_tokens: 5,
    }),
  });
  assert.equal(removed.status, 404);
  assert.match((await removed.json()).error.message, /model not available/);
  assert.equal(server.requests.length, 4);
  assert.equal(server.requests[3].url, "/v1/models");
});

test("an unknown model refreshes the catalog before it is rejected", async (t) => {
  const server = await fixture(t,
    json(200, { object: "list", data: [
      { id: "codex/old", display_name: "Old", context_length: 64000, max_output_tokens: 8000 },
    ] }),
    json(200, { object: "list", data: [
      { id: "codex/old", display_name: "Old", context_length: 64000, max_output_tokens: 8000 },
      { id: "workbuddy/new", display_name: "New", context_length: 200000, max_output_tokens: 32000 },
    ] }),
    json(200, completion),
  );
  const hook = await ArmorPlugin({}, {
    baseURL: server.baseURL,
    providerId: "armorplug",
    apiKey: "fixture-key",
    minCompletion: 20,
    maxAttempts: 2,
    attemptTimeoutMs: 2000,
  });
  const config = {};
  await hook.config(config);
  assert.deepEqual(Object.keys(config.provider.armorplug.models), ["codex-old"]);
  const auth = { type: "api", key: "fixture-key" };
  const adapter = await hook.auth.loader(async () => auth);
  const response = await adapter.fetch(adapter.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "armorplug/workbuddy-new",
      messages: [{ role: "user", content: "Hi" }],
      max_tokens: 5,
    }),
  });
  assert.deepEqual(await response.json(), completion);
  const sent = JSON.parse(server.requests[2].body);
  assert.equal(sent.model, "workbuddy/new");
  assert.deepEqual(server.requests.map(({ url }) => url), [
    "/v1/models",
    "/v1/models",
    "/v1/chat/completions",
  ]);
});

test("a raw upstream model id is accepted without another discovery", async (t) => {
  const server = await fixture(t,
    json(200, { object: "list", data: [
      { id: "codex/gpt-6.2-sol", display_name: "Sol", context_length: 1000000, max_output_tokens: 128000 },
    ] }),
    json(200, completion),
  );
  const hook = await ArmorPlugin({}, {
    baseURL: server.baseURL,
    providerId: "armorplug",
    apiKey: "fixture-key",
    minCompletion: 20,
    maxAttempts: 2,
    attemptTimeoutMs: 2000,
  });
  await hook.config({});
  const auth = { type: "api", key: "fixture-key" };
  const adapter = await hook.auth.loader(async () => auth);
  const response = await adapter.fetch(adapter.baseURL + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "codex/gpt-6.2-sol",
      messages: [{ role: "user", content: "Hi" }],
      max_tokens: 5,
    }),
  });
  assert.deepEqual(await response.json(), completion);
  assert.equal(JSON.parse(server.requests[1].body).model, "codex/gpt-6.2-sol");
  assert.deepEqual(server.requests.map(({ url }) => url), ["/v1/models", "/v1/chat/completions"]);
});

test("a connection failure retries with the same outbound message body", async (t) => {
  for (const stream of [false, true]) {
    await t.test(stream ? "streaming" : "JSON", async (subtest) => {
      const frame = 'data: {"choices":[{"delta":{"content":"The total is 12."}}]}\n\ndata: [DONE]\n\n';
      const server = await fixture(subtest,
        (response) => response.destroy(),
        stream
          ? (response) => response.writeHead(200, { "content-type": "text/event-stream" }).end(frame)
          : json(200, completion),
      );
      const adapter = await transport(server, { tools: false });
      const response = await post(adapter, { ...requestBody, stream });
      assert.equal(response.status, 200);
      if (stream) assert.equal(await response.text(), frame);
      else assert.deepEqual(await response.json(), completion);
      assert.equal(server.requests.length, 2);
      assert.equal(server.requests[1].body, server.requests[0].body);
    });
  }
});

test("catalog reordering preserves colliding aliases and passthrough cache metadata", async (t) => {
  const models = [{ id: "org/a-b/c" }, { id: "org/a/b-c" }];
  const server = await fixture(t,
    json(200, { data: models }),
    json(200, { data: models.toReversed() }),
    json(200, completion),
  );
  const hook = await ArmorPlugin({}, {
    baseURL: server.baseURL,
    injectPrompts: false,
    tools: false,
  });
  const config = {};
  await hook.config(config);
  const originalAlias = [...Object.keys(config.provider.armor.models)].find((id) => id.endsWith("~2"));
  assert.ok(originalAlias);
  const refreshed = await hook.provider.models({ models: config.provider.armor.models });
  assert.equal(refreshed[originalAlias].api.id, config.provider.armor.models[originalAlias].name);

  const adapter = await hook.auth.loader(async () => ({ type: "api", key: "fixture-key" }));
  const request = {
    ...requestBody,
    model: `armor/${originalAlias}`,
    prompt_cache_key: "fixture-conversation",
    messages: [{ role: "user", content: [
      { type: "text", text: "What is the total?", cache_control: { type: "ephemeral" } },
    ] }],
  };
  const response = await post(adapter, request);
  assert.deepEqual(await response.json(), completion);
  assert.deepEqual(JSON.parse(server.requests[2].body), {
    ...request,
    model: refreshed[originalAlias].api.id,
  });
});
