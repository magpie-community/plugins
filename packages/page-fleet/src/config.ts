import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PORT = 3431;

export const DEFAULT_AGENTS = [
  "claude",
  "claude-desktop",
  "cursor",
  "zed",
  "codex",
  "pi",
  "dsh",
  "antigravity",
  "devin",
] as const;

export const DEVICE_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const AGENT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
// Library server name ("github") or server/tool pair ("github/create_issue").
export const MCP_SERVER_ENTRY_RE = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)?$/;

export function parseMcpServers(input: string | string[] | undefined): string[] {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : [];
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean) continue;
    if (!MCP_SERVER_ENTRY_RE.test(clean)) {
      throw new Error(`Invalid MCP allow-list entry: ${clean}`);
    }
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

export interface FleetConfig {
  port: number;
  listenLan: boolean;
  dbPath: string;
  adminSockPath: string;
  pageDir: string;
  fleetPublicUrl: string;
  magpieLocalUrl: string;
  magpiePublicUrl: string;
  mcpServers: string[];
  tlsCertFile?: string;
  tlsKeyFile?: string;
  adminKeyFile: string;
  modelKeysFile: string;
  pollIntervalMs: number;
  modelCacheTtlMs: number;
}

export interface ModelKeysConfig {
  base: string;
  reader?: string;
  defaultKey?: string;
  devices: Record<string, string>;
}

export function resolveDefaultDataDir(configDir?: string): string {
  if (configDir) return path.join(configDir, "plugin-data", "page-fleet");
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdg, "magpie", "plugin-data", "page-fleet");
}

export function loadConfig(overrides?: {
  port?: number;
  listenLan?: boolean;
  configDir?: string;
  magpieLocalUrl?: string;
  magpiePublicUrl?: string;
  fleetPublicUrl?: string;
  mcpServers?: string | string[];
  tlsCertFile?: string;
  tlsKeyFile?: string;
}): FleetConfig {
  const dataDir = process.env.FLEET_DATA_DIR || resolveDefaultDataDir(overrides?.configDir);
  const defaultPageDir = path.resolve(import.meta.dir, "../static");
  const port = overrides?.port ?? Number(process.env.FLEET_PORT || String(DEFAULT_PORT));
  const listenLan = overrides?.listenLan ?? process.env.FLEET_LISTEN_LAN === "1";
  const cleanUrl = (value: string | undefined, fallback: string) => {
    const cleaned = (value || "").trim().replace(/\/+$/, "");
    return cleaned || fallback;
  };
  const mcpServers = parseMcpServers(
    overrides?.mcpServers !== undefined ? overrides.mcpServers : process.env.FLEET_MCP_SERVERS,
  );
  const tlsCertFile = overrides?.tlsCertFile || process.env.FLEET_TLS_CERT_FILE || undefined;
  const tlsKeyFile = overrides?.tlsKeyFile || process.env.FLEET_TLS_KEY_FILE || undefined;
  return {
    port,
    listenLan,
    dbPath: process.env.FLEET_DB || path.join(dataDir, "fleet.db"),
    adminSockPath: process.env.FLEET_ADMIN_SOCK || path.join(dataDir, "admin.sock"),
    pageDir: process.env.FLEET_PAGE_DIR || defaultPageDir,
    fleetPublicUrl: cleanUrl(overrides?.fleetPublicUrl || process.env.FLEET_PUBLIC_URL, `http://127.0.0.1:${port}`),
    magpieLocalUrl: cleanUrl(overrides?.magpieLocalUrl || process.env.MAGPIE_LOCAL_URL, "http://127.0.0.1:3425"),
    magpiePublicUrl: cleanUrl(overrides?.magpiePublicUrl || process.env.MAGPIE_PUBLIC_URL, "http://127.0.0.1:3425"),
    mcpServers,
    tlsCertFile,
    tlsKeyFile,
    adminKeyFile: process.env.MAGPIE_ADMIN_KEY_FILE || path.join(dataDir, "magpie-admin-key"),
    modelKeysFile: process.env.MODEL_KEYS_FILE || path.join(dataDir, "model-keys.json"),
    pollIntervalMs: Number(process.env.LEDGER_POLL_MS || "60000"),
    modelCacheTtlMs: Number(process.env.MODEL_CACHE_TTL_MS || String(5 * 60 * 1000)),
  };
}

export function readAdminKey(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const raw = fs.readFileSync(filePath, "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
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
