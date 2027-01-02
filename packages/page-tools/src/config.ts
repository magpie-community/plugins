import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PORT = 3432;

export type SearchTierId = "codex" | "perplexity" | "magpie";

export type GeminiToolName =
  | "generate" | "image" | "tts" | "music" | "video" | "analyze" | "decide"
  | "transcribe" | "agent" | "files" | "models" | "voices" | "manage";

export const GEMINI_TOOL_NAMES: GeminiToolName[] = [
  "generate", "image", "tts", "music", "video", "analyze", "decide",
  "transcribe", "agent", "files", "models", "voices", "manage",
];

export const NATIVE_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidNativeProvider(id: string): boolean {
  return NATIVE_PROVIDER_RE.test(id) && !id.includes("..");
}

export interface ToolsConfig {
  image: {
    apiKey: string;
    defaultModel: string;
    defaultSize: string;
    defaultQuality: string;
    timeoutMs: number;
  };
  geminiApi: {
    keySource: "native" | "manual";
    nativeProvider: string;
    gatewayKey: string;
    apiKeys: string[];
    defaultModel: string;
    timeoutMs: number;
    tools: Record<GeminiToolName, boolean>;
  };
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
}

export interface RuntimeEnv {
  port: number;
  dataDir: string;
  configDir?: string;
  geminiApiPath?: string;
  skillsDir: string;
  pageDir: string;
  publicUrl: string;
  magpieLocalUrl: string;
  modelKeysFile: string;
  modelDevice: string;
  mcpToken: string;
}

