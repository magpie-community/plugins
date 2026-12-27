export const DEFAULTS = Object.freeze({
  hindsight_api: "http://127.0.0.1:8888",
  api_key_env: "",
  max_replay_blocks: 8,
  bank: "hermes",
  recall_max_tokens: 1024,
  recall_budget: "low",
  recall_types: Object.freeze([]),
  recall_tags_match: "any_strict",
  recall_prefer_observations: false,
  retain_observation_scopes: "",
  injection_max_bytes: 16384,
  capture: false,
  agents: Object.freeze([]),
  gatewayTimeoutMs: 5000,
  allowRemote: false,
  allowInsecureHttp: false,
  port: 3482
});

const modes = new Set(["legacy", "auto", "manual"]);
const owners = new Set(["auto", "gateway", "native", "off"]);
const budgets = new Set(["low", "mid", "high"]);
const factTypes = new Set(["world", "experience", "observation"]);
const tagsMatches = new Set(["any_strict", "all_strict", "any", "all", "exact"]);
const observationScopes = new Set(["", "combined", "per_tag", "shared", "all_combinations"]);
const serviceAgents = new Set(["hindsight", "hindsight-memory"]);
const legacyNativeAgents = new Set(["hermes", "dsh"]);
// Also embedded in the workbench, so keep this function self-contained.
export function agentId(value) {
  if (typeof value !== "string") return "";
  const id = value.trim().toLowerCase();
  if (!id || id.length > 128 || /[\x00-\x1f\x7f]/.test(id)) return "";
  switch (id) {
    case "claude-code":
    case "claude code": return "claude";
    case "hermes-agent":
    case "hermes agent": return "hermes";
    case "deepseek-harness": return "dsh";
    case "open-code": return "opencode";
    default: return id;
  }
}

function invalid(field) {
  throw new Error("invalid plugin option: " + field);
}

function integer(value, min, max, field) {
  if (!Number.isInteger(value) || value < min || value > max) invalid(field);
  return value;
}

