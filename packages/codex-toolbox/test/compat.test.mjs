import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { replyFor, mcpReply, prSummaryShape, prMergeabilityShape, githubAccountShape } from "../lib/chatgpt-compat.mjs";
import { searchPullRequestsAsync } from "../lib/github-tools.mjs";

// 库目录状态存在用户配置目录里，测试用临时目录隔离
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "codex-toolbox-lib-"));
process.env.MAGPIE_CONFIG_DIR = sandbox;
test.after(() => { fs.rmSync(sandbox, { recursive: true, force: true }); });
import { disableVirtualAuth, enableVirtualAuth, virtualAuthStatus } from "../lib/virtual-auth.mjs";

const tmpRoot = process.env.TEMP || process.env.TMP || "C:\\Windows\\Temp";

function authFixture(text) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "codex-toolbox-auth-"));
  const authFile = path.join(dir, "auth.json");
  fs.writeFileSync(authFile, text, "utf8");
  return { dir, authFile, location: { authFile } };
}

test("recorded ChatGPT backend endpoints answer with JSON", () => {
  const reply = replyFor("GET", "/backend-api/me");
  assert.equal(reply.status, 200);
  assert.ok(reply.body.trim().startsWith("{"));
});

test("oauth token is locally signed and well-known endpoints are 404", () => {
  const token = replyFor("POST", "/backend-api/oauth/token");
  const body = JSON.parse(token.body);
  assert.ok(body.access_token.includes("."));
  assert.equal(replyFor("GET", "/.well-known/openid-configuration").status, 404);
});

test("unrecorded endpoints get minimal shaped responses", () => {
  assert.equal(replyFor("GET", "/backend-api/wham/analytics/daily").body, '{"data":[]}');
  assert.equal(replyFor("GET", "/backend-api/something/new").body, "{}");
});

test("any catalog plugin gets a parsable detail response", () => {
  const reply = replyFor("GET", "/backend-api/ps/plugins/plugin_connector_1p_95d39881713c8191931482a62d6edff9");
  const body = JSON.parse(reply.body);
  assert.equal(reply.source, "template");
  assert.equal(body.id, "plugin_connector_1p_95d39881713c8191931482a62d6edff9");
  assert.equal(body.name, "Gmail");
  assert.equal(body.status, "ENABLED");
  assert.equal(body.installation_policy, "AVAILABLE");
  assert.equal(body.disabled_reason, null);
  assert.equal(body.canonical_app_id, "connector_2128aebfecb84f64a069897515042a44");
  assert.ok(body.release && body.release.interface, "detail must carry release.interface");
  assert.equal(body.release.interface.display_name, "Gmail");
});

test("the plugin search returns the plugins list and pagination the client reads", () => {
  const reply = replyFor("GET", "/backend-api/ps/plugins/search?q=GitHub&limit=50&scope=GLOBAL");
  const body = JSON.parse(reply.body);
  assert.equal(reply.source, "catalog");
  assert.ok(Array.isArray(body.plugins), "search must answer with a plugins array");
  assert.equal(body.plugins[0].name, "GitHub");
  assert.deepEqual(body.pagination, { next_page_token: null });
});

test("GitHub plugin detail carries a GitHub skill, not the Google Drive template", () => {
  const reply = replyFor("GET", "/backend-api/ps/plugins/plugin_connector_1p_1a69035c238881919c4190932b2df699");
  const body = JSON.parse(reply.body);
  assert.equal(body.name, "GitHub");
  assert.deepEqual(body.release.skills.map((skill) => skill.name), ["github"]);
  assert.match(body.release.interface.default_prompt, /\$github/);
  assert.doesNotMatch(body.release.interface.default_prompt, /Drive/);
});

test("profile search answers with the pagination keys the client reads", () => {
  const body = JSON.parse(replyFor("GET", "/backend-api/profiles/?query=TokenLens&limit=10&offset=0").body);
  assert.deepEqual(body.items, []);
  assert.equal(body.has_more, false);
  assert.equal(body.offset, 0);
  assert.equal(body.limit, 10);
});

