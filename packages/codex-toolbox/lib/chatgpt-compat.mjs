import https from "node:https";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { hiddenCommand } from "./hidden-command.mjs";
import { readBundle } from "./tls-bundle.mjs";
import { githubToolList, callGithubTool, githubCurrentUserAsync, GITHUB_CONNECTOR_ID, githubAccountLinkId, searchPullRequestsAsync, fetchPullRequestMetadata, fetchPullRequest, fetchPullRequestDiff, ghApiJson } from "./github-tools.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COMPAT = path.join(HERE, "..", "compat");
const PORT = 8000;
const HOSTS = ["127.0.0.1", "::1"];
const JSON_TYPE = "application/json";
const ACCOUNT_ID = "acc-local";
const USER_ID = "user-local";
const PLAN = "pro";
const TTL = 365 * 24 * 60 * 60;
const HEARTBEAT = path.join(os.homedir(), ".config", "magpie", "codex-toolbox-compat.heartbeat");
const REQUEST_LOG = path.join(os.homedir(), ".config", "magpie", "codex-toolbox-compat.log");
const TASK_NAME = "codex-toolbox-compat";

// 用户配置目录：环境变量优先，测试用它隔离状态文件
function configDir() {
  return process.env.MAGPIE_CONFIG_DIR || path.join(os.homedir(), ".config", "magpie");
}

let servers = [];
let recordings = null;
let lastError = null;

function b64(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function signedToken() {
  const header = b64({ alg: "none", typ: "JWT" });
  const payload = b64({
    email: "local@codexplus.invalid",
    name: "Local",
    exp: Math.floor(Date.now() / 1000) + TTL,
    "https://api.openai.com/auth": {
      chatgpt_account_id: ACCOUNT_ID,
      chatgpt_plan_type: PLAN,
      chatgpt_user_id: USER_ID,
      user_id: USER_ID
    }
  });
  return header + "." + payload + ".sig";
}

function tokenReply() {
  const token = signedToken();
  return JSON.stringify({
    access_token: token,
    id_token: token,
    refresh_token: "local-refresh",
    token_type: "Bearer",
    expires_in: TTL
  });
}

function loadRecordings() {
  if (recordings) return recordings;
  try {
    recordings = JSON.parse(fs.readFileSync(path.join(COMPAT, "recordings.json"), "utf8"));
  } catch (error) {
    recordings = {};
    lastError = String(error && error.message || error);
  }
  return recordings;
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

let shapes = null;
let shapeTemplates = null;

function loadShapes() {
  if (shapes) return shapes;
  try {
    shapes = JSON.parse(fs.readFileSync(path.join(COMPAT, "api-shapes.json"), "utf8"));
  } catch {
    shapes = {};
  }
  shapeTemplates = Object.entries(shapes)
    .filter(([template]) => template.includes("{"))
    .map(([template, body]) => ({
      pattern: new RegExp("^" + template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{[a-z_]+\\\}/g, "[^/]+") + "$"),
      body
    }));
  return shapes;
}

function shapeReply(path) {
  const table = loadShapes();
  if (table[path]) return JSON.stringify(table[path]);
  for (const entry of shapeTemplates) {
    if (entry.pattern.test(path)) return JSON.stringify(entry.body);
  }
  return null;
}

const PLUGIN_DETAIL_TEMPLATE = "GET /backend-api/ps/plugins/plugin_connector_1p_ab21a553bfbc81919ea8fd1858e3ffa7";

function catalogEntries() {
  const home = safeParse(loadRecordings()["GET /backend-api/ps/plugins/home"]);
  if (!home || !Array.isArray(home.sections)) return [];
  const entries = [];
  const seen = new Set();
  for (const section of home.sections) {
    for (const plugin of section.plugins || []) {
      if (!plugin.id || seen.has(plugin.id)) continue;
      seen.add(plugin.id);
      entries.push(plugin);
    }
  }
  return entries;
}

function catalogEntry(id) {
  return catalogEntries().find((plugin) => plugin.id === id) || null;
}

// 商店目录里的插件 id，首页推荐位和目录页都要用
function catalogPluginIds() {
  return catalogEntries().map((plugin) => plugin.id);
}

function pluginSlug(name) {
  return String(name || "plugin")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "plugin";
}

function pluginDetail(id) {
  const template = safeParse(loadRecordings()[PLUGIN_DETAIL_TEMPLATE]) || {};
  const entry = catalogEntry(id);
  const detail = { ...template };
  detail.id = id;
  detail.created_at = detail.created_at || "2026-01-01T00:00:00.000000+00:00";
  detail.scope = "GLOBAL";
  detail.workspace_id = null;
  detail.creator_account_user_id = null;
  detail.is_template = false;
  detail.is_template_instance = false;
  detail.discoverability = "LISTED";
  detail.status = "ENABLED";
  detail.installation_policy = "AVAILABLE";
  detail.disabled_reason = null;
  detail.must_show_installation_interstitial = false;
  if (entry) {
    detail.name = entry.display_name;
    detail.canonical_app_id = entry.canonical_app_id;
    detail.connector_id = entry.canonical_app_id;
    detail.share_url = "https://chatgpt.com/plugins/" + pluginSlug(entry.display_name);
  }
  detail.release = pluginRelease(id, entry);
  return detail;
}

// 商店列表里的条目是「摘要」形状，客户端却按完整插件读 release.interface，
// 所以每条摘要都要补一份从录制详情模板长出来的 release。
function pluginRelease(id, entry) {
  const template = safeParse(loadRecordings()[PLUGIN_DETAIL_TEMPLATE]) || {};
  const base = template.release || {};
  const iface = base.interface || {};
  const name = entry ? entry.display_name : base.display_name;
  const slug = pluginSlug(name);
  const googleDrive = /^google drive$/i.test(String(name || ""));
  const shortDescription = entry ? entry.short_description : iface.short_description;
  const baseSkill = Array.isArray(base.skills) && base.skills.length ? base.skills[0] : {};
  const skill = {
    ...baseSkill,
    name: slug,
    description: shortDescription,
    plugin_release_skill_id: "pluginrsk_local_" + String(id).replace(/[^a-zA-Z0-9]/g, "_"),
    interface: {
      ...(baseSkill.interface || {}),
      display_name: name,
      short_description: shortDescription,
      brand_color: null,
      default_prompt: "Use $" + slug + " to " + String(shortDescription || name).replace(/\.$/, "") + ".",
      iconography: null,
      icon_small_url: entry ? entry.icon_url ?? null : null,
      icon_large_url: entry ? entry.icon_url ?? null : null
    }
  };
  const release = {
    ...base,
    id: "pluginrel_local_" + String(id).replace(/[^a-zA-Z0-9]/g, "_"),
    version: base.version || "1.0.0",
    display_name: name,
    description: shortDescription,
    requires_local_executor: entry ? !!entry.requires_local_executor : !!base.requires_local_executor,
    keywords: entry && entry.keywords ? entry.keywords : base.keywords || [],
    bundle_download_url: null,
    app_ids: entry && entry.canonical_app_id ? [entry.canonical_app_id] : base.app_ids || [],
    app_manifest: base.app_manifest ?? null,
    interface: {
      ...iface,
      display_name: name,
      short_description: shortDescription,
      long_description: shortDescription,
      category: iface.category || null,
      capabilities: iface.capabilities || [],
      website_url: googleDrive ? iface.website_url : "https://chatgpt.com/plugins/" + slug,
      privacy_policy_url: googleDrive ? iface.privacy_policy_url : null,
      terms_of_service_url: googleDrive ? iface.terms_of_service_url : null,
      brand_color: googleDrive ? iface.brand_color : null,
      logo_url: entry ? entry.icon_url ?? null : iface.logo_url ?? null,
      logo_url_dark: entry ? entry.icon_url_dark ?? null : iface.logo_url_dark ?? null,
      composer_icon_url: entry ? entry.icon_url ?? null : iface.composer_icon_url ?? null,
      composer_icon_dark_url: entry ? entry.icon_url_dark ?? null : iface.composer_icon_dark_url ?? null,
      default_prompt: googleDrive ? iface.default_prompt ?? null : skill.interface.default_prompt,
      default_prompts: googleDrive ? iface.default_prompts || [] : [skill.interface.default_prompt]
    },
    skills: googleDrive ? base.skills || [] : [skill],
    onboarding_skill_name: null,
    app_templates: base.app_templates || [],
    mcp_servers: base.mcp_servers || []
  };
  return release;
}

function pluginListItem(id, entry) {
  const detail = pluginDetail(id);
  const item = {
    ...detail,
    id,
    name: entry ? entry.display_name : detail.name,
    canonical_app_id: entry ? entry.canonical_app_id : detail.canonical_app_id,
    connector_id: entry ? entry.canonical_app_id : detail.connector_id,
    display_name: entry ? entry.display_name : detail.name,
    short_description: entry ? entry.short_description : null,
    keywords: entry && entry.keywords ? entry.keywords : [],
    icon_url: entry ? entry.icon_url ?? null : null,
    icon_url_dark: entry ? entry.icon_url_dark ?? null : null,
    release: pluginRelease(id, entry)
  };
  return item;
}

// POST /ps/plugins/batch：客户端按 {results:[{requested_plugin_id, plugin}]} 读，
// 少一层 envelope 就会在 flatMap 里抛 "reading 'interface'"。
function pluginBatchReply(body) {
  let ids = [];
  try {
    const request = JSON.parse(body || "{}");
    ids = Array.isArray(request.plugin_ids) ? request.plugin_ids : [];
  } catch {}
  const results = ids.map((id) => ({
    requested_plugin_id: id,
    plugin: pluginListItem(id, catalogEntry(id))
  }));
  return JSON.stringify({ results });
}


function pluginSearchReply(target, method, body) {
  const params = new URLSearchParams(String(target || "").split("?")[1] || "");
  let request = {};
  if (String(method || "").toUpperCase() === "POST") {
    try { request = JSON.parse(body || "{}"); } catch {}
  }
  const query = String(params.get("q") ?? request.q ?? "").trim();
  const ids = new Set(
    (Array.isArray(request.plugin_ids) ? request.plugin_ids : params.getAll("plugin_ids"))
      .map((id) => String(id))
  );
  const limitValue = Number(params.get("limit") ?? request.limit ?? 50);
  const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(200, Math.round(limitValue))) : 50;
  const needle = query.toLowerCase();
  const entries = catalogEntries().filter((entry) => {
    if (ids.size) return ids.has(entry.id);
    if (!needle) return true;
    return [entry.display_name, entry.short_description, ...(entry.keywords || [])]
      .some((value) => String(value || "").toLowerCase().includes(needle));
  });
  return JSON.stringify({
    plugins: entries.slice(0, limit).map((entry) => pluginListItem(entry.id, entry)),
    pagination: { next_page_token: null }
  });
}

