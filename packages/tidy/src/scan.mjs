// Reads what magpie and the agents on this computer keep, and says what smells.
//
// Everything here is read-only: scan() never writes, fixes live in fixes.mjs.
// Every failure is a missing section rather than a broken report, because a
// half-written config is exactly the state someone opens this page in.

import { readdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { cleanup } from "./tools.mjs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

const HOME = homedir();

export function configDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(HOME, ".config");
  return path.join(base, "magpie");
}

export const SECRET_FILES = [
  "providers.json",
  "plugin-auth.json",
  "gateway.json",
  "logins.json",
  "caller-keys.json",
  "settings.json",
];

// Where each agent keeps the skills magpie handed it. Only directories that
// exist are worth walking; the rest is guessing.
const SKILL_DIRS = {
  pi: [".agents/skills", ".pi/agent/skills"],
  codex: [".codex/skills"],
  claude: [".claude/skills"],
  copilot: [".config/github-copilot/skills"],
  agy: [".config/agy/skills", ".agy/skills"],
  vibe: [".config/vibe/skills", ".vibe/skills"],
  workbuddy: [".config/workbuddy/skills"],
};

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

async function listDir(dir) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function fileMode(file) {
  try {
    const st = await stat(file);
    return st.mode & 0o777;
  } catch {
    return null;
  }
}

function duSizes(root, names) {
  return new Promise((resolve) => {
    if (!names.length) return resolve({});
    execFile("du", ["-sk", ...names.map((n) => path.join(root, n))], { timeout: 20000 }, (err, stdout) => {
      const out = {};
      if (err && !stdout) return resolve(out);
      for (const line of String(stdout).split("\n")) {
        const [kb, full] = line.split("\t");
        if (!full) continue;
        out[path.basename(full)] = Number(kb) * 1024;
      }
      resolve(out);
    });
  });
}

// specs come as "npm:@scope/name@1.2.3", "@scope/name@latest",
// "github:owner/repo", "./local/dir" or a bare community name.
export function specPackage(spec) {
  const s = String(spec || "").replace(/^npm:/, "");
  if (!s || s.startsWith("github:") || s.startsWith("git+") || s.startsWith(".") || s.startsWith("/")) return null;
  const at = s.indexOf("@", s.startsWith("@") ? 1 : 0);
  return at === -1 ? s : s.slice(0, at);
}

export function specVersion(spec) {
  const s = String(spec || "").replace(/^npm:/, "");
  const at = s.indexOf("@", s.startsWith("@") ? 1 : 0);
  return at === -1 ? "" : s.slice(at + 1);
}

function pkgFile(dir) {
  return path.join(dir, "package.json");
}

async function pluginsSection(cfg) {
  const file = path.join(cfg, "plugins.json");
  const parsed = await readJson(file);
  const specs = Array.isArray(parsed?.plugins) ? parsed.plugins : [];
  const root = path.join(cfg, "plugins", "node_modules");
  const entries = await listDir(root);
  const installed = new Set();
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    if (e.name.startsWith("@")) {
      for (const child of await listDir(path.join(root, e.name))) installed.add(`${e.name}/${child.name}`);
    } else installed.add(e.name);
  }
  const sizes = await duSizes(root, [...installed]);
  const rows = [];
  for (const item of specs) {
    const spec = item.spec || item;
    const name = specPackage(spec);
    const dir = name ? path.join(root, name) : null;
    const manifest = dir ? await readJson(pkgFile(dir)) : null;
    rows.push({
      spec,
      name: name || spec,
      version: manifest?.version || "",
      want: specVersion(spec),
      installed: Boolean(manifest),
      off: item.off === true,
      options: item.options || null,
      size: name ? sizes[name] || 0 : 0,
      magpie: manifest?.magpie || null,
    });
  }
  // A spec can name a package by its community name, by github:owner/repo, or
  // by a path, so compare on the last segment before calling something a leftover.
  // A package something else depends on is never junk, whatever installed it.
  const dependencies = new Set();
  for (const name of installed) {
    const manifest = await readJson(pkgFile(path.join(root, name)));
    for (const dep of Object.keys({ ...manifest?.dependencies, ...manifest?.optionalDependencies })) dependencies.add(dep);
  }
  const listed = new Set(rows.map((r) => r.name));
  const tail = new Set(rows.map((r) => r.name.split("/").pop()));
  // .bin holds links, and a dependency is on disk because a plugin asked for it.
  const extra = [...installed].filter(
    (n) =>
      !n.startsWith(".") &&
      !dependencies.has(n) &&
      !listed.has(n) &&
      !tail.has(n.split("/").pop()),
  );
  return { file, rows, extra, total: rows.length };
}

