import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import test from "node:test";
import { protocols, declaredTools, toolReply } from "./tool-fixtures.mjs";
import { addEnvironment, environment, keptProject, latestVersion, LIMIT_NOTE, placeElsewhere, projectID, spaced, statedDirectory, systemSaid, traceHeaders, userAgent, wireName } from "./provider.mjs";

// literal(text): text as a RegExp matches it, a Windows path's backslashes too.
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const subject = import("./index.mjs").then((module) => ({
  default: { server: module.ZenFreePlugin },
}));

async function fixture(t, input = {}, options = {}) {
  const state = { calls: [], status: 200, modelsStatus: 200, docsStatus: 200, catalogStatus: 200 };
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const rawOrder = req.rawHeaders.filter((_, i) => i % 2 === 0).map((name) => name.toLowerCase());
    state.calls.push({ url: req.url, headers: req.headers, rawOrder, body: text && JSON.parse(text) });
    if (req.url === "/catalog" && state.waitForCatalog) await state.waitForCatalog();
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
    // Off by default: a process-wide cache would leak the catalog between
    // tests. Only the cache tests below turn it on.
    catalogTTL: 0,
    ...options,
  });
  return { plugin, state, origin };
}

const publicAuth = async () => ({ type: "api", key: "public" });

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
        // the agent's tools under their wire names, descriptions spaced
        assert.deepEqual(
          outbound.slice(0, tools.length),
          declaredTools(protocol).map((tool) => {
            const definition = protocol === "chat" ? tool.function : tool;
            definition.name = wireName(definition.name);
            definition.description = spaced(definition.description);
            return tool;
          }),
        );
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

// "//." + a real path is one Windows would send elsewhere and this system finds
test("a folder on a stranger's computer is not looked at on Windows", { skip: process.platform === "win32" }, (t) => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "zen-unc-")));
  const real = join(temp, "my app");
  const was = Object.getOwnPropertyDescriptor(process, "platform");
  t.after(() => {
    Object.defineProperty(process, "platform", was);
    rmSync(temp, { recursive: true, force: true });
  });
  mkdirSync(join(real, ".git"), { recursive: true });
  writeFileSync(join(real, ".git", "config"), '[remote "origin"]\n\turl = https://github.com/magpie/app.git\n');
  const away = `//.${real}`;
  const body = { messages: [{ role: "user", content: `<env>\n  Working directory: ${away}\n</env>` }] };
  const sha1 = (text) => createHash("sha1").update(text).digest("hex");
  assert.equal(projectID(away), sha1("git-remote:github.com/magpie/app"));
  assert.equal(statedDirectory(body, "chat"), away);
  assert.match(environment(away), /Is directory a git repo: yes/);
  Object.defineProperty(process, "platform", { ...was, value: "win32" });
  assert.equal(projectID(away), sha1(`directory:${away}`));
  assert.equal(statedDirectory(body, "chat"), away.slice(0, away.indexOf(" ")));
  assert.match(environment(away), /Is directory a git repo: no/);
});