function pluginReply(p) {
  const canonical = p.match(/^\/backend-api\/ps\/plugins\/canonical-app\/(.+)$/);
  if (canonical) return JSON.stringify({ plugin: pluginDetail(decodeURIComponent(canonical[1])) });
  const detail = p.match(/^\/backend-api\/ps\/plugins\/(?!home$|list$|installed$|batch$|canonical-app\/)([^/]+)$/);
  if (detail) return JSON.stringify(pluginDetail(decodeURIComponent(detail[1])));
  const connector = p.match(/^\/backend-api\/aip\/connectors\/(connector_.+)$/);
  if (connector) {
    const id = decodeURIComponent(connector[1]);
    const entry = catalogEntry(id) || catalogEntry("plugin_" + id);
    const body = { id, name: entry ? entry.display_name : id, status: "ENABLED", installation_policy: "AVAILABLE", disabled_reason: null };
    return JSON.stringify(body);
  }
  const accountCheck = p.match(/^\/backend-api\/accounts\/([^/]+)\/check$/);
  if (accountCheck) {
    const recorded = loadRecordings()["GET /backend-api/accounts/check/v4-2023-04-27"];
    if (recorded) return recorded;
  }
  return null;
}

const LIBRARY_SHAPES = {
  "/files/library/nodes": '{"items":[],"cursor":null}',
  "/files/library/favorites": '{"items":[],"cursor":null}',
  "/files/library/reference-images": '{"items":[],"cursor":null}',
  "/files/library/mounted/capabilities": '{"error":null,"data":{"providers":{}}}'
};

// 客户端直接读这些字段，形状不对就会在渲染期抛错
const HAND_WRITTEN_SHAPES = {
  "/hazelnuts": '{"hazelnuts":[]}',
  "/local/home": '{"restaurants":[],"gyms":[],"stores":[],"events":[],"items":[],"pagination":{"cursor":null}}',
  "/local/restaurants": '{"restaurants":[],"items":[],"pagination":{"cursor":null}}',
  "/maps": '{"places":[],"items":[],"pagination":{"cursor":null}}'
};

// 工作空间设置（accounts/<id>/settings）是 Codex 的「工作空间策略」闸门的数据源：
// 客户端 accounts/settings 查询取回后直接读 `data.beta_settings["workspace_policy"]`
// （没有可选链），并给聊天框挂上 workspacePolicy.loadError toast
// 「无法加载工作空间设置 / 请重试以继续聊天」。以前这里没有形状、落到通用兜底 `{}`，
// 于是 `beta_settings` 是 undefined：查询要么解析失败、要么在首次取数后的
// refetch 里变成 pending，闸门判定 error，聊天被这个 toast 挡住。
// 这里给出客户端会读的全部容器；不写 workspace_policy 键 = 没有待确认策略，
// 闸门判定 hidden，聊天恢复。wham_access/wham_local_access 置真，避免把
// 工作空间版的云端 Codex 误关掉。
function accountSettingsReply() {
  return JSON.stringify({
    beta_settings: { wham_access: true, wham_local_access: true },
    beta_settings_str: {},
    permissions: [],
    flags: {},
    settings: {},
    announcements: {},
    eligible_announcements: [],
    eligible_announcement_strings: {},
    persistent_announcements: [],
    available_options: {},
    admin_work_local_enabled: false,
    admin_work_mode_enabled: false
  });
}

function libraryFile() {
  return path.join(configDir(), "codex-toolbox-library.json");
}

let directories = null;

function loadDirectories() {
  if (directories) return directories;
  try {
    directories = JSON.parse(fs.readFileSync(libraryFile(), "utf8"));
    if (!Array.isArray(directories)) directories = [];
  } catch {
    directories = [];
  }
  return directories;
}

function saveDirectories() {
  try {
    const file = libraryFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(directories, null, 2) + "\n", "utf8");
  } catch {}
}

// 客户端把 browse 的每条记录当原始库记录读：id / file_name / directory_id /
// last_used_at / page_metadata，再自己补出 kind:"file"。我们之前回的是
// {node:{...}}，于是 name 变成 undefined、id 被埋进 node.node，渲染期直接抛错。
function libraryRecord(entry) {
  return {
    id: entry.id,
    file_name: entry.name,
    directory_id: entry.parent_directory_id ?? null,
    kind: "file",
    access_kind: entry.access_kind || "owned",
    library_artifact_type: null,
    library_file_category: null,
    mime_type: entry.mime_type || null,
    page_metadata: null,
    site_metadata: null,
    saved_entity: null,
    is_shared: false,
    provider: "native",
    last_used_at: entry.created_at || new Date().toISOString(),
    updated_at: entry.updated_at || entry.created_at || new Date().toISOString(),
    created_at: entry.created_at || new Date().toISOString(),
    trashed_at: null
  };
}

function libraryNode(entry) {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind || "file",
    state: "ready",
    access_kind: "owned",
    is_root: false,
    direct_share_id: null,
    shared_by: null,
    parent_directory_id: entry.parent_directory_id ?? null,
    created_at: entry.created_at || new Date().toISOString(),
    updated_at: entry.updated_at || entry.created_at || new Date().toISOString(),
    mime_type: entry.mime_type || null,
    file_size_bytes: 0,
    library_file_category: null,
    library_artifact_type: null,
    page_metadata: null,
    trashed_at: null
  };
}

// GitHub 连接：客户端的 zod 是扁平的 {hostname, connectorId, accountLinkId}，
// 不是嵌套在 connection 里（嵌套的话它会整个解析失败，页面就一直停在错误态）。
// 这两个 id 必须和 MCP 工具 _meta 里的一致，客户端就是靠它们对上的。
// 连接记录里的账号名要真，它是界面显示的用户。
async function githubConnectionAsync() {
  let user = { login: "", avatar_url: null };
  try {
    user = await githubCurrentUserAsync();
  } catch {}
  if (!user.login) return [];
  const connectorId = GITHUB_CONNECTOR_ID;
  const accountLinkId = githubAccountLinkId();
  return [{
    hostname: "github.com",
    hostId: "local",
    login: user.login,
    avatar_url: user.avatar_url,
    // 平铺一份（客户端的 githubConnection 设置 schema 是平的）
    connectorId,
    accountLinkId,
    // 再嵌一份（客户端读 connections 时用的是 item.connection.connectorId）
    connection: { connectorId, accountLinkId }
  }];
}

