import { access, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentId } from "./config.mjs";

const TTL = 30000;
const KNOWN = {
  hermes: ["Hermes Agent", ".hermes"], dsh: ["DeepSeek Harness", ".dsh"],
  claude: ["Claude Code", ".claude"], codex: ["Codex", ".codex"],
  opencode: ["OpenCode", ".config/opencode"], pi: ["Pi", ".pi"],
  gemini: ["Gemini CLI", ".gemini"], agy: ["Antigravity CLI", ".antigravity"],
  cursor: ["Cursor", ".cursor"], copilot: ["GitHub Copilot", ".copilot"],
  codebuddy: ["CodeBuddy", ".codebuddy"], goose: ["Goose", ".config/goose"],
  mimocode: ["MiMo Code", ".config/mimocode"], workbuddy: ["WorkBuddy", ".workbuddy"],
  tianshu: ["天枢 Tianshu", "AppData/Local/.rivet"], qoder: ["Qoder", ".qoder"],
  "qoder-cn": ["Qoder CN", ".qoder-cn"], zcode: ["ZCode", ".zcode"],
  kimi: ["Kimi Code", ".kimi"], openclaw: ["OpenClaw", ".openclaw"],
  openmausbot: ["OpenMausBot", ".openmausbot"]
};
// A display name must never become a routing alias or an installation hint.
const labels = new Map([
  ["vscode", "VS Code"], ["antigravity", "Antigravity"], ["claude-desktop", "Claude Desktop"],
  ["hindsight", "Hindsight 服务"], ["hindsight-memory", "Hindsight Memory 服务"],
  ["loopback", "本机回环请求"], ["python-urllib", "Python urllib 客户端"],
  ["unknown", "未识别调用方"], ["magpie", "Magpie"]
]);

export function agentName(value) {
  const id = agentId(value);
  if (/^claude#[a-z0-9_-]+$/.test(id)) return "Claude Code · " + id.slice(7);
  if (Object.hasOwn(KNOWN, id)) return KNOWN[id][0];
  return labels.get(id) ?? value;
}

const empty = Object.freeze({ agents: [], native: {} });
const unknown = { recall: "unknown", capture: "unknown", evidence: "unknown" };
const unsupported = { ...unknown, evidence: "unsupported" };

async function file(path, max = 512 * 1024, tail = false) {
  let handle;
  try {
    handle = await open(path, "r");
    const { size } = await handle.stat();
    if (size > max && !tail) return "";
    const start = Math.max(0, size - max);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const content = buffer.toString("utf8", 0, bytesRead).replace(/^\uFEFF/, "");
    return start ? content.slice(content.indexOf("\n") + 1) : content;
  } catch { return ""; }
  finally { await handle?.close().catch(() => {}); }
}

function json(text) {
  try { return JSON.parse(text) ?? {}; }
  catch { return {}; }
}

function jsonConfig(text) {
  if (!text) return null;
  // Preserve quoted URLs and strings while removing JSONC comments.
  const plain = text.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, token => token[0] === '"' ? token : "");
  try { return JSON.parse(plain.replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g, token => token[0] === '"' ? token : "")); }
  catch { return null; }
}

function safeBank(value) {
  return typeof value === "string" && /^[\p{L}\p{N}_.:@-]{1,128}$/u.test(value) ? value : "";
}

