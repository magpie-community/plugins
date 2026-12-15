import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveProviderIcon } from "./logos.js";

const DEFAULT_DIR = path.join(os.homedir(), ".config", "magpie");
const MAGPIE_FILES = ["providers.json", "plugins.json", "usage.jsonl", "logins.json"];
const DOCUMENT_CACHE_LIMIT = 8;
const documentCache = new Map();
const BASE_COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const EXACT_COLLATOR = new Intl.Collator("zh-CN", { numeric: true });

export function magpieDir(value) {
  if (value) return path.resolve(String(value));
  if (process.env.MAGPIE_CONFIG_DIR) return path.resolve(process.env.MAGPIE_CONFIG_DIR);
  // Magpie starts portable hosts with the data folder as cwd.
  try {
    const cwd = process.cwd();
    if (MAGPIE_FILES.some((file) => fs.existsSync(path.join(cwd, file)))) return cwd;
  } catch {
    // Fall through to the normal user config directory.
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, "magpie");
  return DEFAULT_DIR;
}

export function pluginDataDir() {
  const xdg = process.env.XDG_STATE_HOME;
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, "magpie-model-pricing");
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, "magpie-model-pricing");
  }
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "magpie-model-pricing");
  return path.join(os.homedir(), ".local", "state", "magpie-model-pricing");
}

export function hiddenFile(value) {
  if (value) return path.resolve(String(value));
  return path.join(pluginDataDir(), "hidden.json");
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

// The service reloads the same catalog/state files immediately before and after a
// hidden-list write. Keep the expensive parse + normalization keyed by the exact
// bytes, while still reading every time so external edits are visible immediately.
function readPreparedJson(file, prepare, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      documentCache.delete(file);
      return fallback;
    }
    throw error;
  }
  const cached = documentCache.get(file);
  if (cached && cached.raw === raw) {
    documentCache.delete(file);
    documentCache.set(file, cached);
    return cached.value;
  }
  const value = prepare(JSON.parse(raw));
  documentCache.delete(file);
  documentCache.set(file, { raw, value });
  if (documentCache.size > DOCUMENT_CACHE_LIMIT) {
    documentCache.delete(documentCache.keys().next().value);
  }
  return value;
}

function text(value) {
  if (value == null) return "";
  return typeof value === "string" ? value : String(value);
}

function key(value) {
  return text(value).trim().toLowerCase();
}

// Magpie normalizes provider ids, but model ids are exact strings. Keeping the
// model half case-sensitive prevents two real models such as `Model` and
// `model` from collapsing into one row.
function modelKey(value) {
  return text(value).trim();
}

function modelRefKey(providerId, modelId) {
  const provider = key(providerId);
  const model = modelKey(modelId);
  return provider && model ? `${provider}/${model}` : "";
}

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function compareText(a, b) {
  const left = text(a);
  const right = text(b);
  return BASE_COLLATOR.compare(left, right) || EXACT_COLLATOR.compare(left, right);
}