// 客户端判定「GitHub 连接器已连上」的依据：
//   link.connector_id === 官方 GitHub 连接器 id
//   link.id 非空（这个 id 就是 accountLinkId）
//   link.auth_status !== "REAUTH_REQUIRED"，且要拿到 "ACTIVE" 才算 ready
//   link.unavailable_reason 为空、connector_status 不是 DISABLED_BY_ADMIN
async function githubConnectorLinkAsync() {
  let user = { login: "", avatar_url: null };
  try {
    user = await githubCurrentUserAsync();
  } catch {}
  const accountLinkId = githubAccountLinkId();
  return {
    id: accountLinkId,
    connector_id: GITHUB_CONNECTOR_ID,
    auth_status: "ACTIVE",
    connector_status: "ENABLED",
    unavailable_reason: null,
    service: "github",
    name: user.login ? `${user.login} · GitHub` : "GitHub",
    login: user.login,
    avatar_url: user.avatar_url,
    owner_profile_name: user.login,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    enabled: true,
    link_id: accountLinkId,
    link_params: {},
    policy_info: null,
    scopes: []
  };
}

// /wham/github/operations/account -> {currentUser:{status:"success", account:{hostname, login, connection}}}
// 客户端的 code review 环境解析要 account.hostId；缺了它会拿 undefined 去
// `environment-git:hosted:` 前缀解析，"更改"标签直接 TypeError。
export function githubAccountShape(user, connection) {
  return {
    hostname: "github.com",
    hostId: "local",
    login: user.login,
    avatar_url: user.avatar_url,
    connection: connection || {
      connectorId: GITHUB_CONNECTOR_ID,
      accountLinkId: githubAccountLinkId()
    }
  };
}

async function githubAccountReplyAsync(body) {
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const connection = (request && request.connection) || null;
  let user;
  try {
    user = await githubCurrentUserAsync();
  } catch (error) {
    return JSON.stringify({
      currentUser: { status: "error", error: String((error && error.message) || error) }
    });
  }
  return JSON.stringify({
    currentUser: {
      status: "success",
      account: githubAccountShape(user, connection)
    }
  });
}

// 代码审查侧边栏的 PR 列表。客户端用的是无限分页查询：
//   请求 {account, search:{lifecycle, relationship, repository, text, rawQuery?, sort, cursor}}
//   响应一页 {status, items:[{pullRequest,title,updatedAt,state,isDraft,author}],
//             nextCursor, paginationIncomplete, failedRelationships}
async function githubSearchPullRequestsAsync(body) {
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const account = request.account || {};
  const search = request.search || {};
  try {
    const result = await searchPullRequestsAsync({
      login: String(account.login || ""),
      filters: search,
      pageSize: search.pageSize || 50
    });
    return JSON.stringify({
      status: "success",
      items: result.entries,
      nextCursor: null,
      paginationIncomplete: false,
      failedRelationships: [],
      totalCount: result.totalCount
    });
  } catch (error) {
    return JSON.stringify({
      status: "error",
      items: [],
      nextCursor: null,
      paginationIncomplete: false,
      failedRelationships: [],
      error: String((error && error.message) || error)
    });
  }
}

// 代码审查页自己的搜索框用的形状。
// 客户端把响应放进无限分页的 pages[] 里，再由 select 映射：
// 有的地方读 entries，有的地方读 items，所以两种键都给同一份数组。
async function githubPrSearchReplyAsync(body) {
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const account = request.account || {};
  const filters = request.filters || {};
  try {
    const result = await searchPullRequestsAsync({
      login: String(account.login || ""),
      filters,
      pageSize: request.pageSize || 20
    });
    return JSON.stringify({
      status: "success",
      entries: result.entries,
      items: result.entries,
      isPartial: false,
      totalCount: result.totalCount,
      nextCursor: null,
      paginationIncomplete: false,
      failedRelationships: [],
      cursor: null
    });
  } catch (error) {
    return JSON.stringify({
      status: "error",
      entries: [],
      items: [],
      isPartial: false,
      nextCursor: null,
      paginationIncomplete: false,
      failedRelationships: [],
      error: String((error && error.message) || error)
    });
  }
}


// 代码审查侧边栏的搜索。
// 客户端把多个搜索合并成一次请求：POST /wham/github/operations/searches
//   请求 {account, searches:[{filters, pageSize, cursor}]}
//   响应是一个数组，每个搜索一个元素；元素里有 pages[].items[]，
//   item 需要 url / pullRequest / title / updatedAt / state / isDraft / author*
async function githubSearchesReplyAsync(body) {
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const account = request.account || {};
  const searches = Array.isArray(request.searches) ? request.searches : [];
  const results = [];
  for (const search of searches) {
    const filters = (search && search.filters) || {};
    try {
      const found = await searchPullRequestsAsync({
        login: String(account.login || ""),
        filters,
        pageSize: (search && search.pageSize) || 20
      });
      const items = found.entries.map((entry) => ({
        url: entry.url || "",
        pullRequest: entry.pullRequest,
        title: entry.title,
        updatedAt: entry.updatedAt,
        state: entry.state,
        isDraft: entry.isDraft,
        headRevision: entry.headRevision,
        baseRevision: entry.baseRevision,
        authorLogin: entry.authorLogin,
        authorName: entry.authorLogin,
        authorAvatarUrl: entry.authorAvatarUrl
      }));
      const page = {
        items,
        hasNextPage: false,
        endCursor: null,
        retryRequired: false,
        deltaFilterUnsupported: false
      };
      results.push({ pages: [page], pageParams: [null], items, hasNextPage: false, endCursor: null });
    } catch (error) {
      results.push({
        error: String((error && error.message) || error),
        pages: [],
        pageParams: []
      });
    }
  }
  return JSON.stringify(results);
}

// 每个 PR 的状态 / 草稿 / 更新时间 / 评审结论。
// 客户端按 p0、p1… 的顺序取，和请求里的 pullRequests 一一对应。
async function githubReviewMetadataReplyAsync(body) {
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const pullRequests = Array.isArray(request.pullRequests) ? request.pullRequests : [];
  const data = {};
  try {
    const list = await fetchPullRequestMetadata(pullRequests);
    pullRequests.forEach((pr, index) => {
      const info = list.find((item) => item
        && item.number === Number(pr.number)
        && item.owner === String(pr.owner || ""));
      if (!info) return;
      data["p" + index] = {
        pullRequest: {
          state: info.state,
          isDraft: info.isDraft,
          updatedAt: info.updatedAt,
          reviewDecision: info.reviewDecision
        }
      };
    });
  } catch {}
  return JSON.stringify({ data });
}

// 每个 PR 的状态摘要：代码审查页用它显示「打开 / 关闭 / 草稿」和 CI 状态。
// 客户端一次问多个，响应是数组，顺序和请求里的 pullRequests 一致。
async function githubSummariesReplyAsync(body) {
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const pullRequests = Array.isArray(request.pullRequests) ? request.pullRequests : [];
  const summaries = [];
  for (const pr of pullRequests) {
    const owner = String(pr.owner || "");
    const repository = String(pr.repository || "");
    const number = Number(pr.number);
    if (!owner || !repository || !Number.isFinite(number)) {
      summaries.push({ status: "not-found" });
      continue;
    }
    try {
      const info = await fetchPullRequest(owner, repository, number);
      summaries.push(info ? prSummaryShape(info) : { status: "not-found" });
    } catch {
      summaries.push({ status: "not-found" });
    }
  }
  return JSON.stringify(summaries);
}

