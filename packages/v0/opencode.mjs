import { BASE, MODELS, chatFetch } from "./chat.mjs";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const format = (value) => dollars.format(value);

function amount(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) {
    throw new Error("Missing billing amount");
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error("Invalid billing amount");
  return number;
}

function date(value) {
  const timestamp = amount(value);
  return new Date(timestamp < 100_000_000_000 ? timestamp * 1000 : timestamp).toISOString();
}

async function billingUsage(getAuth) {
  const auth = await getAuth();
  if (auth?.type !== "api" || !auth.key) return {};
  const plan = "Vercel v0";
  try {
    const response = await fetch(`${BASE}/user/billing`, {
      headers: { Authorization: `Bearer ${auth.key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { plan, error: `v0 billing HTTP ${response.status}` };

    const { data } = await response.json();
    const remaining = amount(data.balance ? data.balance.remaining : data.remaining);
    const total = amount(data.balance ? data.balance.total : data.limit);
    if (remaining > total) throw new Error("Invalid monthly balance");
    const windows = [{
      name: "Monthly credits",
      display: `${format(remaining)} / ${format(total)} remaining`,
      resetsAt: date(data.balance ? data.billingCycle.end : data.reset),
      aside: true,
      ...(total > 0 ? { used: 100 * (total - remaining) / total } : {}),
    }];
    if (data.onDemand) {
      const gift = amount(data.onDemand.balance);
      const blocks = data.onDemand.blocks ?? [];
      const original = blocks.reduce((sum, block) => sum + amount(block.originalBalance), 0);
      const expiry = blocks.map(block => date(block.expirationDate)).sort()[0];
      const balance = blocks.length ? `${format(gift)} / ${format(original)} remaining` : `${format(gift)} remaining`;
      windows.push({
        name: "Gift credits",
        display: expiry ? `${balance} · Next expiration ${expiry.slice(0, 16).replace("T", " ")} UTC` : balance,
        ...(expiry ? { runsOutAt: expiry } : {}),
        aside: true,
      });
    }
    return { plan, balance: format(remaining), windows };
  } catch {
    return { plan, error: "Unable to read v0 billing" };
  }
}

export const V0Plugin = async () => ({
  config(config) {
    config.provider ??= {};
    config.provider.v0 ??= { name: "Vercel v0", npm: "@ai-sdk/openai-compatible", api: BASE, models: MODELS };
  },
  auth: {
    provider: "v0",
    methods: [{ type: "api", label: "v0 Platform API key" }],
    usage: billingUsage,
    async loader(getAuth) {
      const auth = await getAuth();
      if (auth?.type !== "api" || !auth.key) return {};
      return { baseURL: BASE, fetch: chatFetch(auth.key) };
    },
  },
});
