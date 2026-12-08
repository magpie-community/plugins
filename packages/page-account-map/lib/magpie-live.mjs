import path from "node:path";
import { readJsonFile } from "./config.mjs";

/**
 * 读取本机 Magpie 实时账号与额度信息：
 * 1. 请求回环网关 /v1/magpie/quotas 获取实时 5h / 7d / pool 额度与重置时间。
 * 2. 只读 providers.json 中的 accountNames（别名）和 pool 顺序，绝不读取任何密钥/token。
 */
export async function readMagpieLive({ gatewayUrl, configDir, gatewayKey = "" }) {
  const [quotasResult, aliasesResult] = await Promise.all([
    fetchGatewayQuotas(gatewayUrl, gatewayKey),
    readProviderAliases(configDir),
  ]);

  const aliasMap = aliasesResult.aliasMap;
  const rawList = quotasResult.items || [];
  const accounts = rawList.map((item) => {
    const provider = String(item.provider || "").trim();
    const user = String(item.user || "").trim();
    const lookupKey = `${provider.toLowerCase()}::${user.toLowerCase()}`;
    const alias = String(item.alias || aliasMap.get(lookupKey) || "").trim();
    const windows = Array.isArray(item.windows)
      ? item.windows.map((w) => ({
          name: String(w.name || ""),
          pool: String(w.pool || ""),
          used: typeof w.used === "number" ? w.used : null,
          remaining: typeof w.remaining === "number" ? w.remaining : null,
          resetsAt: w.resetsAt || null,
          notReadSince: w.notReadSince || null,
        }))
      : [];

    return {
      provider,
      providerName: String(item.name || provider),
      kind: String(item.kind || "subscription"),
      user,
      alias,
      plan: String(item.plan || ""),
      active: Boolean(item.active),
      on: item.on !== false,
      asOf: item.asOf || null,
      readAt: item.readAt || null,
      readError: item.readError || null,
      windows,
    };
  });

  return {
    connected: quotasResult.ok,
    gatewayUrl,
    fetchedAt: new Date().toISOString(),
    error: quotasResult.error || null,
    accounts,
  };
}

async function fetchGatewayQuotas(gatewayUrl, gatewayKey) {
  const url = `${String(gatewayUrl || "http://127.0.0.1:3425").replace(/\/+$/, "")}/v1/magpie/quotas`;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers = {};
      if (gatewayKey) headers.Authorization = `Bearer ${gatewayKey}`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const data = await res.json();
      const items = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
      return { ok: true, items };
    } catch (err) {
      lastError = String(err?.message || err);
    }
  }
  return { ok: false, items: [], error: lastError };
}

async function readProviderAliases(configDir) {
  const aliasMap = new Map();
  if (!configDir) return { aliasMap };
  const providersPath = path.join(configDir, "providers.json");
  const data = await readJsonFile(providersPath, null);
  const providers = Array.isArray(data?.providers) ? data.providers : [];
  for (const p of providers) {
    const pid = String(p?.id || p?.name || "").trim().toLowerCase();
    const names = p?.accountNames;
    if (!pid || !names || typeof names !== "object") continue;
    for (const [acctKey, aliasVal] of Object.entries(names)) {
      if (typeof aliasVal === "string" && aliasVal.trim()) {
        aliasMap.set(`${pid}::${String(acctKey).trim().toLowerCase()}`, aliasVal.trim());
      }
    }
  }
  return { aliasMap };
}