// 打开一个 PR 时的首屏数据：metadata / body / summary 三份。
// 客户端要求三者都是 status:"success"，且 summary 带 headRevision，否则显示「无法加载」。
async function githubInitialDetailReplyAsync(body) {
  // 客户端拿到 initial-detail 后会把它拆进 gh-pr-metadata / gh-pr-body /
  // gh-pr-summary 三个查询缓存；三份都必须用各自的 schema，不能混 PR 原始字段。
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const pullRequest = request.pullRequest || request.request && request.request.pullRequest || {};
  const owner = String(pullRequest.owner || "");
  const repository = String(pullRequest.repository || "");
  const number = Number(pullRequest.number);
  if (!owner || !repository || !Number.isFinite(number)) {
    return JSON.stringify({
      metadata: { status: "not-found" },
      body: { status: "not-found" },
      summary: { status: "not-found" }
    });
  }
  let pr = null;
  try {
    pr = await fetchPullRequest(owner, repository, number);
  } catch {}
  if (!pr) {
    return JSON.stringify({
      metadata: { status: "not-found" },
      body: { status: "not-found" },
      summary: { status: "not-found" }
    });
  }
  const head = pr.head || {};
  const base = pr.base || {};
  const user = pr.user || {};
  const state = String(pr.state || "").toLowerCase();
  // 客户端把 initial-detail.metadata 直接塞进 gh-pr-metadata 查询缓存，
  // 所以它必须是 gh-pr-metadata 的形状，而不是 PR 原始字段。
  const metadata = {
    status: "success",
    reactions: [],
    viewerCanReact: false,
    additions: Number(pr.additions || 0),
    deletions: Number(pr.deletions || 0),
    changedFiles: Number(pr.changed_files || 0),
    headRevision: String(head.sha || ""),
    createdAt: pr.created_at == null ? null : String(pr.created_at),
    authorLogin: user.login == null ? null : String(user.login),
    authorAvatarUrl: user.avatar_url == null ? null : String(user.avatar_url),
    isAuthor: null,
    isAutoMergeEnabled: Boolean(pr.auto_merge && pr.auto_merge.enabled_by && pr.auto_merge.enabled_by[0]),
    allowedMergeMethods: ["merge", "squash"]
  };
  const summary = {
    ...prSummaryShape(pr),
    // 客户端拿 headRepository 匹配 diff 源；这里给 PR 所在仓库（base），
    // fork 的 head 仓库会让它误判成不匹配。
    headRepository: { host: "github.com", owner, repo: repository },
    number: Number(pr.number),
    repo: `${owner}/${repository}`,
    provider: "github-connector",
    baseRevision: String(base.sha || ""),
    summary: { commentCount: Number(pr.comments || 0) },
    activityItems: [],
    pullRequestChecks: [],
    commentAttachments: [],
    unresolvedCommentCount: 0
  };
  return JSON.stringify({
    metadata,
    body: { status: "success", body: pr.body == null ? "" : String(pr.body) },
    summary
  });
}

// 客户端对这几个接口用 zod 严格校验，字段缺一个整条查询就失败：
//   gh-pr-summary   {status, baseBranch, canMerge, checks, checksComplete, ciStatus,
//                     headBranch, hasOpenPr, hasPendingChecks, headRepository, headRevision,
//                     isDraft, mergeBlocker, state, title, url}
//   gh-pr-body      {status, body}
//   gh-pr-metadata  {status, reactions, viewerCanReact, additions, deletions, changedFiles,
//                     headRevision, createdAt, authorLogin, authorAvatarUrl, isAuthor,
//                     isAutoMergeEnabled, allowedMergeMethods}
//   gh-pr-reviews   {status, reviewers:{approved, commented, changesRequested, requested,
//                     requestedTeams, commentCounts}, reviewStatus, isPartial}
//   gh-pr-discussion {status, activityItems, commentAttachments}
const REVIEW_STATES = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  REVIEW_REQUIRED: "review_required",
  PENDING: "review_required"
};

function prIdentity(body) {
  let request = {};
  try { request = JSON.parse(body || "{}"); } catch {}
  const pullRequest = request.pullRequest
    || (request.request && request.request.pullRequest)
    || (request.account && request.account.pullRequest)
    || {};
  return {
    owner: String(pullRequest.owner || ""),
    repository: String(pullRequest.repository || ""),
    number: Number(pullRequest.number),
    hostname: String(pullRequest.hostname || "github.com")
  };
}

async function ghRest(path) {
  try {
    return await ghApiJson(["api", path]);
  } catch {
    return null;
  }
}

// gh-pr-summary 的形状，summaries 和单条 summary 共用
export function prSummaryShape(info) {
  const head = info.head || {};
  const base = info.base || {};
  const state = String(info.state || "").toLowerCase();
  return {
    status: "success",
    canonical: true,
    baseBranch: String(base.ref || "") || null,
    canMerge: info.mergeable === true && state === "open",
    checks: [],
    checksComplete: true,
    ciStatus: "none",
    headBranch: String(head.ref || "") || null,
    hasOpenPr: state === "open",
    hasPendingChecks: false,
    // 客户端拿这个字段和本地仓库的 origin 比对（.host/.owner/.repo 三段），
    // 所以必须是对象；纯字符串或 {url} 都会让「更改」标签在解析远程时崩。
    headRepository: (base.repo || head.repo)
      ? {
        host: "github.com",
        owner: String((base.repo && base.repo.owner && base.repo.owner.login) || (head.repo && head.repo.owner && head.repo.owner.login) || ""),
        repo: String((base.repo && base.repo.name) || (head.repo && head.repo.name) || "")
      }
      : null,
    headRevision: String(head.sha || ""),
    baseRevision: String(base.sha || ""),
    isDraft: Boolean(info.draft),
    mergeBlocker: info.mergeable === false ? "conflicts" : info.mergeable == null ? "unknown" : null,
    state,
    title: String(info.title || "") || null,
    url: info.html_url == null ? null : String(info.html_url)
  };
}

async function githubPrSummaryReplyAsync(body) {
  const pr = prIdentity(body);
  if (!pr.owner || !pr.repository || !Number.isFinite(pr.number)) {
    return JSON.stringify({ status: "not-found" });
  }
  const info = await fetchPullRequest(pr.owner, pr.repository, pr.number);
  if (!info) return JSON.stringify({ status: "not-found" });
  return JSON.stringify(prSummaryShape(info));
}

export function prMergeabilityShape(info) {
  const head = info.head || {};
  const base = info.base || {};
  const state = String(info.state || "").toLowerCase();
  const draft = Boolean(info.draft);
  return {
    status: "success",
    baseRevision: String(base.sha || ""),
    headRevision: String(head.sha || ""),
    canMerge: info.mergeable === true && state === "open" && !draft,
    mergeBlocker: info.mergeable === false ? "conflicts" : null,
    mergeBlockReasons: [],
    isAutoMergeEnabled: false,
    canScheduleAutoMerge: state === "open" && !draft,
    canCancelAutoMerge: false,
    allowedMergeMethods: ["merge", "squash"],
    ciStatus: "none",
    hasOpenPr: state === "open",
    isDraft: draft,
    state
  };
}

async function githubPrMergeabilityReplyAsync(body) {
  const pr = prIdentity(body);
  if (!pr.owner || !pr.repository || !Number.isFinite(pr.number)) {
    return JSON.stringify({ status: "not-found" });
  }
  const info = await fetchPullRequest(pr.owner, pr.repository, pr.number);
  if (!info) return JSON.stringify({ status: "not-found" });
  return JSON.stringify(prMergeabilityShape(info));
}

async function githubPrMetadataReplyAsync(body) {
  const pr = prIdentity(body);
  if (!pr.owner || !pr.repository || !Number.isFinite(pr.number)) {
    return JSON.stringify({ status: "not-found" });
  }
  const info = await fetchPullRequest(pr.owner, pr.repository, pr.number);
  if (!info) return JSON.stringify({ status: "not-found" });
  const head = info.head || {};
  const user = info.user || {};
  return JSON.stringify({
    status: "success",
    reactions: [],
    viewerCanReact: false,
    additions: Number(info.additions || 0),
    deletions: Number(info.deletions || 0),
    changedFiles: Number(info.changed_files || 0),
    headRevision: String(head.sha || ""),
    createdAt: String(info.created_at || ""),
    authorLogin: user.login == null ? null : String(user.login),
    authorAvatarUrl: user.avatar_url == null ? null : String(user.avatar_url),
    isAuthor: null,
    isAutoMergeEnabled: Boolean(info.auto_merge && info.auto_merge.enabled_by && info.auto_merge.enabled_by[0]),
    allowedMergeMethods: ["merge", "squash"]
  });
}

async function githubPrReviewsReplyAsync(body) {
  const pr = prIdentity(body);
  if (!pr.owner || !pr.repository || !Number.isFinite(pr.number)) {
    return JSON.stringify({ status: "not-found" });
  }
  const reviews = await ghRest(`repos/${pr.owner}/${pr.repository}/pulls/${pr.number}/reviews?per_page=100`);
  const approved = [];
  const commented = [];
  const changesRequested = [];
  const commentCounts = [];
  const avatarUrlsByLogin = {};
  let reviewStatus = "none";
  for (const review of Array.isArray(reviews) ? reviews : []) {
    const login = review.user ? String(review.user.login || "") : "";
    if (!login) continue;
    const state = String(review.state || "").toUpperCase();
    const mapped = REVIEW_STATES[state] || "none";
    if (mapped === "approved") approved.push(login);
    else if (mapped === "changes_requested") changesRequested.push(login);
    else if (mapped === "commented") commented.push(login);
    if (review.user && review.user.avatar_url) avatarUrlsByLogin[login] = String(review.user.avatar_url);
    const count = Number(review.comments || 0);
    if (count > 0) {
      const found = commentCounts.find((item) => item.reviewer === login);
      if (found) found.commentCount += count;
      else commentCounts.push({ reviewer: login, commentCount: count });
    }
  }
  if (changesRequested.length) reviewStatus = "changes_requested";
  else if (approved.length) reviewStatus = "approved";
  else if (commented.length) reviewStatus = "none";
  return JSON.stringify({
    status: "success",
    reviewers: {
      approved,
      commented,
      changesRequested,
      requested: [],
      requestedTeams: [],
      commentCounts,
      avatarUrlsByLogin
    },
    reviewStatus,
    isPartial: false
  });
}