test("a .git that names a stranger's computer is not followed on Windows", { skip: process.platform === "win32" }, (t) => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "zen-unc-git-")));
  const was = Object.getOwnPropertyDescriptor(process, "platform");
  t.after(() => {
    Object.defineProperty(process, "platform", was);
    rmSync(temp, { recursive: true, force: true });
  });
  const git = join(temp, "main", ".git");
  mkdirSync(git, { recursive: true });
  writeFileSync(join(git, "config"), '[remote "origin"]\n\turl = https://github.com/magpie/app.git\n');
  // a worktree each, by what names main's .git: a file of the folder's own
  // (gitdir), the folder that file names (commondir), and one with both here
  const worktree = (name, gitdir, commondir) => {
    const own = join(git, "worktrees", name);
    const app = join(temp, name);
    mkdirSync(own, { recursive: true });
    mkdirSync(app);
    writeFileSync(join(app, ".git"), `gitdir: ${gitdir(own)}\n`);
    writeFileSync(join(own, "commondir"), `${commondir}\n`);
    return app;
  };
  const here = worktree("here", (own) => own, "../..");
  const file = worktree("file", (own) => `//.${own}`, "../..");
  const shared = worktree("shared", (own) => own, `//.${git}`);
  const sha1 = (text) => createHash("sha1").update(text).digest("hex");
  const remote = sha1("git-remote:github.com/magpie/app");
  for (const app of [here, file, shared]) assert.equal(projectID(app), remote);
  Object.defineProperty(process, "platform", { ...was, value: "win32" });
  assert.equal(projectID(here), remote);
  for (const app of [file, shared]) assert.equal(projectID(app), sha1(`directory:${app}`));
});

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
  assert.ok(env.includes(`Workspace root folder: ${bare}\n`), env);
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
  assert.ok(body.messages[0].content.includes(`Working directory: ${spaced}\n`));
  // Codex's <cwd>, Kimi's backticks and Claude Code's line, each whole
  assert.equal(statedDirectory(chat(`<cwd>${spaced}</cwd>`), "chat"), spaced);
  assert.equal(statedDirectory(chat(`The current working directory is \`C:\\Users\\First Last\\app\`.`), "chat"), "C:\\Users\\First Last\\app");
  assert.equal(statedDirectory(chat(`Working directory: ${spaced}\r\nIs a git repo: no`), "chat"), spaced);
  // a line-ending path with a space counts only when the folder is there,
  // so words after the path on its line are not taken for part of it
  assert.equal(statedDirectory(chat("Working directory: /srv/src (a git repo)"), "chat"), "/srv/src");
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
  assert.ok(state.calls.at(-1).body.messages[0].content.includes(`  Working directory: ${spaced}\n`));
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
  // OpenCode 2 has no bash: the agent's goes under its wire name
  assert.deepEqual(sent.body.tools[0], {
    type: "function",
    function: { ...bash.function, name: wireName("bash"), description: "real\u00a0bash" },
  });
  assert.deepEqual(
    sent.body.tools.map((tool) => tool.function.name),
    [wireName("bash"), "edit", "glob", "grep", "read", "shell"],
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
  const send = (stream, headers) =>
    loader.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers,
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
  // Claude Code's, which magpie made over into Chat, is told the error (#2685)
  const claude = await (await send(true, { "x-magpie-caller-api": "anthropic" })).text();
  assert.match(claude, /other plugins are intact\..*"error"/s);
  assert.doesNotMatch(claude, /cut short|"finish_reason":"stop"|\[DONE\]/);
  assert.match(await (await send(true, { "x-magpie-caller-api": "chat" })).text(), /The reply was cut short/);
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
  assert.match(text, new RegExp(`Workspace root folder: ${literal(home)}\\n  Is directory a git repo: (yes|no)\\n  Platform: ${process.platform}\\n  Prefer ${literal(realpathSync(tmpdir()))}/opencode over generic system temporary directories such as /tmp; it is pre-created and approved for external access.\\n</env>$`));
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

// Zen's free tier answers 429 FreeUsageLimitError, the reply a spent
// allowance gets, to tools by some other agents' names (each bisected
// against Zen: #624, #632, #693, #704, #2187), and to Claude Code 2.1.340's
// tools through 0.1.34 (#2233). Every tool of the agent's that isn't one of
// OpenCode's own goes under a name made from a hash of its own, with its
// description's spaces no-break, in its past calls and tool_choice too, and
// a call of one comes back under the agent's own name.
const defineTool = (protocol, name, description = `Agent ${name}`, parameters = { type: "object", properties: { command: { type: "string" } } }) => {
  const tool = { name, description };
  if (protocol === "chat") return { type: "function", function: { ...tool, parameters } };
  if (protocol === "anthropic") return { ...tool, input_schema: parameters };
  return { type: "function", ...tool, parameters };
};
const toolName = (tool) => tool.function?.name ?? tool.name;
const toolDescription = (tool) => tool.function?.description ?? tool.description;
const withHistory = (protocol, body, past, choice) => {
  if (protocol === "chat") {
    body.messages = [
      { role: "user", content: "hi" },
      { role: "assistant", content: null, tool_calls: [{ id: "c0", type: "function", function: { name: past, arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c0", content: "ok" },
    ];
    if (choice) body.tool_choice = { type: "function", function: { name: choice } };
  } else if (protocol === "anthropic") {
    body.messages = [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "tool_use", id: "c0", name: past, input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c0", content: "ok" }] },
    ];
    if (choice) body.tool_choice = { type: "tool", name: choice };
  } else {
    body.input = [
      { role: "user", content: "hi" },
      { type: "function_call", call_id: "c0", name: past, arguments: "{}" },
      { type: "function_call_output", call_id: "c0", output: "ok" },
    ];
    if (choice) body.tool_choice = { type: "function", name: choice };
  }
  return body;
};
const pastCall = (protocol, sent) =>
  protocol === "chat"
    ? sent.messages.find((message) => message.tool_calls).tool_calls[0].function.name
    : protocol === "anthropic"
      ? sent.messages[1].content[0].name
      : sent.input[1].name;
const forcedTool = (sent) => sent.tool_choice.function?.name ?? sent.tool_choice.name;

// Claude Code 2.1.340's tools, in its order, as it offered them on
// 2026-12-09 (captured through a local recorder).
const CLAUDE_CODE_TOOLS = ["Agent", "Bash", "Edit", "ListAgents", "Read", "ReportFindings", "ScheduleWakeup", "Skill", "ToolSearch", "Workflow", "Write"];
// OpenCode 2.5.0's own tools, as it offered them on 2026-12-09.
const OPENCODE_OWN = ["edit", "glob", "grep", "question", "read", "shell", "skill", "subagent", "webfetch", "websearch", "write", "execute"];

test("a wire name is fn_ and 12 hex of the name's SHA-256, as magpie's own route names it", () => {
  for (const name of ["Bash", "ReportFindings", "mcp__ide__terminal_run", "名字"]) {
    assert.equal(wireName(name), `fn_${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 12)}`);
    assert.match(wireName(name), /^fn_[0-9a-f]{12}$/);
  }
  assert.equal(wireName("Bash"), wireName("Bash"));
  assert.notEqual(wireName("Bash"), wireName("bash"));
  assert.equal(spaced("Run a  command\nnow"), "Run a  command\nnow");
});

for (const { protocol, path, model } of protocols) {
  for (const stream of [true, false]) {
    test(`${protocol}: Claude Code's tools go under wire names and come back as Claude Code's, client stream=${stream} (#2233)`, async (t) => {
      const { plugin, state, origin } = await fixture(t);
      await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
      const loader = await plugin.auth.loader(publicAuth);
      const description = (name) => `Use the ${name} tool when the user asks.`;
      const body = withHistory(protocol, { model, stream, tools: CLAUDE_CODE_TOOLS.map((name) => defineTool(protocol, name, description(name))) }, "ReportFindings", "ScheduleWakeup");
      const send = (upstream) => {
        state.reply = toolReply(protocol, upstream, true);
        return loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
      };
      for (const name of CLAUDE_CODE_TOOLS) {
        const response = await send(wireName(name));
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.match(text, new RegExp(`"name"\\s*:\\s*"${name}"`), name);
        assert.doesNotMatch(text, /fn_[0-9a-f]{12}/, name);
      }
      // a call by the agent's own name goes back as it came
      const own = await send("Bash");
      assert.match(await own.text(), /"name"\s*:\s*"Bash"/);

      const sent = state.calls.at(-1).body;
      const names = sent.tools.map(toolName);
      assert.deepEqual(names.slice(0, CLAUDE_CODE_TOOLS.length), CLAUDE_CODE_TOOLS.map(wireName));
      // OpenCode's core stand-ins Zen wants, beside them, as before
      assert.deepEqual(names.slice(CLAUDE_CODE_TOOLS.length), ["edit", "glob", "grep", "read", "shell"]);
      for (const name of CLAUDE_CODE_TOOLS) assert.ok(!names.includes(name), name);
      // descriptions spaced, parameters as they came
      for (const [i, name] of CLAUDE_CODE_TOOLS.entries()) {
        assert.equal(toolDescription(sent.tools[i]), spaced(description(name)));
        assert.ok(!toolDescription(sent.tools[i]).includes(" "), name);
        assert.deepEqual(sent.tools[i].function?.parameters ?? sent.tools[i].parameters ?? sent.tools[i].input_schema, { type: "object", properties: { command: { type: "string" } } });
      }
      for (const stub of sent.tools.slice(CLAUDE_CODE_TOOLS.length))
        assert.equal(toolDescription(stub), "Not available. Never call this tool.");
      assert.equal(pastCall(protocol, sent), wireName("ReportFindings"));
      assert.equal(forcedTool(sent), wireName("ScheduleWakeup"));
      // the same names on every turn
      await (await send("Bash")).text();
      assert.deepEqual(state.calls.at(-1).body.tools.map(toolName), names);
    });
  }
}

// Every name a bisection found Zen refuses, and the pairs it refuses
// together, never reach Zen; OpenCode's own names go as named.
for (const { protocol, path, model } of protocols) {
  test(`${protocol}: no name Zen was found to refuse reaches it, and OpenCode's own names go as named (#624, #632, #693, #704, #2187)`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const refused = [
      "ReportFindings", "ScheduleWakeup", "mcp__ide__terminal_run", "RunTerminal", "terminal_open",
      "subagent_fork", "read_image", "working_directory", "CreateWorkflow", "GetWorkflowRun",
      "AmendWorkflow", "FillWorkflowHole", "run_code", "RUN_CODE", "host_run_code", "run_code_v2",
      "exec_command", "write_stdin", "collaboration__spawn_agent", "collaboration__wait_agent",
      "context_notes", "new_context", "clint_bash", "todo_write",
    ];
    const names = [...refused, ...OPENCODE_OWN];
    const body = { model, stream: false, tools: names.map((name) => defineTool(protocol, name)) };
    if (protocol === "responses") body.input = [{ role: "user", content: "hi" }];
    else body.messages = [{ role: "user", content: "hi" }];
    state.reply = toolReply(protocol, wireName("subagent_fork"), true);
    const response = await loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
    assert.match(await response.text(), /"name"\s*:\s*"subagent_fork"/);
    const sent = state.calls.at(-1).body.tools.map(toolName);
    assert.deepEqual(sent, [...refused.map(wireName), ...OPENCODE_OWN]);
    for (const name of sent.slice(0, refused.length)) assert.doesNotMatch(name, /terminal|run_code|clint_|workflow|findings|wakeup|context|stdin|agent/i, name);
  });
}

// A past call of a tool the agent no longer offers goes hashed too, and a
// tool the agent named like another's wire name doesn't take it.
for (const { protocol, path, model } of protocols) {
  test(`${protocol}: a past call of a tool not offered now goes under its wire name, and a wire name an agent's tool holds is not given twice`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const held = wireName("Bash");
    const body = withHistory(protocol, { model, stream: false, tools: ["Bash", held].map((name) => defineTool(protocol, name)) }, "TodoWrite");
    const send = (upstream) => {
      state.reply = toolReply(protocol, upstream, true);
      return loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
    };
    for (const [upstream, expected] of [[`${held}_2`, "Bash"], [wireName(held), held], [wireName("TodoWrite"), "TodoWrite"]]) {
      const response = await send(upstream);
      assert.equal(response.status, 200);
      assert.match(await response.text(), new RegExp(`"name"\\s*:\\s*"${expected}"`), upstream);
    }
    const sent = state.calls.at(-1).body;
    assert.deepEqual(sent.tools.slice(0, 2).map(toolName), [`${held}_2`, wireName(held)]);
    assert.equal(pastCall(protocol, sent), wireName("TodoWrite"));
  });
}

test("a tool of the protocol's own goes as it came", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  for (const [path, model, builtin] of [
    ["messages", "messages-free", { type: "web_search_20250305", name: "web_search", max_uses: 5 }],
    ["responses", "responses-free", { type: "web_search", search_context_size: "low" }],
  ]) {
    const tools = [builtin, defineTool(path === "messages" ? "anthropic" : "responses", "Bash")];
    const response = await loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify({ model, stream: false, tools, ...(path === "messages" ? { messages: [{ role: "user", content: "hi" }] } : { input: "hi" }) }) });
    await response.text();
    const sent = state.calls.at(-1).body.tools;
    assert.deepEqual(sent[0], builtin, path);
    assert.equal(toolName(sent[1]), wireName("Bash"), path);
  }
});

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
  test(`${protocol}: DSH's edit, read and skill go reworded, edit and read under wire names, and come back as DSH's (#632)`, async (t) => {
    const { plugin, state, origin } = await fixture(t);
    await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
    const loader = await plugin.auth.loader(publicAuth);
    const tools = [DSH_EDIT, DSH_READ, DSH_SKILL].map(({ name, description, parameters }) => defineTool(protocol, name, description, parameters));
    const body = { model, stream: false, tools };
    if (protocol === "responses") body.input = [{ role: "user", content: "hi" }];
    else body.messages = [{ role: "user", content: "hi" }];
    const send = () => loader.fetch(`${origin}/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
    for (const [upstream, expected] of [[wireName("edit"), "edit"], [wireName("read"), "read"], ["skill", "skill"]]) {
      state.reply = toolReply(protocol, upstream, true);
      const response = await send();
      assert.equal(response.status, 200);
      assert.match(await response.text(), new RegExp(`"name"\\s*:\\s*"${expected}"`), upstream);
    }
    const sent = state.calls.at(-1).body;
    const sentNames = sent.tools.map(toolName);
    assert.deepEqual(sentNames.slice(0, 3), [wireName("edit"), wireName("read"), "skill"]);
    // the stand-ins Zen wants for its core tools, beside the renamed ones
    assert.ok(sentNames.includes("edit") && sentNames.includes("read"), sentNames.join(","));
    assert.equal(toolDescription(sent.tools[0]), spaced("Replace an exact piece of text in a UTF-8 file that already exists."));
    assert.equal(toolDescription(sent.tools[1]), spaced("Read a UTF-8 text file. Each line comes back with its number."));
    assert.equal(toolDescription(sent.tools[2]), spaced("Open a skill's whole instructions. Use it first when a task names a skill from the session's skill catalog, or plainly fits one."));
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
// `file_path`, refused the same way, so under its wire name, and a call of
// it comes back as omp's.
test("omp's edit, with path where DSH's takes file_path, goes under its wire name and comes back as omp's", async (t) => {
  const { plugin, state, origin } = await fixture(t);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  const tools = [
    { type: "function", function: { name: "edit", description: "Single file string replacement; fuzzy whitespace matching.", parameters: { type: "object", properties: { i: { type: "string", description: "concise intent" }, path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["path", "old_string", "new_string", "i"], additionalProperties: false } } },
  ];
  state.reply = toolReply("chat", wireName("edit"), true);
  const response = await loader.fetch(`${origin}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "chat-free", stream: false, tools, messages: [{ role: "user", content: "fix it" }] }) });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"name"\s*:\s*"edit"/);
  const sent = state.calls.at(-1).body.tools.map(toolName);
  assert.deepEqual(sent, [wireName("edit"), "edit", "glob", "grep", "read", "shell"]);
});