async function providersSection(cfg) {
  const parsed = await readJson(path.join(cfg, "providers.json"));
  const items = Array.isArray(parsed) ? parsed : parsed?.providers || [];
  return items.map((p) => ({
    id: p.id || "",
    name: p.name || p.id || "",
    chat: p.chat || p.base || "",
    keys: [].concat(p.key ? [p.key] : [], Array.isArray(p.keys) ? p.keys : []).length,
    off: p.off === true,
    plugin: Boolean(p.plugin),
    fallback: Array.isArray(p.fallback) ? p.fallback : [],
    models: p.models && typeof p.models === "object" ? Object.keys(p.models).length : 0,
  }));
}

async function mcpSection(cfg) {
  const lib = await readJson(path.join(cfg, "library.json"));
  const list = Array.isArray(lib?.mcp) ? lib.mcp : [];
  return list.map((m) => ({
    name: m.name || "",
    transport: m.transport || (m.command ? "stdio" : "http"),
    url: m.url || "",
    command: m.command ? [m.command, ...(m.args || [])].join(" ") : "",
    agents: Array.isArray(m.agents) ? m.agents : [],
    local: m.local === true,
    plugin: m.plugin || "",
  }));
}

async function skillsSection(cfg) {
  const lib = await readJson(path.join(cfg, "library.json"));
  const library = Array.isArray(lib?.skills) ? lib.skills : [];
  const names = new Set(library.map((s) => s.name));
  const seen = lib?.seenSkills && typeof lib.seenSkills === "object" ? Object.keys(lib.seenSkills) : [];
  const dirs = [];
  for (const [agent, guesses] of Object.entries(SKILL_DIRS)) {
    for (const guess of guesses) {
      const abs = path.join(HOME, guess);
      if (!existsSync(abs)) continue;
      const entries = await listDir(abs);
      // magpie links most skills into place, so a link is a skill too.
      const skills = [];
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        if (e.name.startsWith("@")) {
          for (const child of await listDir(path.join(abs, e.name))) skills.push(`${e.name}/${child.name}`);
          continue;
        }
        if (e.isDirectory() || e.isSymbolicLink()) skills.push(e.name);
      }
      const orphans = skills.filter((n) => !names.has(n) && !names.has(n.split("/").pop()));
      dirs.push({ agent, dir: abs, count: skills.length, skills, orphans: orphans.slice(0, 20) });
      break;
    }
  }
  return { library: library.length, seen: seen.length, dirs, names: [...names] };
}

async function hashFile(file) {
  try {
    return createHash("sha256").update(await readFile(file)).digest("hex").slice(0, 16);
  } catch {
    return "";
  }
}

// The same skill handed to several agents: fine when identical, a smell when
// one copy has moved on and the others have not.
async function skillDrift(dirs) {
  const seen = new Map();
  for (const entry of dirs) {
    for (const name of entry.skills || []) {
      const base = name.includes("/") ? path.join(entry.dir, name) : path.join(entry.dir, name);
      const hash = await hashFile(path.join(base, "SKILL.md"));
      if (!hash) continue;
      const row = seen.get(name) || [];
      row.push({ agent: entry.agent, hash, dir: base });
      seen.set(name, row);
    }
  }
  const drift = [];
  for (const [name, rows] of seen) {
    if (rows.length < 2) continue;
    if (new Set(rows.map((r) => r.hash)).size > 1) drift.push({ name, agents: rows.map((r) => r.agent), dirs: rows.map((r) => r.dir) });
  }
  return drift;
}

