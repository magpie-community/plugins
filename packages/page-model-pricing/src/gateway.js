import net from "node:net";
import path from "node:path";
import fs from "node:fs";

// The Magpie gateway answers /v1/models with exactly the models agents are offered,
// which beats any rule we could derive from the config files: it already has the
// provider's own list, the user's picks, the per-account filters and the built-in
// catalogs that never reach providers.json (OpenCode Zen).
const DEFAULT_URL = "http://127.0.0.1:3425";

export function gatewayUrl(value) {
  return String(value || process.env.MAGPIE_GATEWAY_URL || DEFAULT_URL).replace(/\/+$/, "");
}

/** The gateway's own port, when gateway.json says it listens somewhere else. */
export function gatewayPortFromConfig(dir) {
  try {
    const payload = JSON.parse(fs.readFileSync(path.join(dir, "gateway.json"), "utf8"));
    const addr = String(payload?.addr || "");
    const match = addr.match(/:(\d+)$/);
    if (match) return Number(match[1]);
  } catch {
    // No gateway.json: Magpie is not running or never started its gateway.
  }
  return null;
}

function reachable(url, timeoutMs) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve(false);
      return;
    }
    const socket = net.connect(
      {
        host: parsed.hostname.replace(/^\[|\]$/g, ""),
        port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
        timeout: timeoutMs,
      },
      () => {
        socket.destroy();
        resolve(true);
      },
    );
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(false));
  });
}

/**
 * What the gateway offers each provider, as `provider -> Set(model id)`.
 *
 * `/v1/models` needs no key from this machine and answers in about a millisecond;
 * a closed port is reported instead of thrown so the page keeps working when
 * Magpie is not running.
 */
export async function readServedModels(baseUrl = gatewayUrl(), timeoutMs = 1500, options = {}) {
  const base = baseUrl.replace(/\/+$/, "");
  const probe = typeof options.reachable === "function" ? options.reachable : reachable;
  const fetchImpl = typeof options.fetch === "function" ? options.fetch : fetch;
  if (!(await probe(base, timeoutMs))) return { ok: false, reason: `Magpie 网关未监听：${base}` };
  try {
    const response = await fetchImpl(`${base}/v1/models`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, reason: `Magpie 网关返回 HTTP ${response.status}` };
    const payload = await response.json();
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.data)) {
      return { ok: false, reason: "Magpie 网关响应格式无效：缺少 data 数组" };
    }
    const rows = payload.data;
    const byKey = new Map();
    const allKeys = new Set();
    const all = new Set();
    for (const row of rows) {
      const id = String(row?.id ?? "").trim();
      if (!id) continue;
      const cut = id.indexOf("/");
      if (cut <= 0) continue;
      const provider = id.slice(0, cut).trim();
      const model = id.slice(cut + 1).trim();
      const providerKey = provider.toLowerCase();
      // `auto/…` and `group/…` are Magpie's own routing entries, not channel models.
      if (!provider || !model || providerKey === "auto" || providerKey === "group") continue;
      let entry = byKey.get(providerKey);
      if (!entry) {
        entry = { id: provider, models: new Map() };
        byKey.set(providerKey, entry);
      }
      const modelKey = model.trim();
      if (!entry.models.has(modelKey)) entry.models.set(modelKey, model);
      const fullKey = `${providerKey}/${modelKey}`;
      if (!allKeys.has(fullKey)) {
        allKeys.add(fullKey);
        all.add(`${entry.id}/${model}`);
      }
    }
    const byProvider = new Map([...byKey.values()].map((entry) => [entry.id, new Set(entry.models.values())]));
    return { ok: true, byProvider, all, base };
  } catch (error) {
    return { ok: false, reason: `${base} 读取失败：${error.message}` };
  }
}