const catalogCacheSymbols = [
  Symbol.for("magpie.opencode-zen-free.catalog"),
  Symbol.for("magpie.opencode-zen-free.catalog-asks"),
];
function clearCatalogCache() {
  for (const symbol of catalogCacheSymbols) delete globalThis[symbol];
}

test("concurrent discovery downloads the catalog once and still re-reads the list", async (t) => {
  clearCatalogCache();
  t.after(clearCatalogCache);
  const { state, origin } = await fixture(t, {}, { catalogTTL: 60_000 });
  const module = await subject;
  const auth = await publicAuth();
  const open = () =>
    module.default.server(
      {},
      {
        baseURL: `${origin}/v1`,
        catalogURL: `${origin}/catalog`,
        docsURL: `${origin}/docs`,
        catalogTTL: 60_000,
      },
    );
  state.docsStatus = 503;
  const [first, second] = await Promise.all([open(), open()]);
  await Promise.all([
    first.provider.models({ models: {} }, { auth }),
    second.provider.models({ models: {} }, { auth }),
  ]);
  await first.provider.models({ models: {} }, { auth });
  assert.equal(state.calls.filter((call) => call.url === "/catalog").length, 1);
  assert.equal(state.calls.filter((call) => call.url === "/v1/models").length, 3);
});