export interface RuntimeEnvOverrides {
  port?: number;
  configDir?: string;
  magpieLocalUrl?: string;
  publicUrl?: string;
  geminiApiPath?: string;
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
  const dir = path.dirname(tokenFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}
  const token = crypto.randomBytes(32).toString("hex");
  const tmp = `${tokenFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, token + "\n", { mode: 0o600 });
  fs.renameSync(tmp, tokenFile);
  try {
    fs.chmodSync(tokenFile, 0o600);
  } catch {}
  return token;
}

export function loadRuntimeEnv(overrides?: RuntimeEnvOverrides): RuntimeEnv {
  const defaultPageDir = path.resolve(import.meta.dir, "../static");
  // When bound to a Magpie config directory, environment overrides for
  // tokens, page dir, magpie URL, device and API keys are ignored so one
  // Magpie instance cannot leak into another's configuration.
  const bound = Boolean(overrides?.configDir);
  const envOr = (name: string): string => (bound ? "" : (process.env[name] || ""));
  const dataDir = overrides?.configDir
    ? resolveDefaultDataDir(overrides.configDir)
    : (process.env.TOOLS_DATA_DIR || resolveDefaultDataDir());
  const skillsDir = overrides?.configDir
    ? path.join(dataDir, "skills")
    : (process.env.SKILLS_DIR || path.join(dataDir, "skills"));
  const tokenFile = overrides?.configDir
    ? path.join(dataDir, "tools-mcp-token")
    : (process.env.TOOLS_MCP_TOKEN_FILE || path.join(dataDir, "tools-mcp-token"));
  let mcpToken = envOr("TOOLS_MCP_TOKEN").trim();
  if (!mcpToken) {
    try {
      mcpToken = fs.readFileSync(tokenFile, "utf8").trim();
    } catch {}
  }
  const port = overrides?.port ?? Number(process.env.TOOLS_PORT || String(DEFAULT_PORT));
  const cleanUrl = (value: string | undefined, fallback: string) => {
    const cleaned = (value || "").trim().replace(/\/+$/, "");
    return cleaned || fallback;
  };
  const validPublicUrl = (value: string | undefined): string => {
    const cleaned = (value || "").trim().replace(/\/+$/, "");
    if (!cleaned) return "";
    try {
      const u = new URL(cleaned);
      if ((u.protocol === "http:" || u.protocol === "https:") && !u.search && !u.hash) {
        return cleaned;
      }
    } catch {}
    return "";
  };
  const publicUrl =
    validPublicUrl(overrides?.publicUrl) ||
    (overrides?.port !== undefined
      ? `http://127.0.0.1:${port}`
      : validPublicUrl(envOr("TOOLS_PUBLIC_URL")) || `http://127.0.0.1:${port}`);
  return {
    port,
    dataDir,
    configDir: overrides?.configDir,
    skillsDir,
    pageDir: envOr("TOOLS_PAGE_DIR") || defaultPageDir,
    publicUrl,
    magpieLocalUrl: cleanUrl(overrides?.magpieLocalUrl || envOr("MAGPIE_LOCAL_URL"), "http://127.0.0.1:3425"),
    modelKeysFile: overrides?.configDir
      ? path.join(dataDir, "model-keys.json")
      : (process.env.MODEL_KEYS_FILE || path.join(dataDir, "model-keys.json")),
    modelDevice: envOr("TOOLS_MODEL_DEVICE").trim(),
    mcpToken,
    geminiApiPath: (() => {
      const p = (overrides?.geminiApiPath || "").trim();
      if (!p || !path.isAbsolute(p)) return undefined;
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {}
      return undefined;
    })(),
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

export function defaultGeminiTools(): Record<GeminiToolName, boolean> {
  const out = {} as Record<GeminiToolName, boolean>;
  for (const t of GEMINI_TOOL_NAMES) out[t] = t !== "manage";
  return out;
}

export function defaultConfig(): ToolsConfig {
  return {
    image: {
      apiKey: "",
      defaultModel: "",
      defaultSize: "auto",
      defaultQuality: "auto",
      timeoutMs: 180000,
    },
    geminiApi: {
      keySource: "native",
      nativeProvider: "google",
      gatewayKey: "",
      apiKeys: [],
      defaultModel: "",
      timeoutMs: 300000,
      tools: defaultGeminiTools(),
    },
    search: {
      order: ["codex", "perplexity", "magpie"],
      codex: {
        enabled: true,
        baseUrl: "",
        apiKey: "",
        model: "codex/gpt-6.2-sol",
        idleTimeoutMs: 90000,
        totalTimeoutMs: 240000,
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
  };
}

const TIER_IDS: SearchTierId[] = ["codex", "perplexity", "magpie"];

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
    apiKey: str(im.apiKey, d.image.apiKey),
    defaultModel: str(im.defaultModel, d.image.defaultModel),
    defaultSize: str(im.defaultSize, d.image.defaultSize),
    defaultQuality: str(im.defaultQuality, d.image.defaultQuality),
    timeoutMs: num(im.timeoutMs, d.image.timeoutMs, 5000),
  };
  const ga = isPlainObject(src.geminiApi) ? src.geminiApi : {};
  const keySource = str(ga.keySource, d.geminiApi.keySource);
  const rawNativeProvider = str(ga.nativeProvider, d.geminiApi.nativeProvider).trim();
  const nativeProvider = rawNativeProvider && isValidNativeProvider(rawNativeProvider) ? rawNativeProvider : "google";
  const tools = defaultGeminiTools();
  if (isPlainObject(ga.tools)) {
    for (const t of GEMINI_TOOL_NAMES) {
      if (typeof ga.tools[t] === "boolean") tools[t] = ga.tools[t];
    }
  }
  d.geminiApi = {
    keySource: keySource === "manual" ? "manual" : "native",
    nativeProvider,
    gatewayKey: str(ga.gatewayKey, d.geminiApi.gatewayKey),
    apiKeys: Array.isArray(ga.apiKeys) ? ga.apiKeys.filter((x): x is string => typeof x === "string" && Boolean(x.trim())).map((x) => x.trim()) : [],
    defaultModel: str(ga.defaultModel, d.geminiApi.defaultModel),
    timeoutMs: num(ga.timeoutMs, d.geminiApi.timeoutMs, 5000),
    tools,
  };
  return d;
}

function configPath(dataDir: string): string {
  return path.join(dataDir, "config.json");
}

export function loadSettings(dataDir: string): ToolsConfig {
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
    fieldPath === "geminiApi.gatewayKey" ||
    fieldPath === "geminiApi.apiKeys"
  );
}

