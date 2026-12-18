// The other half of the mess: what the agents themselves leave on disk.
//
// magpie knows its own ledger. Claude Code, Codex, Cursor and the rest keep
// their own: caches that rebuild themselves, a version per upgrade, sessions
// nobody opened for months, worktrees a branch never came back to. None of it
// is magpie's, all of it is on this machine, and only the owner can say which
// of it is still wanted — so this module finds it and says what each thing
// costs, and nothing here deletes anything.

import { open, readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";

const HOME = homedir();

/** A session untouched this long belongs to work that is over. */
export const STALE_DAYS = 21;
/** A tool nobody has opened this long is a candidate for uninstalling. */
export const IDLE_DAYS = 90;

const DAY = 864e5;
const expand = (dir) => dir.replace(/^~/, HOME);

// Where each tool keeps what. Paths are guesses on purpose: a machine that
// never installed Cursor should cost one stat, not a scan.
export const TOOLS = [
  {
    id: "claude",
    label: { zh: "Claude Code", en: "Claude Code" },
    bins: ["claude"],
    homes: ["~/.claude"],
    sessions: ["~/.claude/projects", "~/.claude/sessions"],
    history: ["~/.claude/history.jsonl"],
    caches: ["~/Library/Caches/claude-code", "~/.claude/statsig", "~/.claude/shell-snapshots", "~/.claude/todos", "~/.claude/file-history"],
    versions: ["~/.local/share/claude/versions", "~/.claude/downloads", "~/.claude/local"],
    worktrees: ["~/.claude/worktrees"],
  },
  {
    id: "codex",
    label: { zh: "Codex", en: "Codex" },
    bins: ["codex"],
    homes: ["~/.codex"],
    sessions: ["~/.codex/sessions", "~/.codex/archived_sessions"],
    history: ["~/.codex/history.jsonl"],
    caches: ["~/Library/Caches/codex", "~/.codex/log", "~/.codex/tmp", "~/.codex/cache", "~/.codex/shell_snapshots"],
    versions: ["~/.codex/versions"],
    worktrees: ["~/.codex/worktrees"],
  },
  {
    id: "cursor",
    label: { zh: "Cursor", en: "Cursor" },
    bins: ["cursor", "cursor-agent"],
    homes: ["~/.cursor"],
    sessions: ["~/.cursor/chats", "~/.cursor/sessions"],
    history: ["~/.cursor/history.jsonl"],
    caches: [
      "~/Library/Application Support/Cursor/Cache",
      "~/Library/Application Support/Cursor/CachedData",
      "~/Library/Application Support/Cursor/Code Cache",
      "~/Library/Application Support/Cursor/GPUCache",
      "~/Library/Application Support/Cursor/logs",
      "~/Library/Application Support/Cursor/User/workspaceStorage",
      "~/Library/Application Support/Cursor/User/History",
    ],
    versions: ["~/.local/share/cursor-agent/versions"],
    worktrees: ["~/.cursor/worktrees"],
  },
  {
    id: "gemini",
    label: { zh: "Gemini CLI", en: "Gemini CLI" },
    bins: ["gemini"],
    homes: ["~/.gemini"],
    sessions: ["~/.gemini/tmp", "~/.gemini/sessions"],
    caches: ["~/.gemini/cache"],
    versions: [],
    worktrees: [],
  },
  {
    id: "qwen",
    label: { zh: "Qwen Code", en: "Qwen Code" },
    bins: ["qwen"],
    homes: ["~/.qwen"],
    sessions: ["~/.qwen/tmp", "~/.qwen/sessions"],
    caches: ["~/.qwen/cache"],
    versions: [],
    worktrees: [],
  },
  {
    id: "aider",
    label: { zh: "Aider", en: "Aider" },
    bins: ["aider"],
    homes: ["~/.aider"],
    sessions: ["~/.aider/sessions"],
    caches: ["~/.aider/caches", "~/.cache/aider"],
    versions: [],
    worktrees: [],
  },
  {
    id: "opencode",
    label: { zh: "OpenCode", en: "OpenCode" },
    bins: ["opencode"],
    homes: ["~/.local/share/opencode", "~/.config/opencode"],
    sessions: ["~/.local/share/opencode/storage", "~/.local/share/opencode/project"],
    caches: ["~/.cache/opencode"],
    versions: [],
    worktrees: [],
  },
  {
    id: "copilot",
    label: { zh: "Copilot CLI", en: "Copilot CLI" },
    bins: ["copilot"],
    homes: ["~/.copilot"],
    sessions: ["~/.copilot/sessions"],
    caches: ["~/.cache/copilot"],
    versions: [],
    worktrees: [],
  },
  {
    id: "vibe",
    label: { zh: "Mistral Vibe", en: "Mistral Vibe" },
    bins: ["vibe"],
    homes: ["~/.vibe"],
    sessions: ["~/.vibe/sessions"],
    caches: ["~/.vibe/cache", "~/.vibe/logs"],
    versions: [],
    worktrees: [],
  },
  {
    id: "agy",
    label: { zh: "Antigravity", en: "Antigravity" },
    bins: ["agy"],
    homes: ["~/.agy", "~/.config/agy"],
    sessions: ["~/.agy/sessions"],
    caches: ["~/.agy/cache", "~/.agy/logs"],
    versions: [],
    worktrees: [],
  },
  {
    id: "pi",
    label: { zh: "pi", en: "pi" },
    bins: ["pi"],
    homes: ["~/.pi"],
    sessions: ["~/.pi/agent/sessions"],
    history: ["~/.pi/agent/history.jsonl"],
    // Releases and the npm tree are not a cache: pi needs them to start, so
    // only versions other than the running one are offered.
    caches: ["~/.pi/agent/npm/node_modules/.cache"],
    versions: ["~/.pi/agent/install/releases"],
    current: "~/.pi/agent/install/current-version",
    worktrees: ["~/.pi/agent/git"],
  },
];

function run(cmd, args, timeout = 5000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8e6 }, (err, stdout) => resolve(err ? "" : String(stdout)));
  });
}