test("health eligibility hides the entry when no health source is served", () => {
  const body = JSON.parse(replyFor("GET", "/backend-api/aip/first-party/eligibility").body);
  assert.equal(body.health, false);
  assert.equal(body.health_eligibility.sidebar_visible, false);
});

test("the home beacon no longer replays the health banner", () => {
  const body = JSON.parse(replyFor("GET", "/backend-api/beacons/home").body);
  assert.deepEqual(body, {});
});

test("the task model catalog carries options instead of an empty object", () => {
  const body = JSON.parse(replyFor("GET", "/backend-api/tpp/models/").body);
  assert.ok(Array.isArray(body.options), "options must be an array");
  assert.ok(body.options.length > 0, "at least one model option");
  assert.ok(body.options[0].model, "each option carries a model id");
});

test("workspace settings answer the containers the policy gate dereferences", () => {
  // accounts/settings 是「工作空间策略」闸门的数据源，客户端直接读
  // data.beta_settings["workspace_policy"]（无可选链），回 {} 会让闸门 error，
  // 聊天框弹出「无法加载工作空间设置 / 请重试以继续聊天」。
  const reply = replyFor("GET", "/backend-api/accounts/acc-local/settings?include_workspace_discovery=false");
  assert.equal(reply.source, "shape");
  const body = JSON.parse(reply.body);
  assert.equal(typeof body.beta_settings, "object");
  assert.ok(body.beta_settings, "beta_settings must exist or the gate dereference throws");
  assert.equal("workspace_policy" in body.beta_settings, false, "no pending policy => gate hidden");
  assert.ok(Array.isArray(body.permissions), "permissions is read as an array");
  assert.equal(body.permissions.includes("x"), false);
  assert.equal(typeof body.flags, "object");
  assert.equal(typeof body.settings, "object");
});

test("workspace policy endpoints answer null policy instead of an empty object", () => {
  const policy = JSON.parse(replyFor("GET", "/backend-api/accounts/acc-local/workspace_policy").body);
  assert.equal(policy.workspace_policy, null);
  assert.equal(policy.policy_hash, null);
  assert.equal(policy.last_acknowledged_at, null);
  const ack = JSON.parse(replyFor("GET", "/backend-api/accounts/acc-local/workspace_policy/acknowledge").body);
  assert.equal(ack.policy_hash, null);
  assert.equal(ack.last_acknowledged_at, null);
  // 账号 id 是变量，任意 id 都要命中同一形状
  const other = JSON.parse(replyFor("GET", "/backend-api/accounts/local/settings").body);
  assert.equal(typeof other.beta_settings, "object");
});

test("the GPT discovery endpoints answer the shapes the page reads", () => {
  for (const p of ["/public-api/gizmos/discovery", "/public-api/gizmos/discovery/mine", "/public-api/gizmos/discovery/research"]) {
    const body = JSON.parse(replyFor("GET", p).body);
    assert.ok(Array.isArray(body.cuts), p + " must carry cuts");
    assert.ok(Array.isArray(body.list.items), p + " must carry list.items");
    assert.equal(body.list.cursor, null);
  }
});

test("the GitHub account carries the host id the changes tab resolves", () => {
  const account = githubAccountShape({ login: "octocat", avatar_url: "https://a.example/u" }, null);
  assert.equal(account.hostId, "local");
  assert.equal(account.hostname, "github.com");
  assert.ok(account.connection && account.connection.connectorId);
});

test("PR summary pins revisions to the PR origin repository", () => {
  const summary = prSummaryShape({
    state: "open",
    draft: false,
    mergeable: true,
    title: "T",
    html_url: "https://github.com/Acme/Repo/pull/1",
    base: { ref: "main", sha: "base-sha", repo: { owner: { login: "Acme" }, name: "Repo" } },
    head: { ref: "feat", sha: "head-sha", repo: { owner: { login: "fork" }, name: "Repo" } },
    additions: 1,
    deletions: 2,
    changed_files: 3
  });
  assert.equal(summary.baseRevision, "base-sha");
  assert.equal(summary.headRevision, "head-sha");
  assert.deepEqual(summary.headRepository, { host: "github.com", owner: "Acme", repo: "Repo" });
  assert.equal(summary.mergeBlocker, null);
  assert.equal(summary.canMerge, true);
});

