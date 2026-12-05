// GitHub 工具层：把本地 gh CLI 的真实数据包装成客户端认识的 github.* 工具。
//
// 客户端（Codex 桌面端）找 GitHub 连接器的逻辑：
//   1) 在宿主连接里找名字为 "codex_apps" 的那一个；
//   2) 它的工具里带 _meta.connector_name === "GitHub"；
//   3) 工具名必须是 github.<op> 这一族；
//   4) 工具返回的 structuredContent 要符合客户端自己的 zod 形状。
// 名字、_meta、工具名三样缺一，客户端就报「无法加载代码审查」。
//
// 零运行时依赖：只调本机的 gh CLI。

import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GH = process.env.CODEX_TOOLBOX_GH || "gh";
const GH_TIMEOUT = 30_000;
// 代理链路偶尔 TLS 握手超时，重试几次再放弃
const GH_ATTEMPTS = 3;
const GH_RETRY_DELAY_MS = 800;
// 这台机器的代理对 api.github.com 不稳，默认让 gh 直连；
// 想走代理就把 CODEX_TOOLBOX_GH_PROXY 设成 http://host:port。
const GH_PROXY = process.env.CODEX_TOOLBOX_GH_PROXY || "";

// ---------------------------------------------------------------- gh 调用

function ghOnce(args) {
  try {
    const stdout = execFileSync(GH, args, {
      encoding: "utf8",
      timeout: GH_TIMEOUT,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      env: ghEnv()
    });
    return { ok: true, stdout };
  } catch (error) {
    return { ok: false, stdout: "", error };
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function gh(args, { allowFail = false } = {}) {
  let last = { ok: false, stdout: "", error: new Error("gh failed") };
  for (let attempt = 1; attempt <= GH_ATTEMPTS; attempt += 1) {
    last = ghOnce(args);
    if (last.ok) return last;
    if (attempt < GH_ATTEMPTS) sleepSync(GH_RETRY_DELAY_MS * attempt);
  }
  if (!allowFail) throw last.error;
  return last;
}

// 异步版本：后端是单线程的，同步调用会把 HTTPS 服务整个堵住，
// 几个并发搜索一叠加，渲染进程的请求就会超时。
async function ghAsync(args, { allowFail = false } = {}) {
  let last = { ok: false, stdout: "", error: new Error("gh failed") };
  for (let attempt = 1; attempt <= GH_ATTEMPTS; attempt += 1) {
    try {
      const { stdout } = await execFileAsync(GH, args, {
        encoding: "utf8",
        timeout: GH_TIMEOUT,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        env: ghEnv()
      });
      return { ok: true, stdout };
    } catch (error) {
      last = { ok: false, stdout: "", error };
      if (attempt < GH_ATTEMPTS) await new Promise((r) => setTimeout(r, GH_RETRY_DELAY_MS * attempt));
    }
  }
  if (!allowFail) throw last.error;
  return last;
}

function ghEnv() {
  return GH_PROXY
    ? { ...process.env, HTTPS_PROXY: GH_PROXY, HTTP_PROXY: GH_PROXY }
    : { ...process.env, HTTPS_PROXY: "", HTTP_PROXY: "", ALL_PROXY: "", NO_PROXY: "*" };
}

async function ghJsonAsync(args) {
  const result = await ghAsync(args);
  const text = String(result.stdout || "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function ghJson(args) {
  const result = gh(args);
  const text = String(result.stdout || "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function ghText(args) {
  return String(gh(args).stdout || "");
}

// ---------------------------------------------------------------- 工具实现

function toolGetUserLogin() {
  const user = ghJson(["api", "user"]) || {};
  return { login: String(user.login || ""), avatar_url: user.avatar_url || null };
}

function toolGetRepo(args) {
  const full = String(args.repository_full_name || "").trim();
  if (!full) throw new Error("repository_full_name is required");
  const repo = ghJson(["api", `repos/${full}`]);
  return { repository_full_name: String((repo && repo.full_name) || full).toLowerCase() };
}

// GitHub 的 search/issues 结果里是 number，客户端要的是 issue_number
function toolSearchPrs(args) {
  const full = String(args.repository_full_name || "").trim();
  const query = String(args.query || "").trim();
  const state = String(args.state || "").trim();
  const topn = Number(args.topn || 20);
  const parts = [];
  if (query) parts.push(query);
  if (full) parts.push(`repo:${full}`);
  parts.push("is:pr");
  if (state === "open") parts.push("is:open");
  else if (state === "closed") parts.push("is:closed");
  const result = ghJson([
    "api",
    "-X",
    "GET",
    "search/issues",
    "-f",
    `q=${parts.join(" ")}`,
    "-f",
    `per_page=${Math.max(1, Math.min(100, topn))}`
  ]) || { items: [], total_count: 0 };
  const issues = (result.items || []).map((item) => ({
    issue_number: Number(item.number),
    title: item.title == null ? undefined : String(item.title),
    state: item.state == null ? undefined : String(item.state),
    url: item.html_url == null ? undefined : String(item.html_url),
    created_at: item.created_at == null ? undefined : String(item.created_at),
    updated_at: item.updated_at == null ? undefined : String(item.updated_at),
    user: item.user ? { login: String(item.user.login || ""), avatar_url: item.user.avatar_url || null } : null
  }));
  return { issues, total_count: Number(result.total_count || issues.length) };
}

// 客户端的 PR schema（UDJe.T1 + head_sha）
function toolGetPrInfo(args) {
  const full = String(args.repository_full_name || "").trim();
  const number = Number(args.pr_number);
  if (!full || !Number.isFinite(number)) throw new Error("repository_full_name and pr_number are required");
  const pr = ghJson(["api", `repos/${full}/pulls/${number}`]);
  if (!pr) throw new Error(`pull request ${full}#${number} was not found`);
  const head = pr.head || {};
  const base = pr.base || {};
  const user = pr.user || {};
  return {
    number: Number(pr.number),
    title: String(pr.title || ""),
    body: pr.body == null ? null : String(pr.body),
    state: String(pr.state || "").toUpperCase(),
    draft: Boolean(pr.draft),
    merged: Boolean(pr.merged),
    merged_at: pr.merged_at == null ? null : String(pr.merged_at),
    created_at: pr.created_at == null ? null : String(pr.created_at),
    updated_at: pr.updated_at == null ? null : String(pr.updated_at),
    url: pr.html_url == null ? null : String(pr.html_url),
    additions: Number(pr.additions || 0),
    deletions: Number(pr.deletions || 0),
    changed_files: Number(pr.changed_files || 0),
    base: String(base.ref || ""),
    head: String(head.ref || ""),
    head_sha: String(head.sha || ""),
    head_repository: head.repo ? { html_url: head.repo.html_url == null ? null : String(head.repo.html_url) } : null,
    mergeable: pr.mergeable == null ? null : Boolean(pr.mergeable),
    requested_reviewers: Array.isArray(pr.requested_reviewers)
      ? pr.requested_reviewers.map((r) => ({ login: String(r.login || ""), avatar_url: r.avatar_url || null }))
      : null,
    requested_team_reviewers: Array.isArray(pr.requested_teams)
      ? pr.requested_teams.map((t) => ({ name: t.name == null ? undefined : String(t.name), slug: t.slug == null ? undefined : String(t.slug) }))
      : null,
    user: { login: String(user.login || ""), avatar_url: user.avatar_url || null }
  };
}

function toolGetPrDiff(args) {
  const full = String(args.repo_full_name || args.repository_full_name || "").trim();
  const number = Number(args.pr_number);
  if (!full || !Number.isFinite(number)) throw new Error("repo_full_name and pr_number are required");
  const diff = ghText(["api", `repos/${full}/pulls/${number}`, "-H", "Accept: application/vnd.github.v3.diff"]);
  return { diff };
}

function toolFetchPrComments(args) {
  const full = String(args.repo_full_name || args.repository_full_name || "").trim();
  const number = Number(args.pr_number);
  if (!full || !Number.isFinite(number)) throw new Error("repo_full_name and pr_number are required");
  const comments = ghJson(["api", `repos/${full}/pulls/${number}/comments?per_page=100`]) || [];
  return {
    comments: comments.map((c) => ({
      id: c.id == null ? null : c.id,
      body: c.body == null ? null : String(c.body),
      created_at: c.created_at == null ? undefined : String(c.created_at),
      path: c.path == null ? undefined : String(c.path),
      line: c.line == null ? undefined : Number(c.line),
      side: c.side == null ? undefined : String(c.side),
      start_line: c.start_line == null ? undefined : Number(c.start_line),
      start_side: c.start_side == null ? undefined : String(c.start_side),
      in_reply_to_id: c.in_reply_to_id == null ? undefined : c.in_reply_to_id,
      review: c.pull_request_review_id == null ? undefined : String(c.pull_request_review_id),
      url: c.html_url == null ? undefined : String(c.html_url),
      user: c.user ? { login: String(c.user.login || ""), avatar_url: c.user.avatar_url || null } : null
    }))
  };
}

function toolListPullRequestReviews(args) {
  const full = String(args.repo_full_name || args.repository_full_name || "").trim();
  const number = Number(args.pr_number);
  if (!full || !Number.isFinite(number)) throw new Error("repo_full_name and pr_number are required");
  const reviews = ghJson(["api", `repos/${full}/pulls/${number}/reviews?per_page=100`]) || [];
  return {
    reviews: reviews.map((r) => ({
      id: r.id == null ? null : r.id,
      state: String(r.state || ""),
      body: r.body == null ? null : String(r.body),
      submitted_at: r.submitted_at == null ? undefined : String(r.submitted_at),
      author: r.user ? { login: String(r.user.login || ""), avatar_url: r.user.avatar_url || null } : null
    }))
  };
}

function toolListPullRequestReviewThreads(args) {
  const full = String(args.repo_full_name || args.repository_full_name || "").trim();
  const number = Number(args.pr_number);
  if (!full || !Number.isFinite(number)) throw new Error("repo_full_name and pr_number are required");
  // 评审线程在 GraphQL 里；REST 只有平铺的 review comments，这里按 review id 拼一次
  const comments = ghJson(["api", `repos/${full}/pulls/${number}/comments?per_page=100`]) || [];
  const byThread = new Map();
  for (const c of comments) {
    const key = String(c.pull_request_review_id == null ? c.id : c.pull_request_review_id);
    if (!byThread.has(key)) {
      byThread.set(key, {
        id: key,
        path: String(c.path || ""),
        is_resolved: false,
        is_outdated: Boolean(c.position == null && c.original_line != null),
        line: c.line == null ? undefined : Number(c.line),
        original_line: c.original_line == null ? undefined : Number(c.original_line),
        start_line: c.start_line == null ? undefined : Number(c.start_line),
        diff_side: c.side == null ? undefined : String(c.side),
        start_diff_side: c.start_side == null ? undefined : String(c.start_side),
        head_sha: c.commit_id == null ? undefined : String(c.commit_id),
        viewer_can_resolve: true,
        viewer_can_unresolve: true,
        comments: []
      });
    }
    byThread.get(key).comments.push({
      id: c.id == null ? null : c.id,
      body: c.body == null ? "" : String(c.body),
      created_at: c.created_at == null ? undefined : String(c.created_at),
      database_id: c.id == null ? undefined : Number(c.id),
      url: c.html_url == null ? undefined : String(c.html_url),
      author: c.user ? { login: String(c.user.login || ""), avatar_url: c.user.avatar_url || null } : null
    });
  }
  return { review_threads: [...byThread.values()] };
}

// 客户端要 {results:[{pr_number, repository_full_name, status, checks, pull_request}], viewer_login}
function toolGetPrStatuses(args) {
  const pullRequests = Array.isArray(args.pull_requests) ? args.pull_requests : [];
  const viewer = toolGetUserLogin();
  const results = pullRequests.map((pr) => {
    const full = String(pr.repository_full_name || "").trim();
    const number = Number(pr.pr_number);
    if (!full || !Number.isFinite(number)) {
      return { pr_number: number, repository_full_name: full, status: "error" };
    }
    const combined = ghJson(["api", `repos/${full}/commits/${pr.head_sha || "HEAD"}/check-runs?per_page=100`], { allowFail: true });
    const runs = (combined && combined.check_runs) || [];
    const checks = runs.map((run) => ({
      name: String(run.name || ""),
      status: String(run.status || ""),
      conclusion: run.conclusion == null ? null : String(run.conclusion)
    }));
    const info = ghJson(["api", `repos/${full}/pulls/${number}`], { allowFail: true });
    if (!info) return { pr_number: number, repository_full_name: full, status: "not_found" };
    return {
      pr_number: number,
      repository_full_name: full,
      status: "success",
      checks,
      checks_complete: checks.every((c) => c.status === "completed"),
      pull_request: {
        baseRefOid: String((info.base || {}).sha || ""),
        headRefOid: String((info.head || {}).sha || ""),
        isDraft: Boolean(info.draft),
        mergeable: info.mergeable == null ? "UNKNOWN" : String(info.mergeable),
        mergeStateStatus: String(info.mergeable_state || "UNKNOWN"),
        number: Number(info.number),
        state: String(info.state || "").toUpperCase(),
        baseRefName: String((info.base || {}).ref || ""),
        headRefName: String((info.head || {}).ref || ""),
        headRepository: info.head && info.head.repo ? { url: String(info.head.repo.html_url || "") } : null,
        title: String(info.title || ""),
        url: info.html_url == null ? null : String(info.html_url)
      }
    };
  });
  return { results, viewer_login: viewer.login || null };
}

// 原始 GitHub API 透传
function toolFetch(args) {
  const url = String(args.url || "").trim();
  if (!url.startsWith("https://api.github.com/")) throw new Error("only api.github.com URLs are allowed");
  const rest = url.slice("https://api.github.com/".length);
  const result = gh(["api", rest], { allowFail: true });
  if (!result.ok) throw new Error(`GitHub request failed: ${url}`);
  return { content: String(result.stdout || "") };
}

function toolDownloadUserContent(args) {
  const url = String(args.url || "").trim();
  if (!/^https:\/\//.test(url)) throw new Error("only https URLs are allowed");
  const result = gh(["api", url], { allowFail: true });
  if (!result.ok) throw new Error(`GitHub request failed: ${url}`);
  return { content: String(result.stdout || "") };
}

// ---------------------------------------------------------------- 拉取请求搜索

const PR_SEARCH_QUERY = `query($q:String!,$first:Int!){
  search(query:$q, type:ISSUE, first:$first){
    issueCount
    nodes{
      ... on PullRequest {
        number title url isDraft state merged mergeable
        additions deletions baseRefName headRefName baseRefOid headRefOid
        author{ login avatarUrl }
        repository{ nameWithOwner }
        updatedAt
      }
    }
  }
}`;

// 客户端用的 relationship 取值：authored / user_review_requested / review_requested / reviewed / all
const RELATIONSHIP_CLAUSE = {
  authored: () => "author:@me",
  user_review_requested: () => "review-requested:@me",
  review_requested: () => "review-requested:@me",
  reviewed: () => "reviewed-by:@me",
  all: () => ""
};

const LIFECYCLE_CLAUSE = {
  open: "is:open",
  closed: "is:closed",
  merged: "is:merged",
  all: ""
};

function prSearchQueryParts(login, filters) {
  const parts = ["is:pr"];
  const lifecycle = LIFECYCLE_CLAUSE[String(filters.lifecycle || "open").toLowerCase()];
  if (lifecycle) parts.push(lifecycle);
  const relationship = String(filters.relationship || "authored").toLowerCase();
  const clause = RELATIONSHIP_CLAUSE[relationship];
  if (clause) parts.push(clause(login));
  const repository = String(filters.repository || "").trim();
  if (repository) parts.push(`repo:${repository}`);
  const text = String(filters.text || "").trim();
  if (text) parts.push(text);
  const rawQuery = String(filters.rawQuery || "").trim();
  if (rawQuery) parts.push(rawQuery);
  return parts;
}

// 一次 GraphQL 就能把列表页要的字段全拿到，不用一个 PR 一次请求。
export async function searchPullRequestsAsync({ login, filters = {}, pageSize = 20 }) {
  // GitHub 的搜索语法没有 user-review-requested 这个限定词；客户端用它
  // 表达「团队评审请求，排除我个人」：review-requested:@me -user-review-requested:@me。
  // 原样发给 GitHub 会 422，列表就变成「无法加载 Pull Request」。这里直接答空，
  // 让「需要我的团队审查」显示空状态而不是错误。
  const rawQuery = String(filters.rawQuery || "");
  if (String(filters.relationship || "").toLowerCase() === "review_requested"
    && rawQuery.includes("-user-review-requested:@me")) {
    return { entries: [], totalCount: 0 };
  }
  const parts = prSearchQueryParts(login, filters);
  const result = await ghJsonAsync([
    "api",
    "graphql",
    "-f",
    `query=${PR_SEARCH_QUERY}`,
    "-F",
    `q=${parts.join(" ")}`,
    "-F",
    `first=${Math.max(1, Math.min(100, Number(pageSize) || 20))}`
  ]);
  return prSearchResult(result);
}

function prSearchResult(result) {
  const search = (result && result.data && result.data.search) || { issueCount: 0, nodes: [] };
  const entries = (search.nodes || []).filter(Boolean).map((pr) => {
    const fullName = String((pr.repository && pr.repository.nameWithOwner) || "");
    const slash = fullName.indexOf("/");
    const owner = slash > 0 ? fullName.slice(0, slash) : "";
    const repository = slash > 0 ? fullName.slice(slash + 1) : fullName;
    const state = String(pr.state || "").toLowerCase();
    return {
      // 代码审查侧边栏要的形状：pullRequest / title / updatedAt / state / isDraft / author
      pullRequest: {
        hostname: "github.com",
        owner,
        repository,
        number: Number(pr.number),
        title: String(pr.title || ""),
        url: pr.url == null ? null : String(pr.url),
        state: state.toUpperCase(),
        isDraft: Boolean(pr.isDraft),
        headRef: String(pr.headRefName || ""),
        baseRef: String(pr.baseRefName || ""),
        headSha: pr.headRefOid == null ? null : String(pr.headRefOid),
        baseSha: pr.baseRefOid == null ? null : String(pr.baseRefOid),
        author: pr.author ? { login: String(pr.author.login || ""), avatarUrl: pr.author.avatarUrl || null } : null
      },
      title: String(pr.title || ""),
      updatedAt: pr.updatedAt == null ? new Date().toISOString() : String(pr.updatedAt),
      state,
      isDraft: Boolean(pr.isDraft),
      author: pr.author ? { login: String(pr.author.login || ""), avatarUrl: pr.author.avatarUrl || null } : null,
      // 代码审查页自己的搜索用的形状
      number: Number(pr.number),
      baseBranch: String(pr.baseRefName || ""),
      headBranch: String(pr.headRefName || ""),
      diffStats: { additions: Number(pr.additions || 0), deletions: Number(pr.deletions || 0) },
      merged: Boolean(pr.merged),
      mergeable: pr.mergeable == null ? null : String(pr.mergeable),
      url: pr.url == null ? null : String(pr.url),
      headSha: pr.headRefOid == null ? null : String(pr.headRefOid),
      headRevision: pr.headRefOid == null ? null : String(pr.headRefOid),
      baseRevision: pr.baseRefOid == null ? null : String(pr.baseRefOid),
      authorLogin: pr.author ? String(pr.author.login || "") : "",
      authorAvatarUrl: pr.author ? pr.author.avatarUrl || null : null,
      repositoryFullName: fullName,
      owner,
      repository
    };
  });
  return { totalCount: Number(search.issueCount || entries.length), entries };
}

// 单个 PR 的完整信息（REST）
export async function fetchPullRequest(owner, repository, number) {
  const result = await ghJsonAsync(["api", `repos/${owner}/${repository}/pulls/${number}`]);
  return result;
}

export { ghJsonAsync as ghApiJson };

// 取 PR 的 unified diff 文本
export async function fetchPullRequestDiff(owner, repository, number) {
  const result = await ghAsync([
    "api",
    `repos/${owner}/${repository}/pulls/${number}`,
    "-H",
    "Accept: application/vnd.github.v3.diff"
  ]);
  return String(result.stdout || "");
}

// 批量取 PR 元信息：一条 GraphQL 带多个别名，一次问完。
// 客户端要的是 state / isDraft / updatedAt / reviewDecision。
export async function fetchPullRequestMetadata(pullRequests) {
  const list = (pullRequests || []).slice(0, 25).filter((pr) => pr && pr.owner && pr.repository);
  if (!list.length) return [];
  const fields = "state isDraft updatedAt reviewDecision title url mergeable baseRefName headRefName headRefOid author{login avatarUrl}";
  const parts = list.map((pr, index) =>
    `p${index}: repository(owner:${JSON.stringify(String(pr.owner))}, name:${JSON.stringify(String(pr.repository))}){ pullRequest(number:${Number(pr.number)}){ ${fields} } }`
  );
  const query = `query{${parts.join(" ")}}`;
  const result = await ghJsonAsync(["api", "graphql", "-f", `query=${query}`]);
  const data = (result && result.data) || {};
  return list.map((pr, index) => {
    const node = data["p" + index];
    const info = node && node.pullRequest;
    if (!info) return null;
    return {
      hostname: pr.hostname || "github.com",
      owner: String(pr.owner),
      repository: String(pr.repository),
      number: Number(pr.number),
      state: String(info.state || "").toUpperCase(),
      isDraft: Boolean(info.isDraft),
      updatedAt: info.updatedAt == null ? null : String(info.updatedAt),
      reviewDecision: info.reviewDecision == null ? null : String(info.reviewDecision),
      title: info.title == null ? null : String(info.title),
      url: info.url == null ? null : String(info.url),
      mergeable: info.mergeable == null ? null : String(info.mergeable),
      baseBranch: info.baseRefName == null ? null : String(info.baseRefName),
      headBranch: info.headRefName == null ? null : String(info.headRefName),
      headRevision: info.headRefOid == null ? null : String(info.headRefOid),
      authorLogin: info.author ? String(info.author.login || "") : "",
      authorAvatarUrl: info.author ? info.author.avatarUrl || null : null
    };
  }).filter(Boolean);
}

// ---------------------------------------------------------------- 工具清单

export const GITHUB_TOOLS = [
  { name: "github.get_user_login", run: toolGetUserLogin, args: {} },
  { name: "github.get_repo", run: toolGetRepo, args: { repository_full_name: "string" } },
  { name: "github.search_prs", run: toolSearchPrs, args: { query: "string?", repository_full_name: "string?", state: "string?", topn: "number?" } },
  { name: "github.get_pr_info", run: toolGetPrInfo, args: { pr_number: "number", repository_full_name: "string" } },
  { name: "github.get_pr_diff", run: toolGetPrDiff, args: { format: "string?", pr_number: "number", repo_full_name: "string" } },
  { name: "github.fetch_pr_comments", run: toolFetchPrComments, args: { pr_number: "number", repo_full_name: "string" } },
  { name: "github.list_pull_request_reviews", run: toolListPullRequestReviews, args: { pr_number: "number", repo_full_name: "string" } },
  { name: "github.list_pull_request_review_threads", run: toolListPullRequestReviewThreads, args: { pr_number: "number", repo_full_name: "string" } },
  { name: "github.get_pr_statuses", run: toolGetPrStatuses, args: { pull_requests: "array" } },
  { name: "github.get_pr_mergeability", run: toolGetPrStatuses, args: { pull_requests: "array" } },
  { name: "github.fetch", run: toolFetch, args: { url: "string" } },
  { name: "github.download_user_content", run: toolDownloadUserContent, args: { url: "string" } }
];

// 客户端把工具当成 GitHub 连接器，要 _meta 同时满足三件事：
//   connector_name === "GitHub"        —— 它据此认出这是 GitHub
//   connector_id / link_id            —— 它据此拼出 accountLinkId
//   _codex_apps.contains_mcp_source   —— 它据此判定这是真连接而不是合成链接
// 少任何一样，客户端的 accountLinkId 就是 undefined，代码审查页永远停在错误态。
// connector_id 必须是客户端硬编码的官方 GitHub 连接器 id，
// 它和 /aip/connectors/<id>/link 返回的记录要能对上。
export const GITHUB_CONNECTOR_ID = "connector_76869538009648d5b282a4bb21c3d157";

// accountLinkId 必须稳定：客户端会把它回传给我们，也用它和工具 _meta 对齐。
// 它不依赖登录名，这样 tools/list 就不用为了算它去问一次 GitHub。
export function githubAccountLinkId() {
  return "link_github_local";
}

export function githubToolDescriptor(tool, { connectorId, accountLinkId }) {
  const properties = {};
  const required = [];
  for (const [key, type] of Object.entries(tool.args)) {
    const optional = type.endsWith("?");
    properties[key] = { type: optional ? type.slice(0, -1) : type };
    if (!optional) required.push(key);
  }
  return {
    name: tool.name,
    description: `GitHub operation ${tool.name.slice("github.".length)} (backed by the local gh CLI).`,
    inputSchema: { type: "object", properties, required, additionalProperties: true },
    _meta: {
      connector_name: "GitHub",
      connector_id: connectorId,
      link_id: accountLinkId,
      _codex_apps: { contains_mcp_source: true }
    }
  };
}

export function githubToolList() {
  const options = {
    connectorId: GITHUB_CONNECTOR_ID,
    accountLinkId: githubAccountLinkId()
  };
  return GITHUB_TOOLS.map((tool) => githubToolDescriptor(tool, options));
}

// 登录名和 accountLinkId 要稳定，所以缓存一小会儿：
// 每次 tools/list 都去问一次 GitHub 会把后端拖慢。
let currentUserCache = { at: 0, user: null };
const CURRENT_USER_TTL_MS = 60_000;

export async function githubCurrentUserAsync() {
  if (currentUserCache.user && Date.now() - currentUserCache.at < CURRENT_USER_TTL_MS) {
    return currentUserCache.user;
  }
  const result = await ghAsync(["api", "user"]);
  const text = String(result.stdout || "").trim();
  const user = text ? JSON.parse(text) : {};
  const shaped = { login: String(user.login || ""), avatar_url: user.avatar_url || null };
  currentUserCache = { at: Date.now(), user: shaped };
  return shaped;
}

export function callGithubTool(name, args) {
  const tool = GITHUB_TOOLS.find((entry) => entry.name === name);
  if (!tool) throw new Error(`unknown GitHub tool: ${name}`);
  return tool.run(args || {});
}
