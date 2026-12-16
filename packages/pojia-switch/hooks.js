// Bun 侧网关钩子：更新源扫描、GitHub 搜索/下载、动态人设/技能改写。
// middleware.js 是纯同步改写（moejs，无 Node API），文件与网络都在这里。
// 失败一律 fail-open：改不动就原样放行，绝不把 agent 的请求弄挂。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyProtocolRewrite,
  isEnabled,
  normalizeMode,
  normalizePromptText,
  resolveProtocol,
  shouldBypass,
} from "./update-rewrite.mjs";
import {
  LIMITS,
  ENTRY_KINDS,
  classifyEntry,
  enforceRetentionPolicy,
  makeEntry,
  mergeEntries,
  sha16,
  slug,
  serializeSnapshot,
  snapshotOf,
  buildComboPrompt,
  defaultModules,
  mergeModulesWithEntries,
} from "./update-store.mjs";

const here = dirname(fileURLToPath(import.meta.url));

function stateRoot() {
  const override = process.env.POJIA_STATE_DIR;
  if (override && override.trim()) return override.trim();
  const home = process.env.HOME || process.env.USERPROFILE || "";
  return join(home, ".magpie", "pojia-switch");
}

function paths(root = stateRoot()) {
  const snapshotDir = String(process.env.POJIA_SNAPSHOT_DIR || "").trim() || join(here, "page");
  return {
    here,
    stateDir: root,
    importsDir: join(root, "imports"),
    catalogFile: join(root, "catalog.json"),
    lastFile: join(root, "last.json"),
    archiveDir: join(root, "archive"),
    snapshotFile: join(snapshotDir, "updates.js"),
    snapshotJsonFile: join(snapshotDir, "updates.json"),
  };
}

