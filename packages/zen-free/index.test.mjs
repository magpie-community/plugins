import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import test from "node:test";
import { protocols, declaredTools, toolReply } from "./tool-fixtures.mjs";
import { addEnvironment, environment, latestVersion, LIMIT_NOTE, projectID, statedDirectory, traceHeaders, userAgent } from "./provider.mjs";

const subject = import("./index.mjs").then((module) => ({
  default: { server: module.ZenFreePlugin },
}));

async function fixture(t, input = {}) {
  const state = { calls: [], status: 200, modelsStatus: 200, docsStatus: 200, catalogStatus: 200 };
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const rawOrder = req.rawHeaders.filter((_, i) => i % 2 === 0).map((name) => name.toLowerCase());
    state.calls.push({ url: req.url, headers: req.headers, rawOrder, body: text && JSON.parse(text) });
    if (state.discoveryHang) {
      state.onDiscovery?.();
      return;
    }
    if (req.url === "/v1/models" && state.listing) {
      res.writeHead(state.modelsStatus, { "content-type": "application/json" });
      res.end(state.listing);
    } else if (req.url === "/v1/models") {
      res.writeHead(state.modelsStatus, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: (state.ids ?? ["chat-free", "responses-free", "messages-free", "paid"]).map(
            (id) => ({
              id,
            }),
          ),
        }),
      );
    } else if (req.url === "/catalog" && state.catalog) {
      res.writeHead(state.catalogStatus, { "content-type": "application/json" });
      res.end(JSON.stringify(state.catalog));
    } else if (req.url === "/catalog") {
      res.writeHead(state.catalogStatus, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          opencode: {
            npm: "@ai-sdk/openai-compatible",
            models: {
              ...(state.omitChat
                ? {}
                : { "chat-free": { name: "Chat Free", limit: { context: 200000, output: 8192 } } }),
              "responses-free": { provider: { npm: "@ai-sdk/openai" } },
              "messages-free": { provider: { npm: "@ai-sdk/anthropic" } },
              paid: { cost: { input: 3, output: 10 } },
              "late-free": {},
            },
          },
        }),
      );
    } else if (req.url === "/docs") {
      res.writeHead(state.docsStatus);
      res.end(
        `| Model | chat-free | \`https://opencode.ai/zen/v1/${state.chatProtocol ?? "chat/completions"}\` | sdk |`,
      );
    } else if (state.reply) {
      res.writeHead(200, { "content-type": state.contentType ?? "text/event-stream" });
      res.end(state.reply);
    } else if (state.hang) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": heartbeat\n\n");
    } else if (state.status !== 200) {
      res.writeHead(state.status, { "content-type": "application/json", "retry-after": "30" });
      res.end(state.errorBody ?? '{"error":{"message":"limited","type":"rate_limit_error"}}');
    } else {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        'data: {"id":"chat-1","model":"chat-free","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const module = await subject;
  assert.equal(typeof module.default?.server, "function", "plugin hooks must be implemented");
  const plugin = await module.default.server(input, {
    baseURL: `${origin}/v1`,
    catalogURL: `${origin}/catalog`,
    docsURL: `${origin}/docs`,
  });
  return { plugin, state, origin };
}

const publicAuth = async () => ({ type: "api", key: "public" });

// A replayed tool result in Responses history can carry its content as an
// object (magpie's standalone outputs) or as an array with non-text parts.
// Zen's strict free models validate output as a string or a list of text
// and image parts; anything else is a 400 on the whole turn.
test("normalizes response tool-output history before sending it upstream", async (t) => {
  const state = { calls: [] };
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    state.calls.push({ url: req.url, body: text && JSON.parse(text) });
    if (req.url === "/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "responses-free" }] }));
    } else if (req.url === "/catalog") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        opencode: {
          npm: "@ai-sdk/openai-compatible",
          models: { "responses-free": { provider: { npm: "@ai-sdk/openai" } } },
        },
      }));
    } else if (req.url === "/docs") {
      res.writeHead(200);
      res.end("| Responses Free | responses-free | `https://opencode.ai/inference/v1/responses` | `@ai-sdk/openai` |");
    } else if (req.url === "/responses") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "r1", output: [], usage: { input_tokens: 1, output_tokens: 1 } }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const module = await import("./opencode.mjs").then((mod) => ({
    default: { server: mod.ZenFreePlugin },
  }));
  const plugin = await module.default.server(
    {},
    { baseURL: origin, catalogURL: `${origin}/catalog`, docsURL: `${origin}/docs` },
  );
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const image = "data:image/png;base64,AQID";
  const response = await loader.fetch(`${origin}/responses`, {
    method: "POST",
    body: JSON.stringify({
      model: "responses-free",
      stream: true,
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "function_call", call_id: "c1", name: "echo", arguments: "{}" },
        { type: "function_call_output", call_id: "c1", output: { output: [{ text: "native notice" }] } },
        {
          type: "custom_tool_call_output",
          call_id: "c2",
          output: [
            { type: "input_text", text: "look" },
            { type: "input_image", image_url: image, detail: "auto" },
          ],
        },
      ],
    }),
  });
  assert.equal(response.status, 200, await response.text());
  const sent = state.calls.at(-1)?.body;
  assert.equal(typeof sent?.input?.[2]?.output, "string");
  assert.equal(sent.input[2].output, "native notice");
  assert.deepEqual(sent.input[3].output, [
    { type: "input_text", text: "look" },
    { type: "input_image", image_url: image, detail: "auto" },
  ]);
});

for (const { protocol, path, model } of protocols) {
  for (const stream of [true, false]) {
    for (const upstreamSSE of [true, false]) {
      test(`${protocol}: guards tool names with client stream=${stream}, upstream SSE=${upstreamSSE}`, async (t) => {
        const { plugin, state, origin } = await fixture(t);
        await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
        const loader = await plugin.auth.loader(publicAuth);
        const tools = declaredTools(protocol);
        state.contentType = upstreamSSE ? "text/event-stream" : "application/json";
        const send = () =>
          loader.fetch(`${origin}/v1/${path}`, {
            method: "POST",
            body: JSON.stringify({ model, stream, tools }),
          });
        for (const [upstream, expected] of [
          ["bash", "Bash"],
          ["read", "Read"],
          ["Bash", "Bash"],
        ]) {
          state.reply = toolReply(protocol, upstream, upstreamSSE);
          const response = await send();
          assert.equal(response.status, 200);
          const text = await response.text();
          assert.match(text, new RegExp(`"name"\\s*:\\s*"${expected}"`));
          assert.doesNotMatch(text, /"name"\s*:\s*"(?:bash|read)"/);
        }
        const outbound = state.calls.at(-1).body.tools;
        assert.deepEqual(outbound.slice(0, tools.length), tools);
        for (const raw of outbound.slice(tools.length)) {
          const tool = protocol === "chat" ? raw.function : raw;
          assert.match(tool.description, /Not available\. Never call this tool\./);
          assert.equal((tool.parameters ?? tool.input_schema).additionalProperties, false);
          // Zen's free tier refuses a core tool that takes nothing
          const schema = tool.parameters ?? tool.input_schema;
          assert.equal(Object.keys(schema.properties).length, 1);
          assert.deepEqual(schema.required, Object.keys(schema.properties));
          // OpenCode 2's names and parameters, never 1.x's bash or filePath
          assert.notEqual(tool.name, "bash");
          assert.ok(!("filePath" in schema.properties));
          if (protocol === "chat") assert.equal(tool.strict, false);
        }
        // A call of a tool the agent doesn't have reaches the agent as
        // called, as a tool call, so the agent answers it with its own
        // unknown-tool error and the model goes on; it neither fails the
        // turn (#76) nor ends it as a plain answer (#209).
        state.reply = toolReply(protocol, "edit", upstreamSSE);
        const handed = await send();
        assert.equal(handed.status, 200);
        const text = await handed.text();
        assert.match(text, /"name"\s*:\s*"edit"/);
        assert.match(text, /"tool_calls"|"tool_use"|"function_call"/);
        assert.doesNotMatch(text, /"error"|The call was left out/);
      });
    }
  }
}

test("keeps declared tools isolated between requests using the same loader", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  state.reply = toolReply("chat", "bash");
  const send = (tools) =>
    loader.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "chat-free", stream: false, tools }),
    });
  assert.equal((await send(declaredTools("chat"))).status, 200);
  const blocked = await send([]);
  assert.equal(blocked.status, 200);
  const text = await blocked.text();
  assert.doesNotMatch(text, /"name"\s*:\s*"Bash"/);
  assert.match(text, /"name"\s*:\s*"bash"/);
});