// Subagents, slash commands and rules: magpie's own copy lives in library/,
// each agent keeps its own. Crossing the two views is how a leftover shows up.
const ASSET_PATHS = {
  subagents: ["{cfg}/library/subagents", "~/.claude/agents", "~/.pi/agent/agents", "~/.codex/agents", "~/.config/opencode/agent"],
  commands: ["~/.claude/commands", "~/.codex/prompts", "~/.pi/agent/command"],
  rules: ["~/.claude/rules", "~/.codex/rules"],
};

async function assetsSection(cfg) {
  const out = {};
  for (const [kind, guesses] of Object.entries(ASSET_PATHS)) {
    const dirs = [];
    for (const guess of guesses) {
      const abs = guess.replace("{cfg}", cfg).replace(/^~/, HOME);
      if (!existsSync(abs)) continue;
      const files = [];
      for (const e of await listDir(abs)) {
        if (e.name.startsWith(".")) continue;
        if (e.isFile() && /\.(md|txt|toml|ya?ml)$/i.test(e.name)) files.push(e.name.replace(/\.[^.]+$/, ""));
        else if (e.isDirectory() || e.isSymbolicLink()) files.push(e.name);
      }
      dirs.push({ dir: abs, files });
    }
    out[kind] = dirs;
  }
  return out;
}

// Instruction sets live twice: a row in library.json and a file in
// library/instruction-sets/. Either half can go missing.
async function instructionSection(cfg, lib) {
  const sets = Array.isArray(lib?.instructions?.sets) ? lib.instructions.sets : [];
  const dir = path.join(cfg, "library", "instruction-sets");
  const files = (await listDir(dir)).filter((e) => e.isFile() && /\.md$/i.test(e.name)).map((e) => e.name.replace(/\.md$/i, ""));
  const ids = new Set(sets.map((s) => String(s.id || s.name)));
  const fileSet = new Set(files);
  return {
    sets,
    files,
    missingFiles: sets.filter((s) => !fileSet.has(String(s.id || s.name))).map((s) => String(s.id || s.name)),
    leftoverFiles: files.filter((f) => !ids.has(f)),
  };
}

// pi keeps its plugins as npm packages under ~/.pi/agent/npm.
async function piSection() {
  const root = path.join(HOME, ".pi", "agent", "npm");
  const manifest = await readJson(path.join(root, "package.json"));
  if (!manifest) return null;
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  const installed = {};
  const deps = new Set();
  for (const e of await listDir(path.join(root, "node_modules"))) {
    if (e.name.startsWith(".")) continue;
    const names = e.name.startsWith("@")
      ? (await listDir(path.join(root, "node_modules", e.name))).map((c) => `${e.name}/${c.name}`)
      : [e.name];
    for (const name of names) {
      const m = await readJson(path.join(root, "node_modules", name, "package.json"));
      if (!m) continue;
      installed[name] = m.version || "";
      for (const dep of Object.keys({ ...m.dependencies, ...m.optionalDependencies })) deps.add(dep);
    }
  }
  return {
    root,
    declared,
    installed,
    missing: Object.keys(declared).filter((n) => !(n in installed)),
    // Something another package needs is not a leftover, even if nobody listed it.
    extra: Object.keys(installed).filter((n) => !(n in declared) && !deps.has(n)),
  };
}

// A link whose target is gone is what an uninstalled plugin leaves behind.
async function brokenLinks(root) {
  const out = [];
  const walk = async (dir, depth) => {
    if (depth > 1) return;
    for (const e of await listDir(dir)) {
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        if (!existsSync(abs)) out.push(abs);
      } else if (e.isDirectory() && e.name.startsWith("@")) {
        await walk(abs, depth + 1);
      }
    }
  };
  await walk(root, 0);
  return out;
}