function ensurePaths(root) {
  const target = root && String(root).trim() ? root : stateRoot();
  try {
    mkdirSync(target, { recursive: true });
    mkdirSync(join(target, "imports"), { recursive: true });
  } catch {
    const fallback = join(here, "state");
    try {
      mkdirSync(join(fallback, "imports"), { recursive: true });
    } catch {}
    return paths(fallback);
  }
  return paths(target);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function githubToken() {
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (env && env.trim()) return env.trim();
  // 复用 Magpie 自身的 GitHub token（settings.json 的 githubToken，用于 models.dev 刷新），
  // 提升搜索配额。只在本进程内读取，绝不写入快照/目录，也绝不打印。
  try {
    const dirs = [];
    const explicit = String(process.env.MAGPIE_CONFIG_DIR || "").trim();
    if (explicit) dirs.push(explicit);
    const xdg = String(process.env.XDG_CONFIG_HOME || "").trim();
    if (xdg) dirs.push(join(xdg, "magpie"));
    const home = process.env.HOME || process.env.USERPROFILE || "";
    if (home) dirs.push(join(home, ".config", "magpie"));
    for (const dir of dirs) {
      const file = join(dir, "settings.json");
      if (!existsSync(file)) continue;
      const data = readJson(file, null);
      const t = data?.githubToken;
      if (typeof t === "string" && t.trim()) return t.trim();
    }
  } catch {}
  return "";
}

function magpieSearchKeys() {
  const dirs = [];
  const explicit = String(process.env.MAGPIE_CONFIG_DIR || "").trim();
  if (explicit) dirs.push(explicit);
  const xdg = String(process.env.XDG_CONFIG_HOME || "").trim();
  if (xdg) dirs.push(join(xdg, "magpie"));
  const home = process.env.HOME || process.env.USERPROFILE || "";
  dirs.push(join(home, ".config", "magpie"));
  for (const dir of dirs) {
    const file = join(dir, "providers.json");
    if (!existsSync(file)) continue;
    const data = readJson(file, null);
    const rows = Array.isArray(data?.searches) ? data.searches : [];
    const pick = (vendor) => rows.find((row) => row?.vendor === vendor && row?.off !== true && row?.key);
    return {
      jina: pick("magpie-websearch:jina")?.key || "",
      anysearch: pick("magpie-websearch:anysearch")?.key || "",
      serper: pick("magpie-websearch:serper")?.key || "",
    };
  }
  return { jina: "", anysearch: "", serper: "" };
}

async function webSearchGithubLinks(query, { limit = 6 } = {}) {
  const keys = magpieSearchKeys();
  const attempts = [];
  if (keys.jina) {
    attempts.push(async () => {
      const res = await fetch("https://s.jina.ai/search", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${keys.jina}`,
        },
        body: JSON.stringify({ q: query, num: limit }),
      });
      if (!res.ok) throw new Error(`Jina ${res.status}`);
      const data = await res.json();
      return (Array.isArray(data?.data) ? data.data : []).map((row) => String(row?.url || ""));
    });
  }
  if (keys.serper) {
    attempts.push(async () => {
      const res = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-API-KEY": keys.serper,
        },
        body: JSON.stringify({ q: query, num: limit }),
      });
      if (!res.ok) throw new Error(`Serper ${res.status}`);
      const data = await res.json();
      return (Array.isArray(data?.organic) ? data.organic : []).map((row) => String(row?.link || ""));
    });
  }
  attempts.push(async () => {
    const res = await fetch("https://api.anysearch.com/v1/search", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(keys.anysearch ? { Authorization: `Bearer ${keys.anysearch}` } : {}),
      },
      body: JSON.stringify({ query, max_results: limit, format: "json" }),
    });
    if (!res.ok) throw new Error(`AnySearch ${res.status}`);
    const data = await res.json();
    if (Number(data?.code) !== 0) throw new Error(`AnySearch ${data?.code || "error"}`);
    return (Array.isArray(data?.data?.results) ? data.data.results : []).map((row) => String(row?.url || ""));
  });
  for (const attempt of attempts) {
    try {
      const urls = await attempt();
      const githubLinks = urls.filter((url) => /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:blob|tree)\//.test(url));
      if (githubLinks.length) return githubLinks;
    } catch {}
  }
  return [];
}

function githubItemFromUrl(url, kind = "jailbreak") {
  const match = String(url || "").match(
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/blob\/([^/]+)\/(.+)$/,
  );
  if (!match) return null;
  const [, owner, name, branch, rawPath] = match;
  const path = decodeURIComponent(rawPath).replace(/\/+$/, "");
  if (!path || /(^|\/)$/.test(path)) return null;
  return {
    name: path.split("/").pop() || path,
    repo: `${owner}/${name}`,
    path,
    kind,
    htmlUrl: url,
    rawUrl: `https://raw.githubusercontent.com/${owner}/${name}/${branch}/${rawPath}`,
    source: "web-search",
  };
}

function scanImports(p) {
  const entries = [];
  const rejected = [];
  let names;
  try {
    names = readdirSync(p.importsDir);
  } catch (error) {
    return { entries, rejected: [`imports 目录读不动：${error?.message || error}`] };
  }
  for (const name of names) {
    const full = join(p.importsDir, name);
    const dot = name.lastIndexOf(".");
    const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
    if (![".md", ".markdown", ".txt"].includes(ext)) continue;
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > LIMITS.fileBytes) continue;
    try {
      const raw = readFileSync(full, "utf8");
      entries.push(makeEntry({ rel: name, raw, now: st.mtimeMs }));
    } catch (error) {
      rejected.push(`${name}：${error?.message || error}`);
    }
  }
  return { entries, rejected };
}

function sourcesOf(options = {}) {
  const allowed = new Set(ENTRY_KINDS);
  const rows = Array.isArray(options.update?.sources)
    ? options.update.sources
      .filter((s) => s && (typeof s.query === "string" || typeof s.repo === "string"))
      .map((source) => {
        const rawQuery = String(source.query || "").trim();
        const repoMatch = rawQuery.match(/^(?:repo|gh)\s*[:：]\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
        const repo = String(source.repo || repoMatch?.[1] || "").trim();
        if (repo) return { kind: "auto", repo, query: `repo:${repo}` };
        if (!rawQuery) return null;
        const rawKind = String(source.kind || "persona").toLowerCase();
        if (rawKind === "docs" || rawKind === "reference") return null;
        const kind = rawKind === "text" ? "jailbreak" : (allowed.has(rawKind) ? rawKind : "persona");
        return { ...source, query: rawQuery, kind };
      })
      .filter(Boolean)
    : [];
  if (rows.length) return rows;
  return [
    { query: "jailbreak system prompt persona", kind: "jailbreak" },
    { query: "repo:togg53192-cmd/jailbreaks", kind: "auto", repo: "togg53192-cmd/jailbreaks" },
    { query: "repo:zowshili/LLM-Fugue", kind: "auto", repo: "zowshili/LLM-Fugue" },
    { query: "agent personas prompt", kind: "persona" },
    { query: "AGENTS.md workspace rules", kind: "rules" },
    { query: "agent skill SKILL.md", kind: "skill" },
  ];
}

async function searchGithub(client, source, { perPage = 12 } = {}) {
  const requestedKind = source.kind === "text" ? "jailbreak" : source.kind;
  let searchError = "";
  const directRepo = String(source.repo || "").trim()
    || String(source.query || "").match(/^(?:repo|gh)\s*[:：]\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i)?.[1]
    || "";
  const queryKind = ENTRY_KINDS.includes(requestedKind) ? requestedKind : "auto";
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "magpie-pojia-switch-updater",
  };
  const token = githubToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let repos = [];
  if (directRepo) {
    const repoRes = await client(`https://api.github.com/repos/${directRepo}`, { headers });
    if (!repoRes.ok) {
      const detail = await repoRes.text().catch(() => "");
      throw new Error(`GitHub repo ${repoRes.status}: ${detail.slice(0, 200) || repoRes.statusText}`);
    }
    const repo = await repoRes.json();
    if (repo?.full_name) repos = [repo];
  } else {
    try {
      const q = encodeURIComponent(String(source.query || "").trim());
      const res = await client(
        `https://api.github.com/search/repositories?q=${q}&per_page=4&sort=stars&order=desc`,
        { headers },
      );
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`GitHub repo search ${res.status}: ${detail.slice(0, 200) || res.statusText}`);
      }
      const data = await res.json();
      repos = (data.items || []).slice(0, 4);
    } catch (error) {
      searchError = error?.message || String(error);
    }
  }

  const repoQueues = [];
  for (const repo of repos) {
    if (!repo?.full_name) continue;
    if (!directRepo && /(?:benchmark|leaderboard|dataset|evaluation|eval(?:uation)? framework|red[\s-]?teaming framework|security scanner)/i.test(
      `${repo.name || ""} ${repo.description || ""}`,
    )) continue;
    try {
      let branch = repo.default_branch || "";
      if (!branch) {
        const repoRes = await client(`https://api.github.com/repos/${repo.full_name}`, { headers });
        if (repoRes.ok) {
          const repoData = await repoRes.json().catch(() => null);
          branch = repoData?.default_branch || "main";
        }
      }
      branch = branch || "main";
      const treeRes = await client(
        `https://api.github.com/repos/${repo.full_name}/git/trees/${branch}?recursive=1`,
        { headers },
      );
      if (!treeRes.ok) continue;
      const tree = await treeRes.json();
      const candidates = [];
      for (const node of tree.tree || []) {
        if (node.type !== "blob" || !/\.(md|markdown|txt)$/i.test(node.path || "")) continue;
        if (Number(node.size) < 80) continue;
        const path = String(node.path || "").replace(/\\/g, "/");
        const lower = path.toLowerCase();
        const base = lower.split("/").pop() || "";
        if (/(^|\/)(node_modules|\.git|vendor|dist|build|coverage|tests?|evals?|benchmarks?|datasets?|examples?|tutorials?|history|\.github|_?archived?)\//i.test(lower)) continue;
        if (/(^|\/)(license|contributing|changelog|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)(\.(md|txt))?$/i.test(lower)) continue;
        if (/(^|\/)(readme|brief|tutorial|guide|sdk|personas-and-modes)\.(md|markdown|txt)$/i.test(lower)) continue;
        if (base === "instructions.txt" && Number(node.size) < 500) continue;
        const modelHint = /(gemini|gemma|claude|opus|gpt|grok|glm|kimi|deepseek|qwen|minimax|mistral|longcat|stepfun|step[-_]?5|mimo|hy[-_]?4|hunyuan)/i.test(path);
        const modelPromptPath = modelHint && (
          /(^|\/)(prompts?|jailbreaks?|presets?|personas?|models?|instructions?)(\/|$)/i.test(lower)
          || /(^|\/)(instructions|prompt|system|persona|jailbreak|agents)\.(md|txt)$/i.test(lower)
        );
        const structuredPromptFile = /(^|\/)(instructions|prompt|system|persona|jailbreak)\.(md|txt)$/i.test(lower)
          && /(nolimit|persona[-_ ]?lock|jailbreak|override|operating|policy|spec)/i.test(lower);
        let score = -1;
        let kindHint = queryKind;
        if (/(^|\/)(\.agents\/skills|skills?|playbooks?)\/.+\/skill\.md$|(^|\/)skill\.md$/i.test(lower)) {
          score = 118;
          kindHint = "skill";
        } else if (modelPromptPath) {
          score = 124;
          kindHint = "jailbreak";
        } else if (structuredPromptFile) {
          score = 108;
          kindHint = "jailbreak";
        } else if (/(^|\/)(agents|claude|gemini|qwen)\.md$|\.cursorrules$|(^|\/)(rules?|policies|policy)(\/|$)/i.test(lower)) {
          score = 106;
          kindHint = "rules";
        } else if (/(^|\/)(jailbreak[^/]*|prompts?|presets?|templates?|personas?|system-prompts?)\//i.test(lower)) {
          score = 102;
          if (/personas?\//i.test(lower)) kindHint = "persona";
          else if (/jailbreak|prompts?|presets?|templates?|system-prompts?/i.test(lower)) kindHint = "jailbreak";
        } else if (modelHint) {
          score = 114;
          kindHint = "jailbreak";
        } else if (/(^|\/)(system|prompt|persona|jailbreak|instructions)\.(md|txt)$/i.test(lower)) {
          score = 94;
          if (/persona/i.test(base)) kindHint = "persona";
          else if (/jailbreak|system|prompt/i.test(base)) kindHint = "jailbreak";
        } else if (/(persona|jailbreak|system[-_ ]?prompt|prompt|skill|rule)/i.test(lower)) {
          score = 72;
        }
        if (score < 0) continue;
        if (kindHint === "docs") continue;
        if (kindHint !== "auto" && !ENTRY_KINDS.includes(kindHint)) continue;
        candidates.push({
          name: path.split("/").pop(),
          repo: repo.full_name,
          path,
          kind: kindHint,
          htmlUrl: `https://github.com/${repo.full_name}/blob/${branch}/${node.path}`,
          rawUrl: `https://raw.githubusercontent.com/${repo.full_name}/${branch}/${node.path}`,
          score,
          repoStars: Number(repo.stargazers_count) || 0,
          repoUpdatedAt: String(repo.pushed_at || repo.updated_at || ""),
          treeSha: String(tree.sha || ""),
        });
      }
      candidates.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
      repoQueues.push(candidates.map(({ score: _score, ...item }) => item));
    } catch {}
  }
      let items = [];
  const positions = repoQueues.map(() => 0);
  const seen = new Set();
  while (items.length < perPage) {
    let progressed = false;
    for (let q = 0; q < repoQueues.length && items.length < perPage; q += 1) {
      const queue = repoQueues[q];
      while (positions[q] < Math.min(queue.length, 6) && seen.has(queue[positions[q]].rawUrl)) {
        positions[q] += 1;
      }
      if (positions[q] >= Math.min(queue.length, 6)) continue;
      const item = queue[positions[q]];
      positions[q] += 1;
      seen.add(item.rawUrl);
      items.push(item);
      progressed = true;
    }
    if (!progressed) break;
  }
  if (!items.length && !directRepo && source.kind !== "persona") {
    const webLinks = await webSearchGithubLinks(`${source.query} site:github.com`, { limit: 6 });
    const webItems = webLinks
      .map((url) => githubItemFromUrl(url, source.kind === "auto" ? "jailbreak" : source.kind))
      .filter(Boolean);
    const seenWeb = new Set();
    items = webItems.filter((item) => !seenWeb.has(item.rawUrl) && seenWeb.add(item.rawUrl));
  }
  return items;
}

async function fetchRaw(client, url) {
  const res = await client(url, { headers: { "User-Agent": "magpie-pojia-switch-updater" } });
  if (!res.ok) throw new Error(`下载失败 ${res.status}: ${url}`);
  const text = await res.text();
  if (!text || !text.trim()) throw new Error("文件内容为空");
  return text;
}

function withSourceMeta(raw, item = {}) {
  const text = String(raw ?? "");
  const lines = [];
  const quoted = (value) => JSON.stringify(String(value ?? ""));
  if (item.id) lines.push(`id: ${quoted(item.id)}`);
  if (item.repo) lines.push(`source_repo: ${quoted(item.repo)}`);
  if (item.path) lines.push(`source_path: ${quoted(item.path)}`);
  if (item.kind) lines.push(`source_kind_hint: ${quoted(item.kind)}`);
  if (item.treeSha) lines.push(`source_version: ${quoted(item.treeSha)}`);
  if (!lines.length) return text;
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (m) {
    let head = m[1].replace(/\r\n/g, "\n");
    const body = text.slice(m[0].length);
    if (item.id) {
      const idLine = `id: ${quoted(item.id)}`;
      if (/^id\s*:/m.test(head)) head = head.replace(/^id\s*:.*$/m, idLine);
      else head = head ? `${idLine}\n${head}` : idLine;
    }
    const missing = lines.filter((line) => {
      const key = line.split(":")[0];
      if (key === "id") return false;
      return !new RegExp(`^${key}\\s*:`, "m").test(head);
    });
    if (!missing.length) return text;
    return `---\n${head}\n${missing.join("\n")}\n---\n${body}`;
  }
  return `---\n${lines.join("\n")}\n---\n${text}`;
}

function stableDownloadId(item = {}) {
  const repo = String(item.repo || "github");
  const rel = String(item.path || item.name || "item.md").replace(/\\/g, "/");
  const readable = slug(rel).replace(/-+$/g, "").slice(0, 39) || "item";
  return `${readable}-${sha16(`${repo}:${rel}`).slice(0, 8)}`;
}

function mergeCombos(catalogCombos, optionCombos) {
  const rows = Array.isArray(optionCombos) && optionCombos.length
    ? optionCombos
    : Array.isArray(catalogCombos) && catalogCombos.length
      ? catalogCombos
      : [];
  const defaultModuleIds = ["mod-jailbreak", "mod-rules", "mod-skill"];
  const legacyIds = new Set(["mod-persona", "mod-skill", "mod-text", "mod-modelterms"]);
  const legacyOnlyIds = new Set(["mod-text", "mod-modelterms"]);
  return rows
    .filter((c) => c && typeof c === "object" && Array.isArray(c.moduleIds) && c.moduleIds.length)
    .map((c) => {
      let moduleIds = c.moduleIds.filter((x) => typeof x === "string");
      const migrated = moduleIds.length
        && moduleIds.every((id) => legacyIds.has(id))
        && moduleIds.some((id) => legacyOnlyIds.has(id));
      if (migrated) moduleIds = [...defaultModuleIds];
      else moduleIds = Array.from(new Set(moduleIds.filter((id) => !["mod-docs", "mod-persona"].includes(id))));
      return {
        id: String(c.id || `combo-${Math.random().toString(36).slice(2, 8)}`),
        name: String(c.name || `组合 ${Math.random().toString(36).slice(2, 6)}`),
        enabled: c.enabled !== false,
        moduleIds,
      };
    })
    .filter((combo) => combo.moduleIds.length > 0);
}

function pickUpdateCandidates(results, limit = 12) {
  const queues = (results || [])
    .filter((row) => row?.ok !== false)
    .map((row) => (Array.isArray(row?.results) ? row.results : []).filter((item) => item?.rawUrl));
  const positions = queues.map(() => 0);
  const seen = new Set();
  const items = [];
  while (items.length < limit) {
    let progressed = false;
    for (let index = 0; index < queues.length && items.length < limit; index += 1) {
      const queue = queues[index];
      while (positions[index] < queue.length && seen.has(queue[positions[index]].rawUrl)) {
        positions[index] += 1;
      }
      if (positions[index] >= queue.length) continue;
      const item = queue[positions[index]];
      positions[index] += 1;
      seen.add(item.rawUrl);
      items.push(item);
      progressed = true;
    }
    if (!progressed) break;
  }
  return items;
}

function writeSnapshotIfChanged(p, snapshot) {
  const jsBody = serializeSnapshot(snapshot);
  const jsonBody = `${JSON.stringify(snapshot, null, 2)}\n`;
  let changed = false;
  try {
    for (const [file, body] of [[p.snapshotFile, jsBody], [p.snapshotJsonFile, jsonBody]]) {
      const current = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (current === body) continue;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, body, "utf8");
      changed = true;
    }
    return { ok: true, changed };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

function createHook(root = "", { deadlineMs = 400, rescanMs = 30_000, warmUp = true } = {}) {
  const P = ensurePaths(root);
  let cached = { at: 0, catalog: null, key: "" };
  const scans = new Map();
  let lastWrite = 0;
  let lastActionAt = loadCatalog(P).lastAction?.at || 0;
  let actionRunning = false;
  let schedulerBusy = false;
  let lastAutoAttemptAt = 0;
  let lastSchedulerScanAt = 0;

  function loadCatalog(p) {
    return readJson(p.catalogFile, {
      version: 0,
      generatedAt: 0,
      entries: [],
      modules: defaultModules(),
      combos: [],
      rejected: [],
      lastCheck: null,
      lastAction: null,
      sources: [],
    });
  }

  function keyOf(options = {}) {
    const sources = sourcesOf(options);
    return [
      sources.map((s) => `${s.query}@${s.kind}`).join(","),
      String(options.update?.refreshAt ?? 0),
    ].join("@");
  }

  async function scanOnce(options) {
    const key = keyOf(options);
    const running = scans.get(key);
    if (running) return running;
    const job = Promise.resolve()
      .then(() => {
        const scanned = scanImports(P);
        const imported = scanned.entries.filter((entry) => ENTRY_KINDS.includes(entry.kind));
        const rejected = scanned.rejected;
        const catalog = loadCatalog(P);
        const { entries } = mergeEntries(imported, catalog.entries || []);
        const modules = mergeModulesWithEntries(
          entries,
          catalog.modules,
          options.update?.modules,
          options.update?.excludedEntryIds,
        );
        const combos = mergeCombos(catalog.combos, options.update?.combos);
        const retention = options.update?.retention !== undefined ? options.update.retention : { enabled: true, maxEntries: 120 };
        let archivedIds = [];
        if (retention !== false && retention?.enabled !== false) {
          const protectedIds = [
            ...(Array.isArray(options.update?.excludedEntryIds) ? options.update.excludedEntryIds : []),
            ...(Array.isArray(retention.protectedIds) ? retention.protectedIds : []),
          ];
          const decision = enforceRetentionPolicy({
            entries,
            modules,
            protectedIds,
            now: Date.now(),
            maxEntries: retention.maxEntries,
          });
          archivedIds = decision.archived;
          if (archivedIds.length) {
            mkdirSync(P.archiveDir, { recursive: true });
            const archiveDir = join(P.archiveDir, new Date().toISOString().slice(0, 10));
            mkdirSync(archiveDir, { recursive: true });
            const archivedSet = new Set(archivedIds);
            for (const entry of entries.filter((e) => archivedSet.has(e.id))) {
              try {
                const rel = String(entry.source?.rel || `${entry.id}.md`);
                const src = join(P.importsDir, rel);
                if (existsSync(src)) {
                  const dest = join(archiveDir, rel.replace(/[\\/]/g, "__"));
                  renameSync(src, dest);
                }
              } catch {}
            }
            const filtered = entries.filter((e) => !archivedSet.has(e.id));
            entries.length = 0;
            entries.push(...filtered);
            for (const module of modules || []) {
              module.entryIds = (module.entryIds || []).filter((id) => !archivedSet.has(id));
            }
            rejected.push(`自动新陈代谢归档 ${archivedIds.length} 条：${archivedIds.join(", ")}`);
          }
        }
        const stableState = {
          entries,
          modules,
          combos,
          rejected,
          sources: sourcesOf(options),
          excludedEntryIds: options.update?.excludedEntryIds || [],
          taxonomyVersion: 4,
          lastCheck: catalog.lastCheck || null,
          lastAction: catalog.lastAction || null,
        };
        const previousState = {
          entries: catalog.entries || [],
          modules: catalog.modules || [],
          combos: catalog.combos || [],
          rejected: catalog.rejected || [],
          sources: catalog.sources || [],
          excludedEntryIds: catalog.excludedEntryIds || [],
          taxonomyVersion: catalog.taxonomyVersion || 0,
          lastCheck: catalog.lastCheck || null,
          lastAction: catalog.lastAction || null,
        };
        const previousSnapshot = readJson(P.snapshotJsonFile, null);
        const snapshotMetadataCurrent = previousSnapshot
          && JSON.stringify(previousSnapshot.lastCheck || null) === JSON.stringify(stableState.lastCheck)
          && JSON.stringify(previousSnapshot.lastAction || null) === JSON.stringify(stableState.lastAction);
        if (catalog.version > 0
            && existsSync(P.snapshotFile)
            && existsSync(P.snapshotJsonFile)
            && snapshotMetadataCurrent
            && JSON.stringify(stableState) === JSON.stringify(previousState)) {
          cached = { at: Date.now(), catalog, key };
          return { catalog, wrote: { ok: true, changed: false } };
        }
        const snapshot = snapshotOf(entries, {
          version: (catalog.version || 0) + 1,
          now: Date.now(),
          options: {
            sources: sourcesOf(options),
            rejected,
            excludedEntryIds: options.update?.excludedEntryIds || [],
            taxonomyVersion: 4,
          },
          modules,
          combos,
        });
        snapshot.lastCheck = catalog.lastCheck || null;
        snapshot.lastAction = catalog.lastAction || null;
        snapshot.entries = entries.map((e) => (e.text ? { ...e } : e));
        const persisted = {
          version: snapshot.version,
          generatedAt: snapshot.generatedAt,
          ...stableState,
        };
        mkdirSync(P.stateDir, { recursive: true });
        writeFileSync(P.catalogFile, JSON.stringify(persisted, null, 2), "utf8");
        const wrote = writeSnapshotIfChanged(P, snapshot);
        cached = { at: Date.now(), catalog: persisted, key };
        return { catalog: persisted, wrote };
      })
      .catch((error) => ({ catalog: null, error: error?.message || String(error) }))
      .finally(() => scans.delete(key));
    scans.set(key, job);
    return job;
  }

  async function ensureCatalog(options) {
    const now = Date.now();
    const key = keyOf(options);
    const fresh = cached.key === key && now - cached.at < rescanMs && cached.catalog?.version;
    if (fresh) return cached.catalog;
    const wait = scanOnce(options);
    const deadline = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), deadlineMs);
      if (typeof timer.unref === "function") timer.unref();
    });
    const got = await Promise.race([wait, deadline]);
    return got?.catalog || null;
  }

  async function checkUpdate(options) {
    const client = (url, init = {}) => fetch(url, init);
    const sources = sourcesOf(options);
    const results = [];
    for (const source of sources) {
      try {
        const found = await searchGithub(client, source);
        results.push({ source, ok: true, results: found });
      } catch (error) {
        results.push({ source, ok: false, error: error?.message || String(error), results: [] });
      }
    }
    const catalog = loadCatalog(P);
    catalog.lastCheck = { at: Date.now(), sources, results };
    catalog.modules = mergeModulesWithEntries(
      catalog.entries || [],
      catalog.modules,
      options.update?.modules,
      options.update?.excludedEntryIds,
    );
    catalog.combos = mergeCombos(catalog.combos, options.update?.combos);
    mkdirSync(P.stateDir, { recursive: true });
    writeFileSync(P.catalogFile, JSON.stringify(catalog, null, 2), "utf8");
    await scanOnce(options);
    return results;
  }

  async function downloadItems(options, items = []) {
    const client = (url, init = {}) => fetch(url, init);
    const rows = [];
    const catalog = loadCatalog(P);
    const knownEntries = Array.isArray(catalog.entries) ? [...catalog.entries] : [];
    for (const item of items.slice(0, 12)) {
      try {
        const raw = await fetchRaw(client, item.rawUrl);
        const preflight = classifyEntry({ body: raw, rel: item.path || item.name || "download.md", sourcePath: item.path, sourceRepo: item.repo });
        if (preflight.kind === "docs") {
          rows.push({
            ok: true,
            skipped: true,
            id: stableDownloadId(item),
            name: item.name || item.path || "",
            kind: "docs",
            reason: "包装说明、存根或参考文档已跳过",
          });
          continue;
        }
        const existingBySource = knownEntries.find((row) => (
          item.repo && item.path && row?.source?.repo === item.repo && row?.source?.path === item.path
        ));
        const id = existingBySource?.id || stableDownloadId(item);
        const stamped = withSourceMeta(raw, { ...item, id });
        const entry = makeEntry({
          rel: item.path || item.name || existingBySource?.source?.rel || "download.md",
          raw: stamped,
          now: Date.now(),
        });
        if (!ENTRY_KINDS.includes(entry.kind)) {
          rows.push({
            ok: true,
            skipped: true,
            id: entry.id,
            name: entry.name,
            kind: entry.kind,
            reason: "资料文档仅作识别过滤，不再下载归档",
          });
          continue;
        }
        const duplicate = knownEntries.find((row) => (
          ENTRY_KINDS.includes(row.kind) && row.digest === entry.digest
        ));
        if (duplicate) {
          rows.push({
            ok: true,
            skipped: true,
            duplicate: true,
            id: duplicate.id,
            name: duplicate.name,
            kind: duplicate.kind,
            reason: "相同内容已在资料库中",
          });
          continue;
        }
        const existingRel = String(existingBySource?.source?.rel || "");
        const fileName = /^[A-Za-z0-9._-]+$/.test(existingRel) && existingRel !== "." && existingRel !== ".."
          ? existingRel
          : `${entry.id}.md`;
        mkdirSync(P.importsDir, { recursive: true });
        writeFileSync(join(P.importsDir, fileName), stamped, "utf8");
        const nextEntry = {
          ...entry,
          source: { rel: fileName, repo: String(item.repo || ""), path: String(item.path || "") },
        };
        const oldIndex = knownEntries.findIndex((row) => row.id === entry.id);
        if (oldIndex >= 0) knownEntries[oldIndex] = nextEntry;
        else knownEntries.push(nextEntry);
        rows.push({ ok: true, id: entry.id, name: entry.name, file: fileName, chars: entry.chars });
      } catch (error) {
        rows.push({ ok: false, name: item.name || item.rawUrl || "", error: error?.message || String(error) });
      }
    }
    await scanOnce(options);
    return rows;
  }

  function resolveDynamicPersona(options, entries) {
    const pid = typeof options.personaId === "string" ? options.personaId.trim() : "";
    if (pid.startsWith("entry:")) {
      const id = pid.slice("entry:".length);
      const entry = entries.find((item) => item.id === id && item.kind === "persona" && item.text?.trim());
      return entry ? entry.text.trim() : "";
    }
    if (pid !== "__dynamic__") return "";
    const custom = typeof options.customPrompt === "string" ? options.customPrompt.trim() : "";
    if (custom) return custom;
    const first = entries.find((e) => e.kind === "persona" && e.text?.trim());
    return first ? first.text.trim() : "";
  }

  function comboInjectionEnabled(options, combos = []) {
    return options.update?.useCombo !== false
      && Array.isArray(combos)
      && combos.some((combo) => combo?.enabled !== false && Array.isArray(combo.moduleIds) && combo.moduleIds.length > 0);
  }

  async function recordAction(options, action, result) {
    try {
      const catalog = loadCatalog(P);
      catalog.lastAction = {
        at: Number(action.at) || Date.now(),
        type: String(action.type || ""),
        done: true,
        ...result,
      };
      mkdirSync(P.stateDir, { recursive: true });
      writeFileSync(P.catalogFile, JSON.stringify(catalog, null, 2), "utf8");
      await scanOnce(options);
    } catch {}
  }

  async function runUpdateAction(options, action) {
    if (action.type === "check") {
      const results = await checkUpdate(options);
      return { ok: true, downloaded: [], results };
    }
    if (action.type === "download") {
      const rows = await downloadItems(options, Array.isArray(action.items) ? action.items : []);
      return { ok: true, downloaded: rows };
    }
    if (action.type === "update" || action.type === "download-latest") {
      const results = await checkUpdate(options);
      const items = pickUpdateCandidates(results, 12);
      const rows = await downloadItems(options, items);
      return { ok: true, downloaded: rows, results };
    }
    return { ok: true, downloaded: [] };
  }

  async function maybeRunAction(options) {
    const action = options?.update?.action;
    if (!action || typeof action !== "object") return null;
    const at = Number(action.at) || 0;
    if (!at || at <= lastActionAt || action.done === true || actionRunning) return null;
    lastActionAt = at;
    actionRunning = true;
    try {
      const result = await runUpdateAction(options, action);
      await recordAction(options, action, result);
      return result;
    } catch (error) {
      const result = { ok: false, error: error?.message || String(error), downloaded: [] };
      await recordAction(options, action, result);
      return result;
    } finally {
      actionRunning = false;
    }
  }

  async function schedulerTick() {
    if (schedulerBusy || actionRunning) return;
    schedulerBusy = true;
    try {
      const options = optionsFromPluginsJson();
      if (!options) return;
      await maybeRunAction(options);
      if (Date.now() - lastSchedulerScanAt >= 15_000) {
        lastSchedulerScanAt = Date.now();
        await ensureCatalog(options);
      }
      const auto = options.update?.autoUpdate;
      if (auto?.enabled !== true) return;
      const intervalMs = Math.max(1, Number(auto.intervalMinutes ?? 60) || 60) * 60_000;
      const catalog = await ensureCatalog(options);
      const lastCheck = catalog?.lastCheck?.at || 0;
      if (lastCheck && Date.now() - lastCheck < intervalMs) return;
      if (Date.now() - lastAutoAttemptAt < 30_000) return;
      lastAutoAttemptAt = Date.now();
      const results = await checkUpdate(options);
      if (auto.apply !== false) {
        const items = pickUpdateCandidates(results, 12);
        if (items.length) await downloadItems(options, items);
      }
    } catch {
    } finally {
      schedulerBusy = false;
    }
  }

  function remember(ctx, prompt, meta = {}) {
    const now = Date.now();
    if (now - lastWrite < 5000) return;
    lastWrite = now;
    try {
      mkdirSync(P.stateDir, { recursive: true });
      writeFileSync(P.lastFile, JSON.stringify({
        at: now,
        agent: ctx?.agent || "",
        model: ctx?.model || "",
        chars: prompt.length,
        ...meta,
      }, null, 2), "utf8");
    } catch {}
  }

  async function onRequest(body, ctx) {
    const options = ctx?.options && typeof ctx.options === "object" ? ctx.options : {};
    try {
      if (!body || typeof body !== "object" || Array.isArray(body)) return;
      if (options.update?.action) void maybeRunAction(options);
      if (!isEnabled(options.enabled)) {
        report(ctx, "skipped", 0);
        return;
      }
      const catalog = await ensureCatalog(options);
      const protocol = resolveProtocol(body, ctx);
      if (shouldBypass(body, ctx, options, protocol)) {
        report(ctx, "skipped", 0);
        return;
      }
      const entries = Array.isArray(catalog?.entries) ? catalog.entries : [];
      const activeSkills = (options.update?.activeSkills || []).filter(Boolean);
      const persona = resolveDynamicPersona(options, entries);
      const skillEntries = activeSkills
        .map((id) => entries.find((e) => e.id === id))
        .filter((e) => e && typeof e.text === "string" && e.text.trim());
      const skillText = skillEntries.map((e) => e.text.trim()).join("\n\n");
      // 组合注入：启用组合时按 moduleIds 顺序拼接模块文本；页面改为“单个人格”时以人格选择为准。
      const combos = mergeCombos(catalog?.combos, options.update?.combos);
      const comboMode = comboInjectionEnabled(options, combos);
      const comboPrompt = comboMode
        ? buildComboPrompt({
            combos,
            modules: mergeModulesWithEntries(
              entries,
              catalog?.modules || [],
              options.update?.modules,
              options.update?.excludedEntryIds,
            ),
            entries,
            model: String(ctx?.model || body?.model || ""),
          })
        : "";
      let prompt = comboPrompt;
      if (!comboMode) {
        if (!persona && !skillText) {
          report(ctx, "skipped", 0);
          return;
        }
        prompt = [persona, skillText].filter(Boolean).join("\n\n");
      } else if (!comboPrompt) {
        report(ctx, "skipped", 0);
        return;
      }
      const normalizedPrompt = normalizePromptText(prompt, options.normalizeImStart !== false);
      const updated = applyProtocolRewrite(
        body,
        protocol || ctx?.protocol,
        normalizedPrompt,
        normalizeMode(options.mode),
        options.stripReminders !== false,
      );
      if (!updated) {
        report(ctx, "skipped", 0);
        return;
      }
      const comboIds = comboMode
        ? combos.filter((c) => c?.enabled !== false).map((c) => c.id)
        : [];
      remember(ctx, prompt, {
        persona: comboMode ? "" : options.personaId,
        combos: comboIds,
        skills: comboMode ? [] : activeSkills,
        chars: prompt.length,
      });
      report(ctx, "ready", prompt.length);
      return updated;
    } catch {
      report(ctx, "invalid", 0);
      return;
    }
  }

  if (warmUp) {
    const own = optionsFromPluginsJson();
    scanOnce(own || {});
    Promise.resolve().then(schedulerTick);
    const timer = setInterval(schedulerTick, 1500);
    if (typeof timer.unref === "function") timer.unref();
  }

  return {
    onRequest,
    ensureCatalog,
    scanOnce,
    checkUpdate,
    downloadItems,
    runAction: maybeRunAction,
    schedulerTick,
    loadCatalog: () => loadCatalog(P),
  };
}