// OpenCode 2.2.5 names a folder that isn't a git repository
// sha1("directory:" + folder), and sends `global` only from a repository
// with no remote and no commit; 0.1.14 to 0.1.18 sent `global` always.
const homeProject = () => projectID(homedir());
for (const [input, supplied, expected] of [
  [{}, undefined, homeProject],
  [{ project: { id: "magpie" } }, undefined, homeProject],
  [{ project: { id: "abc123", vcs: "git" } }, undefined, "abc123"],
  [{}, "client-project", "client-project"],
]) {
  test(`uses OpenCode project identity ${typeof expected === "function" ? "of the folder" : expected}`, async (t) => {
    const { plugin, state, origin } = await fixture(t, input);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const response = await loader.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers: supplied ? { "x-opencode-project": supplied } : {},
      body: JSON.stringify({ model: "chat-free", stream: true }),
    });
    await response.text();
    const want = typeof expected === "function" ? expected() : expected;
    assert.equal(state.calls.at(-1).headers["x-opencode-project"], want);
    assert.notEqual(state.calls.at(-1).headers["x-opencode-project"], "global");
    assert.equal(state.calls.at(-1).headers["user-agent"], "opencode/latest/2.2.5/cli");
  });
}

test("names the project as OpenCode does: the stated folder, or its repository's remote", (t) => {
  const root = mkdtempSync(join(tmpdir(), "zen-project-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const real = realpathSync(root);
  const sha1 = (text) => createHash("sha1").update(text).digest("hex");
  // a plain folder: what OpenCode 2.2.5 sent from ~/runs/zencap/home/work
  assert.equal(projectID("/Users/yetone/runs/zencap/home/work"), "1132ded9876e9dc00df57eea7de251c155550345");
  const plain = join(real, "plain");
  mkdirSync(plain);
  assert.equal(projectID(plain), sha1(`directory:${plain}`));
  // a repository with a remote, from a folder inside it
  const repo = join(real, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "src"));
  writeFileSync(
    join(repo, ".git", "config"),
    '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://example.com/x/y.git\n[remote "origin"]\n\turl = git@GitHub.com:magpie/app.git\n',
  );
  assert.equal(projectID(join(repo, "src")), sha1("git-remote:github.com/magpie/app"));
  // one with no remote: its root folder
  const bare = join(real, "bare");
  mkdirSync(join(bare, ".git"), { recursive: true });
  writeFileSync(join(bare, ".git", "config"), "[core]\n\tbare = false\n");
  mkdirSync(join(bare, "sub"));
  assert.equal(projectID(join(bare, "sub")), sha1(`directory:${bare}`));
  const env = environment(join(bare, "sub"));
  assert.match(env, /Is directory a git repo: yes/);
  assert.match(env, new RegExp(`Workspace root folder: ${bare}\\n`));
});

// A folder's name may hold a space (a Windows home "C:\Users\First Last").
// OpenCode's block names it whole, and the project read back from that block
// is the folder's, not the part before the space (#1668).
test("a working directory with a space in its name is read whole", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zen-space-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const spaced = join(root, "First Last");
  mkdirSync(spaced);
  const chat = (system) => ({ messages: [{ role: "system", content: system }, { role: "user", content: "hi" }] });
  // OpenCode's own block, as addEnvironment writes it
  assert.equal(statedDirectory(chat(environment(spaced)), "chat"), spaced);
  const body = chat("Be brief.");
  addEnvironment(body, "chat", spaced);
  assert.equal(statedDirectory(body, "chat"), spaced);
  assert.match(body.messages[0].content, new RegExp(`Working directory: ${spaced}\n`));
  // Codex's <cwd>, Kimi's backticks and Claude Code's line, each whole
  assert.equal(statedDirectory(chat(`<cwd>${spaced}</cwd>`), "chat"), spaced);
  assert.equal(statedDirectory(chat(`The current working directory is \`C:\\Users\\First Last\\app\`.`), "chat"), "C:\\Users\\First Last\\app");
  assert.equal(statedDirectory(chat(`Working directory: ${spaced}\r\nIs a git repo: no`), "chat"), spaced);
  // a line-ending path with a space counts only when the folder is there,
  // so words after the path on its line are not taken for part of it
  assert.equal(statedDirectory(chat(`Working directory: ${root}/src (a git repo)`), "chat"), `${root}/src`);
  assert.equal(statedDirectory(chat("Your working directory is /srv/app and nothing else."), "chat"), "/srv/app");
  // and the request is sent as that folder's project
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const response = await loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "chat-free", stream: true, ...chat(`Working directory: ${spaced}`) }),
  });
  await response.text();
  assert.equal(state.calls.at(-1).headers["x-opencode-project"], projectID(spaced));
  assert.match(state.calls.at(-1).body.messages[0].content, new RegExp(`  Working directory: ${spaced}\n`));
});