// Magpie's Go model type serializes rate as a number, but older plugin payloads
// and hand-edited fixtures can carry a numeric string. Accept only a complete,
// finite, non-negative decimal representation; Number("") and parseFloat("2x")
// would otherwise turn malformed data into a misleading zero or partial value.
function normalizeRate(value) {
  if (isNumber(value)) return value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || !/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function modelEntryId(entry) {
  if (typeof entry === "string") return text(entry).trim();
  if (!entry || typeof entry !== "object") return "";
  const direct = text(entry.id).trim();
  if (direct) return direct;
  if (entry.model && typeof entry.model === "object") {
    return text(entry.model.id ?? entry.model.name).trim();
  }
  return text(entry.model ?? entry.name).trim();
}

function modelEntryName(entry, id) {
  if (!entry || typeof entry !== "object") return "";
  if (entry.model && typeof entry.model === "object") {
    return text(entry.model.name).trim() || text(entry.name).trim();
  }
  return text(entry.name).trim();
}

const MEMBER_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

function splitMemberAccount(value) {
  const raw = text(value).trim();
  const cut = raw.lastIndexOf("#");
  if (cut <= 0) return { member: raw, account: "" };
  const account = raw.slice(cut + 1).trim();
  if (!account || account.includes("/")) return { member: raw, account: "" };
  return { member: raw.slice(0, cut), account };
}

function effortSuffix(value) {
  const cut = value.lastIndexOf(":");
  if (cut <= 0) return "";
  const parts = value.slice(cut + 1).toLowerCase().split("+");
  return parts.every((part) => MEMBER_EFFORTS.has(part)) ? value.slice(cut + 1) : "";
}

function rawModelRefKey(value) {
  const raw = text(value).trim();
  const cut = raw.indexOf("/");
  if (cut <= 0) return "";
  return modelRefKey(raw.slice(0, cut), raw.slice(cut + 1));
}

function groupMemberKey(member, knownRefs) {
  let raw = "";
  if (typeof member === "string") {
    raw = text(member).trim();
  } else if (member && typeof member === "object") {
    const provider = text(member.provider).trim();
    const nestedModel = member.model && typeof member.model === "object" ? member.model : null;
    const model = text(nestedModel ? (nestedModel.id ?? nestedModel.name) : member.model).trim();
    raw = text(member.id ?? member.of).trim();
    if (!raw && provider && model) raw = `${provider}/${model}`;
    else if (raw && provider && !raw.includes("/")) raw = `${provider}/${raw}`;
  }
  const { member: withoutAccount } = splitMemberAccount(raw);
  if (!withoutAccount || /^(?:group|auto)\//i.test(withoutAccount)) return "";
  // Magpie treats `:high` as an effort only when the whole ref is not a model
  // the provider has. The known-ref check preserves ids such as `qwen:7b` and
  // `model:high` while still mapping `model:high:low` to `model:high`.
  if (knownRefs && !knownRefs.has(rawModelRefKey(withoutAccount)) && effortSuffix(withoutAccount)) {
    return rawModelRefKey(withoutAccount.slice(0, withoutAccount.lastIndexOf(":")));
  }
  return rawModelRefKey(withoutAccount);
}

function buildGroupIndex(groups, knownRefs) {
  const index = new Map();
  let foldedRefs;
  const foldedCandidates = (ref) => {
    if (!foldedRefs) {
      foldedRefs = new Map();
      for (const known of knownRefs || []) {
        const folded = key(known);
        let refs = foldedRefs.get(folded);
        if (!refs) {
          refs = new Set();
          foldedRefs.set(folded, refs);
        }
        refs.add(known);
      }
    }
    return foldedRefs.get(key(ref));
  };
  for (const group of groups) {
    for (const member of group.members) {
      let memberKey = groupMemberKey(member, knownRefs);
      if (!memberKey) continue;
      if (knownRefs && !knownRefs.has(memberKey)) {
        const candidates = foldedCandidates(memberKey);
        // Older providers.json files sometimes used a different model case.
        // Keep that compatibility only when the folded ref is unambiguous.
        if (candidates?.size === 1) memberKey = [...candidates][0];
        else if (candidates?.size > 1) continue;
      }
      let names = index.get(memberKey);
      if (!names) {
        names = [];
        index.set(memberKey, names);
      }
      if (!names.includes(group.id)) names.push(group.id);
    }
  }
  return index;
}

function compareModels(a, b) {
  if (a.free !== b.free) return a.free ? -1 : 1;
  if (a.rate == null && b.rate != null) return 1;
  if (a.rate != null && b.rate == null) return -1;
  if (a.rate != null && b.rate != null && a.rate !== b.rate) return a.rate - b.rate;
  return compareText(a.displayName || a.model, b.displayName || b.model)
    || compareText(a.model, b.model);
}

// Magpie exposes a provider's first 24 models to agents when the user picked none
// (internal/provider/models.go: const manyModels = 24). Beyond that a model is in the
// channel's catalog but no agent can be offered it.
const MANY_MODELS = 24;

/**
 * Which of a channel's models Magpie offers to agents: the user's picks when there are
 * any, otherwise the first 24 of the channel's own list, in Magpie's order.
 */
/**
 * Which of a channel's models Magpie offers to agents.
 *
 * The gateway's own /v1/models is the truth when it answers; without it we fall back
 * to Magpie's rule (the user's picks, else the first 24 of the channel's list).
 */
function exposedFromGateway(served) {
  const keys = new Set([...served].map(modelKey));
  return {
    has: (id) => keys.has(modelKey(id)),
    why: "gateway",
  };
}

function exposedSetFor(ids, picks) {
  const normalized = ids.map(modelKey).filter((id) => id && key(id) !== "auto");
  if (picks.length) {
    const picked = new Set(picks.map(modelKey));
    return { has: (id) => picked.has(modelKey(id)), why: "picked" };
  }
  const first = new Set(normalized.slice(0, MANY_MODELS));
  return { has: (id) => first.has(modelKey(id)), why: "first" };
}

function buildHiddenIndex(models) {
  const full = new Set();
  const bare = new Set();
  for (const entry of models) {
    const value = text(entry).trim();
    if (!value) continue;
    bare.add(value);
    const cut = value.indexOf("/");
    if (cut > 0 && cut < value.length - 1) {
      full.add(`${key(value.slice(0, cut))}/${value.slice(cut + 1)}`);
    }
  }
  return { full, bare };
}

function normalizeModel(source, providerId, groupIndex, exposed, hiddenIndex) {
  const model = text(source?.id).trim();
  const displayName = text(source?.name).trim() || model;
  const rate = normalizeRate(source?.rate);
  const context = isNumber(source?.context) ? source.context : 0;
  const output = isNumber(source?.output) ? source.output : 0;
  const free = typeof source?.free === "boolean" ? source.free : rate === 0;
  const fullId = `${providerId}/${model}`;
  const fullKey = modelRefKey(providerId, model);
  const bareKey = model;
  const pools = (groupIndex.get(modelRefKey(providerId, model)) || []).map((name) => ({ name }));
  const enabled = exposed.has(model);
  const why = exposed.why;
  const missing = enabled
    ? { note: "", noteTip: "" }
    : why === "gateway"
      ? {
          note: "网关未提供",
          noteTip: `Magpie 的 /v1/models 没有列出 ${fullId}，此渠道当前不把它给 agent 用（未勾选、不可用或不在其列表里）`,
        }
      : why === "unserved"
        ? {
            note: "渠道未启用",
            noteTip: `Magpie 当前完全没有提供 ${providerId} 的模型（渠道未添加、未登录或已停用），本行只是渠道目录里的条目`,
          }
        : why === "unadded"
          ? {
              note: "渠道未添加",
              noteTip: `${providerId} 还没添加到 Magpie，所以 agent 看不到它的任何模型`,
            }
          : why === "picked"
        ? {
            note: "未在 Magpie 中勾选",
            noteTip: `Magpie 的 ${providerId} 渠道勾选了自己的模型，${model} 不在其中，agent 看不到它`,
          }
        : why === "selected-none"
          ? {
              note: "已在 Magpie 中选择不暴露模型",
              noteTip: `Magpie 的 ${providerId} 渠道设置了“选择无模型”，只有重新勾选模型或修改该设置后才会向 agent 提供模型`,
            }
          : {
            note: `未勾选时只暴露前 ${MANY_MODELS} 个`,
            noteTip: `Magpie 未勾选任何模型时只把渠道列表的前 ${MANY_MODELS} 个暴露给 agent；在 Magpie 里勾选 ${model} 即可使用`,
          };
  return {
    model,
    displayName,
    priced: rate != null,
    rate,
    free,
    note: missing.note,
    noteTip: missing.noteTip,
    color: "",
    badge: enabled ? "" : "未暴露",
    badgeTip: enabled
      ? ""
      : why === "gateway"
        ? "Magpie 的 /v1/models 里没有它：这个渠道当下不向 agent 提供该模型"
        : why === "unserved"
          ? "这个渠道当下整体没有向 agent 提供任何模型"
          : why === "unadded"
            ? "这个渠道还没添加到 Magpie，agent 看不到它的模型"
            : why === "picked"
          ? "该模型在 Magpie 的渠道目录里，但没有勾选，agent 的模型列表里没有它"
          : why === "selected-none"
            ? "Magpie 的该渠道已选择不向 agent 提供任何模型"
            : `该模型在 Magpie 的渠道目录里，但未勾选时只有前 ${MANY_MODELS} 个会暴露给 agent`,
    hasContext: context > 0,
    contextWindow: context > 0 ? context : null,
    maxTokens: output > 0 ? output : null,
    supportsImages: source?.image === true,
    supportsReasoning: source?.reasoning === true,
    supportsTools: true,
    capsSource: "magpie",
    capsAt: "",
    capsEvidence: "",
    hidden: hiddenIndex.full.has(fullKey) || hiddenIndex.bare.has(bareKey),
    routePools: pools,
  };
}

export function loadHidden(file = hiddenFile()) {
  const payload = readJson(file, undefined);
  if (payload === undefined) return [];
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.models)) {
    throw new Error("隐藏模型配置格式无效：models 必须是数组");
  }
  return [...new Set(payload.models.map(text).map((item) => item.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function saveHidden(models, file = hiddenFile()) {
  const target = path.resolve(file);
  const body = JSON.stringify({ models: [...new Set(models)].sort() }, null, 2);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, body, "utf8");
    fs.renameSync(temp, target);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* keep the original error */ }
    throw new Error(`隐藏模型配置写入失败：${target}（${error.message}）`);
  }
}

function mergeUniqueModels(target, entries) {
  const byKey = new Map(target.map((model) => [modelKey(model.id), model]));
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = modelEntryId(entry);
    const idKey = modelKey(id);
    if (!idKey || key(idKey) === "auto") continue;
    const name = modelEntryName(entry, id);
    const current = byKey.get(idKey);
    if (!current) byKey.set(idKey, { id, name });
    else if (!current.name && name) current.name = name;
  }
  return [...byKey.values()];
}

