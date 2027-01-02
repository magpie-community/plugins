/**
 * 读取本机 Magpie 的账号与额度：只请求回环网关的 GET /v1/magpie/quotas?kept=1。
 * kept=1 返回 Magpie 上次读到的结果，不会让 Magpie 去请求各家厂商；账号别名用每条额度自带的 alias，
 * 不读取 providers.json（那个文件里有 API key）。
 */
export async function readMagpieLive({ gatewayUrl, gatewayKey = "" }) {
  const quotasResult = await fetchGatewayQuotas(gatewayUrl, gatewayKey);
  const accounts = (quotasResult.items || []).map((item) => ({
    provider: String(item.provider || "").trim(),
    providerName: String(item.name || item.provider || ""),
    kind: String(item.kind || "subscription"),
    user: String(item.user || "").trim(),
    alias: String(item.alias || "").trim(),
    plan: String(item.plan || ""),
    asOf: item.asOf || null,
    readAt: item.readAt || null,
    readError: item.readError || item.error || null,
    windows: Array.isArray(item.windows) ? item.windows.map(normalizeWindow) : [],
  }));

  return {
    connected: quotasResult.ok,
    gatewayUrl,
    fetchedAt: new Date().toISOString(),
    error: quotasResult.error || null,
    accounts,
  };
}

/**
 * 只有真正的百分比读数才保留 used / remaining，其余情况置为 null，避免页面当成「剩 100%」：
 * - notReadSince：窗口重置后还没人读过，Magpie 此时发的 used 0 / remaining 100 只是路由用的假设值；
 * - text：窗口只有厂商给的文字（display）；
 * - unlimited：不限量；
 * - balance：预付余额，used / remaining 不是占比。
 */
export function normalizeWindow(w = {}) {
  const balance = typeof w.balance === "number" && Number.isFinite(w.balance) ? w.balance : null;
  const notReadSince = w.notReadSince || null;
  const text = w.text === true;
  const unlimited = w.unlimited === true;
  const isReading = !notReadSince && !text && !unlimited && balance === null;
  const num = (v) => (isReading && typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    name: String(w.name || ""),
    pool: String(w.pool || ""),
    used: num(w.used),
    remaining: num(w.remaining),
    resetsAt: w.resetsAt || null,
    notReadSince,
    text,
    unlimited,
    display: String(w.display || ""),
    balance,
    unit: String(w.unit || ""),
  };
}

async function fetchGatewayQuotas(gatewayUrl, gatewayKey) {
  const url = `${String(gatewayUrl || "http://127.0.0.1:3425").replace(/\/+$/, "")}/v1/magpie/quotas?kept=1`;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers = {};
      if (gatewayKey) headers.Authorization = `Bearer ${gatewayKey}`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(4000) });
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