async function diskSection(cfg) {
  let conversations = 0;
  let files = 0;
  const walk = async (dir, depth) => {
    if (depth > 3) return;
    for (const e of await listDir(dir)) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs, depth + 1);
      else {
        try {
          conversations += (await stat(abs)).size;
          files += 1;
        } catch {
          /* a file that vanished mid-walk is not a finding */
        }
      }
    }
  };
  await walk(path.join(cfg, "gateway-conversations"), 0);
  const root = await listDir(cfg);
  const backups = [];
  for (const e of root) {
    if (!e.isFile() || !e.name.includes(".bak")) continue;
    const info = await stat(path.join(cfg, e.name)).catch(() => null);
    if (info) backups.push({ name: e.name, mtime: info.mtimeMs });
  }
  backups.sort((a, b) => b.mtime - a.mtime);
  return {
    conversationsMB: Math.round((conversations / 1e6) * 10) / 10,
    conversationFiles: files,
    backups: backups.map((b) => b.name),
  };
}

function filesize(bytes) {
  if (bytes > 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes > 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes > 1e3) return `${(bytes / 1e3).toFixed(0)} kB`;
  return `${bytes} B`;
}

export { filesize };

// A finding is one smell, with everything that shares it in items, and one
// fix that is safe to run on its own.
function finding(id, severity, title, detail, items, fix) {
  return { id, severity, title, detail, items, fix: fix || null };
}