function mergePatchInto(existing: ToolsConfig, patch: unknown): ToolsConfig {
  const out = JSON.parse(JSON.stringify(existing)) as ToolsConfig;
  if (!isPlainObject(patch)) return out;

  const applyObj = (target: Record<string, any>, src: Record<string, any>, prefix: string) => {
    for (const [k, v] of Object.entries(src)) {
      // JSON.parse makes "__proto__" a key of its own, and target["__proto__"] is every object's prototype
      if (k in target && !Object.hasOwn(target, k)) continue;
      const fp = prefix ? `${prefix}.${k}` : k;
      if (v === undefined) continue;
      if (fp === "geminiApi.nativeProvider") {
        if (typeof v !== "string") {
          throw new Error("geminiApi.nativeProvider must be a string");
        }
        const trimmed = v.trim();
        if (trimmed && !isValidNativeProvider(trimmed)) {
          throw new Error("invalid geminiApi.nativeProvider: must be a single provider id");
        }
        target[k] = trimmed || "google";
        continue;
      }
      if (isSecretField(fp)) {
        if (v === null) continue;
        if (fp === "geminiApi.apiKeys" && Array.isArray(v)) {
          target[k] = v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean);
        } else if (typeof v === "string") {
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

export function saveSettings(patch: unknown, dataDir: string): ToolsConfig {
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

export function sanitizeConfigForUi(
  cfg: ToolsConfig,
  modelKeys: ModelKeysConfig | null,
  modelDevice = "",
  envBound = false,
) {
  const inheritedKey = pickInheritedModelKey(modelKeys, modelDevice);
  const codexKey = cfg.search.codex.apiKey;
  return {
    image: {
      defaultModel: cfg.image.defaultModel,
      defaultSize: cfg.image.defaultSize,
      defaultQuality: cfg.image.defaultQuality,
      timeoutMs: cfg.image.timeoutMs,
      ...previewKey(cfg.image.apiKey),
    },
    geminiApi: {
      keySource: cfg.geminiApi.keySource,
      nativeProvider: cfg.geminiApi.nativeProvider,
      hasGatewayKey: Boolean(cfg.geminiApi.gatewayKey),
      gatewayKeyPreview: cfg.geminiApi.gatewayKey ? maskSecret(cfg.geminiApi.gatewayKey) : "",
      manualKeyCount: cfg.geminiApi.apiKeys.length,
      defaultModel: cfg.geminiApi.defaultModel,
      timeoutMs: cfg.geminiApi.timeoutMs,
      tools: { ...cfg.geminiApi.tools },
    },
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
      perplexity: {
        enabled: cfg.search.perplexity.enabled,
        baseUrl: cfg.search.perplexity.baseUrl,
        defaultContextSize: cfg.search.perplexity.defaultContextSize,
        defaultMaxResults: cfg.search.perplexity.defaultMaxResults,
        timeoutMs: cfg.search.perplexity.timeoutMs,
        ...previewKey(cfg.search.perplexity.apiKey),
        inheritedFromEnv: !envBound && !cfg.search.perplexity.apiKey && Boolean(process.env.PERPLEXITY_API_KEY),
      },
      magpie: { ...cfg.search.magpie },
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

export function collectConfiguredKeyLiterals(cfg?: ToolsConfig, env?: RuntimeEnv): string[] {
  const literals: string[] = [];
  const c = cfg || (env ? loadSettings(env.dataDir) : null);
  if (c) {
    for (const k of [
      c.search.codex.apiKey,
      c.search.perplexity.apiKey,
      c.image.apiKey,
      c.geminiApi.gatewayKey,
      ...c.geminiApi.apiKeys,
    ]) {
      if (k && k.length >= 6) literals.push(k);
    }
  }
  if (process.env.PERPLEXITY_API_KEY && process.env.PERPLEXITY_API_KEY.length >= 6) {
    literals.push(process.env.PERPLEXITY_API_KEY);
  }
  if (env) {
    try {
      const mk = readModelKeys(env.modelKeysFile);
      if (mk) {
        for (const v of Object.values(mk.devices)) {
          if (v && v.length >= 6) literals.push(v);
        }
        if (mk.defaultKey && mk.defaultKey.length >= 6) literals.push(mk.defaultKey);
        if (mk.reader && mk.reader.length >= 6) literals.push(mk.reader);
      }
    } catch {}
  }
  return literals;
}

export function scrubSecrets(
  text: string,
  extraLiterals: string[] = [],
  env?: RuntimeEnv,
): string {
  if (!text) return text;
  let out = String(text);
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m) => (m.toLowerCase().startsWith("bearer ") ? "Bearer ***" : "***"));
  }
  for (const lit of [...extraLiterals, ...collectConfiguredKeyLiterals(undefined, env)]) {
    if (lit && lit.length >= 6) {
      out = out.split(lit).join("***");
    }
  }
  return out;
}