// Match the executable or the script, never a mention in an argument, description or another event.
function commandKind(command, name, action) {
  if (typeof command !== "string") return;
  const tokens = command.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
  const basename = token => token?.replace(/^["']|["']$/g, "").split(/[\\/]/).at(-1).toLowerCase();
  const executable = basename(tokens[0]);
  const file = /^(node|nodejs|bun|python[\d.]*|py)(\.exe)?$/.test(executable)
    ? basename(tokens[1]) : executable;
  const stem = name + (action === "recall" ? "-hook" : "-stop-hook");
  if (file === stem + ".js" || file?.replace(/\.(cmd|ps1|exe|js)$/, "") === "hindsight-" + stem)
    return "official";
  if ((action === "recall" ? /^hindsight[-_]recall(?:\.\w+)?$/ : /^hindsight[-_](?:retain|capture)(?:\.\w+)?$/).test(file))
    return "custom";
  if (/hindsight|coding-agents/i.test(command)) return "unknown";
}

function wiring(maps, name, events, action) {
  let result;
  const keys = Array.isArray(events) ? events : [events];
  for (const groups of maps.flatMap(map => keys.map(event => map?.[event]))) {
    if (groups === undefined) continue;
    if (!Array.isArray(groups)) {
      result = "unknown";
      continue;
    }
    for (const group of groups) {
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : [group]) {
        const kind = commandKind(hook?.command, name, action);
        if (kind && [group, hook].some(item => item.disabled === true || item.enabled === false)) {
          // Per-entry switches differ between hosts. Never infer a running command from a flagged entry.
          result = "unknown";
          continue;
        }
        if (kind === "custom") return kind;
        if (kind === "unknown" || !result) result = kind;
      }
    }
  }
  return result;
}

function codexFeatures(toml, registered) {
  // Only [features] controls the hook runtime. Other sections may also have a "hooks" key.
  let section = "";
  const flags = new Set();
  for (const line of toml.split(/\r?\n/)) {
    const header = /^\s*\[{1,2}\s*([^\]]+)\]/.exec(line);
    if (header) section = header[1].trim();
    // Inline registrations can add a second handler. Leave just that event pending rather
    // than trying to interpret arbitrary TOML, and ignore [hooks.state] trust records.
    const inline = section === "hooks" ? /^\s*(UserPromptSubmit|Stop)\s*=/.exec(line)
      : header && /^hooks\.(UserPromptSubmit|Stop)(?:\.|$)/.exec(section);
    if (inline) registered[inline[1] === "Stop" ? "capture" : "recall"] = "unknown";
    const flag = /^\s*(features\s*\.\s*)?(?:codex_hooks|hooks)\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line);
    if (flag && (flag[1] ? section === "" : section === "features")) flags.add(flag[2]);
  }
  if (flags.size > 1) return "unknown";
  return flags.has("false") ? "disabled" : "enabled";
}

// The coding agent reads these as fallbacks. Do not read credentials or expose environment values.
function codingSettings(text, env) {
  const flag = key => env[key]?.trim() ? /^(1|true|yes|on)$/i.test(env[key].trim()) : undefined;
  return {
    disabled: flag("HINDSIGHT_DISABLED"), retainSessions: flag("HINDSIGHT_RETAIN_SESSIONS"),
    autoReflect: flag("HINDSIGHT_AUTO_REFLECT"), autoInject: env.HINDSIGHT_AUTO_INJECT?.trim() || undefined,
    optInOnly: flag("HINDSIGHT_OPT_IN_ONLY"), requireGitRepo: flag("HINDSIGHT_REQUIRE_GIT_REPO"),
    bankId: env.HINDSIGHT_BANK_ID, dynamicBankId: flag("HINDSIGHT_DYNAMIC_BANK_ID"),
    ...json(text)
  };
}

function codingBank(config) {
  if (config.dynamicBankId || config.mapPathToBank || config.paths || config.banks) return "";
  return safeBank(config.bankId);
}

function codingPolicy(harness, seen, registered, config, allowInactive) {
  const settings = { ...config, ...config.harnesses?.[harness] };
  const scoped = Boolean(Object.keys(settings.paths ?? {}).length || Object.keys(settings.banks ?? {}).length);
  const hasEvidence = registered.recall || registered.capture;
  const absent = allowInactive && !hasEvidence && !seen;
  const independent = Object.values(registered).some(kind => kind === "custom" || kind === "unknown");
  if (settings.disabled === true && hasEvidence && !scoped && !independent)
    return { recall: "inactive", capture: "inactive", evidence: "disabled" };
  const state = (wired, off, assumeAbsent) => {
    if (wired === "custom") return "active";
    if (wired === "unknown") return "unknown";
    if (!wired) return assumeAbsent ? "inactive" : "unknown";
    if (scoped) return "unknown";
    if (off || settings.disabled === true) return "inactive";
    return settings.optInOnly || settings.requireGitRepo ? "unknown" : "active";
  };
  return {
    recall: state(registered.recall, settings.autoInject === "none" || (settings.autoInject === undefined && settings.autoReflect === false), allowInactive && !seen),
    capture: state(registered.capture, settings.retainSessions === false, false),
    bank: hasEvidence && !independent ? codingBank(settings) : "",
    variableBank: Boolean(hasEvidence && (independent || !codingBank(settings))),
    evidence: independent ? "custom-hook" : hasEvidence ? (scoped ? "scoped" : "wired") : absent ? "no-supported-integration" : seen ? "observed" : "unknown"
  };
}