function normalizeStateProviders(state) {
  const providers = [];
  const byKey = new Map();
  for (const source of Array.isArray(state?.providers) ? state.providers : []) {
    const id = text(source?.id).trim();
    const providerKey = key(id);
    if (!providerKey) continue;
    let provider = byKey.get(providerKey);
    if (!provider) {
      provider = {
        id,
        name: text(source?.name).trim(),
        icon: text(source?.icon).trim(),
        hasKey: Boolean(text(source?.key).trim()),
        signedIn: source?.signedIn === true,
        models: [],
        pickedFrom: [],
        noModels: source?.noModels === true,
      };
      byKey.set(providerKey, provider);
      providers.push(provider);
    } else {
      if (!provider.name) provider.name = text(source?.name).trim();
      provider.hasKey ||= Boolean(text(source?.key).trim());
      provider.signedIn ||= source?.signedIn === true;
      provider.noModels &&= source?.noModels === true;
    }
    provider.models = mergeUniqueModels(provider.models, source?.models);
    provider.pickedFrom = mergeUniqueModels(provider.pickedFrom, source?.pickedFrom);
  }
  return providers;
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, value]) => [key, cloneJson(value)]));
}

function normalizeGroups(state) {
  return (Array.isArray(state?.groups) ? state.groups : [])
    .map((group) => ({
      id: text(group?.id).trim(),
      name: text(group?.name).trim(),
      members: (Array.isArray(group?.members) ? group.members : []).filter((member) => member != null).map(cloneJson),
    }))
    .filter((group) => group.id);
}