/** du -sk: kilobytes, one call per directory, and it does not follow links. */
export async function sizeKb(dir) {
  const abs = expand(dir);
  if (!existsSync(abs)) return 0;
  const out = await run("du", ["-sk", abs]);
  const kb = Number(out.trim().split(/\s+/)[0]);
  return Number.isFinite(kb) ? kb : 0;
}

async function children(dir) {
  try {
    return await readdir(expand(dir), { withFileTypes: true });
  } catch {
    return [];
  }
}

/** The files a session lives in, shallowly. Deep walks are the expensive part. */
async function filesUnder(dir, depth = 3) {
  const out = [];
  const walk = async (at, left) => {
    for (const e of await children(at)) {
      const abs = path.join(expand(at), e.name);
      if (e.isFile() && /\.(jsonl|json|log|txt)$/i.test(e.name)) out.push(abs);
      else if (e.isDirectory() && left > 0) await walk(abs.replace(HOME, "~"), left - 1);
    }
  };
  await walk(dir, depth);
  return out;
}

async function daysSince(ms) {
  return Math.floor((Date.now() - ms) / DAY);
}

/** Newest write anywhere under a path — the honest "last used" for a tool. */
async function lastUsed(dir, depth = 3) {
  let newest = 0;
  const walk = async (at, left) => {
    for (const e of await children(at)) {
      const abs = path.join(expand(at), e.name);
      const info = await stat(abs).catch(() => null);
      if (info?.mtimeMs > newest) newest = info.mtimeMs;
      if (e.isDirectory() && left > 0) await walk(abs.replace(HOME, "~"), left - 1);
    }
  };
  await walk(dir, depth);
  return newest;
}

async function binVersion(name) {
  const out = await run("sh", ["-c", `command -v ${name} || true`], 2000);
  const bin = out.trim();
  if (!bin) return { bin: null, version: null };
  const v = await run(bin, ["--version"], 4000);
  return { bin, version: (v.trim().split("\n")[0] || "").slice(0, 40) };
}

/** Version directories: keep the running one, offer the rest. */
async function oldVersions(tool) {
  const out = [];
  let keep = null;
  if (tool.current) {
    keep = (await readFile(expand(tool.current), "utf8").catch(() => "")).trim() || null;
  }
  for (const dir of tool.versions || []) {
    if (!existsSync(expand(dir))) continue;
    const rows = [];
    for (const e of await children(dir)) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(expand(dir), e.name);
      const info = await stat(abs).catch(() => null);
      if (!info?.isDirectory()) continue;
      rows.push({ name: e.name, abs, mtime: info.mtimeMs });
    }
    if (!rows.length) continue;
    rows.sort((a, b) => b.mtime - a.mtime);
    const alive = keep && rows.some((r) => r.name === keep) ? keep : rows[0].name;
    for (const row of rows) {
      if (row.name === alive) continue;
      out.push({ name: row.name, path: row.abs, size: (await sizeKb(row.abs)) * 1024, ageDays: await daysSince(row.mtime), keep: alive });
    }
  }
  return out;
}

async function gitClean(dir) {
  const out = await run("git", ["-C", dir, "status", "--porcelain"], 4000);
  return out.trim() === "";
}

async function staleWorktrees(tool) {
  const out = [];
  for (const root of tool.worktrees || []) {
    if (!existsSync(expand(root))) continue;
    // One level for tool-managed roots, two for a folder of folders.
    for (const e of await children(root)) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const abs = path.join(expand(root), e.name);
      if (!existsSync(path.join(abs, ".git"))) continue;
      const info = await stat(abs);
      const age = await daysSince(info.mtimeMs);
      if (age < STALE_DAYS) continue;
      if (!(await gitClean(abs))) continue;
      out.push({ name: e.name, path: abs, size: (await sizeKb(abs)) * 1024, ageDays: age });
    }
  }
  return out;
}