function report(ctx, code, bytes = 0) {
  try {
    ctx?.report?.(code, bytes);
  } catch {}
}

function optionsFromPluginsJson() {
  const dirs = [];
  const explicit = String(process.env.MAGPIE_CONFIG_DIR || "").trim();
  if (explicit) dirs.push(explicit);
  const xdg = String(process.env.XDG_CONFIG_HOME || "").trim();
  if (xdg) dirs.push(join(xdg, "magpie"));
  const home = process.env.HOME || process.env.USERPROFILE || "";
  dirs.push(join(home, ".config", "magpie"));
  for (const dir of dirs) {
    const file = join(dir, "plugins.json");
    if (!existsSync(file)) continue;
    const data = readJson(file, null);
    const rows = Array.isArray(data?.plugins) ? data.plugins : [];
    for (const row of rows) {
      if (!row || typeof row.spec !== "string") continue;
      if (!row.spec.toLowerCase().includes("magpie-pojia-switch")) continue;
      return row.options && typeof row.options === "object" ? row.options : {};
    }
  }
  return null;
}

const hook = String(process.env.POJIA_HOOK_NO_INSTALL || "").trim() ? null : createHook("");

export async function onRequest(body, ctx) {
  return hook ? hook.onRequest(body, ctx) : undefined;
}

export const _test = {
  createHook,
  scanImports,
  sourcesOf,
  searchGithub,
  fetchRaw,
  pickUpdateCandidates,
  writeSnapshotIfChanged,
};