function prepareState(state) {
  return {
    providers: normalizeStateProviders(state),
    groups: normalizeGroups(state),
  };
}

function mergeCatalogModel(current, source) {
  const id = text(current.id).trim();
  const name = modelEntryName(source, id);
  if (!text(current.name).trim() && name) current.name = name;
  if (normalizeRate(current.rate) == null && normalizeRate(source?.rate) != null) current.rate = source.rate;
  if (!isNumber(current.context) && isNumber(source?.context)) current.context = source.context;
  if (!isNumber(current.output) && isNumber(source?.output)) current.output = source.output;
  if (current.free !== false && source?.free === false) current.free = false;
  else if (typeof current.free !== "boolean" && typeof source?.free === "boolean") current.free = source.free;
  current.image = current.image === true || source?.image === true;
  current.reasoning = current.reasoning === true || source?.reasoning === true;
  return current;
}

function normalizeCatalogProviders(catalog) {
  const providers = [];
  const byKey = new Map();
  const modelMaps = new Map();
  for (const source of catalog) {
    const id = text(source?.id).trim();
    const providerKey = key(id);
    if (!providerKey) continue;
    const hasModels = Array.isArray(source?.models);
    let provider = byKey.get(providerKey);
    if (!provider) {
      provider = {
        id,
        name: text(source?.name).trim(),
        icon: text(source?.icon).trim(),
        accountCount: Array.isArray(source?.accounts) ? source.accounts.length : 0,
        signedIn: source?.signedIn === true,
        hasModels,
        models: [],
      };
      byKey.set(providerKey, provider);
      modelMaps.set(provider, new Map());
      providers.push(provider);
    } else {
      if (!provider.name) provider.name = text(source?.name).trim();
      provider.accountCount = Math.max(provider.accountCount, Array.isArray(source?.accounts) ? source.accounts.length : 0);
      provider.signedIn ||= source?.signedIn === true;
      provider.hasModels ||= hasModels;
    }
    if (hasModels) {
      const models = modelMaps.get(provider);
      for (const entry of source.models) {
        const modelId = modelEntryId(entry);
        const idKey = modelKey(modelId);
        if (!idKey || key(idKey) === "auto") continue;
        const current = models.get(idKey);
        if (current) mergeCatalogModel(current, entry);
        else models.set(idKey, { ...(entry && typeof entry === "object" ? entry : {}), id: modelId });
      }
      provider.models = [...models.values()];
    }
  }
  return providers;
}

