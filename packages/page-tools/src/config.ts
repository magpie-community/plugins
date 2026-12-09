import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PORT = 3432;

export type SearchTierId = "codex" | "agy" | "perplexity" | "magpie";

export interface ToolsConfig {
  search: {
    order: SearchTierId[];
    codex: {
      enabled: boolean;
      baseUrl: string;
      apiKey: string;
      model: string;
      idleTimeoutMs: number;
      totalTimeoutMs: number;
    };
    agy: {
      enabled: boolean;
      minIntervalSec: number;
      maxPerHour: number;
      timeoutMs: number;
      cooldownMinutesOn429: number;
    };
    perplexity: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      defaultContextSize: "low" | "medium" | "high";
      defaultMaxResults: number;
      timeoutMs: number;
    };
    magpie: {
      enabled: boolean;
      useLocal: boolean;
      useRemoteFallback: boolean;
      timeoutMs: number;
    };
  };
  image: {
    baseUrl: string;
    apiKey: string;
    defaultModel: string;
    defaultSize: string;
    defaultQuality: string;
    timeoutMs: number;
  };
  geminiApi: {
    apiKeys: string[];
    defaultModel: string;
    timeoutMs: number;
  };
}

export interface RuntimeEnv {
  port: number;
  dataDir: string;
  skillsDir: string;
  pageDir: string;
  publicUrl: string;
  magpieLocalUrl: string;
  modelKeysFile: string;
  modelDevice: string;
  mcpToken: string;
}

export function resolveDefaultDataDir(configDir?: string): string {
  if (configDir) return path.join(configDir, "plugin-data", "page-tools");
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdg, "magpie", "plugin-data", "page-tools");
}

