import crypto from "node:crypto";
import { readModelKeys, type FleetConfig } from "./config.ts";

export interface DesiredModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  input: string[];
  reasoning: boolean;
  reasoningLevels: string[];
}

export interface DesiredModelsSection {
  available: boolean;
  stale?: boolean;
  error?: string;
  provider?: string;
  baseUrlTemplate?: string;
  apiKey?: string;
  models?: DesiredModel[];
}

export interface DesiredPayload {
  version: string;
  device: string;
  generatedAt: string;
  models: DesiredModelsSection;
  mcp: {
    serverName: string;
    url: string;
    keys: Record<string, string>;
  };
}

interface ModelCacheEntry {
  models: DesiredModel[];
  fetchedAt: number;
}

const VALID_INPUT = new Set(["text", "image"]);

function normalizeInput(raw: any): string[] {
  const candidates: string[] = [];
  const collect = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (typeof item !== "string") continue;
      const lower = item.toLowerCase();
      if (lower === "vision") candidates.push("image");
      else if (VALID_INPUT.has(lower)) candidates.push(lower);
    }
  };
  collect(raw?.input);
  collect(raw?.modalities);
  collect(raw?.modalities?.input);
  collect(raw?.architecture?.input_modalities);
  if (raw?.vision === true || raw?.images === true) candidates.push("image");
  return Array.from(new Set(["text", ...candidates]));
}

function normalizeReasoningLevels(raw: any): string[] {
  const src =
    raw?.reasoning_levels ??
    raw?.supported_reasoning_levels ??
    raw?.reasoningLevels ??
    raw?.efforts;
  if (!Array.isArray(src)) return [];
  const out: string[] = [];
  for (const item of src) {
    const level = typeof item === "string" ? item : item?.effort;
    if (typeof level !== "string") continue;
    const v = level.trim().toLowerCase();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

// Magpie lists Google AI Studio models as `google/models/<id>`; the gateway also
// resolves `google/<id>`, which is what clients expect.
function clientModelId(id: string): string {
  return id.replace(/^([^/]+)\/models\/(.+)$/, "$1/$2");
}

function positiveInt(val: unknown, fallback: number): number {
  const n = typeof val === "number" ? val : typeof val === "string" ? Number(val) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function normalizeMagpieModels(data: any): DesiredModel[] {
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
  const models: DesiredModel[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id.trim()) continue;
    if (item.id.startsWith("group/")) continue;
    const id = clientModelId(item.id.trim());
    if (seen.has(id)) continue;
    seen.add(id);
    const reasoningLevels = normalizeReasoningLevels(item);
    const reasoning =
      typeof item.reasoning === "boolean"
        ? item.reasoning
        : reasoningLevels.some((l) => l !== "none" && l !== "off");
    models.push({
      id,
      name:
        (typeof item.display_name === "string" && item.display_name.trim()) ||
        (typeof item.name === "string" && item.name.trim()) ||
        id,
      contextWindow: positiveInt(
        item.context_window ?? item.contextWindow ?? item.limit?.context,
        128000,
      ),
      maxTokens: positiveInt(
        item.max_output_tokens ?? item.maxTokens ?? item.limit?.output,
        16384,
      ),
      input: normalizeInput(item),
      reasoning,
      reasoningLevels,
    });
  }
  return models;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonicalJson(v)).join(",") + "}";
  }
  return JSON.stringify(value);
}

/**
 * Deterministic order-insensitive sha256 of the desired payload without any secrets.
 */
export function computeDesiredVersion(input: {
  device: string;
  models: DesiredModelsSection;
  mcp: { serverName: string; url: string; keys: Record<string, string> };
}): string {
  const sortedModels = (input.models.models ?? [])
    .map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      input: [...m.input].sort(),
      reasoning: m.reasoning,
      reasoningLevels: [...m.reasoningLevels].sort(),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const canonical = {
    device: input.device,
    models: input.models.available
      ? {
          available: true,
          provider: input.models.provider ?? "magpie",
          baseUrlTemplate: input.models.baseUrlTemplate ?? "",
          models: sortedModels,
        }
      : { available: false },
    mcp: {
      serverName: input.mcp.serverName,
      url: input.mcp.url,
      agents: Object.keys(input.mcp.keys).sort(),
    },
  };
  return crypto.createHash("sha256").update(canonicalJson(canonical)).digest("hex");
}

export class ModelCatalogService {
  private readonly cache = new Map<string, ModelCacheEntry>();

  constructor(private readonly cfg: FleetConfig) {}

  private cacheKey(base: string, apiKey: string): string {
    return crypto.createHash("sha256").update(`${base}\0${apiKey}`).digest("hex");
  }

  async resolveForDevice(device: string, includeSecret = true): Promise<DesiredModelsSection> {
    const mk = readModelKeys(this.cfg.modelKeysFile);
    if (!mk) return { available: false };
    const apiKey = mk.devices[device];
    if (!apiKey) return { available: false };

    const key = this.cacheKey(mk.base, apiKey);
    const cached = this.cache.get(key);
    const now = Date.now();
    const baseUrlTemplate = `${mk.base}/agent/{agent}/v1`;

    if (cached && now - cached.fetchedAt < this.cfg.modelCacheTtlMs) {
      return {
        available: true,
        provider: "magpie",
        baseUrlTemplate,
        ...(includeSecret ? { apiKey } : {}),
        models: cached.models,
      };
    }

    try {
      const res = await fetch(`${mk.base}/v1/models`, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      const models = normalizeMagpieModels(json);
      this.cache.set(key, { models, fetchedAt: now });
      return {
        available: true,
        provider: "magpie",
        baseUrlTemplate,
        ...(includeSecret ? { apiKey } : {}),
        models,
      };
    } catch (err) {
      if (cached) {
        return {
          available: true,
          stale: true,
          provider: "magpie",
          baseUrlTemplate,
          ...(includeSecret ? { apiKey } : {}),
          models: cached.models,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        available: false,
        stale: true,
        error: `Remote model catalog unreachable: ${message}`,
      };
    }
  }
}