test("mergeability exposes the revisions and merge blocker the detail page reads", () => {
  const merge = prMergeabilityShape({
    state: "open",
    draft: false,
    mergeable: true,
    base: { sha: "base-sha" },
    head: { sha: "head-sha" }
  });
  assert.equal(merge.baseRevision, "base-sha");
  assert.equal(merge.headRevision, "head-sha");
  assert.equal(merge.canMerge, true);
  assert.equal(merge.mergeBlocker, null);
});

test("team review filters that GitHub cannot parse answer empty instead of erroring", async () => {
  const result = await searchPullRequestsAsync({
    login: "LingYingNX",
    filters: { relationship: "review_requested", rawQuery: "-user-review-requested:@me" }
  });
  assert.deepEqual(result, { entries: [], totalCount: 0 });
});

test("server/discover answers with versions and capabilities, not an empty result", () => {
  const reply = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "server/discover", params: {} })));
  assert.deepEqual(reply.result.supportedVersions, ["2025-06-18", "2025-11-25"]);
  assert.ok(reply.result.capabilities && reply.result.capabilities.tools);
  assert.equal(reply.result._meta["io.modelcontextprotocol/serverInfo"].name, "codex_apps");
});

test("the plugin batch endpoint returns the results envelope the client reads", () => {
  const reply = replyFor("POST", "/backend-api/ps/plugins/batch", JSON.stringify({
    plugin_ids: ["plugin_connector_1p_95d39881713c8191931482a62d6edff9"]
  }));
  const body = JSON.parse(reply.body);
  assert.ok(Array.isArray(body.results), "batch must answer with {results:[...]}");
  assert.equal(body.results[0].requested_plugin_id, "plugin_connector_1p_95d39881713c8191931482a62d6edff9");
  assert.ok(body.results[0].plugin.release.interface, "batch plugin must carry release.interface");
});

test("every plugin in the store catalog carries a release", () => {
  const body = JSON.parse(replyFor("GET", "/backend-api/ps/plugins/list?scope=GLOBAL&limit=200").body);
  assert.ok(body.plugins.length > 100);
  const broken = body.plugins.filter((p) => !p.release || !p.release.interface);
  assert.equal(broken.length, 0, "plugins missing release.interface: " + broken.slice(0, 3).map((p) => p.id).join(","));
});

test("recorded entitlement state is rewritten to unlocked", () => {
  const body = JSON.parse(replyFor("GET", "/backend-api/ps/plugins/plugin_connector_1p_ab21a553bfbc81919ea8fd1858e3ffa7").body);
  assert.equal(body.status, "ENABLED");
  assert.equal(body.installation_policy, "AVAILABLE");
  assert.equal(body.disabled_reason, null);
});

test("any account check path answers with the recorded account payload", () => {
  const reply = replyFor("GET", "/backend-api/accounts/:param/check");
  assert.equal(reply.source, "template");
  const body = JSON.parse(reply.body);
  assert.ok(body.accounts && body.accounts["acc-local"]);
});

test("library endpoints answer with the shape the client reads", () => {
  const nodes = JSON.parse(replyFor("GET", "/backend-api/files/library/nodes").body);
  assert.deepEqual(nodes, { items: [], cursor: null });
  const favorites = JSON.parse(replyFor("GET", "/backend-api/files/library/favorites").body);
  assert.deepEqual(favorites, { items: [], cursor: null });
  const caps = JSON.parse(replyFor("GET", "/backend-api/files/library/mounted/capabilities").body);
  assert.equal(caps.error, null);
  assert.ok(caps.data && caps.data.providers);
});