export async function scan() {
  const cfg = configDir();
  const library = await readJson(path.join(cfg, "library.json"));
  const [plugins, providers, mcp, skills, disk, assets, pi] = await Promise.all([
    pluginsSection(cfg),
    providersSection(cfg),
    mcpSection(cfg),
    skillsSection(cfg),
    diskSection(cfg),
    assetsSection(cfg),
    piSection(),
  ]);
  const instructions = await instructionSection(cfg, library);
  const drift = await skillDrift(skills.dirs);
  const pluginRoot = path.join(cfg, "plugins", "node_modules");
  const links = [
    ...(await brokenLinks(pluginRoot)),
    ...(pi ? await brokenLinks(path.join(pi.root, "node_modules")) : []),
    ...(await brokenLinks(path.join(HOME, ".claude", "plugins"))),
  ];
  const ids = new Set(providers.map((p) => p.id));
  const findings = [];

  const modes = [];
  for (const name of SECRET_FILES) {
    const abs = path.join(cfg, name);
    const mode = await fileMode(abs);
    if (mode !== null && (mode & 0o077) !== 0) modes.push({ file: name, path: abs, mode });
  }
  if (modes.length) {
    findings.push(
      finding(
        "secrets-readable",
        "high",
        { zh: "密钥文件别人也能读", en: "Key files are world-readable" },
        {
          zh: "这些文件里有 API 密钥，但权限不是 600，同一台机器上别的账号或备份工具能直接读走。",
          en: "These files hold API keys, but their mode is wider than 600 — another account or a backup tool on this machine can read them.",
        },
        modes.map((m) => ({ label: m.file, extra: `0${m.mode.toString(8)}`, path: m.path })),
        { kind: "chmod", label: { zh: "改成 600", en: "Set to 600" } },
      ),
    );
  }

  const dangling = [];
  for (const p of providers) {
    for (const target of p.fallback) {
      if (!ids.has(String(target).split("/")[0])) dangling.push({ provider: p.id, target });
    }
  }
  if (dangling.length) {
    findings.push(
      finding(
        "dangling-fallback",
        "high",
        { zh: "兜底指向已经不存在的供应商", en: "Fallbacks point at providers that are gone" },
        {
          zh: "删掉一个供应商后，别的供应商的 fallback 里还留着它。转发到这里时只会报错，不会换到下一个。",
          en: "Removing a provider leaves it named in other providers' fallback lists. A request routed there fails instead of moving on.",
        },
        dangling.map((d) => ({ label: d.provider, extra: d.target })),
        { kind: "drop-fallbacks", label: { zh: "删掉这些兜底", en: "Drop them" } },
      ),
    );
  }

  const counts = new Map();
  for (const p of providers) counts.set(p.id, (counts.get(p.id) || 0) + 1);
  const dups = [...counts].filter(([, n]) => n > 1).map(([id]) => id);
  if (dups.length) {
    findings.push(
      finding(
        "duplicate-provider",
        "high",
        { zh: "同一个供应商出现了两次", en: "The same provider appears twice" },
        { zh: "两个条目用同一个 id，路由和用量卡片会各看一半。", en: "Two entries share one id, so routing and usage each see half of it." },
        dups.map((id) => ({ label: id })),
        null,
      ),
    );
  }

  const deadMcp = mcp.filter((m) => m.plugin && !plugins.rows.some((r) => m.plugin && r.spec.includes(m.plugin)));
  if (deadMcp.length) {
    findings.push(
      finding(
        "dead-mcp",
        "medium",
        { zh: "MCP 服务器的主人不在了", en: "MCP servers whose plugin left" },
        { zh: "这些 MCP 条目由插件提供，但插件已经不在列表里，agent 每次启动仍会去连一个不存在的地址。", en: "These MCP entries came from a plugin that is no longer installed, so every agent start still dials an address that isn't there." },
        deadMcp.map((m) => ({ label: m.name, extra: m.plugin, path: m.url || m.command })),
        { kind: "copy", label: { zh: "在 magpie 的 MCP 里删掉", en: "Remove in magpie's MCP list" } },
      ),
    );
  }

  const orphanDirs = skills.dirs.filter((d) => d.orphans.length);
  if (orphanDirs.length) {
    findings.push(
      finding(
        "orphan-skill",
        "medium",
        { zh: "技能目录里有东西，magpie 不认", en: "Skill folders magpie doesn't know" },
        { zh: "这些子目录存在于 agent 的技能目录，却不在 magpie 的技能库里——可能是手放的，也可能是没装完的。", en: "These folders sit in an agent's skill directory but not in magpie's library — hand-placed, or an install that never finished." },
        orphanDirs.map((d) => ({ label: d.agent, extra: `${d.orphans.length} 个 · ${d.orphans.slice(0, 3).join(", ")}${d.orphans.length > 3 ? "…" : ""}`, path: d.dir })),
        null,
      ),
    );
  }

  if (disk.conversationsMB >= 50) {
    findings.push(
      finding(
        "log-bloat",
        "medium",
        { zh: "网关对话记录堆得有点大", en: "Gateway conversations have piled up" },
        { zh: "这些是明文请求和回复。保留天数为 0 表示不过期，除了删没有别的清理方式。", en: "Plain-text requests and replies. A keep-days of 0 means nothing expires, so deleting is the only way to shrink it." },
        [{ label: `${disk.conversationsMB} MB`, extra: `${disk.conversationFiles} 个文件`, path: path.join(cfg, "gateway-conversations") }],
        { kind: "trash-dir", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  const latest = plugins.rows.filter((r) => r.want === "latest");
  if (latest.length) {
    findings.push(
      finding(
        "auto-latest",
        "info",
        { zh: "插件跟着 @latest 自己走", en: "Plugins follow @latest on their own" },
        { zh: "这些插件在更新时不问你；它们以你的权限运行。想改：magpie plugin autoupdate <name> off。", en: "These update without asking, and they run with your permissions. To change it: magpie plugin autoupdate <name> off." },
        latest.slice(0, 40).map((r) => ({ label: r.name, extra: r.version || "" })),
        null,
      ),
    );
  }

  const unused = plugins.rows.filter(
    (r) => r.installed && r.size > 2e6 && !r.magpie?.page && !mcp.some((m) => m.plugin && r.spec.includes(m.plugin)),
  );
  if (unused.length) {
    findings.push(
      finding(
        "big-plugins",
        "info",
        { zh: "体积大、没有页面、也不带 MCP", en: "Large plugins with no page and no MCP" },
        { zh: "它们只在登录某个供应商时有用；如果你不用那个供应商，删掉能省不少空间。", en: "They matter only for signing in to one provider. If you don't use it, removing them frees real space." },
        unused.sort((a, b) => b.size - a.size).slice(0, 15).map((r) => ({ label: r.name, extra: filesize(r.size) })),
        null,
      ),
    );
  }

  if (plugins.extra.length) {
    findings.push(
      finding(
        "orphan-plugin",
        "low",
        { zh: "装着，但插件列表里没有", en: "Installed but not in the plugin list" },
        { zh: "这些目录在 node_modules 里，却不在 plugins.json。多半是删插件的残局；它们不会被加载，只是占着空间。", en: "These sit in node_modules but not in plugins.json — usually the aftermath of removing a plugin. Nothing loads them; they only take space." },
        plugins.extra.map((name) => ({ label: name, path: path.join(cfg, "plugins", "node_modules", name) })),
        { kind: "trash-packages", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  if (disk.backups.length > 3) {
    findings.push(
      finding(
        "backup-litter",
        "low",
        { zh: "备份文件越攒越多", en: "Backup files accumulate" },
        { zh: "每次改动都会留一份 .bak；留三四份够用，多了只是占地方。", en: "Every write leaves a .bak; three or four are enough, the rest is just space." },
        disk.backups.map((b) => ({ label: b, path: path.join(cfg, b) })),
        { kind: "trash-backups", label: { zh: "只留最新三份", en: "Keep the newest three" } },
      ),
    );
  }

  // Subagents, slash commands and rules: the same name in two agents means one
  // copy moved on while the other stayed behind.
  const dupAssets = [];
  const assetCounts = {};
  for (const [kind, dirs] of Object.entries(assets)) {
    const seen = new Map();
    for (const d of dirs) {
      for (const name of d.files) {
        const row = seen.get(name) || new Set();
        row.add(d.dir);
        seen.set(name, row);
      }
    }
    for (const [name, where] of seen) if (where.size > 1) dupAssets.push({ kind, name, dirs: [...where] });
    assetCounts[kind] = dirs.reduce((n, d) => n + d.files.length, 0);
  }
  if (dupAssets.length) {
    findings.push(
      finding(
        "asset-duplicate",
        "medium",
        { zh: "同一份子代理/命令出现在几个 agent 里", en: "One subagent or command lives in several agents" },
        {
          zh: "同名文件同时出现在两个 agent 的目录里。改了一个、另一个还是旧的，行为就会悄悄分开。",
          en: "The same name appears in two agents' folders. Edit one and the other stays old, so the two quietly drift apart.",
        },
        dupAssets.map((d) => ({ label: `${d.kind} · ${d.name}`, extra: d.dirs.join("  ") })),
        null,
      ),
    );
  }

  if (drift.length) {
    findings.push(
      finding(
        "skill-drift",
        "medium",
        { zh: "同一个技能在不同 agent 里内容不一样", en: "One skill, different contents per agent" },
        {
          zh: "这些技能名在多个 agent 下都有，但 SKILL.md 已经不同。你在 pi 里看到的规则，Claude 那边可能还是上一版。",
          en: "These skills exist under several agents but their SKILL.md differs. What you read in pi may be an older text in Claude.",
        },
        drift.slice(0, 30).map((d) => ({ label: d.name, extra: d.agents.join(", ") })),
        null,
      ),
    );
  }

  if (instructions.missingFiles.length) {
    findings.push(
      finding(
        "instruction-missing",
        "medium",
        { zh: "指令集登记了，文件却不在", en: "Instruction sets with no file" },
        { zh: "library.json 里有这些指令集，但 library/instruction-sets 下找不到对应文件——切换到这个指令集时，agent 拿到的是空规则。", en: "library.json lists these sets but library/instruction-sets has no file for them, so switching to one hands the agent nothing." },
        instructions.missingFiles.map((id) => ({ label: id })),
        null,
      ),
    );
  }

  if (instructions.leftoverFiles.length) {
    findings.push(
      finding(
        "instruction-leftover",
        "low",
        { zh: "指令集文件没人认领", en: "Instruction set files nobody claims" },
        { zh: "这些文件还在 instruction-sets 里，但 library.json 已经没有对应的指令集——删掉指令集后留下的。", en: "These files remain in instruction-sets while library.json no longer lists them — what a removed set leaves behind." },
        instructions.leftoverFiles.map((f) => ({ label: f, path: path.join(cfg, "library", "instruction-sets", `${f}.md`) })),
        { kind: "trash-files", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  if (pi && pi.missing.length) {
    findings.push(
      finding(
        "pi-missing",
        "medium",
        { zh: "pi 插件写了却没装上", en: "pi plugins listed but not installed" },
        { zh: "~/.pi/agent/npm/package.json 里声明了这些包，node_modules 里却没有——pi 启动时这行配置等于没有。", en: "package.json under ~/.pi/agent/npm declares these, node_modules doesn't have them: on start pi behaves as if the line weren't there." },
        pi.missing.map((name) => ({ label: name, extra: pi.declared[name] })),
        null,
      ),
    );
  }

  if (pi && pi.extra.length) {
    findings.push(
      finding(
        "pi-extra",
        "low",
        { zh: "pi 目录里装着没声明的插件", en: "pi packages nobody declared" },
        { zh: "这些包在 ~/.pi/agent/npm/node_modules 里，但 package.json 已经不提它们了——卸载 pi 插件后的残留。", en: "These packages sit in ~/.pi/agent/npm/node_modules without a line in package.json — what uninstalling a pi plugin leaves behind." },
        pi.extra.map((name) => ({ label: name, extra: pi.installed[name], path: path.join(pi.root, "node_modules", name) })),
        { kind: "trash-files", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  if (links.length) {
    findings.push(
      finding(
        "broken-link",
        "medium",
        { zh: "链接指向已经不存在的东西", en: "Links pointing at nothing" },
        { zh: "这些符号链接的目标已被删除。插件、技能或 pi 包卸载后留下的空壳，读它们只会报错。", en: "These symlinks point at deleted targets — the husk an uninstalled plugin, skill or pi package leaves behind. Reading one only errors." },
        links.slice(0, 40).map((p) => ({ label: path.basename(p), path: p })),
        { kind: "trash-files", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  const pinned = plugins.rows.filter((r) => r.installed && r.version && /^\d/.test(String(r.want || "")) && !String(r.version).startsWith(String(r.want).replace(/^[\^~]/, "")));
  if (pinned.length) {
    findings.push(
      finding(
        "plugin-drift",
        "low",
        { zh: "装着的版本不是你钉的那个", en: "Installed version isn't the pinned one" },
        { zh: "插件写明了版本，但 node_modules 里是另一个——钉住的版本没生效，重装才会回到你想要的那个。", en: "The plugin names a version while node_modules holds another: the pin never took, and only a reinstall returns to it." },
        pinned.map((r) => ({ label: r.name, extra: `${r.want} → ${r.version}` })),
        null,
      ),
    );
  }

  // The agents' own leftovers: caches, versions, sessions, worktrees.
  const tools = await cleanup();
  const ofKind = (kind) => tools.items.filter((i) => i.kind === kind);
  const asItems = (rows) =>
    rows.map((i) => ({ label: `${i.tool} · ${i.label}`, extra: filesize(i.size), path: i.path }));
  const staleSessions = ofKind("session");
  if (staleSessions.length) {
    const bytes = staleSessions.reduce((n, i) => n + i.size, 0);
    findings.push(
      finding(
        "stale-session",
        "low",
        { zh: "很久没打开的旧会话", en: "Old sessions nobody opened" },
        {
          zh: `${staleSessions.length} 条超过一个月没打开，共 ${filesize(bytes)}。删掉就找不回来，所以逐条看、逐条勾。`,
          en: `${staleSessions.length} sessions untouched for over a month, ${filesize(bytes)} together. Deleting is final, so each one is ticked on its own.`,
        },
        asItems(staleSessions),
        { kind: "trash-files", label: { zh: "只删勾选的", en: "Delete the ticked ones" } },
      ),
    );
  }

  const oldVersions = ofKind("version");
  if (oldVersions.length) {
    findings.push(
      finding(
        "old-version",
        "medium",
        { zh: "装着不止一个版本", en: "More than one version on disk" },
        {
          zh: "升级不会删掉上一个版本。删掉旧的很安全，只是以后想回滚要重新下载。",
          en: "Upgrading does not remove the version before it. Deleting it is safe; only a rollback would have to download it again.",
        },
        asItems(oldVersions),
        { kind: "trash-files", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  const caches = ofKind("cache").filter((i) => i.size >= 50 * 1024 * 1024);
  if (caches.length) {
    findings.push(
      finding(
        "tool-cache",
        "low",
        { zh: "工具自己的缓存攒大了", en: "Tool caches have grown" },
        {
          zh: "这些目录重新生成即可：删掉不会丢设置或会话，只是下次启动慢一点。",
          en: "These directories rebuild themselves: no settings or sessions are lost, the next start is just slower.",
        },
        asItems(caches),
        { kind: "trash-files", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  const worktrees = ofKind("worktree");
  if (worktrees.length) {
    findings.push(
      finding(
        "stale-worktree",
        "medium",
        { zh: "很久没动、也干净的 worktree", en: "Worktrees left clean and untouched" },
        {
          zh: "工作区没有未提交的改动，分支仍在仓库里。删掉 worktree 不等于删分支。",
          en: "Nothing uncommitted, and the branch is still in the repo. Removing the worktree is not removing the branch.",
        },
        asItems(worktrees),
        { kind: "trash-files", label: { zh: "移到回收站", en: "Move to the trash" } },
      ),
    );
  }

  const idle = tools.tools.filter((t) => t.idle);
  if (idle.length) {
    findings.push(
      finding(
        "idle-tool",
        "info",
        { zh: "一直没打开过的 AI 工具", en: "AI tools nobody opened" },
        {
          zh: "这些工具很久没用了。移走的是它们的设置、会话和缓存；可执行文件仍归包管理器管（brew uninstall / npm rm -g）。",
          en: "These tools have gone unused. What moves is their settings, sessions and caches; the binary stays with whoever installed it (brew uninstall / npm rm -g).",
        },
        tools.items
          .filter((i) => i.kind === "tool")
          .map((i) => ({ label: i.label, extra: `${filesize(i.size)} · ${i.ageDays} 天`, path: i.path })),
        { kind: "trash-files", label: { zh: "移走它们的设置与会话", en: "Move their settings and sessions" } },
      ),
    );
  }

  const weight = { high: 18, medium: 8, low: 3, info: 1 };
  const penalty = findings.reduce((sum, f) => sum + weight[f.severity], 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const order = { high: 0, medium: 1, low: 2, info: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  return {
    at: new Date().toISOString(),
    config: cfg,
    score,
    findings,
    inventory: {
      plugins,
      providers,
      mcp,
      skills: { library: skills.library, seen: skills.seen, dirs: skills.dirs.map(({ agent, dir, count }) => ({ agent, dir, count })) },
      assets: assetCounts,
      instructions: { sets: instructions.sets.length, files: instructions.files.length },
      pi: pi ? { declared: Object.keys(pi.declared).length, installed: Object.keys(pi.installed).length } : null,
      tools: tools.tools,
      cleanup: { items: tools.items, bytes: tools.items.reduce((n, i) => n + i.size, 0) },
      disk,
    },
  };
}