function normalizeServedModels(served) {
  if (!(served instanceof Map)) return null;
  const normalized = new Map();
  for (const [providerId, models] of served) {
    const id = text(providerId).trim();
    const providerKey = key(id);
    if (!providerKey || !Array.isArray(models) && !(models instanceof Set)) continue;
    let provider = normalized.get(providerKey);
    if (!provider) {
      provider = { id, models: new Map() };
      normalized.set(providerKey, provider);
    }
    for (const entry of models) {
      const model = modelEntryId(entry);
      const idKey = modelKey(model);
      if (!idKey || key(idKey) === "auto") continue;
      if (!provider.models.has(idKey)) provider.models.set(idKey, model);
    }
  }
  for (const [providerKey, provider] of normalized) {
    if (!provider.models.size) normalized.delete(providerKey);
  }
  return normalized;
}

export function collectMagpie(options = {}) {
  const dir = magpieDir(options.dir);
  const catalogFile = path.join(dir, "plugin-providers.json");
  const stateFile = path.join(dir, "providers.json");
  let catalogProviders;
  let preparedState;
  try {
    catalogProviders = readPreparedJson(catalogFile, (value) => {
      if (!Array.isArray(value)) throw new Error("catalog must be an array");
      return normalizeCatalogProviders(value);
    }, null);
  } catch (error) {
    throw new Error(`Magpie 模型目录不可读：${catalogFile}`, { cause: error });
  }
  try {
    preparedState = readPreparedJson(stateFile, prepareState, null);
  } catch (error) {
    throw new Error(`Magpie 渠道配置不可读：${stateFile}`, { cause: error });
  }
  if (!catalogProviders) {
    throw new Error(`Magpie 模型目录不可读：${catalogFile}`);
  }

  const groups = (preparedState?.groups || []).map((group) => ({
    ...group,
    members: group.members.map(cloneJson),
  }));
  const stateProviders = preparedState?.providers || [];
  const stateByKey = new Map(stateProviders.map((provider) => [key(provider.id), provider]));
  const picksByProvider = new Map(stateProviders.map((provider) => [key(provider.id), provider.models.map((model) => model.id)]));
  const addedProviders = new Set(stateByKey.keys());

  let hiddenModels = [];
  let hiddenAvailable = true;
  let hiddenNote = "";
  try {
    hiddenModels = loadHidden(hiddenFile(options.hiddenFile));
  } catch {
    // A damaged optional hide list must not take the whole pricing catalog down.
    hiddenAvailable = false;
    hiddenNote = "隐藏配置不可读，已按空列表加载；修复隐藏配置后刷新即可恢复";
  }
  const hiddenIndex = buildHiddenIndex(hiddenModels);
  // When the caller could ask Magpie's gateway, its /v1/models decides what is exposed;
  // otherwise the config-only rule above stands in for it.
  const served = normalizeServedModels(options.served);
  // A provider the gateway does not list serves nothing at all: not added to Magpie,
  // or signed out. Listing it with every model marked keeps the catalog visible.
  const exposedFor = (providerKey, ids, picks, added = true, noModels = false) => {
    if (served) {
      const listed = served.get(providerKey);
      if (listed) return exposedFromGateway(listed.models.keys());
      // The gateway is the truth: a provider it does not list serves nothing. A channel
      // Magpie never added gets its own wording so the page does not read like a bug.
      return { has: () => false, why: added ? "unserved" : "unadded" };
    }
    // Magpie's "Select none" differs from an untouched empty picks list. Without the
    // gateway, a stale catalog must not make that explicit choice expose models.
    if (noModels && !picks.length) return { has: () => false, why: "selected-none" };
    return exposedSetFor(ids, picks);
  };

  const channels = [];
  const channelByKey = new Map();
  const catalogIds = new Set(catalogProviders.map((provider) => key(provider.id)));
  let knownModelRefs;
  if (groups.length) {
    knownModelRefs = new Set();
    const rememberProviderRefs = (providerId, models) => {
      for (const model of models || []) {
        const ref = modelRefKey(providerId, modelEntryId(model));
        if (ref) knownModelRefs.add(ref);
      }
    };
    for (const provider of catalogProviders) rememberProviderRefs(provider.id, provider.models);
    for (const provider of stateProviders) {
      rememberProviderRefs(provider.id, provider.pickedFrom);
      rememberProviderRefs(provider.id, provider.models);
    }
    for (const [providerKey, provider] of served || []) {
      for (const model of provider.models.keys()) {
        const ref = modelRefKey(provider.id, model);
        if (ref) knownModelRefs.add(ref);
      }
    }
  }
  const groupIndex = groups.length ? buildGroupIndex(groups, knownModelRefs) : new Map();
  for (const provider of catalogProviders) {
    const id = provider.id;
    const providerKey = key(id);
    const stateProvider = stateByKey.get(providerKey);
    const picks = picksByProvider.get(providerKey) || [];
    // A plugin catalog normally owns the model rows. If this Magpie version wrote
    // only providers.json for the same channel, its cached list is still better than
    // declaring the catalog missing.
    const fallbackModels = provider.hasModels
      ? []
      : mergeUniqueModels(stateProvider?.pickedFrom || [], stateProvider?.models || []);
    const sourceModels = provider.hasModels ? provider.models : fallbackModels;
    const exposed = exposedFor(
      providerKey,
      sourceModels.map((model) => model.id),
      picks,
      addedProviders.has(providerKey),
      stateProvider?.noModels === true,
    );
    const models = sourceModels
      .map((model) => normalizeModel(model, id, groupIndex, exposed, hiddenIndex))
      .map((model) => (!provider.hasModels && !model.priced
        ? {
             ...model,
             rateKnown: false,
             note: model.note || "费率未存于 Magpie 本地配置",
             noteTip: model.noteTip || `${id} 的模型清单来自 Magpie 已抓取的目录，本地未保存该模型的费率`,
           }
        : model))
      .sort(compareModels);
    const catalogMissing = !provider.hasModels && models.length === 0;
    const channel = {
      id,
      name: id,
      label: provider.name || text(stateProvider?.name).trim(),
      icon: resolveProviderIcon(provider.icon, dir) || resolveProviderIcon(stateProvider?.icon, dir),
      credit: "",
      token: "",
      unit: "",
      percent: null,
      percentOk: false,
      stale: false,
      accountCount: provider.accountCount,
      // A provider in providers.json is one the user added to Magpie; the rest are only
      // in the plugin catalog, waiting to be added.
      added: addedProviders.has(providerKey),
      signedIn: provider.signedIn || stateProvider?.signedIn === true || stateProvider?.hasKey === true,
      catalogMissing,
      catalogNote: catalogMissing
        ? "Magpie 插件目录未提供模型清单；在 Magpie 里刷新该渠道的模型列表后即可显示"
        : "",
      empty: models.length === 0,
      models,
    };
    channels.push(channel);
    channelByKey.set(providerKey, channel);
  }

  // Magpie keeps built-in subscriptions in providers.json only; their catalog lives in
  // providers[].pickedFrom, which is the snapshot Magpie fetched from the provider.
  for (const provider of stateProviders) {
    const id = provider.id;
    const providerKey = key(id);
    if (catalogIds.has(providerKey)) continue;
    const picks = provider.models.map((model) => model.id);
    const sourceModels = mergeUniqueModels(provider.pickedFrom, provider.models);
    const exposed = exposedFor(providerKey, sourceModels.map((model) => model.id), picks, true, provider.noModels);
    const models = sourceModels
      .map((model) => normalizeModel(model, id, groupIndex, exposed, hiddenIndex))
      .map((model) => (model.priced
        ? model
        : {
            ...model,
            rateKnown: false,
            note: model.note || "费率未存于 Magpie 本地配置",
            noteTip: model.noteTip || `${id} 的模型清单来自 Magpie 已抓取的目录，本地未保存该模型的费率`,
          }))
      .sort(compareModels);
    const catalogMissing = models.length === 0;
    const channel = {
      id,
      name: id,
      label: provider.name || id,
      icon: resolveProviderIcon(provider.icon, dir),
      credit: "",
      token: "",
      unit: "",
      percent: null,
      percentOk: false,
      stale: false,
      accountCount: 0,
      added: true,
      signedIn: provider.hasKey || provider.signedIn,
      catalogMissing,
      catalogNote: catalogMissing
        ? "Magpie 内置预置目录，本地配置无模型清单；在 Magpie 里打开该渠道的模型选择后即可显示"
        : "",
      empty: models.length === 0,
      models,
    };
    channels.push(channel);
    channelByKey.set(providerKey, channel);
  }

  // A gateway answer also covers models no config file lists: OpenCode Zen keeps its
  // catalog inside Magpie, and a provider can serve a model its cached list missed.
  if (served?.size) {
    for (const [providerKey, listed] of served) {
      let channel = channelByKey.get(providerKey);
      if (!channel) {
        const known = stateByKey.get(providerKey);
        const id = listed.id;
        channel = {
          id,
          name: id,
          label: text(known?.name).trim() || id,
          icon: resolveProviderIcon(known?.icon, dir),
          credit: "",
          token: "",
          unit: "",
          percent: null,
          percentOk: false,
          stale: false,
          accountCount: 0,
          added: true,
          signedIn: known?.hasKey === true || known?.signedIn === true,
          catalogMissing: false,
          catalogNote: "",
          empty: true,
          models: [],
        };
        channels.push(channel);
        channelByKey.set(providerKey, channel);
      }
      const have = new Set(channel.models.map((model) => modelKey(model.model)));
      const extra = [...listed.models.values()]
        .filter((model) => !have.has(modelKey(model)))
        .map((model) => ({
          ...normalizeModel({ id: model }, channel.id, groupIndex, { has: () => true, why: "gateway" }, hiddenIndex),
          rateKnown: false,
          note: "目录未收录",
          noteTip: `Magpie 的 /v1/models 列出了 ${channel.id}/${model}，本地目录没有它的条目，费率与上下文未知`,
        }));
      if (extra.length) {
        channel.models = [...channel.models, ...extra].sort(compareModels);
        channel.catalogMissing = false;
        channel.catalogNote = "";
        channel.empty = false;
      }
    }
  }

  const pools = Object.fromEntries(groups.map((group) => [group.id, group.members]));
  const allModels = channels.flatMap((channel) => channel.models);
  let freeCount = 0;
  let unpricedCount = 0;
  let enabledCount = 0;
  let hiddenCount = 0;
  for (const model of allModels) {
    if (model.free) freeCount += 1;
    if (model.rate == null) unpricedCount += 1;
    if (!model.badge) enabledCount += 1;
    if (model.hidden) hiddenCount += 1;
  }
  const missingCatalog = channels.filter((channel) => channel.catalogMissing).map((channel) => channel.id);
  const notes = [];
  if (missingCatalog.length) notes.push(`${missingCatalog.join("、")} 的模型清单未在本地缓存中，仅列出 Magpie 已抓取的模型`);
  if (hiddenNote) notes.push(hiddenNote);
  const checkedAt = new Date().toISOString();
  return {
    meta: {
      generatedAt: checkedAt,
      checkedAt,
      cachedAt: "",
      source: "magpie",
      stale: false,
      empty: allModels.length === 0,
      channelCount: channels.length,
      modelCount: allModels.length,
      freeCount,
      unpricedCount,
      enabledCount,
      hiddenCount,
      poolCount: groups.length,
      modelsPending: missingCatalog.length > 0,
      note: notes.join("；"),
      disclaimer: "",
      checkinOnlyNote: "",
      hiddenAvailable,
      poolsAvailable: true,
      partial: missingCatalog.length > 0,
      partialReason: missingCatalog.join("、"),
    },
    channels,
    hiddenModels,
    pools,
    groupLabels: Object.fromEntries(groups.map((group) => [group.id, group.name || group.id])),
  };
}
