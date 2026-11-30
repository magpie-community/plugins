import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_CONFIG = {
  warn_ratio: 0.75,
  comfort_tokens: 300000,
  model_limits: {
    "claude-sonnet-4-5-1m": 1000000,
    "claude-opus-4-1m": 1000000,
    claude: 200000,
    "gpt-5": 400000,
    "gpt-4.1": 1000000,
    "gpt-4o": 128000,
    o3: 200000,
    o4: 200000,
    codex: 400000,
    gemini: 1000000,
    deepseek: 128000,
    "glm-4": 128000,
    "glm-5": 200000,
    glm: 200000,
    kimi: 256000,
    qwen: 256000,
    default: 200000,
  },
};

/**
 * 尊重测试/CI 沙箱里的 HOME 覆盖，避免 Windows 下 USERPROFILE 击穿隔离。
 */
export function resolveHomeDir() {
  if (process.env.HOME && process.env.HOME.trim()) {
    return process.env.HOME.trim();
  }
  return homedir();
}

export function getMagpieConfigDir() {
  const override = (process.env.MAGPIE_CONFIG_DIR || "").trim();
  if (override) return override;
  return join(resolveHomeDir(), ".config", "magpie");
}

export function getPluginStateDir() {
  const override = (process.env.MAGPIE_CONTEXT_STATE_DIR || "").trim();
  if (override) return override;
  return join(getMagpieConfigDir(), "context-window");
}

export function getAntigravityAppDataDir() {
  const envDir = (process.env.ANTIGRAVITY_APP_DATA_DIR || "").trim();
  if (envDir) return envDir;
  const home = resolveHomeDir();
  for (const product of ["antigravity", "antigravity-ide", "antigravity-cli"]) {
    const candidate = join(home, ".gemini", product);
    if (existsSync(join(candidate, "brain"))) return candidate;
  }
  return join(home, ".gemini", "antigravity");
}

export function getAntigravityBrainDir() {
  const override = (process.env.ANTIGRAVITY_BRAIN_DIR || "").trim();
  if (override) return override;
  return join(getAntigravityAppDataDir(), "brain");
}

export function getAntigravityActiveStatePath() {
  const override = (process.env.ANTIGRAVITY_ACTIVE_STATE || "").trim();
  if (override) return override;
  return join(getAntigravityAppDataDir(), "plugin_data", "context-window", "active_state.json");
}

function mergeValidModelLimits(target, source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return;
  for (const [k, v] of Object.entries(source)) {
    if (!k || typeof v === "boolean" || typeof v === "object" || v === null) continue;
    if (typeof v === "string" && !v.trim()) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) {
      target[k] = Math.round(n);
    }
  }
}

export function loadConfig(pluginRoot, optionsOverride = null) {
  const cfg = {
    ...DEFAULT_CONFIG,
    model_limits: { ...DEFAULT_CONFIG.model_limits },
  };
  try {
    const cfgPath = join(pluginRoot, "config.json");
    if (existsSync(cfgPath)) {
      const parsed = JSON.parse(readFileSync(cfgPath, "utf-8"));
      if (parsed && typeof parsed === "object") {
        const wr = Number(parsed.warn_ratio);
        if (typeof parsed.warn_ratio !== "boolean" && Number.isFinite(wr) && wr > 0 && wr <= 1) {
          cfg.warn_ratio = wr;
        }
        const ct = Number(parsed.comfort_tokens);
        if (typeof parsed.comfort_tokens !== "boolean" && Number.isFinite(ct) && ct > 0) {
          cfg.comfort_tokens = Math.round(ct);
        }
        mergeValidModelLimits(cfg.model_limits, parsed.model_limits);
      }
    }
  } catch {
    // 损坏配置回退默认值
  }
  if (optionsOverride && typeof optionsOverride === "object") {
    const wr = Number(optionsOverride.warn_ratio);
    if (typeof optionsOverride.warn_ratio !== "boolean" && Number.isFinite(wr) && wr > 0 && wr <= 1) {
      cfg.warn_ratio = wr;
    }
    const ct = Number(optionsOverride.comfort_tokens);
    if (typeof optionsOverride.comfort_tokens !== "boolean" && Number.isFinite(ct) && ct > 0) {
      cfg.comfort_tokens = Math.round(ct);
    }
    mergeValidModelLimits(cfg.model_limits, optionsOverride.model_limits);
  }
  return cfg;
}

export function resolveModelLimit(modelName, cfg, overrideLimit = 0) {
  const ov = Number(overrideLimit);
  if (Number.isFinite(ov) && ov > 0) return Math.round(ov);
  const lower = String(modelName || "").toLowerCase();
  const limits = cfg?.model_limits || DEFAULT_CONFIG.model_limits;
  // 按 key 长度降序匹配，避免短前缀（如 claude / glm）抢先命中
  const entries = Object.entries(limits)
    .filter(([k]) => k !== "default")
    .sort((a, b) => b[0].length - a[0].length);
  for (const [k, v] of entries) {
    if (lower.includes(k.toLowerCase())) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return Math.round(n);
    }
  }
  const def = Number(limits.default);
  return Number.isFinite(def) && def > 0 ? Math.round(def) : 200000;
}