// OpenCode's version is the one its own updater is told is latest; a
// version that can't be read, or is older than the one built in, leaves
// the built-in one.
test("reads OpenCode's latest version from its updater, and keeps its own otherwise", async (t) => {
  let reply = '{"version":"2.3.0","minimum":false}';
  let asked;
  const server = createServer((req, res) => {
    asked = req.url;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(reply);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/update`;
  assert.equal(await latestVersion(url), "2.3.0");
  assert.equal(asked, "/update?current=2.2.5");
  for (reply of ['{"version":"2.1.0"}', '{"version":"latest"}', "nope", "{}"]) {
    assert.equal(await latestVersion(url), undefined, reply);
  }
  assert.equal(await latestVersion("http://127.0.0.1:1/none"), undefined);
  assert.equal(userAgent("2.3.0"), "opencode/latest/2.3.0/cli");
  // a plugin given the updater sends the version it names
  reply = '{"version":"2.4.1"}';
  const { state, origin } = await fixture(t);
  const module = await subject;
  const plugin = await module.default.server({}, {
    baseURL: `${origin}/v1`,
    catalogURL: `${origin}/catalog`,
    docsURL: `${origin}/docs`,
    versionURL: url,
  });
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const response = await loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "chat-free", stream: true }),
  });
  await response.text();
  assert.equal(state.calls.at(-1).headers["user-agent"], "opencode/latest/2.4.1/cli");
  // the model list goes as OpenCode too, never as Bun
  const list = state.calls.find((call) => call.url === "/v1/models");
  assert.equal(list.headers["user-agent"], "opencode/latest/2.4.1/cli");
});

test("trace headers keep one trace a conversation and a new span each request", () => {
  const first = traceHeaders("ses_trace_a");
  const again = traceHeaders("ses_trace_a");
  const other = traceHeaders("ses_trace_b");
  const b3 = /^([0-9a-f]{32})-([0-9a-f]{16})-1-[0-9a-f]{16}$/;
  const parent = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/;
  for (const trace of [first, again, other]) {
    const [, id, span] = b3.exec(trace.b3);
    assert.deepEqual(parent.exec(trace.traceparent).slice(1), [id, span]);
  }
  assert.equal(b3.exec(first.b3)[1], b3.exec(again.b3)[1]);
  assert.notEqual(b3.exec(first.b3)[2], b3.exec(again.b3)[2]);
  assert.notEqual(b3.exec(first.b3)[1], b3.exec(other.b3)[1]);
});

// The headers OpenCode 2.2.5's release binary sends to Zen, captured on
// 2026-11-01, in its order: these and no others, whatever the caller sent. Zen's free
// tier refuses (429 FreeUsageLimitError) the User-Agent OpenCode 1.19.0
// sent, which 0.1.6 to 0.1.15 sent on every request, since 2026-10-26.
for (const [path, model, key] of [
  ["chat/completions", "chat-free", ["authorization"]],
  ["responses", "responses-free", ["authorization"]],
  ["messages", "messages-free", ["anthropic-version", "x-api-key"]],
]) {
  test(`${path}: sends OpenCode's own headers and none of the caller's`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const response = await loader.fetch(`${origin}/v1/${path}`, {
      method: "POST",
      headers: {
        "user-agent": "claude-cli/2.1.0",
        "x-stainless-lang": "js",
        "x-session-affinity": "header-parity-conversation",
        "x-magpie-work-dir": "/tmp/x",
        accept: "text/event-stream",
      },
      body: JSON.stringify({ model, stream: true }),
    });
    await response.text();
    const sent = state.calls.at(-1).headers;
    assert.equal(sent["user-agent"], "opencode/latest/2.2.5/cli");
    assert.notEqual(sent["user-agent"], "claude-cli/2.1.0");
    assert.equal(sent.accept, "*/*");
    const own = Object.keys(sent).filter(
      (name) => !["host", "connection", "content-length", "accept-encoding"].includes(name),
    );
    assert.deepEqual(
      own.sort(),
      [
        "accept",
        "b3",
        "content-type",
        "traceparent",
        "user-agent",
        "x-opencode-client",
        "x-opencode-project",
        "x-opencode-session",
        "x-opencode-session-id",
        "x-session-affinity",
        "x-session-id",
        ...key,
      ].sort(),
    );
    assert.equal(sent["x-opencode-session-id"], sent["x-opencode-session"]);
    // OpenCode sends its own session id under both names; the caller's
    // never goes on.
    assert.equal(sent["x-session-affinity"], sent["x-opencode-session"]);
    assert.equal(sent["x-session-id"], sent["x-opencode-session"]);
    // in the order OpenCode's own request has on Bun, which the plugin
    // host runs: the headers Bun knows first, then the rest sorted, then
    // fetch's own Accept (so none is set here)
    const order = state.calls.at(-1).rawOrder.filter(
      (name) => !["host", "connection", "content-length", "accept-encoding"].includes(name),
    );
    assert.deepEqual(order, [
      ...(path === "messages" ? [] : ["authorization"]),
      "content-type",
      "user-agent",
      ...(path === "messages" ? ["anthropic-version"] : []),
      "b3",
      "traceparent",
      ...(path === "messages" ? ["x-api-key"] : []),
      "x-opencode-client",
      "x-opencode-project",
      "x-opencode-session",
      "x-opencode-session-id",
      "x-session-affinity",
      "x-session-id",
      "accept",
    ]);
  });
}

test("aborts discovery immediately when the inference caller cancels", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  const loader = await plugin.auth.loader(publicAuth);
  const controller = new AbortController();
  state.discoveryHang = true;
  const started = new Promise((resolve) => {
    state.onDiscovery = resolve;
  });
  const request = loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    signal: controller.signal,
    body: JSON.stringify({ model: "chat-free", stream: true }),
  });
  const rejected = assert.rejects(request, /abort/i);
  await started;
  controller.abort();
  let timer;
  try {
    await Promise.race([
      rejected,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("discovery ignored caller cancellation")), 500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
});

test("partial discovery never restores a model explicitly changed to SystemOne", async (t) => {
  const { plugin, state } = await fixture(t);
  state.omitChat = true;
  const before = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.ok(before["chat-free"]);
  state.catalogStatus = 503;
  state.chatProtocol = "systemone";
  const after = await plugin.provider.models({ models: before }, { auth: await publicAuth() });
  assert.equal(after["chat-free"], undefined);
});

test("registers without overwriting user config and enables public access without a secret", async (t) => {
  const { plugin } = await fixture(t);
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider["opencode-zen-free"].name, "OpenCode Zen Free");
  cfg.provider["opencode-zen-free"].name = "My name";
  await plugin.config(cfg);
  assert.equal(cfg.provider["opencode-zen-free"].name, "My name");
  assert.deepEqual(await plugin.auth.methods[0].authorize(), { type: "success", key: "public" });
  assert.deepEqual(await plugin.auth.loader(async () => undefined), {});
  await assert.rejects(
    plugin.auth.loader(async () => ({ type: "api", key: "paid-secret" })),
    /public/i,
  );
  assert.deepEqual((await plugin.auth.usage(publicAuth)).windows, []);
});

test("discovers protocols and free models, caches success, marks failed refresh as fallback", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  const provider = { models: {} };
  const models = await plugin.provider.models(provider, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["chat-free", "messages-free", "responses-free"]);
  assert.equal(models["responses-free"].api.npm, "@ai-sdk/openai");
  assert.equal(models["messages-free"].api.npm, "@ai-sdk/anthropic");
  assert.equal(models["chat-free"].api.url, `${origin}/v1`);
  state.modelsStatus = 503;
  const fallback = await plugin.provider.models({ models }, { auth: await publicAuth() });
  assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  assert.deepEqual(Object.keys(fallback), Object.keys(models));
});

test("partial catalog failure retains previously verified models rather than dropping them", async (t) => {
  const { plugin, state } = await fixture(t);
  const models = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  state.catalogStatus = 503;
  state.docsStatus = 503;
  const fallback = await plugin.provider.models({ models }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(fallback).sort(), ["chat-free", "messages-free", "responses-free"]);
  // Zen's own list was read: not fallen back, so magpie takes this list
  // and not the last one read in full (yetone/magpie#2385)
  assert.equal(fallback[Symbol.for("magpie.fellBack")], undefined);
});

// The reporter of #2305 (yetone/magpie) saw only the three models the
// plugin knew offline: the catalog and the docs out of reach dropped every
// listed free model they didn't name. A listed free model now takes its
// endpoint from the snapshot of OpenCode's console docs; Jev (SystemOne)
// and a paid model stay out, and a model not listed isn't offered.
test("listed free models are offered when the catalog and the docs can't be read", async (t) => {
  const { plugin, state } = await fixture(t);
  state.catalogStatus = 503;
  state.docsStatus = 404;
  state.ids = ["big-pickle", "nemotron-3.5-super-vl-free", "seaglass-alpha-free", "jev-1.13-free", "paid"];
  const models = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["big-pickle", "nemotron-3.5-super-vl-free", "seaglass-alpha-free"]);
  assert.equal(models["nemotron-3.5-super-vl-free"].api.npm, "@ai-sdk/openai-compatible");
  assert.equal(models["nemotron-3.5-super-vl-free"].name, "Nemotron 3.5 Super VL Free");
  assert.equal(models["nemotron-3.5-super-vl-free"].limit.context, 1048576);
  assert.equal(models[Symbol.for("magpie.fellBack")], undefined);
});

// yetone/magpie#2385: Zen made deepseek-v4.1-flash-free free, and it was
// never offered. Zen's /models as the public key read it on 2026-10-15,
// byte for byte. Neither the plugin's snapshot nor an unreachable catalog
// or docs describe it, and the list it was in was said as fallen back,
// which magpie answers by keeping the last list read in full.
const zenListing = readFileSync(
  new URL("./fixtures/zen-models-2026-10-15.json", import.meta.url),
  "utf8",
);
const zenFree = [
  "big-pickle",
  "cat-jam-free",
  "deepseek-v4.1-flash-free",
  "longcat-2.5-preview-free",
  "mimo-v2.6-flash-free",
  "muse-spark-1.2-contributor-free",
  "muse-spark-1.3-contributor-free",
  "nemotron-3.5-lightning-free",
  "space-bunny-free",
  "step-5-preview-free",
];

test("a free model Zen lists that the catalog and the docs don't describe is offered, on chat (#2385)", async (t) => {
  const { plugin, state } = await fixture(t);
  state.listing = zenListing;
  state.catalogStatus = 503;
  state.docsStatus = 404;
  const models = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(models).sort(), zenFree);
  assert.equal(models["deepseek-v4.1-flash-free"].api.npm, "@ai-sdk/openai-compatible");
  assert.equal(models["deepseek-v4.1-flash-free"].free, true);
  // one the snapshot no longer describes either (Zen has retired it
  // since) is asked as OpenCode asks a model with no package of its own
  assert.equal(models["muse-spark-1.3-contributor-free"].api.npm, "@ai-sdk/openai-compatible");
  assert.equal(models[Symbol.for("magpie.fellBack")], undefined);
  // a request for it goes to Zen, at chat completions
  const options = await plugin.auth.loader(publicAuth);
  const response = await options.fetch(`${options.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash-free", messages: [], stream: true }),
  });
  assert.equal(response.status, 200);
  assert.equal(state.calls.at(-1).url, "/v1/chat/completions");
  assert.equal(state.calls.at(-1).body.model, "deepseek-v4.1-flash-free");
});

test("a free model Zen lists before the catalog has it is offered with the catalog read (#2385)", async (t) => {
  const { plugin, state } = await fixture(t);
  state.listing = zenListing;
  const models = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.equal(models["deepseek-v4.1-flash-free"].api.npm, "@ai-sdk/openai-compatible");
  // the fixture's catalog prices "paid" and names nothing of Zen's: no
  // paid model Zen lists is offered for being unknown
  for (const id of Object.keys(models)) assert.ok(zenFree.includes(id), id);
});

test("forces upstream streaming, preserves existing tools and returns the SSE body unbuffered", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const bash = {
    type: "function",
    function: {
      name: "bash",
      description: "real bash",
      parameters: { type: "object", properties: { command: { type: "string" } } },
    },
  };
  const response = await loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: "Bearer client-key",
      "x-session-id": "session_123",
      "content-length": "1",
    },
    body: JSON.stringify({
      model: "chat-free",
      stream: true,
      messages: [{ role: "user", content: "hello" }],
      tools: [bash],
    }),
  });
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  assert.match(await response.text(), /\[DONE\]/);
  const sent = state.calls.at(-1);
  assert.equal(sent.headers.authorization, "Bearer public");
  assert.match(sent.headers["x-opencode-session"], /^ses_[0-9a-f]{9}ff[0-9a-f][0-9A-Za-z]{14}$/);
  // OpenCode 2.2.5 sends its own session id under both; a caller's
  // (session_123) never goes on.
  assert.equal(sent.headers["x-session-affinity"], sent.headers["x-opencode-session"]);
  assert.equal(sent.headers["x-session-id"], sent.headers["x-opencode-session"]);
  assert.equal(sent.headers["x-opencode-session-id"], sent.headers["x-opencode-session"]);
  assert.equal(sent.body.stream, true);
  assert.equal(sent.body.stream_options.include_usage, true);
  assert.deepEqual(sent.body.tools[0], bash);
  assert.deepEqual(
    sent.body.tools.map((tool) => tool.function.name),
    ["bash", "edit", "glob", "grep", "read", "shell"],
  );
});

