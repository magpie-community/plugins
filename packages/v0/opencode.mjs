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

    const { billingType, data } = await response.json();
    if (billingType !== "token" && billingType !== "legacy") throw new Error("Unknown billing type");
    const tokenBilling = billingType === "token";
    const remaining = amount(tokenBilling ? data.balance.remaining : data.remaining);
    const total = amount(tokenBilling ? data.balance.total : data.limit);
    const reset = tokenBilling ? date(data.billingCycle.end) : data.reset == null ? undefined : date(data.reset);
    const formatBalance = tokenBilling ? format : String;
    if (remaining > total) throw new Error("Invalid monthly balance");
    const windows = [{
      name: tokenBilling ? "Monthly credits" : "Legacy allowance",
      display: `${formatBalance(remaining)} / ${formatBalance(total)} remaining`,
      ...(reset ? { resetsAt: reset } : {}),
      aside: true,
      ...(total > 0 ? { used: 100 * (total - remaining) / total } : {}),
    }];
    if (tokenBilling && data.onDemand) {
      const gift = amount(data.onDemand.balance);
      const blocks = data.onDemand.blocks ?? [];
      const now = Date.now();
      let original = 0;
      let expiry;
      let expiringBalance = 0;
      for (const block of blocks) {
        const expiresAt = block.expirationDate == null ? undefined : date(block.expirationDate);
        if (expiresAt && Date.parse(expiresAt) <= now) continue;
        original += amount(block.originalBalance);
        if (!expiresAt) continue;
        const current = amount(block.currentBalance);
        if (current === 0) continue;
        if (!expiry || expiresAt < expiry) {
          expiry = expiresAt;
          expiringBalance = current;
        } else if (expiresAt === expiry) {
          expiringBalance += current;
        }
      }
      // The API's reported balance may still include expired grants.
      const giftDisplay = format(gift);
      const totalDisplay = format(original);
      const showTotal = original > 0 && (gift <= original || giftDisplay === totalDisplay);
      const balance = showTotal ? `${giftDisplay} / ${totalDisplay} remaining` : `${giftDisplay} remaining`;
      windows.push({
        name: "Gift credits",
        display: expiry ? `${balance} · Next expiration ${expiry.slice(0, 16).replace("T", " ")} UTC` : balance,
        ...(expiry ? { runsOutAt: expiry, runsOut: expiringBalance, unit: "USD" } : {}),
        aside: true,
      });
    }
    return { plan, balance: formatBalance(remaining), windows };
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