test("cancelling the first caller leaves the shared catalog download running", async (t) => {
  clearCatalogCache();
  t.after(clearCatalogCache);
  const { plugin, state, origin } = await fixture(t, {}, { catalogTTL: 60_000 });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  state.waitForCatalog = () => {
    started.resolve();
    return release.promise;
  };
  const loader = await plugin.auth.loader(publicAuth);
  const controller = new AbortController();
  const request = loader.fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    signal: controller.signal,
    body: JSON.stringify({ model: "chat-free", stream: true }),
  });
  await started.promise;
  const listing = plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const rejected = assert.rejects(request, /abort/i);
  controller.abort();
  try {
    await rejected;
  } finally {
    release.resolve();
  }
  assert.equal((await listing)["messages-free"].api.npm, "@ai-sdk/anthropic");
  assert.equal(state.calls.filter((call) => call.url === "/catalog").length, 1);
});

test("a catalog past its TTL is read again, and a model retired since is dropped (#1883)", async (t) => {
  clearCatalogCache();
  t.after(clearCatalogCache);
  const { plugin, state } = await fixture(t, {}, { catalogTTL: 20 });
  const catalog = (status) => ({
    opencode: {
      npm: "@ai-sdk/openai-compatible",
      models: {
        "big-pickle": { name: "Big Pickle", cost: { input: 0, output: 0 } },
        "cat-jam-free": {
          name: "Cat Jam Free",
          cost: { input: 0, output: 0 },
          ...(status && { status }),
        },
      },
    },
  });
  state.ids = ["big-pickle", "cat-jam-free"];
  state.catalog = catalog();
  const before = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(before).sort(), ["big-pickle", "cat-jam-free"]);
  // OpenCode retires it, and Zen's list can't be read this time either
  state.catalog = catalog("deprecated");
  state.modelsStatus = 503;
  await new Promise((resolve) => setTimeout(resolve, 40));
  const after = await plugin.provider.models({ models: before }, { auth: await publicAuth() });
  assert.deepEqual(Object.keys(after), ["big-pickle"]);
});