async function staleSessions(tool) {
  const files = [];
  for (const dir of tool.sessions || []) {
    if (!existsSync(expand(dir))) continue;
    for (const file of await filesUnder(dir)) {
      const info = await stat(file).catch(() => null);
      if (info) files.push({ file, size: info.size, mtime: info.mtimeMs });
    }
  }
  const stale = [];
  for (const row of files) {
    const age = await daysSince(row.mtime);
    if (age < STALE_DAYS) continue;
    const meta = await sessionMeta(row.file);
    stale.push({ path: row.file, size: row.size, ageDays: age, ...meta, name: meta.title || sessionName(row.file) });
  }
  stale.sort((a, b) => b.size - a.size);
  return { total: files.length, bytes: files.reduce((n, f) => n + f.size, 0), stale };
}

// A name is worth more than a UUID: a session nobody opened for weeks is
// recognisable only by its topic. The formats differ, the habit is the same —
// a titled event when the tool supports one, then the first thing the person
// typed. Read the head and the tail, never the whole 10 MB file.
async function sessionMeta(file) {
  const when = sessionName(file).split(" ")[0] || "";
  const out = { title: null, where: null, when };
  const info = await stat(file).catch(() => null);
  if (!info) return out;
  const CHUNK = 96 * 1024;
  let text;
  if (info.size <= CHUNK * 2) text = await readFile(file, "utf8").catch(() => "");
  else {
    const fh = await open(file, "r").catch(() => null);
    if (!fh) return out;
    const head = Buffer.alloc(CHUNK);
    const tail = Buffer.alloc(CHUNK);
    await fh.read(head, 0, CHUNK, 0);
    await fh.read(tail, 0, CHUNK, info.size - CHUNK);
    await fh.close();
    text = `${head.toString("utf8")}\n${tail.toString("utf8")}`;
  }
  let named = null;
  let firstUser = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let d;
    if (!safeJson(line, (v) => (d = v))) continue;
    if (!out.where) {
      const cwd = d.cwd || d?.session_meta?.cwd || d?.payload?.cwd;
      if (typeof cwd === "string" && cwd) out.where = path.basename(cwd) || cwd;
    }
    const name = explicitTitle(d);
    if (name) named = name;
    if (!firstUser) firstUser = userText(d);
  }
  out.title = named || firstUser;
  return out;
}

function safeJson(line, ok) {
  try {
    if (line.length > 400000) return false;
    ok(JSON.parse(line));
    return true;
  } catch {
    return false;
  }
}

const TITLE_KEYS = ["title", "thread_name", "topic", "summary"];