export function ensureMcpToken(tokenFile: string): string {
  try {
    const existing = fs.readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {}
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(32).toString("hex");
  const tmp = `${tokenFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, token + "\n", { mode: 0o600 });
  fs.renameSync(tmp, tokenFile);
  try {
    fs.chmodSync(tokenFile, 0o600);
  } catch {}
  return token;
}

export function loadRuntimeEnv(overrides?: { port?: number; configDir?: string }): RuntimeEnv {
  const defaultPageDir = path.resolve(import.meta.dir, "../static");
  const dataDir = process.env.TOOLS_DATA_DIR || resolveDefaultDataDir(overrides?.configDir);
  const skillsDir = process.env.SKILLS_DIR || path.join(dataDir, "skills");
  const tokenFile = process.env.TOOLS_MCP_TOKEN_FILE || path.join(dataDir, "tools-mcp-token");
  let mcpToken = (process.env.TOOLS_MCP_TOKEN || "").trim();
  if (!mcpToken) {
    try {
      mcpToken = fs.readFileSync(tokenFile, "utf8").trim();
    } catch {}
  }
  const port = overrides?.port ?? Number(process.env.TOOLS_PORT || String(DEFAULT_PORT));
  return {
    port,
    dataDir,
    skillsDir,
    pageDir: process.env.TOOLS_PAGE_DIR || defaultPageDir,
    publicUrl: (process.env.TOOLS_PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, ""),
    magpieLocalUrl: (process.env.MAGPIE_LOCAL_URL || "http://127.0.0.1:3425").replace(/\/+$/, ""),
    modelKeysFile: process.env.MODEL_KEYS_FILE || path.join(dataDir, "model-keys.json"),
    modelDevice: (process.env.TOOLS_MODEL_DEVICE || "").trim(),
    mcpToken,
  };
}

export interface ModelKeysConfig {
  base: string;
  reader?: string;
  defaultKey?: string;
  devices: Record<string, string>;
}

export function readModelKeys(filePath: string): ModelKeysConfig | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const base = typeof parsed.base === "string" ? parsed.base.trim().replace(/\/+$/, "") : "";
    if (!base) return null;
    const reader = typeof parsed.reader === "string" && parsed.reader.trim() ? parsed.reader.trim() : undefined;
    const defaultKey =
      typeof parsed.defaultKey === "string" && parsed.defaultKey.trim() ? parsed.defaultKey.trim() : undefined;
    const devices: Record<string, string> = {};
    if (parsed.devices && typeof parsed.devices === "object" && !Array.isArray(parsed.devices)) {
      for (const [k, v] of Object.entries(parsed.devices)) {
        if (typeof v === "string" && v.trim()) {
          devices[k] = v.trim();
        }
      }
    }
    return { base, reader, defaultKey, devices };
  } catch {
    return null;
  }
}

export function pickInheritedModelKey(mk: ModelKeysConfig | null, preferredDevice?: string): string {
  if (!mk) return "";
  if (preferredDevice && mk.devices[preferredDevice]) return mk.devices[preferredDevice];
  if (mk.defaultKey) return mk.defaultKey;
  if (mk.devices.server) return mk.devices.server;
  const first = Object.values(mk.devices)[0];
  return first || "";
}

export function defaultConfig(): ToolsConfig {
  return {
    search: {
      order: ["codex", "agy", "perplexity", "magpie"],
      codex: {
        enabled: true,
        baseUrl: "",
        apiKey: "",
        model: "codex/gpt-6.2-sol",
        idleTimeoutMs: 90000,
        totalTimeoutMs: 240000,
      },
      agy: {
        enabled: true,
        minIntervalSec: 0,
        maxPerHour: 30,
        timeoutMs: 60000,
        cooldownMinutesOn429: 30,
      },
      perplexity: {
        enabled: true,
        apiKey: "",
        baseUrl: "https://api.perplexity.ai",
        defaultContextSize: "low",
        defaultMaxResults: 8,
        timeoutMs: 120000,
      },
      magpie: {
        enabled: true,
        useLocal: true,
        useRemoteFallback: false,
        timeoutMs: 45000,
      },
    },
    image: {
      baseUrl: "",
      apiKey: "",
      defaultModel: "codex/gpt-image-2",
      defaultSize: "1024x1024",
      defaultQuality: "auto",
      timeoutMs: 180000,
    },
    geminiApi: {
      apiKeys: [],
      defaultModel: "",
      timeoutMs: 240000,
    },
  };
}

const TIER_IDS: SearchTierId[] = ["codex", "agy", "perplexity", "magpie"];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function num(v: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

function str(v: unknown, fallback: string): string {
  return typeof v === "string" ? v : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function strArr(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
}

export function normalizeConfig(raw: unknown): ToolsConfig {
  const d = defaultConfig();
  if (!isPlainObject(raw)) return d;
  const src = raw as Record<string, any>;
  const s = isPlainObject(src.search) ? src.search : {};
  if (Array.isArray(s.order)) {
    const order = s.order.filter((x: unknown): x is SearchTierId => TIER_IDS.includes(x as SearchTierId));
    for (const t of TIER_IDS) {
      if (!order.includes(t)) order.push(t);
    }
    if (order.length === TIER_IDS.length) d.search.order = order;
  }
  const cx = isPlainObject(s.codex) ? s.codex : {};
  d.search.codex = {
    enabled: bool(cx.enabled, d.search.codex.enabled),
    baseUrl: str(cx.baseUrl, d.search.codex.baseUrl).replace(/\/+$/, ""),
    apiKey: str(cx.apiKey, d.search.codex.apiKey),
    model: str(cx.model, d.search.codex.model),
    idleTimeoutMs: num(cx.idleTimeoutMs, d.search.codex.idleTimeoutMs, 1000),
    totalTimeoutMs: num(cx.totalTimeoutMs, d.search.codex.totalTimeoutMs, 1000),
  };
  const agy = isPlainObject(s.agy) ? s.agy : {};
  d.search.agy = {
    enabled: bool(agy.enabled, d.search.agy.enabled),
    minIntervalSec: num(agy.minIntervalSec, d.search.agy.minIntervalSec, 0, 3600),
    maxPerHour: num(agy.maxPerHour, d.search.agy.maxPerHour, 1, 500),
    timeoutMs: num(agy.timeoutMs, d.search.agy.timeoutMs, 5000),
    cooldownMinutesOn429: num(agy.cooldownMinutesOn429, d.search.agy.cooldownMinutesOn429, 1, 24 * 60),
  };
  const px = isPlainObject(s.perplexity) ? s.perplexity : {};
  const ctx = str(px.defaultContextSize, d.search.perplexity.defaultContextSize);
  d.search.perplexity = {
    enabled: bool(px.enabled, d.search.perplexity.enabled),
    apiKey: str(px.apiKey, d.search.perplexity.apiKey),
    baseUrl: str(px.baseUrl, d.search.perplexity.baseUrl).replace(/\/+$/, "") || d.search.perplexity.baseUrl,
    defaultContextSize: (["low", "medium", "high"].includes(ctx) ? ctx : "low") as "low" | "medium" | "high",
    defaultMaxResults: num(px.defaultMaxResults, d.search.perplexity.defaultMaxResults, 1, 20),
    timeoutMs: num(px.timeoutMs, d.search.perplexity.timeoutMs, 5000),
  };
  const mg = isPlainObject(s.magpie) ? s.magpie : {};
  d.search.magpie = {
    enabled: bool(mg.enabled, d.search.magpie.enabled),
    useLocal: bool(mg.useLocal, d.search.magpie.useLocal),
    useRemoteFallback: bool(mg.useRemoteFallback, d.search.magpie.useRemoteFallback),
    timeoutMs: num(mg.timeoutMs, d.search.magpie.timeoutMs, 5000),
  };
  const im = isPlainObject(src.image) ? src.image : {};
  d.image = {
    baseUrl: str(im.baseUrl, d.image.baseUrl).replace(/\/+$/, ""),
    apiKey: str(im.apiKey, d.image.apiKey),
    defaultModel: str(im.defaultModel, d.image.defaultModel),
    defaultSize: str(im.defaultSize, d.image.defaultSize),
    defaultQuality: str(im.defaultQuality, d.image.defaultQuality),
    timeoutMs: num(im.timeoutMs, d.image.timeoutMs, 5000),
  };
  const ga = isPlainObject(src.geminiApi) ? src.geminiApi : {};
  d.geminiApi = {
    apiKeys: strArr(ga.apiKeys),
    defaultModel: str(ga.defaultModel, d.geminiApi.defaultModel),
    timeoutMs: num(ga.timeoutMs, d.geminiApi.timeoutMs, 10000),
  };
  return d;
}

function configPath(dataDir: string): string {
  return path.join(dataDir, "config.json");
}

export function loadSettings(dataDir = loadRuntimeEnv().dataDir): ToolsConfig {
  try {
    const raw = fs.readFileSync(configPath(dataDir), "utf8");
    return normalizeConfig(JSON.parse(raw));
  } catch {
    return defaultConfig();
  }
}

function atomicWrite0600(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
}

function isSecretField(fieldPath: string): boolean {
  return (
    fieldPath === "search.codex.apiKey" ||
    fieldPath === "search.perplexity.apiKey" ||
    fieldPath === "image.apiKey" ||
    fieldPath === "geminiApi.apiKeys"
  );
}

function mergePatchInto(existing: ToolsConfig, patch: unknown): ToolsConfig {
  const out = JSON.parse(JSON.stringify(existing)) as ToolsConfig;
  if (!isPlainObject(patch)) return out;

  const ga = (patch as Record<string, any>).geminiApi;
  if (isPlainObject(ga) && Array.isArray(ga.apiKeysAdd)) {
    for (const k of strArr(ga.apiKeysAdd)) {
      if (!out.geminiApi.apiKeys.includes(k)) out.geminiApi.apiKeys.push(k);
    }
    delete ga.apiKeysAdd;
  }

  const applyObj = (target: Record<string, any>, src: Record<string, any>, prefix: string) => {
    for (const [k, v] of Object.entries(src)) {
      const fp = prefix ? `${prefix}.${k}` : k;
      if (v === undefined) continue;
      if (isSecretField(fp)) {
        if (v === null) continue;
        if (fp === "geminiApi.apiKeys") {
          if (Array.isArray(v)) {
            target[k] = strArr(v);
          }
          continue;
        }
        if (typeof v === "string") {
          target[k] = v;
        }
        continue;
      }
      if (isPlainObject(v) && isPlainObject(target[k])) {
        applyObj(target[k], v, fp);
      } else if (Array.isArray(v)) {
        target[k] = fp === "search.order"
          ? v.filter((x): x is SearchTierId => TIER_IDS.includes(x as SearchTierId))
          : v.slice();
      } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        target[k] = v;
      }
    }
  };
  applyObj(out as unknown as Record<string, any>, patch, "");
  return normalizeConfig(out);
}

export function saveSettings(patch: unknown, dataDir = loadRuntimeEnv().dataDir): ToolsConfig {
  const existing = loadSettings(dataDir);
  const merged = mergePatchInto(existing, patch);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dataDir, 0o700);
  } catch {}
  atomicWrite0600(configPath(dataDir), JSON.stringify(merged, null, 2) + "\n");
  return merged;
}

export function maskSecret(s: string): string {
  if (!s) return "";
  if (s.length <= 10) return "***";
  return `${s.slice(0, 4)}…${s.slice(-3)}`;
}

function previewKey(s: string): { hasApiKey: boolean; preview: string } {
  return { hasApiKey: Boolean(s), preview: s ? maskSecret(s) : "" };
}

export function sanitizeConfigForUi(cfg: ToolsConfig, modelKeys: ModelKeysConfig | null) {
  const env = loadRuntimeEnv();
  const inheritedKey = pickInheritedModelKey(modelKeys, env.modelDevice);
  const codexKey = cfg.search.codex.apiKey;
  const imageKey = cfg.image.apiKey;
  const geminiKeys = cfg.geminiApi.apiKeys.length > 0
    ? cfg.geminiApi.apiKeys
    : (process.env.GEMINI_API_KEY ? [process.env.GEMINI_API_KEY] : []);
  return {
    search: {
      order: cfg.search.order,
      codex: {
        enabled: cfg.search.codex.enabled,
        baseUrl: cfg.search.codex.baseUrl,
        model: cfg.search.codex.model,
        idleTimeoutMs: cfg.search.codex.idleTimeoutMs,
        totalTimeoutMs: cfg.search.codex.totalTimeoutMs,
        ...previewKey(codexKey),
        inheritedFromModelKeys: !codexKey && Boolean(inheritedKey),
        effectiveBaseUrl: cfg.search.codex.baseUrl || modelKeys?.base || "",
      },
      agy: { ...cfg.search.agy },
      perplexity: {
        enabled: cfg.search.perplexity.enabled,
        baseUrl: cfg.search.perplexity.baseUrl,
        defaultContextSize: cfg.search.perplexity.defaultContextSize,
        defaultMaxResults: cfg.search.perplexity.defaultMaxResults,
        timeoutMs: cfg.search.perplexity.timeoutMs,
        ...previewKey(cfg.search.perplexity.apiKey),
        inheritedFromEnv: !cfg.search.perplexity.apiKey && Boolean(process.env.PERPLEXITY_API_KEY),
      },
      magpie: { ...cfg.search.magpie },
    },
    image: {
      baseUrl: cfg.image.baseUrl,
      defaultModel: cfg.image.defaultModel,
      defaultSize: cfg.image.defaultSize,
      defaultQuality: cfg.image.defaultQuality,
      timeoutMs: cfg.image.timeoutMs,
      ...previewKey(imageKey),
      inheritedFromModelKeys: !imageKey && Boolean(inheritedKey),
      effectiveBaseUrl: cfg.image.baseUrl || modelKeys?.base || "",
    },
    geminiApi: {
      defaultModel: cfg.geminiApi.defaultModel,
      timeoutMs: cfg.geminiApi.timeoutMs,
      keyCount: geminiKeys.length,
      keyPreviews: geminiKeys.map((k) => maskSecret(k)),
      inheritedFromEnv: cfg.geminiApi.apiKeys.length === 0 && Boolean(process.env.GEMINI_API_KEY),
    },
    modelKeys: {
      present: Boolean(modelKeys),
      base: modelKeys?.base || "",
      devices: modelKeys ? Object.keys(modelKeys.devices) : [],
    },
  };
}

export function resolveRemoteGateway(
  overrideBase: string | undefined,
  overrideKey: string | undefined,
  modelKeysFile: string,
  preferredDevice?: string,
): { base: string; key: string; keySource: "override" | "model-keys" | "none" } {
  const mk = readModelKeys(modelKeysFile);
  let base = (overrideBase || "").trim() || mk?.base || "";
  base = base.replace(/\/+$/, "");
  base = base.replace(/\/agent\/[^/]+\/v1$/i, "");
  base = base.replace(/\/v1$/i, "");
  const key = (overrideKey || "").trim() || pickInheritedModelKey(mk, preferredDevice);
  return {
    base,
    key,
    keySource: overrideKey?.trim() ? "override" : key ? "model-keys" : "none",
  };
}

export function endpoint(base: string, p: string): string {
  const b = base.replace(/\/+$/, "");
  const pp = p.startsWith("/") ? p : `/${p}`;
  return `${b}${pp}`;
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_\-]{6,}/g,
  /pplx-[A-Za-z0-9_\-]{4,}/g,
  /AIza[A-Za-z0-9_\-]{6,}/g,
  /AQ\.[A-Za-z0-9_\-]{4,}/g,
  /Bearer\s+[A-Za-z0-9_\-\.]{6,}/gi,
];

export function collectConfiguredKeyLiterals(cfg?: ToolsConfig): string[] {
  const literals: string[] = [];
  const c = cfg || loadSettings();
  for (const k of [
    c.search.codex.apiKey,
    c.search.perplexity.apiKey,
    c.image.apiKey,
    ...c.geminiApi.apiKeys,
  ]) {
    if (k && k.length >= 6) literals.push(k);
  }
  if (process.env.PERPLEXITY_API_KEY && process.env.PERPLEXITY_API_KEY.length >= 6) {
    literals.push(process.env.PERPLEXITY_API_KEY);
  }
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.length >= 6) {
    literals.push(process.env.GEMINI_API_KEY);
  }
  try {
    const mk = readModelKeys(loadRuntimeEnv().modelKeysFile);
    if (mk) {
      for (const v of Object.values(mk.devices)) {
        if (v && v.length >= 6) literals.push(v);
      }
      if (mk.defaultKey && mk.defaultKey.length >= 6) literals.push(mk.defaultKey);
      if (mk.reader && mk.reader.length >= 6) literals.push(mk.reader);
    }
  } catch {}
  return literals;
}

export function scrubSecrets(text: string, extraLiterals: string[] = []): string {
  if (!text) return text;
  let out = String(text);
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m) => (m.toLowerCase().startsWith("bearer ") ? "Bearer ***" : "***"));
  }
  for (const lit of [...extraLiterals, ...collectConfiguredKeyLiterals()]) {
    if (lit && lit.length >= 6) {
      out = out.split(lit).join("***");
    }
  }
  return out;
}