function hermesProvider(text) {
  const section = /^memory:\s*(?:#[^\r\n]*)?\r?\n((?:[ \t][^\r\n]*(?:\r?\n|$))*)/m.exec(text)?.[1] || "";
  return /^\s+provider:\s*["']?([a-z0-9_-]+)/im.exec(section)?.[1]?.toLowerCase();
}

function dshPlugin(text) {
  return /(?:^\s*-\s*id:\s*["']?hindsight\b|^\s*# HINDSIGHT_CODING_AGENTS_DSH_START\s*$|^\s*(?:name|plugin):[^\r\n]*hindsight-coding-agents)/im.test(text);
}

function dshBundleEnabled(text) {
  const bundles = json(text).dsh?.profile?.bundles;
  return Array.isArray(bundles) && bundles.includes("@vectorize-io/hindsight-coding-agents");
}

function opencodePlugin(config) {
  return Array.isArray(config?.plugin) && config.plugin.some(value =>
    typeof value === "string" && /(?:@vectorize-io[\\/]|[\\/]\.?hindsight[\\/]).*coding-agents|hindsight.*opencode\.js/i.test(value));
}

function hooked(configs, name, prompt = "UserPromptSubmit", stop = "Stop") {
  const maps = configs.map(config => config?.hooks);
  if (name === "antigravity") {
    // Antigravity stores each bundle under its own top-level namespace.
    for (const config of configs) maps.push(config, ...Object.values(config));
  }
  return {
    recall: wiring(maps, name, prompt, "recall"),
    capture: wiring(maps, name, stop, "capture")
  };
}

function hermesPolicy(config, provider, knownOverrides) {
  if (!provider) return unknown;
  if (provider !== "hindsight") return { recall: "inactive", capture: "inactive", evidence: "other-provider" };
  return {
    recall: config.auto_recall === false ? "inactive" : "active",
    capture: config.auto_retain === false ? "inactive" : "active",
    bank: safeBank(config.bank_id || knownOverrides.HINDSIGHT_BANK_ID),
    variableBank: !config.bank_id && !knownOverrides.HINDSIGHT_BANK_ID,
    evidence: "hermes-provider"
  };
}

function hermesProfiles(primary, desktop) {
  if (primary.evidence === "unknown") return desktop;
  if (desktop.evidence === "unknown") return primary;
  const recall = primary.recall === desktop.recall ? primary.recall : "unknown";
  const capture = primary.capture === desktop.capture ? primary.capture : "unknown";
  const bank = primary.bank === desktop.bank ? primary.bank : "";
  const variableBank = Boolean(primary.variableBank || desktop.variableBank || primary.bank !== desktop.bank);
  if (recall === primary.recall && capture === primary.capture && bank === primary.bank &&
      primary.evidence === desktop.evidence && primary.variableBank === desktop.variableBank) return primary;
  return { recall, capture, bank, variableBank, evidence: "multiple-profiles" };
}

function counts(source) {
  const byAgent = Object.create(null);
  function update(line, kind) {
    const row = json(line);
    const id = agentId(row.harness);
    const time = Date.parse(row.ts);
    if (!id || !Number.isFinite(time) || time < Date.now() - 30 * 86400000) return;
    const agent = byAgent[id] ?? (byAgent[id] = { last: 0, turns: 0, tools: 0, retrievals: 0, errors: 0, writes: 0, writeErrors: 0, sessions: 0 });
    agent.last = Math.max(time, agent.last);
    if (kind === "usage") {
      agent.turns++;
      agent.tools += Array.isArray(row.calls) ? Math.min(row.calls.length, 100) : 0;
    } else if (row.event === "session_start") {
      agent.sessions++;
    } else if (/^retain_/.test(row.event ?? "")) {
      if (/(?:_failed|_error)$/.test(row.event)) agent.writeErrors++;
      else if (row.event === "retain_ok") agent.writes++;
    } else if (/^(?:reflect|inject_|pages_|prefetch)/.test(row.event ?? "")) {
      if (/(?:_failed|_error)$/.test(row.event)) agent.errors++;
      else agent.retrievals++;
    }
  }
  for (const [key, text] of Object.entries(source)) for (const line of text.split("\n")) update(line, key);
  return byAgent;
}

export async function discoverAgents({ home = homedir(), env = process.env, configDir, nativeLogs = true } = {}) {
  configDir ??= env.MAGPIE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, ".config"), "magpie");
  const configRoot = env.XDG_CONFIG_HOME || join(home, ".config");
  const hermes = env.HERMES_HOME || join(home, ".hermes");
  const desktopHermes = env.HERMES_HOME || join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "hermes");
  const dsh = env.DSH_HOME || join(home, ".dsh");
  const codex = env.CODEX_HOME || join(home, ".codex");
  const nativeLogDir = join(home, ".hindsight", "coding-agents-logs");
  // Some hook and MCP declarations share one settings file. Read once per
  // scan, without retaining file contents across inventory refreshes.
  const reads = new Map();
  const read = path => {
    if (!reads.has(path)) reads.set(path, file(path));
    return reads.get(path);
  };
  const dshProfiles = await readdir(join(dsh, "profiles"), { withFileTypes: true }).catch(() => []);
  const dshPaths = dshProfiles.filter(entry => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
    .slice(0, 32).map(entry => join(dsh, "profiles", entry.name));
  const ocRoot = env.OPENCODE_CONFIG_DIR || join(configRoot, "opencode");
  const mimoRoot = join(configRoot, "mimocode");
  // Event names and harness keys follow the upstream hook-lifecycle and installer declarations.
  const knownHooks = {
    agy: { files: [".gemini/config/hooks.json", ".gemini/antigravity-cli/settings.json", ".antigravity/settings.json"],
      harness: "antigravity-cli", name: "antigravity", prompt: "PreInvocation" },
    codebuddy: { files: [".codebuddy/settings.json"] },
    workbuddy: { files: [".workbuddy/settings.json"] },
    gemini: { files: [".gemini/settings.json"], prompt: "BeforeAgent", stop: "AfterAgent" },
    cursor: { files: [".cursor/hooks.json"], harness: "cursor-cli", prompt: "beforeSubmitPrompt", stop: "stop" },
    copilot: { files: [".copilot/hooks/hindsight-coding-agents.json"], harness: "copilot-cli",
      prompt: ["userPromptTransformed", "userPromptSubmitted"], stop: ["agentStop", "sessionEnd"] }
  };
  const mcpFiles = {
    agy: [".gemini/config/mcp_config.json", ".gemini/antigravity/mcp_config.json"],
    claude: [".claude.json"],
    cursor: [".cursor/mcp.json"],
    gemini: [".gemini/settings.json"],
    codebuddy: [".codebuddy/.mcp.json", ".codebuddy/mcp.json", ".codebuddy.json"],
    workbuddy: [".workbuddy/mcp.json"],
    copilot: [".copilot/mcp-config.json"]
  };
  const hasHindsightMcp = text => {
    const parsed = jsonConfig(text);
    const servers = parsed?.mcpServers ?? parsed?.mcp?.servers ?? parsed?.mcp ?? null;
    if (!servers || typeof servers !== "object") return false;
    return Object.entries(servers).some(([name, cfg]) => {
      if (!cfg || typeof cfg !== "object" || cfg.disabled === true || cfg.enabled === false) return false;
      return /hindsight/i.test(name) || /hindsight/i.test(String(cfg.url || cfg.serverUrl || cfg.command || ""));
    });
  };
  const [applied, hermesYaml, hermesConfig, desktopYaml, desktopConfig, dshRoot, dshSettings, profiles, dshPackages, coding, claude,
    codexHooks, codexSettings, oc, occ, mimoJson, mimoJsonc, pi, hookConfigs, mcpConfigs, usage, diag, ...local] = await Promise.all([
    read(join(configDir, "applied.json")), read(join(hermes, "config.yaml")), read(join(hermes, "hindsight", "config.json")),
    read(join(desktopHermes, "config.yaml")), read(join(desktopHermes, "hindsight", "config.json")),
    read(join(dsh, "cordis.patch.yml")), read(join(dsh, "settings.yaml")),
    Promise.all(dshPaths.map(path => read(join(path, "cordis.patch.yml")))),
    Promise.all(dshPaths.map(path => read(join(path, "package.json")))),
    read(env.HINDSIGHT_CONFIG || join(home, ".hindsight", "coding-agent.json")),
    read(join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json")), read(join(codex, "hooks.json")),
    read(join(codex, "config.toml")),
    read(env.OPENCODE_CONFIG || join(ocRoot, "opencode.json")), read(join(ocRoot, "opencode.jsonc")),
    read(join(mimoRoot, "mimocode.json")), read(join(mimoRoot, "mimocode.jsonc")),
    read(join(home, ".pi", "agent", "settings.json")),
    Promise.all(Object.values(knownHooks).map(({ files }) => Promise.all(files.map(path => read(join(home, path)))))),
    Promise.all(Object.values(mcpFiles).map(paths => Promise.all(paths.map(path => read(join(home, path)))))),
    nativeLogs ? file(env.HINDSIGHT_USAGE_FILE || join(nativeLogDir, "usage.jsonl"), 512 * 1024, true) : "",
    nativeLogs ? file(env.HINDSIGHT_DIAG_FILE || join(nativeLogDir, "diag.jsonl"), 1024 * 1024, true) : "",
    ...Object.entries(KNOWN).map(async ([id, [, dir]]) => {
      const path = { hermes, dsh, codex, opencode: ocRoot }[id] || join(home, dir);
      try { await access(path); return id; } catch { return ""; }
    })
  ]);
  const mcpWired = new Set();
  Object.keys(mcpFiles).forEach((id, index) => {
    if (mcpConfigs[index].some(hasHindsightMcp)) mcpWired.add(id);
  });
  if (/\[mcp_servers\.[^\]]*hindsight[^\]]*\]/i.test(codexSettings)) mcpWired.add("codex");
  if (hasHindsightMcp(mimoJson) || hasHindsightMcp(mimoJsonc)) mcpWired.add("mimocode");
  if (hasHindsightMcp(oc) || hasHindsightMcp(occ)) mcpWired.add("opencode");
  const connected = new Set(Object.keys(json(applied)).map(agentId).filter(Boolean));
  const discovered = new Set(local.filter(Boolean));
  const nativeStats = counts({ usage, diag });
  const cfg = codingSettings(coding, env);
  // Only static booleans and wiring are returned. Per-project overrides remain visible as scoped.
  const claudeData = jsonConfig(claude);
  const codexData = jsonConfig(codexHooks);
  const codexWiring = hooked([codexData], "codex");
  const features = codexFeatures(codexSettings, codexWiring);
  const primaryProvider = hermesProvider(hermesYaml);
  const desktopProvider = hermesProvider(desktopYaml);
  const dshWired = [dshRoot, dshSettings, ...profiles].some(dshPlugin) || dshPackages.some(dshBundleEnabled);
  const dshInstalled = dshPackages.some(text =>
    Object.hasOwn(json(text).dependencies ?? {}, "@vectorize-io/hindsight-coding-agents"));
  const ocSettings = [jsonConfig(oc), jsonConfig(occ)];
  const ocWired = ocSettings.some(opencodePlugin);
  const mimoSettings = [jsonConfig(mimoJson), jsonConfig(mimoJsonc)].filter(Boolean);
  const mimoWired = mimoSettings.some(opencodePlugin);
  const piSettings = jsonConfig(pi);
  const piWired = Array.isArray(piSettings?.extensions) &&
    piSettings.extensions.some(entry => typeof entry === "string" && /hindsight.*[\\/]pi\.js/i.test(entry));
  const native = {
    hermes: hermesProfiles(
      hermesPolicy(json(hermesConfig), primaryProvider, env),
      hermesPolicy(json(desktopConfig), desktopProvider, env)),
    dsh: !dshWired && dshInstalled
      ? { ...unknown, bank: codingBank({ ...cfg, ...cfg.harnesses?.dsh }), evidence: "installed-profile" }
      : codingPolicy("dsh", nativeStats.dsh, { recall: dshWired, capture: dshWired }, cfg, profiles.some(Boolean) || Boolean(dshRoot)),
    claude: claudeData?.disableAllHooks === true ? { recall: "inactive", capture: "inactive", evidence: "disabled" }
      : codingPolicy("claude-code", nativeStats.claude, hooked([claudeData], "claude"), cfg, Boolean(claudeData)),
    codex: features === "disabled" ? { recall: "inactive", capture: "inactive", evidence: "disabled" }
      : features === "unknown" ? unknown
      : codingPolicy("codex", nativeStats.codex, codexWiring, cfg, Boolean(codexData)),
    opencode: codingPolicy("opencode", nativeStats.opencode, { recall: ocWired, capture: ocWired }, cfg, ocSettings.some(Boolean)),
    pi: codingPolicy("pi", nativeStats.pi, { recall: piWired, capture: piWired }, cfg, Boolean(piSettings)),
    ...(mimoSettings.length ? { mimocode: codingPolicy("mimocode", nativeStats.mimocode, { recall: mimoWired, capture: mimoWired }, cfg, true) } : {})
  };
  Object.entries(knownHooks).forEach(([id, spec], index) => {
    const configs = hookConfigs[index].map(jsonConfig).filter(Boolean);
    const registered = hooked(configs, spec.name ?? id, spec.prompt, spec.stop);
    const harness = spec.harness ?? id;
    const seen = nativeStats[id] ?? nativeStats[harness];
    native[id] = configs.length
      ? codingPolicy(harness, seen, registered, cfg, true)
      : seen ? { ...unknown, evidence: "observed" } : unsupported;
    if (harness !== id) native[harness] = native[id];
    if (registered.recall || registered.capture) discovered.add(id);
  });
  const ids = new Set([...connected, ...discovered, ...Object.keys(nativeStats)]);
  if (primaryProvider || desktopProvider) ids.add("hermes");
  const claudeVariants = [...ids].filter(id => /^claude#[a-z0-9_-]+$/i.test(id));
  await Promise.all(claudeVariants.map(async id => {
    const variant = id.slice("claude#".length);
    const data = jsonConfig(await read(join(home, ".claude-" + variant, "settings.json")));
    if (!data) return;
    native[id] = data.disableAllHooks === true
      ? { recall: "inactive", capture: "inactive", evidence: "disabled" }
      : codingPolicy("claude-code", nativeStats[id], hooked([data], "claude"), cfg, true);
  }));
  for (const id of ids) {
    const base = native[id.split("#")[0]];
    native[id] ??= nativeStats[id] ? { ...unknown, evidence: "observed" }
      : base?.recall === "active" ? { ...unknown, evidence: "separate-profile" } : unsupported;
  }
  return {
    agents: [...ids].slice(0, 128).map(id => {
      const item = native[id] ?? unknown;
      return {
        id, name: agentName(id),
        connected: connected.has(id), installed: discovered.has(id),
        mcp: mcpWired.has(id),
        native: item, activity: nativeStats[id] ?? null
      };
    }),
    native,
    nativeLogs: Boolean(usage || diag),
    checkedAt: Date.now()
  };
}

let snapshot = empty;
let inFlight;
export function inventory(refresh = false) {
  if (inFlight || (!refresh && Date.now() - (snapshot.checkedAt ?? 0) < TTL)) return inFlight ?? Promise.resolve(snapshot);
  inFlight = discoverAgents().then(result => {
    snapshot = result;
    return snapshot;
  }, () => snapshot).finally(() => { inFlight = undefined; });
  return inFlight;
}

export function nativePolicy(id) {
  // File discovery never delays a model request.
  void inventory();
  return discoveredNative(snapshot, id);
}

export function discoveredNative(data, id) {
  return Object.hasOwn(data.native, id) ? data.native[id] : !id || !data.checkedAt ? unknown : unsupported;
}