export function bankId(value, field) {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > 128 ||
    value === "." || value === ".." || /[/?#\x00-\x1f\x7f]/.test(value)) invalid(field);
  return value;
}

// Also embedded in the page. A proxy path is part of the credential boundary.
export function apiBase(value) {
  if (typeof value !== "string" || value.length > 2048 || /[?#\\\x00-\x1f\x7f]/.test(value)) return "";
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch { return ""; }
}

function credential(options, base) {
  // Never accept a secret from plugin options, page drafts, or an arbitrary env name.
  if (options.api_key !== undefined && options.api_key !== "") invalid("api_key");
  const source = options.api_key_env ?? "";
  if (source === "") return "";
  if (source !== "MAGPIE_HINDSIGHT_API_KEY" ||
      apiBase(process.env.MAGPIE_HINDSIGHT_API_URL) !== base) invalid("api_key_env");
  const key = process.env.MAGPIE_HINDSIGHT_API_KEY ?? "";
  const value = key.trim();
  if (!value || value.length > 512 || /[^\x20-\x7e]/.test(key) || value.includes(" ")) invalid("api_key_env");
  return value;
}

export function configuration(options = {}) {
  options ??= {};
  if (typeof options !== "object" || Array.isArray(options)) invalid("options");

  const rawApi = options.hindsight_api ?? DEFAULTS.hindsight_api;
  const base = apiBase(rawApi);
  if (!base) invalid("hindsight_api");
  const url = new URL(base);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const allowRemote = options.allowRemote === true;
  const allowInsecureHttp = options.allowInsecureHttp === true;
  if (!loopback && !allowRemote) invalid("allowRemote");
  if (!loopback && url.protocol === "http:" && !allowInsecureHttp) invalid("allowInsecureHttp");

  const bank = bankId(options.bank ?? DEFAULTS.bank, "bank");

  const capture = options.capture ?? DEFAULTS.capture;
  if (typeof capture !== "boolean") invalid("capture");

  const agents = options.agents ?? DEFAULTS.agents;
  if (!Array.isArray(agents) || agents.length > 64 ||
    agents.some(value => typeof value !== "string" || value !== value.trim() || !agentId(value))) invalid("agents");

  const agent_mode = options.agent_mode ?? (Object.hasOwn(options, "agents") ? "legacy" : "auto");
  if (!modes.has(agent_mode)) invalid("agent_mode");
  const rules = options.agent_policies ?? {};
  if (typeof rules !== "object" || Array.isArray(rules) || Object.keys(rules).length > 128) invalid("agent_policies");
  const normalized = Object.create(null);
  for (const [name, policy] of Object.entries(rules)) {
    const id = agentId(name);
    if (!id || !policy || typeof policy !== "object" || Array.isArray(policy)) invalid("agent_policies");
    const { recall = "auto", capture = "auto", bank } = policy;
    if (!owners.has(recall) || !owners.has(capture)) invalid("agent_policies");
    normalized[id] = { recall, capture, ...(bank != null && bank !== "" ? { bank: bankId(bank, "agent_policies") } : {}) };
  }
  // Host JSON maps can reorder keys on save. Keep the revision stable after alias resolution.
  const agent_policies = Object.create(null);
  for (const id of Object.keys(normalized).sort()) agent_policies[id] = normalized[id];
  const recall_tags = options.recall_tags ?? [];
  if (!Array.isArray(recall_tags) || recall_tags.length > 16 ||
    recall_tags.some(tag => typeof tag !== "string" || !tag.trim() || tag !== tag.trim() ||
      tag.length > 80 || /[\x00-\x1f\x7f]/.test(tag))) invalid("recall_tags");

  const recall_budget = options.recall_budget ?? DEFAULTS.recall_budget;
  if (typeof recall_budget !== "string" || !budgets.has(recall_budget)) invalid("recall_budget");

  const recall_types = options.recall_types ?? DEFAULTS.recall_types;
  if (!Array.isArray(recall_types) || recall_types.length > 3 ||
    recall_types.some(type => typeof type !== "string" || !factTypes.has(type))) invalid("recall_types");

  const recall_tags_match = options.recall_tags_match ?? DEFAULTS.recall_tags_match;
  if (typeof recall_tags_match !== "string" || !tagsMatches.has(recall_tags_match)) invalid("recall_tags_match");

  const recall_prefer_observations = options.recall_prefer_observations ?? DEFAULTS.recall_prefer_observations;
  if (typeof recall_prefer_observations !== "boolean") invalid("recall_prefer_observations");

  const retain_observation_scopes = options.retain_observation_scopes ?? DEFAULTS.retain_observation_scopes;
  if (typeof retain_observation_scopes !== "string" || !observationScopes.has(retain_observation_scopes))
    invalid("retain_observation_scopes");

  return {
    hindsight_api: base,
    api_key: credential(options, base),
    bank,
    recall_max_tokens: integer(options.recall_max_tokens ?? DEFAULTS.recall_max_tokens, 1, 16384, "recall_max_tokens"),
    recall_budget,
    recall_types: [...new Set(recall_types)],
    recall_tags_match,
    recall_prefer_observations,
    retain_observation_scopes,
    max_replay_blocks: integer(options.max_replay_blocks ?? DEFAULTS.max_replay_blocks, 1, 64, "max_replay_blocks"),
    injection_max_bytes: integer(options.injection_max_bytes ?? DEFAULTS.injection_max_bytes, 1024, 131072, "injection_max_bytes"),
    capture,
    agents: [...new Set(agents.map(a => a.toLowerCase()))],
    agent_mode,
    agent_policies,
    recall_tags: [...new Set(recall_tags)],
    gatewayTimeoutMs: integer(options.gatewayTimeoutMs ?? DEFAULTS.gatewayTimeoutMs, 100, 10000, "gatewayTimeoutMs"),
    port: integer(options.port ?? DEFAULTS.port, 1024, 65535, "port"),
    allowRemote,
    allowInsecureHttp
  };
}

export function gatewayBank(config, agent) {
  return (config.agent_mode !== "legacy" && config.agent_policies[agentId(agent)]?.bank) || config.bank;
}

export function gatewayBanks(config) {
  const overrides = config.agent_mode === "legacy" ? [] : Object.values(config.agent_policies).map(rule => rule.bank).filter(Boolean);
  return [...new Set([config.bank, ...overrides])];
}

// Legacy lists compare raw IDs case-insensitively. Keep them distinct in
// previews, simulations and activity, even if native detection uses an alias.
export function policyId(config, value) {
  const id = agentId(value);
  return id && config?.agent_mode === "legacy" ? value.trim().toLowerCase() : id;
}

export function agentAllowed(config, agent) {
  if (config.agents.length) return typeof agent === "string" && config.agents.includes(agent.toLowerCase());
  return !legacyNativeAgents.has(String(agent ?? "").trim().toLowerCase());
}

function decision(config, source, action, native, evidence) {
  if (source === "native") return { owner: "native", reason: native === "active" ? "native-active" : "manual-native" };
  if (source === "off") return { owner: "off", reason: "policy-off" };
  if (source === "auto" && native === "active") return { owner: "native", reason: "native-active" };
  if (action === "capture" && !config.capture) return { owner: "off", reason: "capture-off" };
  if (source === "gateway" || native === "inactive") {
    return { owner: "gateway", reason: native === "active" ? "native-conflict"
      : source === "auto" && evidence === "no-supported-integration" ? "gateway-fallback" : "gateway-enabled" };
  }
  return { owner: "pending", reason: evidence === "unsupported" ? "native-unsupported"
    : evidence === "observed" ? "native-history-only"
    : evidence === "installed-profile" ? "native-installed-unverified"
    : evidence === "separate-profile" || evidence === "multiple-profiles" ? "native-profile-unknown" : "native-unknown" };
}

export function agentPolicy(config, agent, native = {}) {
  // These agents route Hindsight's own model calls. Avoid recursive capture.
  if (serviceAgents.has(agentId(agent))) {
    const excluded = { owner: "off", reason: "service-agent" };
    return { recall: excluded, capture: excluded };
  }
  if (config.agent_mode === "legacy") {
    const allowed = agentAllowed(config, agent);
    const legacyReason = action => native[action] === "active" ? "native-conflict" : "legacy-selected";
    return {
      recall: { owner: allowed ? "gateway" : "off", reason: allowed ? legacyReason("recall") : "legacy-excluded" },
      capture: { owner: allowed && config.capture ? "gateway" : "off", reason: allowed ? (config.capture ? legacyReason("capture") : "capture-off") : "legacy-excluded" }
    };
  }
  const id = agentId(agent);
  const setting = id ? config.agent_policies[id] : undefined;
  const fallback = config.agent_mode === "auto" ? "auto" : "off";
  return {
    recall: decision(config, setting?.recall ?? fallback, "recall", native.recall, native.evidence),
    capture: decision(config, setting?.capture ?? fallback, "capture", native.capture, native.evidence)
  };
}
