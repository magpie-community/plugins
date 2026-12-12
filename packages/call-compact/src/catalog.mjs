export function gatewayBase() {
  const address = process.env.MAGPIE_ADDR || "127.0.0.1:3425";
  return address.includes("://") ? address : `http://${address}`;
}

const catalogs = new Map();
export async function modelCatalog(signal, base = gatewayBase()) {
  let entry = catalogs.get(base);
  if (entry?.expires > Date.now()) return entry.models;
  if (entry?.pending) return entry.pending;
  entry ||= {};
  catalogs.set(base, entry);
  entry.pending = (async () => {
    const response = await fetch(new URL("/v1/models", base), {
      headers: { Authorization: "Bearer magpie", "User-Agent": "magpie-call-compact" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(650)]) : AbortSignal.timeout(650),
    });
    if (!response.ok) throw new Error(`Magpie 模型目录：HTTP ${response.status}`);
    const { data } = await response.json();
    entry.models = data;
    entry.expires = Date.now() + 30000;
    return data;
  })();
  try { return await entry.pending; }
  finally { delete entry.pending; }
}

export function summaryModelsOf(models) {
  return [...new Set(models.filter(row => row.id.includes("/") && !row.id.startsWith("auto/") && !row.magpie_label?.includes("routing group")).map(row => row.id))].sort();
}

export function providersOf(models) {
  const providers = new Map();
  for (const row of models) {
    const slash = row.id.indexOf("/");
    if (slash < 1) continue;
    const id = row.id.slice(0, slash);
    const group = row.magpie_label?.includes("routing group") || false;
    let provider = providers.get(id);
    if (!provider) providers.set(id, provider = { id, models: 0, group: true });
    provider.models += 1;
    provider.group &&= group;
  }
  return [...providers.values()].sort((a, b) => Number(a.group) - Number(b.group) || a.id.localeCompare(b.id));
}
