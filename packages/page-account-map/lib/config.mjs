import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PORT = 3507;

export const SUPPORTED_CURRENCIES = ["USD", "CNY", "EUR", "GBP", "JPY", "HKD", "TRY"];

export const CURRENCY_SYMBOLS = {
  USD: "$",
  CNY: "¥",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  HKD: "HK$",
  TRY: "₺",
};

export const DEFAULT_RATES_TO_CNY = {
  CNY: 1,
  USD: 7.2,
  EUR: 7.8,
  GBP: 9.1,
  JPY: 0.048,
  HKD: 0.92,
  TRY: 0.135,
};

export function resolveMagpieConfigDir(pluginRoot, optionsConfigDir) {
  if (optionsConfigDir && typeof optionsConfigDir === "string" && optionsConfigDir.trim()) {
    return path.resolve(optionsConfigDir.trim());
  }
  if (process.env.MAGPIE_CONFIG_DIR) return process.env.MAGPIE_CONFIG_DIR;
  try {
    const cwd = process.cwd();
    if (
      cwd !== pluginRoot &&
      (existsSync(path.join(cwd, "usage.jsonl")) ||
        existsSync(path.join(cwd, "plugins.json")) ||
        existsSync(path.join(cwd, "providers.json")))
    ) {
      return cwd;
    }
  } catch {
    // ignore cwd errors
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, "magpie");
  return path.join(os.homedir(), ".config", "magpie");
}

export function resolveGatewayUrl(optionsGateway) {
  const candidates = [];
  const push = (v) => {
    const text = String(v || "").trim().replace(/\/+$/, "");
    if (text && /^https?:\/\//i.test(text) && !candidates.includes(text)) {
      candidates.push(text);
    }
  };
  push(optionsGateway);
  push(process.env.GATEWAY);
  push(process.env.MAGPIE_GATEWAY);
  if (process.env.MAGPIE_ADDR) {
    const addr = String(process.env.MAGPIE_ADDR)
      .trim()
      .replace(/^(0\.0\.0\.0|\[::\])(:|$)/, "127.0.0.1$2");
    if (/^(\[[0-9a-f:.]+\]|[\w.-]+):\d+$/i.test(addr)) {
      push("http://" + addr);
    }
  }
  push("http://127.0.0.1:3425");
  return candidates[0];
}

export function pluginDataDir(configDir) {
  return path.join(configDir, "magpie-account-map");
}

export async function readJsonFile(filePath, fallback = null) {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

const writeQueues = new Map();

export function writeJsonAtomic(filePath, data) {
  const run = async () => {
    const dir = path.dirname(filePath);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    await rename(tmp, filePath);
  };
  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev.then(run, run);
  writeQueues.set(filePath, next.catch(() => {}));
  return next;
}