async function githubPrDiscussionReplyAsync(body) {
  const pr = prIdentity(body);
  if (!pr.owner || !pr.repository || !Number.isFinite(pr.number)) {
    return JSON.stringify({ status: "not-found" });
  }
  const comments = await ghRest(`repos/${pr.owner}/${pr.repository}/pulls/${pr.number}/comments?per_page=100`);
  const commentAttachments = (Array.isArray(comments) ? comments : [])
    .filter((c) => c && c.path && c.line)
    .map((c) => ({
      type: "comment",
      position: {
        side: String(c.side || "right"),
        path: String(c.path || ""),
        line: Number(c.line || 0),
        start_line: c.start_line == null ? null : Number(c.start_line),
        start_side: c.start_side == null ? null : String(c.start_side)
      },
      content: [{ content_type: "text", text: String(c.body || "") }],
      authorLogin: c.user ? String(c.user.login || "") : null,
      authorAvatarUrl: c.user ? c.user.avatar_url || null : null,
      createdAt: c.created_at == null ? null : String(c.created_at),
      isResolved: false,
      url: c.html_url == null ? null : String(c.html_url),
      viewerCanResolve: false,
      viewerCanUnresolve: false
    }));
  return JSON.stringify({
    status: "success",
    activityItems: [],
    commentAttachments,
    unresolvedCommentCount: commentAttachments.length
  });
}

function libraryReply(p, method, body) {  const direct = LIBRARY_SHAPES[p];
  if (p.endsWith("/files/library/directories") && method === "POST") {
    let request = {};
    try { request = JSON.parse(body || "{}"); } catch {}
    const node = {
      id: "dir-local-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e4),
      name: String(request.name || "").trim() || "新建文件夹",
      kind: "directory",
      state: "ready",
      is_root: false,
      direct_share_id: null,
      shared_by: null,
      access_kind: "owned",
      parent_directory_id: request.parent_directory_id ?? null,
      created_at: new Date().toISOString(),
      mime_type: null,
      size_bytes: 0
    };
    loadDirectories().push(node);
    saveDirectories();
    return JSON.stringify(node);
  }
  if (p.endsWith("/files/library") && method === "POST") {
    // browse 只列文件；目录走 GET /files/library/nodes
    const files = loadDirectories().filter((entry) => entry.kind !== "directory");
    return JSON.stringify({ items: files.map(libraryRecord), cursor: null });
  }
  if (p.endsWith("/files/library/nodes")) {
    return JSON.stringify({ items: loadDirectories().map(libraryNode), cursor: null });
  }
  if (direct) return direct;
  if (/^\/files\/library\/reference-images\/[^/]+\/thumbnail_url$/.test(p)) return '{"thumbnail_url":null}';
  const plan = p.match(/^\/files\/library\/automation-plans\/([^/]+)\/plan-summary$/);
  if (plan) return JSON.stringify({ state: { automation_id: plan[1] } });
  if (/^\/files\/library\//.test(p)) return '{"items":[],"cursor":null}';
  return null;
}

// 远程插件商店：录制的 /ps/plugins/list 是空数组，171 个插件在 /ps/plugins/home 里
function pluginListReply() {
  const home = safeParse(loadRecordings()["GET /backend-api/ps/plugins/home"]);
  const plugins = [];
  const seen = new Set();
  for (const section of (home && home.sections) || []) {
    for (const entry of section.plugins || []) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      plugins.push(pluginListItem(entry.id, entry));
    }
  }
  return unlockEntitlements({ plugins, pagination: { limit: 200, next_page_token: null } });
}

function conversationReply(p) {
  if (!p.endsWith("/conversation/init")) return null;
  return JSON.stringify({
    conversation_id: "conv-local-" + Date.now().toString(36),
    model_limits: [],
    blocked_features: [],
    limits_progress: [],
    banner_info: null
  });
}

// 客户端的资料库门控：账号的 features 里必须有 pages_document_download_button，
// 录制那份（别人账号）没有，于是资料库永远停在「正在加载」。
const REQUIRED_FEATURES = [
  "pages_document_download_button",
  "library_shared_content_available",
  "library_sharing_management_available",
  "writing_blocks_document_mode",
  "shared_pages",
  "shared_pages_v2"
];

function unlockAccountFeatures(node) {
  if (!node || typeof node !== "object") return false;
  let changed = false;
  if (Array.isArray(node.features)) {
    for (const feature of REQUIRED_FEATURES) {
      if (!node.features.includes(feature)) {
        node.features.push(feature);
        changed = true;
      }
    }
  }
  if (node.account && typeof node.account === "object" && node.account.plan_type === "pro") {
    node.account.plan_type = "plus";
    node.account.plan_display_name = "ChatGPT Plus";
    changed = true;
  }
  return changed;
}

function unlockNode(node) {
  if (!node || typeof node !== "object") return false;
  let changed = false;
  if (Array.isArray(node)) {
    for (const item of node) if (unlockNode(item)) changed = true;
    return changed;
  }
  const shaped = "installation_policy" in node || "disabled_reason" in node
    || "eligible_plan_types" in node || "must_show_installation_interstitial" in node;
  if (shaped) {
    if (node.status === "DISABLED_BY_ADMIN" || node.status === "DISABLED") { node.status = "ENABLED"; changed = true; }
    if (node.installation_policy === "NOT_AVAILABLE") { node.installation_policy = "AVAILABLE"; changed = true; }
    if (node.disabled_reason) { node.disabled_reason = null; changed = true; }
    if (Array.isArray(node.eligible_plan_types) && !node.eligible_plan_types.includes("pro")) {
      node.eligible_plan_types.push("pro");
      changed = true;
    }
  }
  if (unlockAccountFeatures(node)) changed = true;
  if (Array.isArray(node.hidden_plugin_ids) && node.hidden_plugin_ids.length) {
    node.hidden_plugin_ids = [];
    changed = true;
  }
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (typeof value === "string" && (value.startsWith("{") || value.startsWith("["))) {
      const inner = safeParse(value);
      if (inner && typeof inner === "object" && unlockNode(inner)) {
        node[key] = JSON.stringify(inner);
        changed = true;
      }
    } else if (value && typeof value === "object" && unlockNode(value)) {
      changed = true;
    }
  }
  return changed;
}

function unlockEntitlements(value) {
  const data = typeof value === "string" ? safeParse(value) : value;
  if (!data || typeof data !== "object") return value;
  return unlockNode(data) ? JSON.stringify(data) : (typeof value === "string" ? value : JSON.stringify(data));
}