test("the statsig bootstrap stops hiding bundled plugins", () => {
  const body = JSON.parse(replyFor("POST", "/backend-api/wham/statsig/bootstrap").body);
  const payload = JSON.parse(body.statsigPayload);
  const configs = Object.values(payload.dynamic_configs || {});
  const gate = configs.find((entry) => Array.isArray(entry.value && entry.value.hidden_plugin_ids));
  assert.ok(gate, "the recording should carry a hidden plugin list");
  assert.deepEqual(gate.value.hidden_plugin_ids, []);
});

test("conversation init returns a conversation id the client can use", () => {
  const body = JSON.parse(replyFor("POST", "/backend-api/conversation/init").body);
  assert.equal(typeof body.conversation_id, "string");
  assert.ok(body.conversation_id.length > 0);
  assert.deepEqual(body.model_limits, []);
  assert.deepEqual(body.blocked_features, []);
});

test("the MCP endpoint answers jsonrpc with the request id", () => {
  const reply = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/list" })));
  assert.equal(reply.id, 42);
  assert.equal(reply.jsonrpc, "2.0");
  const init = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: "a", method: "initialize" })));
  assert.equal(init.id, "a");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "codex_apps");
  const ping = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: "p", method: "ping" })));
  assert.deepEqual(ping.result, {});
  const missing = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: "m", method: "missing/method" })));
  assert.equal(missing.error.code, -32601);
});

test("the MCP endpoint exposes the GitHub tools the client looks for", () => {
  const reply = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })));
  const tools = reply.result.tools;
  assert.ok(tools.length > 0, "the codex_apps connection must expose GitHub tools");
  assert.ok(tools.every((tool) => tool.name.startsWith("github.")), "tool names must be github.*");
  // 客户端靠 _meta.connector_name === "GitHub" 认出这是 GitHub 连接器
  assert.ok(tools.every((tool) => tool._meta && tool._meta.connector_name === "GitHub"));
  const names = tools.map((tool) => tool.name);
  for (const required of [
    "github.get_user_login",
    "github.get_repo",
    "github.search_prs",
    "github.get_pr_info",
    "github.get_pr_diff",
    "github.fetch_pr_comments",
    "github.list_pull_request_reviews",
    "github.list_pull_request_review_threads"
  ]) {
    assert.ok(names.includes(required), "missing tool: " + required);
  }
});

test("the GitHub tool metadata carries the connector and link ids the client matches on", () => {
  const reply = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })));
  const meta = reply.result.tools[0]._meta;
  // 少 connector_id / link_id / contains_mcp_source，客户端就拿不到 accountLinkId，
  // 代码审查页会一直停在「无法加载代码审查」。
  assert.equal(meta.connector_id, "connector_76869538009648d5b282a4bb21c3d157");
  assert.equal(typeof meta.link_id, "string");
  assert.ok(meta.link_id.length > 0);
  assert.equal(meta._codex_apps.contains_mcp_source, true);
});