function clean(text) {
  return String(text || "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[#>*\-\s]+/, "")
    .trim();
}

const GENERIC_TITLES = /^(unspecified user request|new (chat|session)|untitled( session)?)$/i;

function explicitTitle(d) {
  if (d.type === "session_info" && typeof d.name === "string") {
    const n = clean(d.name);
    return n && !GENERIC_TITLES.test(n) ? n : null;
  }
  for (const key of TITLE_KEYS) {
    const value = d[key] ?? d?.payload?.[key];
    if (typeof value === "string" && value.trim()) return clean(value);
  }
  return null;
}

// One place that knows the shapes: a message with role user, wherever the
// tool nested it, and whatever it called the text chunks.
function userText(d) {
  const msg = d.message || d.payload || d;
  const role = msg.role || (d.type === "user" ? "user" : null) || (d.type === "user_message" ? "user" : null);
  if (role !== "user") return null;
  const raw = msg.content ?? msg.text ?? msg.message ?? d.text;
  let text = "";
  if (typeof raw === "string") text = raw;
  else if (Array.isArray(raw)) {
    text = raw
      .map((part) => (typeof part === "string" ? part : part?.text || part?.input_text || part?.content || ""))
      .join(" ");
  }
  text = clean(text);
  if (!text || text.startsWith("<") || /^(you are|system|#+\s)/i.test(text)) return null;
  return text.length > 64 ? `${text.slice(0, 61)}…` : text;
}

// A session file is named after its start; the rest of the name is noise.
function sessionName(file) {
  const base = path.basename(file, path.extname(file));
  const date = base.match(/(\d{4}-\d{2}-\d{2})T/);
  const tail = base.split("-").pop().slice(0, 6);
  return date ? `${date[1]} · ${tail}` : base.slice(0, 40);
}

async function cacheDirs(tool) {
  const out = [];
  for (const dir of tool.caches || []) {
    if (!existsSync(expand(dir))) continue;
    const kb = await sizeKb(dir);
    if (!kb) continue;
    out.push({ path: expand(dir), size: kb * 1024 });
  }
  return out;
}

/** Everything one tool left, plus whether anything has touched it lately. */
export async function inspect(tool) {
  const present = (tool.homes || []).some((d) => existsSync(expand(d)));
  const found = tool.bins.map((b) => b);
  let bin = null;
  let version = null;
  for (const name of found) {
    const got = await binVersion(name);
    if (got.bin) {
      bin = got.bin;
      version = got.version;
      break;
    }
  }
  if (!present && !bin) return null;

  const stamps = [];
  for (const dir of [...(tool.homes || []), ...(tool.sessions || [])]) {
    if (!existsSync(expand(dir))) continue;
    const mtime = await lastUsed(dir);
    if (mtime) stamps.push(mtime);
  }
  for (const file of tool.history || []) {
    const info = await stat(expand(file)).catch(() => null);
    if (info) stamps.push(info.mtimeMs);
  }
  const newest = stamps.length ? Math.max(...stamps) : 0;
  const lastDays = newest ? await daysSince(newest) : null;

  const caches = await cacheDirs(tool);
  const sessions = await staleSessions(tool);
  const versions = await oldVersions(tool);
  const worktrees = await staleWorktrees(tool);
  const homeBytes = (await Promise.all((tool.homes || []).map(async (d) => (await sizeKb(d)) * 1024))).reduce((a, b) => a + b, 0);

  return {
    id: tool.id,
    label: tool.label,
    bin,
    version,
    homeBytes,
    lastDays,
    idle: lastDays === null ? false : lastDays >= IDLE_DAYS,
    caches,
    sessions,
    versions,
    worktrees,
  };
}

function item(tool, kind, row, why) {
  return {
    tool: tool.id,
    kind,
    label: row.label || row.name || path.basename(row.path || ""),
    path: row.path,
    size: row.size || 0,
    ageDays: row.ageDays ?? null,
    when: row.when || null,
    where: row.where || null,
    why,
  };
}

/** The reviewable list: one row per thing a person could tick off. */
export async function cleanup() {
  const tools = [];
  const items = [];
  for (const tool of TOOLS) {
    const found = await inspect(tool);
    if (!found) continue;
    tools.push({
      id: found.id,
      label: found.label,
      bin: found.bin,
      version: found.version,
      lastDays: found.lastDays,
      idle: found.idle,
      homeBytes: found.homeBytes,
      caches: found.caches.reduce((n, c) => n + c.size, 0),
      staleSessions: found.sessions.stale.length,
      oldVersions: found.versions.length,
      worktrees: found.worktrees.length,
    });

    for (const c of found.caches) {
      items.push(
        item(tool, "cache", { name: path.basename(c.path), path: c.path, size: c.size }, {
          zh: "程序重建它不需要你做什么；下次启动会重新生成，只是这一次会慢一点。",
          en: "The program rebuilds it on its own; the next start is a little slower and nothing else is lost.",
        }),
      );
    }
    for (const s of found.sessions.stale) {
      items.push(
        item(tool, "session", s, {
          zh: `这条会话 ${s.ageDays} 天没打开过。删掉就找不回来了；如果里面有想留的结论，先自己抄一份。`,
          en: `This session has not been opened for ${s.ageDays} days. Deleting it is final — copy out anything you still want first.`,
        }),
      );
    }
    for (const v of found.versions) {
      items.push(
        item(tool, "version", { name: v.name, path: v.path, size: v.size, ageDays: v.ageDays }, {
          zh: `旧版本，现在跑的是 ${v.keep}。留着它除了占地方，只会让回滚更省事。`,
          en: `An older version; ${v.keep} is the one running. It only buys you an easier rollback.`,
        }),
      );
    }
    for (const w of found.worktrees) {
      items.push(
        item(tool, "worktree", w, {
          zh: `${w.ageDays} 天没动过，工作区是干净的。它对应的分支还在仓库里，删掉不影响分支本身。`,
          en: `Untouched for ${w.ageDays} days and its working tree is clean. The branch lives in the repo, so removing this does not touch it.`,
        }),
      );
    }
    if (found.idle && found.bin && found.homeBytes) {
      items.push({
        tool: tool.id,
        kind: "tool",
        label: found.label,
        path: (tool.homes || []).find((d) => existsSync(expand(d))) || null,
        size: found.homeBytes,
        ageDays: found.lastDays,
        why: {
          zh: `${found.lastDays} 天没打开过，装在这里：设置、会话、缓存一起走。卸载后想再用，需要重新安装并登录。`,
          en: `Not opened for ${found.lastDays} days. Uninstalling takes its settings, sessions and caches with it; coming back means installing and signing in again.`,
        },
      });
    }
  }
  items.sort((a, b) => b.size - a.size);
  return { tools, items };
}