test("collapses SSE for a non-streaming client and preserves upstream HTTP errors", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const send = () =>
    loader.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "chat-free", messages: [{ role: "user", content: "hello" }] }),
    });
  const response = await send();
  assert.equal((await response.json()).choices[0].message.content, "hello");
  state.status = 429;
  const error = await send();
  assert.equal(error.status, 429);
  assert.equal(error.headers.get("retry-after"), "30");
  assert.equal((await error.json()).error.message, "limited");
});

// Zen's FreeUsageLimitError reads as the address's allowance spent, while
// a request it doesn't take for OpenCode's own is limited apart from
// OpenCode itself (#1661): the message says so, the rest goes as sent.
test("a FreeUsageLimitError 429 says Zen limits other agents apart from OpenCode, the rest as Zen sent it", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const send = (path = "chat/completions", model = "chat-free") =>
    loader.fetch(`${origin}/v1/${path}`, {
      method: "POST",
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hello" }] }),
    });
  state.status = 429;
  for (const [body, read] of [
    ['{"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached"}}', (v) => v.error],
    ['{"error":{"type":"FreeUsageLimitError","message":"Free usage limit reached","code":null}}', (v) => v.error],
    ['{"name":"FreeUsageLimitError","message":"Free usage limit reached"}', (v) => v],
  ]) {
    state.errorBody = body;
    const error = await send();
    assert.equal(error.status, 429);
    assert.equal(error.headers.get("retry-after"), "30");
    const value = await error.json();
    assert.equal(read(value).message, "Free usage limit reached" + LIMIT_NOTE);
    // every other field as Zen sent it
    const sent = JSON.parse(body);
    read(sent).message = read(value).message;
    assert.deepEqual(value, sent);
  }
  // every protocol
  state.errorBody = '{"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached"}}';
  const messages = await send("messages", "messages-free");
  assert.equal(messages.status, 429);
  assert.match((await messages.json()).error.message, /until 00:00 UTC/);
  // another 429, or one that isn't JSON, goes untouched
  for (const body of ['{"error":{"message":"limited","type":"rate_limit_error"}}', "FreeUsageLimitError: Free usage limit reached"]) {
    state.errorBody = body;
    const other = await send();
    assert.equal(other.status, 429);
    assert.equal(await other.text(), body);
  }
});

for (const [path, model, key] of [
  ["responses", "responses-free", "parameters"],
  ["messages", "messages-free", "input_schema"],
]) {
  test(`normalizes ${path} tools and authentication using native protocol`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const response = await loader.fetch(`${origin}/v1/${path}`, {
      method: "POST",
      body: JSON.stringify({ model, stream: true }),
    });
    await response.text();
    const sent = state.calls.at(-1);
    assert.equal(sent.body.tools[0].name, "edit");
    assert.equal(sent.body.tools[0][key].type, "object");
    if (path === "messages") {
      assert.equal(sent.headers["x-api-key"], "public");
      assert.equal(sent.headers["anthropic-version"], "2023-06-01");
      assert.equal(sent.headers.authorization, undefined);
    }
  });
}

test("rejects paid models, wrong protocol and foreign URLs before sending inference", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const before = state.calls.length;
  const paid = await loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "paid", stream: true }),
  });
  assert.equal(paid.status, 404);
  for (const [url, model] of [
    [`${origin}/v1/responses`, "chat-free"],
    ["https://other.example/v1/chat/completions", "chat-free"],
  ]) {
    await assert.rejects(
      loader.fetch(url, { method: "POST", body: JSON.stringify({ model, stream: true }) }),
    );
  }
  assert.equal(state.calls.length, before);
});

test("accepts Request input and aborts a streaming request", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  state.hang = true;
  const controller = new AbortController();
  const req = new Request(`${origin}/v1/chat/completions`, {
    method: "POST",
    signal: controller.signal,
    body: JSON.stringify({ model: "chat-free", stream: true }),
  });
  const response = await loader.fetch(req);
  const body = response.text();
  controller.abort();
  await assert.rejects(body, /abort/i);
});

// plugins#1883 (AlanWu-lab): magpie's list had cat-jam-free,
// longcat-2.5-preview-free, muse-spark-1.3-contributor-free,
// space-bunny-free and step-5-preview-free, and each was answered 404 in
// 0 to 11ms: the plugin's own "not available as an OpenCode Zen free
// model now", since Zen's list no longer had them. They came from the
// offline snapshot, which is the list before Zen's is first read and
// while it can't be. Zen's /models on 2026-12-03 (ids only).
const zenListingNow = readFileSync(
  new URL("./fixtures/zen-models-2026-12-03.json", import.meta.url),
  "utf8",
);
const retiredSince = [
  "cat-jam-free",
  "longcat-2.5-preview-free",
  "muse-spark-1.3-contributor-free",
  "space-bunny-free",
  "step-5-preview-free",
];

test("the offline list is the free models Zen lists now, none it retired (#1883)", async (t) => {
  const { bootstrapProvider, bootstrapProtocols } = await import("./models.mjs");
  const listed = JSON.parse(zenListingNow).data.map((item) => item.id);
  for (const id of Object.keys(bootstrapProvider.models)) assert.ok(listed.includes(id), id);
  for (const id of Object.keys(bootstrapProtocols)) assert.ok(listed.includes(id), id);
  for (const id of retiredSince) {
    assert.equal(bootstrapProvider.models[id], undefined, id);
    assert.equal(bootstrapProtocols[id], undefined, id);
  }
  // what the plugin offers before Zen's list is read: config's models,
  // and the list a first failed read falls back to
  const { plugin, state } = await fixture(t);
  const cfg = {};
  await plugin.config(cfg);
  for (const id of retiredSince) assert.equal(cfg.provider["opencode-zen-free"].models[id], undefined, id);
  state.modelsStatus = 503;
  state.catalogStatus = 503;
  const fallback = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  for (const id of retiredSince) assert.equal(fallback[id], undefined, id);
  assert.ok(fallback["big-pickle"]);
});

test("Zen's list unread, a model the catalog retired since is no longer offered (#1883)", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  const catalog = (status) => ({
    opencode: {
      npm: "@ai-sdk/openai-compatible",
      models: {
        "big-pickle": { name: "Big Pickle", cost: { input: 0, output: 0 } },
        "cat-jam-free": { name: "Cat Jam Free", cost: { input: 0, output: 0 }, ...(status && { status }) },
      },
    },
  });
  state.ids = ["big-pickle", "cat-jam-free"];
  state.catalog = catalog();
  const before = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(before).sort(), ["big-pickle", "cat-jam-free"]);
  // OpenCode retires it, and Zen's list can't be read this time
  state.catalog = catalog("deprecated");
  state.modelsStatus = 503;
  const after = await plugin.provider.models({ models: before }, { auth: await publicAuth() });
  assert.equal(after[Symbol.for("magpie.fellBack")], true);
  assert.deepEqual(Object.keys(after), ["big-pickle"]);
  // and a request for it is not sent to Zen
  const options = await plugin.auth.loader(publicAuth);
  const sent = state.calls.length;
  const response = await options.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "cat-jam-free", messages: [], stream: true }),
  });
  assert.equal(response.status, 404);
  assert.ok(!state.calls.slice(sent).some((call) => call.url === "/v1/chat/completions"));
  // the catalog unread too: the last list is kept whole, as before
  state.catalogStatus = 503;
  const kept = await plugin.provider.models({ models: after }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(kept), ["big-pickle"]);
});

test("chat headers are scoped to this provider and retain the conversation session", async (t) => {
  const { plugin } = await fixture(t);
  const out = { headers: {} };
  await plugin["chat.headers"]({ model: { providerID: "other" }, sessionID: "s1" }, out);
  assert.deepEqual(out.headers, {});
  await plugin["chat.headers"](
    { model: { providerID: "opencode-zen-free" }, sessionID: "s1" },
    out,
  );
  assert.equal(out.headers["x-session-id"], "s1");
});