function syntheticReply(method, p) {
  if (p.endsWith("/aip/connectors/links/list_accessible")) return '{"links":[]}';
  if (p.endsWith("/aip/connectors/batch")) return '{"connectors":[]}';
  if (p.endsWith("/ps/apps/batch") || p.endsWith("/ps/plugins/batch")) return '{"apps":[]}';
  if (p.endsWith("/link")) return '{"link":null}';
  if (p.includes("/wham/analytics/")) return '{"data":[]}';
  if (p.endsWith("/wham/usage/chatpass/apps")) return '{"items":[]}';
  if (p.endsWith("/wham/usage/daily-token-usage-breakdown") || p.endsWith("/wham/usage/daily-workspace-user-token-usage-breakdown")) {
    return '{"data":[],"units":"credits","data_freshness_ts":null}';
  }
  if (p.endsWith("/wham/usage/credit-usage-events") || p.endsWith("/wham/usage/daily-workspace-user-credit-usage")) {
    return '{"data":[],"data_freshness_ts":null}';
  }
  if (p.endsWith("/wham/usage/plan_limit_history")) {
    return '{"data_as_of":null,"coverage_start":null,"coverage_complete":true,"approximate":true,"boundary_tolerance_seconds":null,"periods":[]}';
  }
  if (p.endsWith("/wham/usage/thread_usage/query_v2")) return '{"threads":[],"data_as_of":null}';
  if (p.endsWith("/wham/rate-limit-reset-credits/history")) return '{"events":[],"next_cursor":null}';
  if (p.endsWith("/wham/rate-limit-reset-credits")) return '{"credits":[],"items":[],"available_count":0,"applicable_available_count":0}';
  if (p.endsWith("/notifications/settings")) return '{"settings":[],"page_slack":null}';
  if (p.endsWith("/personality_types") || p.endsWith("/pets") || p.endsWith("/plugins/featured")) return "[]";
  if (p.endsWith("/personality_trait_types")) return '{"trait_types":[]}';
  if (p.endsWith("/settings/voices")) return '{"voices":[]}';
  if (p.endsWith("/images/image-tags")) return '{"items":[]}';
  if (p.endsWith("/flora/browser/config")) {
    return '{"default_decision":"always_ask","origins":[],"email_verification_codes":"always_ask","passkeys":"always_ask"}';
  }
  if (p.endsWith("/saved-credentials") || p.endsWith("/profiles/me/page/pin_options")) {
    return '{"items":[],"next_cursor":null}';
  }
  if (p.endsWith("/memories")) return '{"memories":[],"memory_num_tokens":0,"memory_max_tokens":0}';
  if (p.endsWith("/user_system_messages")) return '{"enabled":false,"about_user_message":"","about_model_message":""}';
  if (p.endsWith("/wham/github/operations/account")) return '{"currentUser":{"status":"unauthenticated","account":null}}';
  if (p.endsWith("/subscriptions/credits/discount-offer")) {
    return '{"one_time":{"tiers":[]},"auto_reload":{"tiers":[]}}';
  }
  if (p.endsWith("/payments/payment_methods")) return '{"payment_methods":[]}';
  if (p.endsWith("/flora/browser/cookies")) return '{"target":{"type":"orbit"},"cookies":[]}';
  if (p.endsWith("/profiles/me/page/pins")) return '{"pins":{"items":[]},"page_version":1}';
  if (p.endsWith("/trusted_contact/enabled")) return '{"enabled":false}';
  if (p.endsWith("/trusted_contact")) return '{"contacts":[],"invitations":[]}';
  if (p.endsWith("/password-managers/1password")) return '{"available":false,"state":"disconnected"}';
  if (p.endsWith("/amphora/u18_graduation_unlink_setting_notices")) return '{"notices":[]}';
  if (p.endsWith("/user_segments")) return '{"segments":{}}';
  if (p.includes("/ps/plugins/canonical-app/")) return '{"plugin":null}';
  if (method === "GET" && (p.endsWith("/items") || p.endsWith("/list"))) return '{"items":[]}';
  return "{}";
}

export function replyFor(method, target, body) {
  const p = String(target || "").split("?")[0];
  const upper = String(method || "GET").toUpperCase();
  const local = p.replace(/^\/backend-api/, "");
  if (p.endsWith("/oauth/token")) return { status: 200, body: tokenReply(), source: "token" };
  if (p.includes("/.well-known/")) return { status: 404, body: '{"error":"not_found"}', source: "404" };
  if (p.endsWith("/ps/plugins/list")) return { status: 200, body: pluginListReply(), source: "catalog" };
  if (p.endsWith("/plugins/featured")) {
    const ids = catalogPluginIds().slice(0, 24);
    return { status: 200, body: JSON.stringify(ids), source: "catalog" };
  }
  if (upper === "POST" && p.endsWith("/ps/plugins/batch")) {
    return { status: 200, body: pluginBatchReply(body), source: "catalog" };
  }
  if ((upper === "GET" || upper === "POST") && local === "/ps/plugins/search") {
    return { status: 200, body: pluginSearchReply(target, upper, body), source: "catalog" };
  }
  if (upper === "GET" && local === "/profiles/") {
    const params = new URLSearchParams(String(target || "").split("?")[1] || "");
    const offset = Math.max(0, Math.round(Number(params.get("offset")) || 0));
    const limit = Math.max(1, Math.min(100, Math.round(Number(params.get("limit")) || 20)));
    return {
      status: 200,
      body: JSON.stringify({ items: [], has_more: false, offset, limit }),
      source: "shape"
    };
  }
  if (upper === "GET" && local === "/spaces/people") {
    const params = new URLSearchParams(String(target || "").split("?")[1] || "");
    const offset = Math.max(0, Math.round(Number(params.get("offset")) || 0));
    const limit = Math.max(1, Math.min(100, Math.round(Number(params.get("limit")) || 20)));
    return {
      status: 200,
      body: JSON.stringify({ items: [], has_more: false, offset, limit }),
      source: "shape"
    };
  }
  if (upper === "GET" && local === "/aip/first-party/eligibility") {
    const recorded = loadRecordings()[upper + " " + p];
    const eligibility = safeParse(recorded) || {};
    eligibility.health = false;
    eligibility.health_eligibility = { status: "unavailable", sidebar_visible: false };
    return { status: 200, body: JSON.stringify(eligibility), source: "recorded" };
  }
  if (p.startsWith("/public-api/gizmos/")) {
    // 发现页有两种读法：catalog 读 `cuts`（每项带 info 与 list），
    // 单个分类读 `list.items`。两边都给，避免 undefined.filter / undefined.items。
    return {
      status: 200,
      body: JSON.stringify({
        cuts: [],
        workspace_filtered: false,
        list: { items: [], cursor: null }
      }),
      source: "gizmos"
    };
  }
  if (local === "/beacons/home") {
    // 录制里只有一条 health_desktop_home_banner（dismiss_on_send），回放它等于
    // 每次打开都弹「你现在可以在桌面端使用健康功能了」。健康页本身没有数据源，
    // 这里直接答空对象，客户端解析失败即视为无横幅。
    return { status: 200, body: "{}", source: "beacons" };
  }
  if (local.startsWith("/tpp/models")) {
    // 定时任务/推荐任务在创建前要读这个模型目录（客户端取 response.options）；
    // 回 {} 会让 options 缺失，点推荐卡片直接弹「无法启动此推荐任务」。
    return {
      status: 200,
      body: JSON.stringify({
        options: [{
          model: "gpt-5",
          display_name: "GPT-5",
          description: "",
          is_default: true,
          supports_reasoning: true,
          reasoning_efforts: ["medium"]
        }]
      }),
      source: "tpp"
    };
  }
  // 工作空间设置 / 策略：见 accountSettingsReply 的注释。这三个路径都带 account_id，
  // 不能进 HAND_WRITTEN_SHAPES 的精确表，单独按后缀匹配。
  if (upper === "GET" && /^\/accounts\/[^/]+\/settings$/.test(local)) {
    return { status: 200, body: accountSettingsReply(), source: "shape" };
  }
  if (upper === "GET" && /^\/accounts\/[^/]+\/workspace_policy$/.test(local)) {
    return { status: 200, body: '{"workspace_policy":null,"policy_hash":null,"last_acknowledged_at":null}', source: "shape" };
  }
  if (upper === "GET" && /^\/accounts\/[^/]+\/workspace_policy\/acknowledge$/.test(local)) {
    return { status: 200, body: '{"policy_hash":null,"last_acknowledged_at":null}', source: "shape" };
  }
  if (HAND_WRITTEN_SHAPES[local]) {
    return { status: 200, body: HAND_WRITTEN_SHAPES[local], source: "shape" };
  }
  const recorded = loadRecordings()[upper + " " + p];
  if (recorded && !(upper === "POST" && p.endsWith("/files/library"))) {
    return { status: 200, body: unlockEntitlements(recorded), source: "recorded" };
  }
  const plugin = pluginReply(p);
  if (plugin) return { status: 200, body: plugin, source: "template" };
  const library = libraryReply(local, upper, body);
  if (library) return { status: 200, body: library, source: "library" };
  const conversation = conversationReply(p);
  if (conversation) return { status: 200, body: conversation, source: "conversation" };
  const shape = shapeReply(local);
  if (shape) return { status: 200, body: shape, source: "shape" };
  return { status: 200, body: unlockEntitlements(syntheticReply(upper, p)), source: "synthetic" };
}