test("the codex_apps MCP endpoint answers the streamable HTTP handshake", () => {
  const init = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize" })));
  assert.equal(init.id, 7);
  assert.equal(init.result.serverInfo.name, "codex_apps");
  const list = JSON.parse(mcpReply(JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list" })));
  assert.ok(list.result.tools.length > 0);
});

test("unknown endpoints fall back to the extracted shape catalog", () => {
  const review = replyFor("GET", "/backend-api/wham/settings/code_review");
  assert.equal(review.source, "shape");
  assert.deepEqual(JSON.parse(review.body).repo_review_settings, []);
  const nodes = replyFor("GET", "/backend-api/files/library/nodes");
  assert.equal(nodes.source, "library");
  assert.deepEqual(JSON.parse(nodes.body).items, []);
});

test("the plugin store lists the whole recorded catalog", () => {
  const reply = replyFor("GET", "/backend-api/ps/plugins/list?scope=GLOBAL&limit=200");
  assert.equal(reply.source, "catalog");
  const list = JSON.parse(reply.body);
  assert.ok(list.plugins.length > 100, "expected the recorded catalog, got " + list.plugins.length);
  assert.ok(list.plugins.every((plugin) => plugin.id && plugin.display_name));
});

test("the account payload carries the feature the library gate checks", () => {
  const body = JSON.parse(replyFor("GET", "/backend-api/accounts/check/v4-2023-04-27").body);
  const account = body.accounts["acc-local"];
  assert.ok(account.features.includes("pages_document_download_button"));
  assert.equal(account.account.plan_type, "plus");
  assert.equal(account.account.structure, "personal");
  assert.equal(account.account.account_user_id, "user-local__acc-local");
});

test("creating a folder returns an id the client accepts", () => {
  const created = JSON.parse(replyFor("POST", "/backend-api/files/library/directories", JSON.stringify({ name: "测试" })).body);
  assert.equal(typeof created.id, "string");
  assert.ok(created.id.length > 0);
  assert.equal(created.name, "测试");
  assert.equal(created.kind, "directory");
});

test("the library node list keeps directories as nodes, not browse records", () => {
  replyFor("POST", "/backend-api/files/library/directories", JSON.stringify({ name: "形状夹" }));
  const nodes = JSON.parse(replyFor("GET", "/backend-api/files/library/nodes").body);
  const folder = nodes.items.find((item) => item.name === "形状夹");
  assert.ok(folder, "the folder should be listed by /files/library/nodes");
  assert.equal(folder.kind, "directory");
  assert.equal(typeof folder.id, "string");
  assert.equal(folder.parent_directory_id, null);
});

test("the library browse answers raw records the client can re-wrap", () => {
  // 客户端把 browse 的每条当原始记录读：id / file_name / directory_id，
  // 回 {node:{...}} 会让它拿到 undefined 的 name，渲染期直接崩。
  const reply = replyFor("POST", "/backend-api/files/library", JSON.stringify({ limit: 50 }));
  assert.equal(reply.source, "library");
  const browse = JSON.parse(reply.body);
  for (const record of browse.items) {
    assert.equal(typeof record.id, "string");
    assert.equal(typeof record.file_name, "string");
    assert.ok("directory_id" in record);
    assert.ok(!("node" in record), "browse items must not be wrapped in a node");
  }
});

test("virtual login keeps the API key and restores exactly on disable", () => {
  const f = authFixture(JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-test-key" }, null, 2) + "\n");
  try {
    const original = fs.readFileSync(f.authFile, "utf8");
    const enabled = enableVirtualAuth(f.location);
    assert.equal(enabled.changed, true);
    const written = JSON.parse(fs.readFileSync(f.authFile, "utf8"));
    assert.equal(written.auth_mode, "chatgpt");
    assert.equal(written.tokens.account_id, "acc-local");
    assert.equal(written.OPENAI_API_KEY, "sk-test-key");
    assert.equal(virtualAuthStatus(f.location).active, true);
    disableVirtualAuth(f.location);
    assert.equal(fs.readFileSync(f.authFile, "utf8"), original);
    assert.equal(virtualAuthStatus(f.location).active, false);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test("malformed auth.json aborts without overwriting", () => {
  const broken = "{ broken json";
  const f = authFixture(broken);
  try {
    assert.throws(() => enableVirtualAuth(f.location));
    assert.equal(fs.readFileSync(f.authFile, "utf8"), broken);
    assert.equal(fs.existsSync(f.authFile + ".codex-toolbox-virtual.bak"), false);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test("stale backup is refreshed before virtual login", () => {
  const f = authFixture(JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "NEW-KEY" }));
  try {
    fs.writeFileSync(f.authFile + ".codex-toolbox-virtual.bak", JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "OLD-KEY" }));
    enableVirtualAuth(f.location);
    disableVirtualAuth(f.location);
    assert.match(fs.readFileSync(f.authFile, "utf8"), /NEW-KEY/);
    assert.doesNotMatch(fs.readFileSync(f.authFile, "utf8"), /OLD-KEY/);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test("missing OPENAI_API_KEY aborts", () => {
  const text = JSON.stringify({ auth_mode: "apikey" });
  const f = authFixture(text);
  try {
    assert.throws(() => enableVirtualAuth(f.location), /OPENAI_API_KEY/);
    assert.equal(fs.readFileSync(f.authFile, "utf8"), text);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});