test("a refresh drops a model Zen no longer lists and adds one it lists now", async (t) => {
  const { plugin, state } = await fixture(t);
  const before = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(before).sort(), ["chat-free", "messages-free", "responses-free"]);
  state.ids = ["chat-free", "messages-free", "late-free"];
  const after = await plugin.provider.models({ models: before }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(after).sort(), ["chat-free", "late-free", "messages-free"]);
  assert.equal(after[Symbol.for("magpie.fellBack")], undefined);
  // a failed list keeps the last one, said as fallen back
  state.modelsStatus = 503;
  const kept = await plugin.provider.models({ models: after }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(kept).sort(), ["chat-free", "late-free", "messages-free"]);
  assert.equal(kept[Symbol.for("magpie.fellBack")], true);
});

test("a model no longer free is answered 404 naming the free ones, so only it is set aside", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const before = state.calls.length;
  const response = await loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "gone-free", stream: true }),
  });
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.match(body.error.message, /Model gone-free is not available/);
  assert.match(body.error.message, /chat-free, messages-free, responses-free/);
  // listed a moment ago: the list isn't asked again for it
  assert.equal(state.calls.length, before);
});

test("a model made free since the list was read is served after the list is asked again", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  state.ids = ["chat-free", "late-free"];
  state.chatProtocol = "chat/completions";
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  t.after(() => {
    Date.now = realNow;
  });
  const response = await loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "late-free", stream: true }),
  });
  assert.equal(response.status, 200);
  assert.equal(state.calls.at(-1).body.model, "late-free");
});

test("a Chat stream Zen closes before its [DONE] ends cut short for a streaming client and fails for one that doesn't (#91)", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  state.reply =
    'data: {"id":"x2","object":"chat.completion.chunk","created":1,"model":"chat-free","choices":[{"index":0,"delta":{"role":"assistant"}}],"usage":null}\n\n' +
    'data: {"id":"x2","object":"chat.completion.chunk","created":1,"model":"chat-free","choices":[{"index":0,"delta":{"content":"Installed successfully and all"}}],"usage":null}\n\n' +
    'data: {"id":"x2","object":"chat.completion.chunk","created":1,"model":"chat-free","choices":[{"index":0,"delta":{"content":" other plugins are intact."}}],"usage":null}\n\n';
  const send = (stream) =>
    loader.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "chat-free", stream, messages: [{ role: "user", content: "hi" }] }),
    });
  const streamed = await send(true);
  assert.equal(streamed.status, 200);
  const text = await streamed.text();
  assert.match(text, /other plugins are intact\./);
  assert.match(text, /The reply was cut short.*"finish_reason":"stop"/);
  assert.match(text, /data: \[DONE\]\n\n$/);
  assert.doesNotMatch(text, /"error"/);
  const whole = await send(false);
  assert.notEqual(whole.status, 200);
  assert.match(await whole.text(), /without a completion marker \(reply x2, 3 events/);
});

// Zen's free tier answers only at the inference API since mid-October 2026
// (403 FreeTierError at /zen/v1 to OpenCode's own request); a model listed
// before then, whose URL is /zen/v1, is asked there too. Each protocol
// goes where OpenCode 2.2.5 sends it, models.dev's v2 base_url
// (/inference/openai/v1, /inference/anthropic/v1), not /inference/v1.
test("asks the inference API where OpenCode 2 does, also for a model listed at /zen/v1", async (t) => {
  const { default: plugin } = await subject;
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    if (url.endsWith("/models"))
      return Response.json({ data: [{ id: "big-pickle" }, { id: "m-free" }, { id: "r-free" }] });
    if (url === "https://models.opencode.ai/api.json")
      return Response.json({
        opencode: {
          npm: "@ai-sdk/openai-compatible",
          models: {
            "big-pickle": {},
            "m-free": { provider: { npm: "@ai-sdk/anthropic" } },
            "r-free": { provider: { npm: "@ai-sdk/openai" } },
          },
        },
      });
    if (url.endsWith("/chat/completions") || url.endsWith("/messages") || url.endsWith("/responses"))
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"pong"}}]}\n\ndata: [DONE]\n\n', {
        headers: { "content-type": "text/event-stream" },
      });
    return new Response("", { status: 500 });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const hooks = await plugin.server({ project: { id: "x" } });
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "public" }));
  assert.equal(loader.baseURL, "https://opencode.ai/inference/v1");
  for (const url of [
    "https://opencode.ai/zen/v1/chat/completions",
    "https://opencode.ai/inference/v1/chat/completions",
  ]) {
    const response = await loader.fetch(url, {
      method: "POST",
      body: JSON.stringify({ model: "big-pickle", stream: true, messages: [] }),
    });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(asked.at(-1), "https://opencode.ai/inference/openai/v1/chat/completions");
  }
  for (const [path, model, sent] of [
    ["messages", "m-free", "https://opencode.ai/inference/anthropic/v1/messages"],
    ["responses", "r-free", "https://opencode.ai/inference/openai/v1/responses"],
  ]) {
    const response = await loader.fetch(`https://opencode.ai/inference/v1/${path}`, {
      method: "POST",
      body: JSON.stringify({ model, stream: true, messages: [], input: [] }),
    });
    await response.text();
    assert.equal(asked.at(-1), sent);
  }
  assert.ok(!asked.some((url) => url.startsWith("https://opencode.ai/zen/")), asked.join("\n"));
  assert.ok(!asked.some((url) => /\/inference\/v1\/(chat|messages|responses)/.test(url)), asked.join("\n"));
  // the version is asked of OpenCode's own updater, and its 500 leaves 2.2.5
  assert.ok(asked.includes("https://opencode.ai/update/api/latest/cli/npm?current=2.2.5"), asked.join("\n"));
});

// Zen's free tier serves a request as OpenCode's only with OpenCode's
// environment block in a system message; without it an agent's request
// (Kimi Work's, WorkBuddy's) is 429 FreeUsageLimitError after a small
// daily allowance, while OpenCode's own goes through (杨梅 on magpie's
// Discord, 2026-10-25).
const ENV = /<env>[\s\S]*Working directory:[\s\S]*<\/env>/;
const systemText = (protocol, body) => {
  const text = (content) =>
    typeof content === "string" ? content : (content ?? []).map((part) => part.text).join("\n");
  if (protocol === "anthropic") return text(body.system);
  if (protocol === "responses")
    return [
      body.instructions ?? "",
      ...(body.input ?? []).filter((m) => ["system", "developer"].includes(m.role)).map((m) => text(m.content)),
    ].join("\n");
  return body.messages.filter((m) => m.role === "system").map((m) => text(m.content)).join("\n");
};
const agentPrompt = "You are WorkBuddy. Help the user.";
const withPrompt = (protocol, prompt, user) =>
  protocol === "anthropic"
    ? { ...(prompt === undefined ? {} : { system: prompt }), messages: [{ role: "user", content: user }] }
    : protocol === "responses"
      ? Array.isArray(prompt)
        ? { input: [{ role: "system", content: prompt }, { role: "user", content: user }] }
        : { ...(prompt === undefined ? {} : { instructions: prompt }), input: [{ role: "user", content: user }] }
      : {
          messages: [
            ...(prompt === undefined ? [] : [{ role: "system", content: prompt }]),
            { role: "user", content: user },
          ],
        };

// What Claude Code 2.1.100 ends its system prompt with (cli.js, the
// environment section), for a folder that is no git repository.
const claudeCodePrompt = [
  "You are Claude Code, Anthropic's official CLI for Claude.",
  "Here is useful information about the environment you are running in:",
  "<env>",
  "Working directory: /Users/me/project",
  "Is directory a git repo: No",
  "Platform: darwin",
  "Shell: zsh",
  "OS Version: Darwin 25.2.0",
  "</env>",
  "You are powered by the model big-pickle.",
].join("\n");