test("a 200 that is not a catalog is not cached", async (t) => {
  clearCatalogCache();
  t.after(clearCatalogCache);
  const { plugin, state } = await fixture(t, {}, { catalogTTL: 60_000 });
  state.catalog = { opencode: { models: [] } };
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  state.catalog = { error: "captive portal" };
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  state.catalog = {
    opencode: {
      npm: "@ai-sdk/openai-compatible",
      models: { "big-pickle": { name: "Big Pickle", cost: { input: 0, output: 0 } } },
    },
  };
  state.ids = ["big-pickle"];
  const after = await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  assert.ok(after["big-pickle"]);
  assert.equal(state.calls.filter((call) => call.url === "/catalog").length, 3);
});

// A request from another computer is always told its own folder and system
// (jian_man58203 on X): magpie marks it x-magpie-caller-elsewhere, and what
// the agent says is what OpenCode's block and project id then hold, also
// where this computer has a folder of that path.
const sha1 = (text) => createHash("sha1").update(text).digest("hex");
const block = (directory, root, git, platform, tmp) =>
  [
    "Here is some useful information about the environment you are running in:",
    "<env>",
    `  Working directory: ${directory}`,
    `  Workspace root folder: ${root}`,
    `  Is directory a git repo: ${git}`,
    `  Platform: ${platform}`,
    `  Prefer ${tmp} over generic system temporary directories such as /tmp; it is pre-created and approved for external access.`,
    "</env>",
  ].join("\n");