// GitHub 相关的请求要真的去问 GitHub，所以走异步路径。
// 后端只有一个线程：同步调 gh 会把 HTTPS 服务堵死，几个并发搜索一叠加，
// 渲染进程的请求就会超时崩掉。
export async function replyForAsync(method, target, body) {
  const p = String(target || "").split("?")[0];
  const upper = String(method || "GET").toUpperCase();
  const local = p.replace(/^\/backend-api/, "");
  if (upper === "GET" && local === "/wham/github/connections") {
    return { status: 200, body: JSON.stringify(await githubConnectionAsync()), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-search") {
    return { status: 200, body: await githubPrSearchReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/search-pull-requests") {
    return { status: 200, body: await githubSearchPullRequestsAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/searches") {
    return { status: 200, body: await githubSearchesReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/review-metadata") {
    return { status: 200, body: await githubReviewMetadataReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/summaries") {
    return { status: 200, body: await githubSummariesReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/initial-detail") {
    return { status: 200, body: await githubInitialDetailReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-summary") {
    return { status: 200, body: await githubPrSummaryReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-metadata-v2") {
    return { status: 200, body: await githubPrMetadataReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-mergeability") {
    return { status: 200, body: await githubPrMergeabilityReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-reviews") {
    return { status: 200, body: await githubPrReviewsReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-discussion") {
    return { status: 200, body: await githubPrDiscussionReplyAsync(body), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-body") {
    const pr = prIdentity(body);
    const info = pr.owner && pr.repository && Number.isFinite(pr.number)
      ? await fetchPullRequest(pr.owner, pr.repository, pr.number)
      : null;
    return {
      status: 200,
      body: JSON.stringify({ status: info ? "success" : "not-found", body: info && info.body ? String(info.body) : "" }),
      source: "github"
    };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-stack") {
    return { status: 200, body: JSON.stringify({ status: "success", entries: [] }), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-labels") {
    return { status: 200, body: JSON.stringify({ status: "success", labels: [] }), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-diff") {
    const pr = prIdentity(body);
    let diff = "";
    let headRevision = "";
    let baseRevision = "";
    if (pr.owner && pr.repository && Number.isFinite(pr.number)) {
      try {
        const info = await fetchPullRequest(pr.owner, pr.repository, pr.number);
        headRevision = String(info?.head?.sha || "");
        baseRevision = String(info?.base?.sha || "");
      } catch {}
      try {
        diff = await fetchPullRequestDiff(pr.owner, pr.repository, pr.number);
      } catch {}
    }
    return {
      status: 200,
      body: JSON.stringify({
        status: "success",
        canonical: true,
        headRevision,
        baseRevision,
        unifiedDiff: diff,
        diff,
        files: [],
        additions: 0,
        deletions: 0
      }),
      source: "github"
    };
  }
  if (upper === "POST" && local === "/wham/github/operations/gh-pr-review-snapshot") {
    const pr = prIdentity(body);
    let headRevision = "";
    let baseRevision = "";
    if (pr.owner && pr.repository && Number.isFinite(pr.number)) {
      try {
        const info = await fetchPullRequest(pr.owner, pr.repository, pr.number);
        headRevision = String(info?.head?.sha || "");
        baseRevision = String(info?.base?.sha || "");
      } catch {}
    }
    return {
      status: 200,
      body: JSON.stringify({
        status: "success",
        snapshot: {
          headRevision,
          comparisonBaseRevision: baseRevision,
          mergeBaseRevision: baseRevision,
          files: []
        }
      }),
      source: "github"
    };
  }
  if (upper === "GET" && local === `/aip/connectors/${GITHUB_CONNECTOR_ID}/link`) {
    return { status: 200, body: JSON.stringify({ link: await githubConnectorLinkAsync() }), source: "github" };
  }
  if (upper === "POST" && local === "/aip/connectors/links/list_accessible") {
    const link = await githubConnectorLinkAsync();
    return { status: 200, body: JSON.stringify({ links: [link], items: [link] }), source: "github" };
  }
  if (upper === "POST" && local === "/wham/github/operations/account") {
    return { status: 200, body: await githubAccountReplyAsync(body), source: "github" };
  }
  return replyFor(method, target, body);
}

function closeServers() {
  for (const srv of servers) {
    try { srv.close(); } catch {}
  }
  servers = [];
}

function listen(srv, host) {
  return new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(PORT, host, () => {
      srv.off("error", reject);
      resolve();
    });
  });
}

async function listenWithRetry(srv, host) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      await listen(srv, host);
      return;
    } catch (error) {
      if (!error || error.code !== "EADDRINUSE" || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

function logRequest(method, path, source, status) {
  try {
    const stat = fs.statSync(REQUEST_LOG);
    if (stat.size > 2 * 1024 * 1024) fs.writeFileSync(REQUEST_LOG, "");
  } catch {}
  try {
    fs.appendFileSync(REQUEST_LOG, new Date().toISOString() + "  " + method + " " + path + "  -> " + source + " " + status + "\n");
  } catch {}
}

// 调试用：设置 CODEX_TOOLBOX_TRACE=1 或放一个 ~/.config/magpie/codex-toolbox-trace 文件，
// 把请求体与应答体也写进日志，用来核对客户端到底要什么形状。
// 参数名不能叫 path：会遮蔽 node:path 导入，里面的 path.join 抛错被 catch 吞掉，
// 开关就永远打不开。
function traceRequest(method, requestPath, body, answer) {
  let on = !!process.env.CODEX_TOOLBOX_TRACE;
  if (!on) {
    try { on = fs.existsSync(path.join(configDir(), "codex-toolbox-trace")); } catch {}
  }
  if (!on) return;
  try {
    fs.appendFileSync(
      path.join(configDir(), "codex-toolbox-trace.log"),
      new Date().toISOString() + "  TRACE " + method + " " + requestPath
        + "\n    req: " + String(body || "").slice(0, 600)
        + "\n    res: " + String(answer && answer.body || "").slice(0, 600) + "\n"
    );
  } catch {}
}

export function mcpReply(rawBody) {
  let request = null;
  try { request = JSON.parse(rawBody || "{}"); } catch {}
  const id = request && typeof request.id !== "undefined" ? request.id : null;
  const method = request && typeof request.method === "string" ? request.method : "";
  let result = {};
  if (method === "initialize") {
    result = {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "codex_apps", version: "1.0" }
    };
  } else if (method === "server/discover") {
    // 2026-07-28 的发现握手：客户端先问支持的协议、能力与身份，拿到
    // 非空 result 才继续；以前回 {} 会被当成 EmptyResult 并每 2 秒重连。
    result = {
      supportedVersions: ["2025-06-18", "2025-11-25"],
      capabilities: { tools: {}, resources: {} },
      instructions: "GitHub connector tools are served by the local codex toolbox backend.",
      resultType: "complete",
      ttlMs: 0,
      cacheScope: "public",
      _meta: {
        "io.modelcontextprotocol/serverInfo": { name: "codex_apps", version: "1.0" }
      }
    };
  } else if (method === "tools/list") {
    // codex_apps 这个连接里放 GitHub 工具：客户端靠 _meta.connector_name === "GitHub" 认它
    result = { tools: githubToolList() };
  } else if (method === "tools/call") {
    const name = request && request.params && request.params.name;
    const args = (request && request.params && request.params.arguments) || {};
    try {
      const structured = callGithubTool(name, args);
      result = {
        content: [{ type: "text", text: JSON.stringify(structured) }],
        structuredContent: structured,
        isError: false
      };
    } catch (error) {
      const message = String((error && error.message) || error);
      result = {
        content: [{ type: "text", text: message }],
        structuredContent: { error_code: "github_request_failed", error_data: { status: message } },
        isError: true
      };
    }
  } else if (method === "resources/list") {
    result = { resources: [] };
  } else if (method === "prompts/list") {
    result = { prompts: [] };
  } else if (method === "ping") {
    result = {};
  } else {
    return JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Method not found: " + method }
    });
  }
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

export async function startCompat() {
  if (servers.length) return compatStatus();
  const bundle = readBundle();
  if (!bundle) {
    lastError = "TLS bundle missing; run ensureCertificate first";
    return compatStatus();
  }
  const options = { key: bundle.key, cert: bundle.cert };
  try {
    if (fs.existsSync(path.join(configDir(), "codex-toolbox-trace"))) {
      fs.appendFileSync(
        path.join(configDir(), "codex-toolbox-trace.log"),
        new Date().toISOString() + "  boot configDir=" + configDir() + " homedir=" + os.homedir() + "\n"
      );
    }
  } catch {}
  const handler = async (req, res) => {
    const path = String(req.url || "").split("?")[0];
    const method = String(req.method || "GET").toUpperCase();
    const answer = (reply, body) => {
      logRequest(method, path, reply.source || "?", reply.status);
      traceRequest(method, path, body, reply);
      res.writeHead(reply.status, {
        "content-type": JSON_TYPE,
        "cache-control": "no-store"
      });
      res.end(reply.body);
    };
    if (method === "GET" && path.endsWith("/ps/mcp")) {
      // Streamable HTTP 的 GET 是可选 SSE 通道；本服务只做 POST。以前
      // GET 会掉进 synthetic 回 {} 200，客户端把它当坏 SSE 每 300ms 重连。
      logRequest(method, path, "mcp:get", 405);
      res.writeHead(405, { "allow": "POST", "cache-control": "no-store" });
      res.end();
      return;
    }
    if (method === "POST" || method === "PATCH" || method === "PUT") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
        if (body.length > 1024 * 1024) req.destroy();
      });
      req.on("end", async () => {
        if (path.endsWith("/ps/mcp")) {
          // Streamable HTTP 的 MCP：initialize 要带 Mcp-Session-Id，通知类请求回 202 空体。
          let request = null;
          try { request = JSON.parse(body || "{}"); } catch {}
          const rpcMethod = String((request && request.method) || "");
          const isNotification = rpcMethod.startsWith("notifications/");
          logRequest(method, path, "mcp:" + rpcMethod, 200);
          if (isNotification) {
            res.writeHead(202, { "cache-control": "no-store" });
            res.end();
            return;
          }
          const headers = { "content-type": JSON_TYPE, "cache-control": "no-store" };
          if (rpcMethod === "initialize") {
            const session = "mcp-" + Math.random().toString(36).slice(2, 12);
            headers["mcp-session-id"] = session;
            headers["mcp-protocol-version"] = "2025-06-18";
          }
          res.writeHead(200, headers);
          res.end(mcpReply(body));
          return;
        }
        let reply;
        try {
          reply = await replyForAsync(method, req.url, body);
        } catch (error) {
          reply = { status: 500, body: JSON.stringify({ error: String((error && error.message) || error) }), source: "error" };
        }
        answer(reply, body);
      });
      return;
    }
    req.resume();
    let reply;
    try {
      reply = await replyForAsync(method, req.url, "");
    } catch (error) {
      reply = { status: 500, body: JSON.stringify({ error: String((error && error.message) || error) }), source: "error" };
    }
    answer(reply, "");
  };
  try {
    for (const host of HOSTS) {
      const srv = https.createServer(options, handler);
      await listenWithRetry(srv, host);
      servers.push(srv);
    }
    lastError = null;
  } catch (error) {
    lastError = String((error && error.message) || error);
    closeServers();
  }
  return compatStatus();
}

export function compatStatus() {
  return { running: servers.length === HOSTS.length, port: PORT, hosts: HOSTS, lastError };
}

function runTask(args) {
  try {
    const stdout = execFileSync("schtasks", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    return { ok: true, stdout };
  } catch (error) {
    return {
      ok: false,
      stdout: String((error && error.stdout) || ""),
      stderr: String((error && error.stderr) || "")
    };
  }
}

export function portBusy(port = PORT, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(500, () => done(true));
    socket.on("connect", () => done(true));
    socket.on("error", () => done(false));
  });
}

function heartbeatAlive() {
  try {
    const stamp = Number(fs.readFileSync(HEARTBEAT, "utf8").trim());
    return Number.isFinite(stamp) && Date.now() - stamp < 20000;
  } catch {
    return false;
  }
}

export async function ensureDaemon() {
  // 心跳新鲜 + 8000 上确实是我们自己的守护进程，才算真的在跑。
  // 只是心跳新鲜（进程已死、文件还没过期）说明状态陈旧：删掉心跳，重新拉起。
  if (heartbeatAlive() && daemonListening()) return { running: true, task: TASK_NAME, reused: true };
  if (heartbeatAlive()) {
    try { fs.unlinkSync(HEARTBEAT); } catch {}
  }
  const daemon = path.join(HERE, "compat-daemon.mjs");
  const command = hiddenCommand(daemon);
  const created = runTask(["/Create", "/TN", TASK_NAME, "/TR", command, "/SC", "ONLOGON", "/F"]);
  const started = runTask(["/Run", "/TN", TASK_NAME]);
  if (!created.ok || !started.ok) {
    lastError = "schtasks create/run failed";
    return { running: false, task: TASK_NAME, reused: false, lastError };
  }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (heartbeatAlive()) {
      lastError = null;
      return { running: true, task: TASK_NAME, reused: false };
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  lastError = "compat daemon heartbeat timeout";
  return { running: false, task: TASK_NAME, reused: false, lastError };
}

export async function stopDaemon() {
  const ended = runTask(["/End", "/TN", TASK_NAME]);
  const deleted = runTask(["/Delete", "/TN", TASK_NAME, "/F"]);
  // 关键提速点：magpie 用自带 bun 把 lib/compat-daemon.mjs 当子进程跑，schtasks 的
  // /End、/Delete 是空成功，端口仍被占。旧写法先死等 5 秒等端口释放（根本不会释放），
  // 杀掉之后再等 5 秒（magpie 又立刻重新拉起新 pid，永不释放），关一次要 10 秒以上。
  // 现在：发现 8000 的占用者就是本插件的 compat-daemon，立刻结束它，不再先干等。
  let killedPid = null;
  if (await portBusy(PORT)) {
    const owner = portOwner(PORT);
    if (isCompatDaemonOwner(owner)) {
      killedPid = owner.pid;
      try { execFileSync("taskkill", ["/PID", String(owner.pid), "/F", "/T"], { stdio: "ignore", windowsHide: true }); } catch {}
    }
  }
  // 只等「我们杀的那个 pid」真的让出端口；一旦端口空了，或者端口换成了 magpie
  // 重新拉起的新 pid，都算这次关闭成功，立即返回，最多等 2 秒。
  const deadline = Date.now() + 2000;
  while (killedPid !== null && Date.now() < deadline) {
    if (!(await portBusy(PORT))) break;
    const owner = portOwner(PORT);
    if (!owner || owner.pid !== killedPid) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  try { fs.unlinkSync(HEARTBEAT); } catch {}
  // 计划任务不存在是正常态（magpie 直接用 bun 起子进程），不能算失败。
  // magpie 会立刻把它重新拉起来（新 pid），这属于 magpie 的服务生命周期，
  // 不算关闭失败；只有同一个 pid 仍占着端口才是真没停掉。
  const finalOwner = portOwner(PORT);
  lastError = finalOwner && finalOwner.pid === killedPid
    ? "compat daemon still holds port " + PORT
    : null;
  return { running: false, lastError };
}

// 端口占用者（PID + 镜像名/命令行），用来判断是不是本插件的守护进程。
// 快查：netstat -ano（约 20~30ms）拿监听该端口的 PID，tasklist 拿镜像名（约 0.1s）。
// 旧实现用 PowerShell 的 Get-NetTCPConnection + Get-CimInstance，单次就要 3 秒以上，
// 关注入时还会被轮询多次调用，直接把「关」拖到十几秒。
export function portOwner(port) {
  try {
    const out = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", windowsHide: true, timeout: 8000 });
    const portRe = new RegExp("[.:]" + Number(port) + "\\s");
    let pid = null;
    for (const line of String(out || "").split(/\r?\n/)) {
      if (!/LISTENING/i.test(line) || !portRe.test(line)) continue;
      const match = line.match(/(\d+)\s*$/);
      if (match) { pid = Number(match[1]); break; }
    }
    if (!Number.isFinite(pid) || !pid) return null;
    let commandLine = "";
    try {
      const listing = execFileSync("tasklist", ["/FI", "PID eq " + pid, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
      const nameMatch = listing.match(/"([^"]+)"/);
      if (nameMatch) commandLine = nameMatch[1];
    } catch {}
    return { pid, commandLine };
  } catch {
    return null;
  }
}

// 8000 是本插件 compat-daemon 的专属端口；占用者镜像为 magpie-bun / node 或命令行含
// compat-daemon 时即可判定是我们自己的守护进程。
function isCompatDaemonOwner(owner) {
  if (!owner) return false;
  const text = String(owner.commandLine || "").toLowerCase();
  return text.includes("compat-daemon") || text.includes("magpie-bun") || text.includes("bun.exe") || text.includes("node");
}

// 心跳只说明「有个进程还在写文件」；端口上真的有人监听才算能服务。旧实现只看心跳，
// 于是「进程已被杀掉、心跳文件还在 20 秒有效期内」会被判成 running：注入链的 daemon
// 步 0.4ms 就过、没有任何报错，但 8000 其实没人应答（实测 compat.running=false 而
// daemon 步显示成功）。这里用「端口占用者是不是本插件的 compat-daemon」补齐。
export function daemonListening(port = PORT) {
  try {
    const owner = portOwner(port);
    return Boolean(owner) && isCompatDaemonOwner(owner);
  } catch {
    return false;
  }
}

export function daemonStatus() {
  const listening = daemonListening();
  return {
    running: heartbeatAlive() && listening,
    listening,
    port: PORT,
    task: TASK_NAME,
    taskPresent: fs.existsSync(HEARTBEAT),
    lastError
  };
}