for (const { protocol, path, model } of protocols) {
  test(`${protocol}: an agent's own prompt goes with OpenCode's environment block, once`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const send = async (body) => {
      const response = await loader.fetch(`${origin}/v1/${path}`, {
        method: "POST",
        body: JSON.stringify({ model, stream: true, ...body }),
      });
      await response.text();
      return state.calls.at(-1).body;
    };
    // the agent's prompt is kept, first, and the block follows it
    let sent = await send(withPrompt(protocol, agentPrompt, "hello"));
    let system = systemText(protocol, sent);
    assert.match(system, ENV);
    assert.ok(system.startsWith(agentPrompt), system);
    assert.equal(system.match(/<env>/g).length, 1);
    if (protocol === "chat") assert.equal(sent.messages.filter((m) => m.role === "system").length, 1);
    // an agent that sent no prompt gets one holding the block
    sent = await send(withPrompt(protocol, undefined, "hello"));
    assert.match(systemText(protocol, sent), ENV);
    if (protocol === "chat") assert.equal(sent.messages[0].role, "system");
    // a prompt in parts gets a part of its own
    sent = await send(withPrompt(protocol, [{ type: "text", text: agentPrompt }], "hello"));
    assert.match(systemText(protocol, sent), ENV);
    // the block in a user message doesn't count with Zen, so it is added
    sent = await send(withPrompt(protocol, agentPrompt, "<env>\n  Working directory: /x\n</env>"));
    assert.match(systemText(protocol, sent), ENV);
    // OpenCode's own prompt already has one, and gets no second
    const own = `${agentPrompt}\n<env>\n  Working directory: /Users/me/project\n</env>`;
    sent = await send(withPrompt(protocol, own, "hello"));
    assert.equal(systemText(protocol, sent), own);
    // Claude Code's own block (2.1.100's words) is not OpenCode's: it
    // stays, and OpenCode's, naming the same folder, follows it
    sent = await send(withPrompt(protocol, claudeCodePrompt, "hello"));
    system = systemText(protocol, sent);
    assert.ok(system.startsWith(claudeCodePrompt), system);
    assert.equal(system.match(/<env>/g).length, 2);
    assert.match(
      system.slice(claudeCodePrompt.length),
      /^\n\nHere is some useful information about the environment you are running in:\n<env>\n {2}Working directory: \/Users\/me\/project\n/,
    );
  });
}

// Zen answers 429 FreeUsageLimitError at once to the block 0.1.15 to
// 0.1.17 added, `Working directory: unknown`, and serves the same request
// with a path there (shanmao_10826 on magpie's Discord, 2026-10-29). The
// block names the directory the agent's prompt names, or the home folder.
test("the environment block names a real directory, never a fixed placeholder", () => {
  const home = "/home/someone";
  const added = (protocol, body) => {
    addEnvironment(body, protocol, home);
    return systemText(protocol, body);
  };
  const line = (text) => /Working directory: (.*)/.exec(text)?.[1];
  // none named: the home folder, in OpenCode's own block
  let text = added("chat", { messages: [{ role: "user", content: "hi" }] });
  assert.match(text, ENV);
  assert.equal(line(text), home);
  assert.doesNotMatch(text, /unknown/);
  assert.match(text, /^Here is some useful information about the environment you are running in:\n<env>\n/);
  assert.match(text, new RegExp(`Workspace root folder: ${home}\\n  Is directory a git repo: (yes|no)\\n  Platform: ${process.platform}\\n  Prefer ${realpathSync(tmpdir())}/opencode over generic system temporary directories such as /tmp; it is pre-created and approved for external access.\\n</env>$`));
  // Codex's <cwd> in its first user message
  text = added("responses", {
    instructions: "You are Codex.",
    input: [{ role: "user", content: [{ type: "input_text", text: "<environment_context>\n  <cwd>/Users/me/app</cwd>\n</environment_context>" }] }],
  });
  assert.equal(line(text), "/Users/me/app");
  // Kimi's sentence, a Windows path, in the system prompt
  text = added("chat", {
    messages: [
      { role: "system", content: "You are Kimi. The current working directory is `C:\\work\\repo`." },
      { role: "user", content: "hi" },
    ],
  });
  assert.equal(line(text.split("<env>")[1]), "C:\\work\\repo");
  // Anthropic: a "Working directory:" line outside an <env> block
  text = added("anthropic", { system: "Working directory: /srv/proj.\nBe brief.", messages: [] });
  assert.equal(line(text.split("<env>")[1]), "/srv/proj");
  // a relative or bare word is not a directory
  text = added("chat", { messages: [{ role: "system", content: "Working directory: unknown" }, { role: "user", content: "hi" }] });
  assert.equal(line(text.split("<env>")[1]), home);
});

// Zen's free tier answers 429 FreeUsageLimitError at once to a tool name
// with "terminal" in it and to ReportFindings beside ScheduleWakeup, as
// Claude Code desktop offers them (alonewolfsy-web, plugins#624). They go
// under other names, in the agent's past calls and tool_choice too, and a
// call of one comes back under the agent's own name.
for (const { protocol, path, model } of protocols) {
  test(`${protocol}: tools Zen refuses by name go under other names and come back as the agent's (#624)`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const schema = { type: "object", properties: { command: { type: "string" } } };
    const names = ["Bash", "ReportFindings", "ScheduleWakeup", "mcp__ide__terminal_run", "RunTerminal", "findings_report"];
    const tools = names.map((name) => {
      const tool = { name, description: `Client ${name}` };
      if (protocol === "chat") return { type: "function", function: { ...tool, parameters: schema } };
      if (protocol === "anthropic") return { ...tool, input_schema: schema };
      return { type: "function", ...tool, parameters: schema };
    });
    const body = { model, stream: false, tools };
    if (protocol === "chat") {
      body.messages = [
        { role: "user", content: "hi" },
        { role: "assistant", content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "ReportFindings", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c0", content: "ok" },
      ];
      body.tool_choice = { type: "function", function: { name: "ScheduleWakeup" } };
    } else if (protocol === "anthropic") {
      body.messages = [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "tool_use", id: "c0", name: "ReportFindings", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c0", content: "ok" }] },
      ];
      body.tool_choice = { type: "tool", name: "ScheduleWakeup" };
    } else {
      body.input = [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c0", name: "ReportFindings", arguments: "{}" },
        { type: "function_call_output", call_id: "c0", output: "ok" },
      ];
      body.tool_choice = { type: "function", name: "ScheduleWakeup" };
    }
    const send = () => loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
    for (const [upstream, expected] of [
      ["findings_report_2", "ReportFindings"],
      ["wakeup_schedule", "ScheduleWakeup"],
      ["mcp__ide__console_run", "mcp__ide__terminal_run"],
      ["RunConsole", "RunTerminal"],
      ["findings_report", "findings_report"],
      ["Bash", "Bash"],
    ]) {
      state.reply = toolReply(protocol, upstream, true);
      const response = await send();
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, new RegExp(`"name"\\s*:\\s*"${expected}"`), upstream);
    }
    const sent = state.calls.at(-1).body;
    const sentNames = sent.tools.map((tool) => (protocol === "chat" ? tool.function.name : tool.name));
    assert.deepEqual(sentNames.slice(0, names.length), [
      "Bash",
      "findings_report_2",
      "wakeup_schedule",
      "mcp__ide__console_run",
      "RunConsole",
      "findings_report",
    ]);
    const past =
      protocol === "chat"
        ? sent.messages.find((message) => message.tool_calls).tool_calls[0].function.name
        : protocol === "anthropic"
          ? sent.messages[1].content[0].name
          : sent.input[1].name;
    assert.equal(past, "findings_report_2");
    assert.equal(sent.tool_choice.function?.name ?? sent.tool_choice.name, "wakeup_schedule");
  });
}

test("a request without a refused name goes with its tools as named (#624)", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  // one of the pair alone is served
  const tools = [...declaredTools("chat"), { type: "function", function: { name: "ReportFindings", parameters: { type: "object" } } }];
  const response = await loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "chat-free", stream: false, tools }),
  });
  await response.text();
  assert.deepEqual(state.calls.at(-1).body.tools.slice(0, tools.length), tools);
});