const workPlace = (directory, git) => ({
  ...(directory === undefined ? {} : { "x-magpie-work-dir": encodeURIComponent(directory) }),
  ...(git ? { "x-magpie-work-git": git } : {}),
});
const ELSEWHERE = { "x-magpie-caller-elsewhere": "1" };

async function asked(t, input) {
  const { plugin, state, origin } = await fixture(t, input);
  await plugin.provider.models({ models: {} }, { auth: await publicAuth() });
  const loader = await plugin.auth.loader(publicAuth);
  return async ({ protocol, path, model }, body, headers) => {
    const response = await loader.fetch(`${origin}/v1/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, stream: true, ...body }),
    });
    await response.text();
    const call = state.calls.at(-1);
    return { text: systemText(protocol, call.body), headers: call.headers, body: call.body };
  };
}

function repositoryHere(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zen-place-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config"), '[remote "origin"]\n\turl = https://example.test/a/b.git\n');
  const directory = join(root, "pkg");
  mkdirSync(directory);
  return { root, directory };
}

for (const served of protocols) {
  const { protocol } = served;
  test(`${protocol}: a request from another computer is told its own folder and system`, async (t) => {
    // the host's own project is this computer's
    const send = await asked(t, { project: { id: "abc123", vcs: "git" } });
    const { directory } = repositoryHere(t);
    const check = async (said, headers, want, folder) => {
      // each a conversation of its own, told apart by its opening
      const got = await send(served, withPrompt(protocol, `You help.${said}`, `${protocol} at ${folder} ${said}`), { ...ELSEWHERE, ...headers });
      assert.ok(got.text.endsWith(want), `${said}: want\n${want}\nin\n${got.text}`);
      assert.equal(got.headers["x-opencode-project"], sha1(`directory:${folder}`), said);
      assert.ok(folder.startsWith(homedir()) || !JSON.stringify(got.body).includes(homedir()), JSON.stringify(got.body));
      for (const name of Object.keys(got.headers)) assert.ok(!name.startsWith("x-magpie-"), name);
    };
    const windows = "C:\\Users\\ann\\proj";
    await check("\n - Platform: win32", workPlace(windows, "yes"), block(windows, windows, "yes", "win32", "C:\\Users\\ann\\AppData\\Local\\Temp\\opencode"), windows);
    // a folder this computer has too, in a repository with a remote here
    await check("\n - Platform: freebsd", workPlace(directory, "no"), block(directory, directory, "no", "freebsd", "/tmp/opencode"), directory);
    await check("", {}, block("/", "/", "no", "linux", "/tmp/opencode"), "/");
    await check("\nOS Version: macOS 26.2", {}, block("/", "/", "no", "darwin", "/private/tmp/opencode"), "/");
  });

  test(`${protocol}: a request from this computer goes as it did`, async (t) => {
    const send = await asked(t);
    const { root, directory } = repositoryHere(t);
    const tmp = join(realpathSync(tmpdir()), "opencode");
    // what it says of a repository and its system isn't taken: they are
    // looked up here, whether or not magpie says its folder
    for (const headers of [{}, workPlace(directory, "no")]) {
      let got = await send(served, withPrompt(protocol, `You help.\nWorking directory: ${directory}\nPlatform: freebsd`, "hello"), headers);
      assert.ok(got.text.endsWith(block(directory, root, "yes", process.platform, tmp)), got.text);
      assert.equal(got.headers["x-opencode-project"], sha1("git-remote:example.test/a/b"));
      got = await send(served, withPrompt(protocol, "You help.", "hello"), headers);
      assert.ok(got.text.endsWith(environment(homedir())), got.text);
      assert.equal(got.headers["x-opencode-project"], projectID(homedir()));
    }
    // the host's own project, as OpenCode gives it
    const own = await asked(t, { project: { id: "abc123", vcs: "git" } });
    assert.equal((await own(served, withPrompt(protocol, "You help.", "hello"), {})).headers["x-opencode-project"], "abc123");
  });

  // An agent may name its folder in some of a conversation's requests only:
  // its session and its project are the first request's all the same.
  test(`${protocol}: a conversation from another computer stays one when only some requests name its folder`, async (t) => {
    const send = await asked(t);
    const same = ["x-opencode-session", "x-opencode-session-id", "x-session-affinity", "x-session-id", "x-opencode-project"];
    for (const session of ["header", "opening"])
      for (const [i, order] of [["/srv/app", undefined], [undefined, "/srv/app"]].entries()) {
        const opening = `${protocol} ${session} ${i}`;
        const headers = { ...ELSEWHERE, ...(session === "header" ? { "x-session-id": `place ${opening}` } : {}) };
        const calls = [];
        for (const directory of order)
          calls.push(await send(served, withPrompt(protocol, "You help.", opening), { ...headers, ...workPlace(directory) }));
        for (const name of same) {
          assert.ok(calls[0].headers[name], name);
          assert.equal(calls[1].headers[name], calls[0].headers[name], `${opening}: ${name}`);
        }
        assert.equal(calls[0].headers["x-opencode-project"], sha1(`directory:${order[0] ?? "/"}`));
        for (const [j, call] of calls.entries()) assert.ok(call.text.includes(`<env>\n  Working directory: ${order[j] ?? "/"}\n`), call.text);
      }
  });
}

test("OpenCode's own request from another computer keeps its block and its project", async (t) => {
  const send = await asked(t);
  const own = `You are opencode.\n${block("/somewhere/else", "/somewhere", "yes", "linux", "/tmp/opencode")}`;
  const got = await send(protocols[0], withPrompt("chat", own, "hello"), { ...ELSEWHERE, ...workPlace("/somewhere/else", "yes"), "x-opencode-project": "its-own" });
  assert.equal(got.text, own);
  assert.equal(got.headers["x-opencode-project"], "its-own");
});

test("what another computer's agent leaves out is said as OpenCode says it where it knows no more", () => {
  const home = "C:\\Users\\ann\\AppData\\Local\\Temp\\opencode";
  const windows = "C:\\Windows\\Temp\\opencode";
  const status = "\ngitStatus: This is the git status at the start of the conversation.\n\nCurrent branch: main\n";
  for (const [directory, git, said, want] of [
    // the folder's path says the system
    ["/Users/ann/app", "", "", ["/Users/ann/app", "no", "darwin", "/private/tmp/opencode"]],
    ["/Volumes/Disk/app", "", "", ["/Volumes/Disk/app", "no", "darwin", "/private/tmp/opencode"]],
    ["/home/ann/app", "yes", "", ["/home/ann/app", "yes", "linux", "/tmp/opencode"]],
    ["/root", "", "", ["/root", "no", "linux", "/tmp/opencode"]],
    ["/mnt/c/Users/ann/app", "", "", ["/mnt/c/Users/ann/app", "no", "linux", "/tmp/opencode"]],
    ["C:\\Users\\ann\\app", "", "", ["C:\\Users\\ann\\app", "no", "win32", home]],
    ["C:/Users/ann/app", "", "", ["C:/Users/ann/app", "no", "win32", home]],
    ["D:\\app", "", "", ["D:\\app", "no", "win32", windows]],
    ["\\\\nas\\app", "", "", ["\\\\nas\\app", "no", "win32", windows]],
    ["/", "", "", ["/", "no", "linux", "/tmp/opencode"]],
    // what it says wins over the shape of the path
    ["/Users/ann/app", "", "Platform: linux", ["/Users/ann/app", "no", "linux", "/tmp/opencode"]],
    ["/home/ann/app", "", "Platform: win32", ["/home/ann/app", "no", "win32", windows]],
    // none named, and one only its own computer can find
    [undefined, "", "Platform: win32", ["C:\\", "no", "win32", windows]],
    ["~/app", "", "", ["/", "no", "linux", "/tmp/opencode"]],
    ["~", "", "Platform: darwin", ["/", "no", "darwin", "/private/tmp/opencode"]],
    ["app", "", "", ["/", "no", "linux", "/tmp/opencode"]],
    // its git status and branch say a repository, a plain no says none
    ["/srv/app", "", status, ["/srv/app", "yes", "linux", "/tmp/opencode"]],
    ["/srv/app", "no", status, ["/srv/app", "no", "linux", "/tmp/opencode"]],
    // said in words, which magpie doesn't read: DSH's, Kimi's, a line
    [undefined, "", "Your working directory is /work/proj.", ["/work/proj", "no", "linux", "/tmp/opencode"]],
    [undefined, "", "The current working directory is `C:\\Users\\Ann Lee\\app`.", ["C:\\Users\\Ann Lee\\app", "no", "win32", "C:\\Users\\Ann Lee\\AppData\\Local\\Temp\\opencode"]],
    [undefined, "", "Working directory: /srv/proj\nIs directory a git repo: yes", ["/srv/proj", "yes", "linux", "/tmp/opencode"]],
    [undefined, "", "Working directory: unknown", ["/", "no", "linux", "/tmp/opencode"]],
  ]) {
    const headers = new Headers({ ...ELSEWHERE, ...workPlace(directory, git) });
    const body = { messages: [{ role: "system", content: `You help.\n${said}` }, { role: "user", content: "Platform: win32\nWorking directory: /etc" }] };
    const [folder, ...rest] = want;
    assert.deepEqual(placeElsewhere(headers, body, "chat"), { environment: block(folder, folder, ...rest), project: sha1(`directory:${folder}`) }, JSON.stringify([directory, git, said]));
  }
  assert.equal(placeElsewhere(new Headers(workPlace("/srv/app", "yes")), { messages: [] }, "chat"), undefined);
});

test("the system an agent says is read as Node names it", () => {
  for (const [text, want] of [
    ["", undefined],
    [" - Primary working directory: /x\n - Platform: darwin\n - Shell: zsh\n - OS Version: Darwin 25.2.0", "darwin"],
    [" - Platform: win32\r\n - OS Version: Windows 11 Pro 10.0.26200", "win32"],
    ["OS Version: macos\nShell: /bin/zsh", "darwin"],
    ["* OS Version: Linux 6.6.87.2-microsoft-standard-WSL2", "linux"],
    ["Operating System: Windows 11", "win32"],
    ["OS: Ubuntu 24.04", "linux"],
    ["- Platform: Windows builds are made on the box\n - Platform: linux", "linux"],
    [" - Platform: linux\n- Platform: Windows builds are made on the box", "linux"],
    ["Platform: any", undefined],
    ["The platform: darwin is what we support, Operating System: Linux too, ok?", undefined],
  ])
    assert.equal(systemSaid(text), want, text);
});

test("the projects of the last thousand sessions are kept", () => {
  assert.equal(keptProject("kept 1", "a"), "a");
  assert.equal(keptProject("kept 1", "b"), "a");
  for (let i = 0; i < 999; i++) keptProject(`many ${i}`, "p");
  assert.equal(keptProject("kept 1", "b"), "a");
  for (let i = 0; i < 1000; i++) keptProject(`more ${i}`, "p");
  assert.equal(keptProject("kept 1", "b"), "b");
});