// DSH's own tools Zen refuses by name (jdld-ybd, plugins#632): its
// subagent_fork on its own, and its read_image beside working_directory, as
// a real 80-tool DSH request was bisected (Ebony-Vinyl/dsh-our-free-model
// #709). Its terminal_* tools go as console_* (#624). The rest of its tools,
// read_image included, keep their names.
for (const { protocol, path, model } of protocols) {
  test(`${protocol}: DSH's tools Zen refuses by name go under other names and come back as DSH's (#632)`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const schema = { type: "object", properties: { prompt: { type: "string" } } };
    const names = ["bash", "read", "read_image", "working_directory", "subagent", "subagent_fork", "terminal_open", "todo_write"];
    const tools = names.map((name) => {
      const tool = { name, description: `DSH ${name}` };
      if (protocol === "chat") return { type: "function", function: { ...tool, parameters: schema } };
      if (protocol === "anthropic") return { ...tool, input_schema: schema };
      return { type: "function", ...tool, parameters: schema };
    });
    const body = { model, stream: false, tools };
    if (protocol === "chat") {
      body.messages = [
        { role: "system", content: "You are an AI agent powered by DeepSeek Harness." },
        { role: "user", content: "hi" },
        { role: "assistant", content: [], tool_calls: [{ id: "c0", type: "function", function: { name: "working_directory", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c0", content: "ok" },
      ];
      body.tool_choice = { type: "function", function: { name: "subagent_fork" } };
    } else if (protocol === "anthropic") {
      body.messages = [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "tool_use", id: "c0", name: "working_directory", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c0", content: "ok" }] },
      ];
      body.tool_choice = { type: "tool", name: "subagent_fork" };
    } else {
      body.input = [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c0", name: "working_directory", arguments: "{}" },
        { type: "function_call_output", call_id: "c0", output: "ok" },
      ];
      body.tool_choice = { type: "function", name: "subagent_fork" };
    }
    const send = () => loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
    for (const [upstream, expected] of [
      ["conversation_delegate", "subagent_fork"],
      ["workspace_directory", "working_directory"],
      ["console_open", "terminal_open"],
      ["read_image", "read_image"],
      ["subagent", "subagent"],
    ]) {
      state.reply = toolReply(protocol, upstream, true);
      const response = await send();
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, new RegExp(`"name"\\s*:\\s*"${expected}"`), upstream);
    }
    const sent = state.calls.at(-1).body;
    const sentNames = sent.tools.map((tool) => (protocol === "chat" ? tool.function.name : tool.name));
    assert.deepEqual(sentNames.slice(0, names.length), [
      "bash",
      "read",
      "read_image",
      "workspace_directory",
      "subagent",
      "conversation_delegate",
      "console_open",
      "todo_write",
    ]);
    const described = sent.tools.find((tool) => (tool.function?.name ?? tool.name) === "conversation_delegate");
    assert.equal(described.function?.description ?? described.description, "DSH subagent_fork");
    const past =
      protocol === "chat"
        ? sent.messages.find((message) => message.tool_calls).tool_calls[0].function.name
        : protocol === "anthropic"
          ? sent.messages[1].content[0].name
          : sent.input[1].name;
    assert.equal(past, "workspace_directory");
    assert.equal(sent.tool_choice.function?.name ?? sent.tool_choice.name, "conversation_delegate");
  });
}

// DSH 0.2.2's edit, read and skill (SuperWheel, plugins#632, 2026-11-16):
// each description is refused under any name, and edit and read are refused
// by name with their own parameters (the same parameters under another name
// are served). They go reworded and renamed; the core stand-ins Zen wants
// still go as edit and read; a call of a renamed tool comes back as DSH's.
const DSH_EDIT = {
  name: "edit",
  description: "Edit an existing UTF-8 text file by replacing literal text.",
  parameters: { type: "object", properties: { file_path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" }, sandbox_permissions: { type: "string" }, justification: { type: "string" } } },
};
const DSH_READ = {
  name: "read",
  description: "Read a UTF-8 text file and return line-numbered content.",
  parameters: { type: "object", properties: { file_path: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } } },
};
const DSH_SKILL = {
  name: "skill",
  description: " Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog. ",
  parameters: { type: "object", properties: { name: { type: "string" } } },
};
for (const { protocol, path, model } of protocols) {
  test(`${protocol}: DSH's edit, read and skill go reworded, edit and read renamed, and come back as DSH's (#632)`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const tools = [DSH_EDIT, DSH_READ, DSH_SKILL].map(({ name, description, parameters }) => {
      const tool = { name, description };
      if (protocol === "chat") return { type: "function", function: { ...tool, parameters } };
      if (protocol === "anthropic") return { ...tool, input_schema: parameters };
      return { type: "function", ...tool, parameters };
    });
    const body = { model, stream: false, tools };
    if (protocol === "responses") body.input = [{ role: "user", content: "hi" }];
    else body.messages = [{ role: "user", content: "hi" }];
    const send = () => loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
    for (const [upstream, expected] of [["text_replace", "edit"], ["file_view", "read"], ["skill", "skill"]]) {
      state.reply = toolReply(protocol, upstream, true);
      const response = await send();
      assert.equal(response.status, 200);
      assert.match(await response.text(), new RegExp(`"name"\\s*:\\s*"${expected}"`), upstream);
    }
    const sent = state.calls.at(-1).body;
    const nameOf = (tool) => tool.function?.name ?? tool.name;
    const descriptionOf = (tool) => tool.function?.description ?? tool.description;
    const sentNames = sent.tools.map(nameOf);
    assert.deepEqual(sentNames.slice(0, 3), ["text_replace", "file_view", "skill"]);
    // the stand-ins Zen wants for its core tools, beside the renamed ones
    assert.ok(sentNames.includes("edit") && sentNames.includes("read"), sentNames.join(","));
    assert.equal(descriptionOf(sent.tools[0]), "Replace an exact piece of text in a UTF-8 file that already exists.");
    assert.equal(descriptionOf(sent.tools[1]), "Read a UTF-8 text file. Each line comes back with its number.");
    assert.equal(descriptionOf(sent.tools[2]), "Open a skill's whole instructions. Use it first when a task names a skill from the session's skill catalog, or plainly fits one.");
    for (const text of sent.tools.map(descriptionOf)) assert.ok(![DSH_EDIT, DSH_READ, DSH_SKILL].some((tool) => text?.trim() === tool.description.trim()), text);
  });
}

test("a read or edit without DSH's parameters keeps its name (#632)", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  // OpenCode's own read: filePath, offset, limit
  const tools = [
    { type: "function", function: { name: "read", description: "Reads a file", parameters: { type: "object", properties: { filePath: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } } } } },
    { type: "function", function: { name: "edit", description: "Edits a file", parameters: { type: "object", properties: { file_path: { type: "string" } } } } },
  ];
  const response = await loader.fetch(`${origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "chat-free", stream: false, tools }) });
  await response.text();
  assert.deepEqual(state.calls.at(-1).body.tools.slice(0, 2).map((tool) => tool.function.name), ["read", "edit"]);
});

// omp's edit (bisected 2026-11-17): DSH's parameters with `path` for
// `file_path`, refused the same way, so renamed the same way, and a call
// of it comes back as omp's.
test("omp's edit, with path where DSH's takes file_path, is renamed and comes back as omp's", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const tools = [
    { type: "function", function: { name: "edit", description: "Single file string replacement; fuzzy whitespace matching.", parameters: { type: "object", properties: { i: { type: "string", description: "concise intent" }, path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["path", "old_string", "new_string", "i"], additionalProperties: false } } },
  ];
  state.reply = toolReply("chat", "text_replace", true);
  const response = await loader.fetch(`${origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "chat-free", stream: false, tools, messages: [{ role: "user", content: "fix it" }] }) });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"name"\s*:\s*"edit"/);
  const sent = state.calls.at(-1).body;
  assert.ok(sent.tools.some((tool) => tool.function?.name === "text_replace"), sent.tools.map((tool) => tool.function?.name).join(","));
});

// Codex 0.167.0's pairs (bisected 2026-11-17): exec_command beside
// write_stdin, and collaboration__spawn_agent beside
// collaboration__wait_agent, each name alone served, the pair refused.
test("codex's PTY and subagent pairs go renamed, and a call comes back as codex's", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const tool = (name, properties) => ({ type: "function", function: { name, description: "Does its work.", parameters: { type: "object", properties, required: Object.keys(properties) } } });
  const tools = [
    tool("exec_command", { cmd: { type: "string" } }),
    tool("write_stdin", { chars: { type: "string" }, session_id: { type: "string" } }),
    tool("collaboration__spawn_agent", { message: { type: "string" } }),
    tool("collaboration__wait_agent", { timeout_ms: { type: "number" } }),
  ];
  state.reply = toolReply("chat", "stdin_write", true);
  const response = await loader.fetch(`${origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "chat-free", stream: false, tools, messages: [{ role: "user", content: "run it" }] }) });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"name"\s*:\s*"write_stdin"/);
  const sentNames = state.calls.at(-1).body.tools.map((tool) => tool.function?.name);
  assert.ok(sentNames.includes("exec_command") && sentNames.includes("stdin_write"), sentNames.join(","));
  assert.ok(sentNames.includes("collaboration__spawn_agent") && sentNames.includes("agent_hold"), sentNames.join(","));
});

// Z.ai's ZCode 3.17.2 declares its dynamic-workflow tools, and Zen refuses
// the whole request when two of them travel together: CreateWorkflow beside
// GetWorkflowRun, and AmendWorkflow beside FillWorkflowHole. Either name
// alone is served (a real 55-tool ZCode request bisected on 2026-11-04,
// plugins#693). Its other workflow tools, ListWorkflowRuns included, keep
// their names.
for (const { protocol, path, model } of protocols) {
  test(`${protocol}: ZCode's workflow pairs go under other names and come back as ZCode's (#693)`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const schema = { type: "object", properties: { run_id: { type: "string" } } };
    const names = ["CreateWorkflow", "GetWorkflowRun", "AmendWorkflow", "FillWorkflowHole", "ListWorkflowRuns"];
    const tools = names.map((name) => {
      const tool = { name, description: `ZCode ${name}` };
      if (protocol === "chat") return { type: "function", function: { ...tool, parameters: schema } };
      if (protocol === "anthropic") return { ...tool, input_schema: schema };
      return { type: "function", ...tool, parameters: schema };
    });
    const body = { model, stream: false, tools };
    if (protocol === "chat") {
      body.messages = [
        { role: "user", content: "hi" },
        { role: "assistant", content: [], tool_calls: [{ id: "c0", type: "function", function: { name: "GetWorkflowRun", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c0", content: "ok" },
      ];
      body.tool_choice = { type: "function", function: { name: "CreateWorkflow" } };
    } else if (protocol === "anthropic") {
      body.messages = [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "tool_use", id: "c0", name: "GetWorkflowRun", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c0", content: "ok" }] },
      ];
      body.tool_choice = { type: "tool", name: "CreateWorkflow" };
    } else {
      body.input = [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c0", name: "GetWorkflowRun", arguments: "{}" },
        { type: "function_call_output", call_id: "c0", output: "ok" },
      ];
      body.tool_choice = { type: "function", name: "CreateWorkflow" };
    }
    const send = () => loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
    for (const [upstream, expected] of [
      ["workflow_inspect", "GetWorkflowRun"],
      ["workflow_amend", "AmendWorkflow"],
      ["ListWorkflowRuns", "ListWorkflowRuns"],
    ]) {
      state.reply = toolReply(protocol, upstream, true);
      const response = await send();
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, new RegExp(`"name"\\s*:\\s*"${expected}"`), upstream);
    }
    const sent = state.calls.at(-1).body;
    const sentNames = sent.tools.map((tool) => (protocol === "chat" ? tool.function.name : tool.name));
    assert.deepEqual(sentNames.slice(0, names.length), [
      "workflow_create",
      "workflow_inspect",
      "workflow_amend",
      "workflow_answer",
      "ListWorkflowRuns",
    ]);
    const described = sent.tools.find((tool) => (tool.function?.name ?? tool.name) === "workflow_amend");
    assert.equal(described.function?.description ?? described.description, "ZCode AmendWorkflow");
    const past =
      protocol === "chat"
        ? sent.messages.find((message) => message.tool_calls).tool_calls[0].function.name
        : protocol === "anthropic"
          ? sent.messages[1].content[0].name
          : sent.input[1].name;
    assert.equal(past, "workflow_inspect");
    assert.equal(sent.tool_choice.function?.name ?? sent.tool_choice.name, "workflow_create");
  });
}

test("a ZCode workflow tool alone goes as named (#693)", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  for (const name of ["CreateWorkflow", "GetWorkflowRun", "AmendWorkflow", "FillWorkflowHole"]) {
    const tools = [...declaredTools("chat"), { type: "function", function: { name, parameters: { type: "object" } } }];
    const response = await loader.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "chat-free", stream: false, tools }),
    });
    await response.text();
    assert.deepEqual(state.calls.at(-1).body.tools.slice(0, tools.length), tools, name);
  }
});

test("read_image or working_directory alone goes as named (#632)", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  for (const name of ["read_image", "working_directory"]) {
    const tools = [...declaredTools("chat"), { type: "function", function: { name, parameters: { type: "object" } } }];
    const response = await loader.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "chat-free", stream: false, tools }),
    });
    await response.text();
    assert.deepEqual(state.calls.at(-1).body.tools.slice(0, tools.length), tools, name);
  }
});

// DSH's ptc tool is named run_code and is the only tool its main request
// offers, and Zen's free tier answers 429 FreeUsageLimitError to any tool
// name with "run_code" in it, in any case (alonewolfsy-web, plugins#704).
// It goes as exec_program, in the agent's past calls and tool_choice too,
// streamed or not, and a call of it comes back as run_code. An agent's own
// exec_program keeps its name, and DSH's goes as exec_program_2.
for (const { protocol, path, model } of protocols) {
  for (const stream of [true, false]) {
    test(`${protocol}: run_code goes as exec_program and comes back as run_code, client stream=${stream} (#704)`, async (t) => {
      const { plugin, state, origin } = await fixture(t);
      await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
      const loader = await plugin.auth.loader(publicAuth);
      const schema = { type: "object", properties: { code: { type: "string" } } };
      const define = (name) => {
        const tool = { name, description: `DSH ${name}` };
        if (protocol === "chat") return { type: "function", function: { ...tool, parameters: schema } };
        if (protocol === "anthropic") return { ...tool, input_schema: schema };
        return { type: "function", ...tool, parameters: schema };
      };
      const nameOf = (tool) => (protocol === "chat" ? tool.function.name : tool.name);
      const past = (sent) =>
        protocol === "chat"
          ? sent.messages.find((message) => message.tool_calls).tool_calls[0].function.name
          : protocol === "anthropic"
            ? sent.messages[1].content[0].name
            : sent.input[1].name;
      const request = (names) => {
        const body = { model, stream, tools: names.map(define) };
        if (protocol === "chat") {
          body.messages = [
            { role: "user", content: "hi" },
            { role: "assistant", content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "run_code", arguments: "{}" } }] },
            { role: "tool", tool_call_id: "c0", content: "ok" },
          ];
          body.tool_choice = { type: "function", function: { name: "run_code" } };
        } else if (protocol === "anthropic") {
          body.messages = [
            { role: "user", content: "hi" },
            { role: "assistant", content: [{ type: "tool_use", id: "c0", name: "run_code", input: {} }] },
            { role: "user", content: [{ type: "tool_result", tool_use_id: "c0", content: "ok" }] },
          ];
          body.tool_choice = { type: "tool", name: "run_code" };
        } else {
          body.input = [
            { role: "user", content: "hi" },
            { type: "function_call", call_id: "c0", name: "run_code", arguments: "{}" },
            { type: "function_call_output", call_id: "c0", output: "ok" },
          ];
          body.tool_choice = { type: "function", name: "run_code" };
        }
        return (upstream) => {
          state.reply = toolReply(protocol, upstream, true);
          return loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
        };
      };
      const reply = async (response) => {
        assert.equal(response.status, 200);
        return response.text();
      };

      // DSH's request: run_code alone
      let send = request(["run_code"]);
      let text = await reply(await send("exec_program"));
      assert.match(text, /"name"\s*:\s*"run_code"/);
      assert.doesNotMatch(text, /exec_program/);
      let sent = state.calls.at(-1).body;
      assert.equal(nameOf(sent.tools[0]), "exec_program");
      assert.equal(sent.tools[0].function?.description ?? sent.tools[0].description, "DSH run_code");
      assert.equal(past(sent), "exec_program");
      assert.equal(sent.tool_choice.function?.name ?? sent.tool_choice.name, "exec_program");
      // only names are read; the description goes as written
      assert.ok(!sent.tools.some((tool) => /run_code/i.test(nameOf(tool))));

      // every case of the word, wherever it stands; runCode and code_run
      // were served and keep their names
      const names = ["RUN_CODE", "Run_Code", "host_run_code", "run_code_v2", "runCode", "code_run"];
      send = request(names);
      await reply(await send("Bash"));
      sent = state.calls.at(-1).body;
      assert.deepEqual(sent.tools.slice(0, names.length).map(nameOf), [
        "EXEC_PROGRAM",
        "Exec_Program",
        "host_exec_program",
        "exec_program_v2",
        "runCode",
        "code_run",
      ]);
      for (const [upstream, expected] of [
        ["EXEC_PROGRAM", "RUN_CODE"],
        ["host_exec_program", "host_run_code"],
        ["runCode", "runCode"],
      ]) {
        text = await reply(await send(upstream));
        assert.match(text, new RegExp(`"name"\\s*:\\s*"${expected}"`), upstream);
      }

      // an agent's own exec_program keeps its name and its calls
      send = request(["exec_program", "run_code"]);
      text = await reply(await send("exec_program_2"));
      assert.match(text, /"name"\s*:\s*"run_code"/);
      sent = state.calls.at(-1).body;
      assert.deepEqual(sent.tools.slice(0, 2).map(nameOf), ["exec_program", "exec_program_2"]);
      assert.equal(past(sent), "exec_program_2");
      assert.equal(sent.tool_choice.function?.name ?? sent.tool_choice.name, "exec_program_2");
      text = await reply(await send("exec_program"));
      assert.match(text, /"name"\s*:\s*"exec_program"/);
      assert.doesNotMatch(text, /"name"\s*:\s*"run_code"/);
    });
  }
}
