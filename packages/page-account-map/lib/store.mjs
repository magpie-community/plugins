import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  DEFAULT_RATES_TO_CNY,
  SUPPORTED_CURRENCIES,
  writeJsonAtomic,
} from "./config.mjs";

export const SCHEMA_VERSION = 2;

export const VALID_CHANNELS = [
  "apple",
  "apple-us",
  "apple-tr",
  "apple-other",
  "google-play",
  "direct",
  "paypal",
  "other",
];

export const VALID_CYCLES = [
  "monthly",
  "quarterly",
  "yearly",
  "weekly",
  "payg",
  "trial",
  "one-time",
];

export function createEmptyLedger(opts = {}) {
  const cur = String(opts.displayCurrency || "CNY").toUpperCase();
  return {
    version: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    settings: {
      displayCurrency: SUPPORTED_CURRENCIES.includes(cur) ? cur : "CNY",
      ratesToCny: { ...DEFAULT_RATES_TO_CNY },
      cardWarnThreshold: 5,
      onlyRouted: true,
    },
    cards: [],
    maintainers: [],
    services: [],
    transactions: [],
    devices: [],
  };
}

function uid(prefix) {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function cleanStr(v, max = 500) {
  return String(v ?? "").trim().slice(0, max);
}

function cleanLongStr(v, max = 8000) {
  return String(v ?? "").trim().slice(0, max);
}

function toNumOrNull(v) {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeDay(v) {
  const n = Number(v);
  if (Number.isInteger(n) && n >= 1 && n <= 31) return n;
  return null;
}

export function normalizeProductSlug(raw, fallback = "other") {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
  return s || fallback;
}

export function normalizeCard(input = {}, existing = null) {
  return {
    id: cleanStr(input.id || existing?.id || uid("card"), 64),
    name: cleanStr(input.name ?? existing?.name ?? "Unnamed Card", 120),
    brand: cleanStr(input.brand ?? existing?.brand ?? "Card", 40),
    last4: cleanStr(input.last4 ?? existing?.last4 ?? "", 12),
    currency: cleanStr(input.currency ?? existing?.currency ?? "USD", 12).toUpperCase(),
    status: ["active", "warn", "disabled"].includes(input.status)
      ? input.status
      : existing?.status || "active",
    note: cleanLongStr(input.note ?? existing?.note ?? "", 1000),
  };
}

export function normalizeNotes(input, existing = []) {
  if (!Array.isArray(input)) return Array.isArray(existing) ? existing : [];
  return input
    .map((n) => {
      if (typeof n === "string") {
        const text = cleanLongStr(n, 4000);
        return text ? { id: uid("note"), date: new Date().toISOString().slice(0, 10), text } : null;
      }
      if (!n || typeof n !== "object") return null;
      const text = cleanLongStr(n.text, 4000);
      if (!text) return null;
      return {
        id: cleanStr(n.id || uid("note"), 64),
        date: cleanStr(n.date || new Date().toISOString().slice(0, 10), 32),
        text,
      };
    })
    .filter(Boolean);
}

export function normalizeMaintainer(input = {}, existing = null) {
  const validStatus = ["active", "warning", "locked", "idle", "archived"];
  return {
    id: cleanStr(input.id || existing?.id || uid("mnt"), 64),
    channel: VALID_CHANNELS.includes(input.channel)
      ? input.channel
      : existing?.channel || "direct",
    region: cleanStr(input.region ?? existing?.region ?? "", 24).toUpperCase(),
    email: cleanStr(input.email ?? existing?.email ?? "", 200).toLowerCase(),
    label: cleanStr(input.label ?? existing?.label ?? "", 120),
    status: validStatus.includes(input.status)
      ? input.status
      : existing?.status || "active",
    cardIds: Array.isArray(input.cardIds)
      ? [...new Set(input.cardIds.map((x) => cleanStr(x, 64)).filter(Boolean))]
      : Array.isArray(existing?.cardIds)
        ? existing.cardIds
        : [],
    balance: toNumOrNull(input.balance !== undefined ? input.balance : existing?.balance),
    balanceCurrency: cleanStr(
      input.balanceCurrency ?? existing?.balanceCurrency ?? "USD",
      12,
    ).toUpperCase(),
    deviceIds: Array.isArray(input.deviceIds)
      ? [...new Set(input.deviceIds.map((x) => cleanStr(x, 64)).filter(Boolean))]
      : Array.isArray(existing?.deviceIds)
        ? existing.deviceIds
        : [],
    deviceLabel: cleanStr(input.deviceLabel ?? existing?.deviceLabel ?? "", 200),
    alertLevel: ["none", "info", "warn", "critical"].includes(input.alertLevel)
      ? input.alertLevel
      : existing?.alertLevel || "none",
    alertText: cleanStr(input.alertText ?? existing?.alertText ?? "", 400),
    notes: input.notes !== undefined ? normalizeNotes(input.notes) : existing?.notes || [],
  };
}

export function normalizeService(input = {}, existing = null) {
  const validStatus = ["active", "cancelled", "free", "banned", "deleted", "paused"];
  return {
    id: cleanStr(input.id || existing?.id || uid("svc"), 64),
    product: normalizeProductSlug(input.product, existing?.product || "claude"),
    email: cleanStr(input.email ?? existing?.email ?? "", 200).toLowerCase(),
    status: validStatus.includes(input.status)
      ? input.status
      : existing?.status || "active",
    plan: cleanStr(input.plan ?? existing?.plan ?? "", 120),
    maintainerId: cleanStr(
      input.maintainerId !== undefined ? input.maintainerId : existing?.maintainerId ?? "",
      64,
    ),
    cardIds: Array.isArray(input.cardIds)
      ? [...new Set(input.cardIds.map((x) => cleanStr(x, 64)).filter(Boolean))]
      : Array.isArray(existing?.cardIds)
        ? existing.cardIds
        : [],
    price: toNumOrNull(input.price !== undefined ? input.price : existing?.price),
    currency: cleanStr(input.currency ?? existing?.currency ?? "USD", 12).toUpperCase(),
    billingCycle: VALID_CYCLES.includes(input.billingCycle)
      ? input.billingCycle
      : existing?.billingCycle || "monthly",
    renewDay: normalizeDay(input.renewDay !== undefined ? input.renewDay : existing?.renewDay),
    nextRenewDate: cleanStr(input.nextRenewDate ?? existing?.nextRenewDate ?? "", 32),
    autoRenew:
      input.autoRenew !== undefined
        ? Boolean(input.autoRenew)
        : existing?.autoRenew !== undefined
          ? Boolean(existing.autoRenew)
          : true,
    primaryEmail: cleanStr(input.primaryEmail ?? existing?.primaryEmail ?? "", 200).toLowerCase(),
    loginLocation: cleanStr(input.loginLocation ?? existing?.loginLocation ?? "", 240),
    deviceIds: Array.isArray(input.deviceIds)
      ? [...new Set(input.deviceIds.map((x) => cleanStr(x, 64)).filter(Boolean))]
      : Array.isArray(existing?.deviceIds)
        ? existing.deviceIds
        : [],
    magpieProvider: cleanStr(input.magpieProvider ?? existing?.magpieProvider ?? "", 64),
    magpieUser: cleanStr(input.magpieUser ?? existing?.magpieUser ?? "", 200),
    usageTag: cleanStr(input.usageTag ?? existing?.usageTag ?? "", 40),
    alertText: cleanStr(input.alertText ?? existing?.alertText ?? "", 400),
    note: cleanLongStr(input.note ?? existing?.note ?? "", 4000),
  };
}

export function normalizeTransaction(input = {}, existing = null) {
  const validStatus = ["paid", "trial", "refunding", "refunded", "cancelled"];
  return {
    id: cleanStr(input.id || existing?.id || uid("tx"), 64),
    date: cleanStr(input.date ?? existing?.date ?? new Date().toISOString().slice(0, 10), 32),
    product: normalizeProductSlug(input.product, existing?.product || "other"),
    serviceId: cleanStr(
      input.serviceId !== undefined ? input.serviceId : existing?.serviceId ?? "",
      64,
    ),
    maintainerId: cleanStr(
      input.maintainerId !== undefined ? input.maintainerId : existing?.maintainerId ?? "",
      64,
    ),
    cardId: cleanStr(
      input.cardId !== undefined ? input.cardId : existing?.cardId ?? "",
      64,
    ),
    accountEmail: cleanStr(input.accountEmail ?? existing?.accountEmail ?? "", 200).toLowerCase(),
    plan: cleanStr(input.plan ?? existing?.plan ?? "", 160),
    amount: toNumOrNull(input.amount !== undefined ? input.amount : existing?.amount),
    currency: cleanStr(input.currency ?? existing?.currency ?? "USD", 12).toUpperCase(),
    amountCny: toNumOrNull(input.amountCny !== undefined ? input.amountCny : existing?.amountCny),
    paymentMethod: cleanStr(input.paymentMethod ?? existing?.paymentMethod ?? "", 240),
    status: validStatus.includes(input.status)
      ? input.status
      : existing?.status || "paid",
    receiptNo: cleanStr(input.receiptNo ?? existing?.receiptNo ?? "", 120),
    note: cleanLongStr(input.note ?? existing?.note ?? "", 4000),
  };
}

export function normalizeDevice(input = {}, existing = null) {
  const validTypes = ["phone", "cloud-phone", "desktop", "browser", "other"];
  const validStatus = ["active", "idle", "offline", "retired"];
  return {
    id: cleanStr(input.id || existing?.id || uid("dev"), 64),
    name: cleanStr(input.name ?? existing?.name ?? "Unnamed Device", 120),
    type: validTypes.includes(input.type) ? input.type : existing?.type || "phone",
    serial: cleanStr(input.serial ?? existing?.serial ?? "", 120),
    region: cleanStr(input.region ?? existing?.region ?? "", 32).toUpperCase(),
    status: validStatus.includes(input.status) ? input.status : existing?.status || "active",
    note: cleanLongStr(input.note ?? existing?.note ?? "", 1000),
  };
}

export function normalizeLedger(raw) {
  if (!raw || typeof raw !== "object") return createEmptyLedger();
  const base = createEmptyLedger();
  const rawSettings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const rates = { ...DEFAULT_RATES_TO_CNY };
  if (rawSettings.ratesToCny && typeof rawSettings.ratesToCny === "object") {
    for (const [k, v] of Object.entries(rawSettings.ratesToCny)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) rates[String(k).toUpperCase()] = n;
    }
  }
  const disp = String(rawSettings.displayCurrency || "CNY").toUpperCase();
  return {
    version: SCHEMA_VERSION,
    updatedAt: cleanStr(raw.updatedAt || base.updatedAt, 64),
    settings: {
      displayCurrency: SUPPORTED_CURRENCIES.includes(disp) ? disp : "CNY",
      ratesToCny: rates,
      cardWarnThreshold: Math.max(
        1,
        Math.min(50, Number(rawSettings.cardWarnThreshold) || 5),
      ),
      onlyRouted: rawSettings.onlyRouted !== false,
    },
    cards: Array.isArray(raw.cards) ? raw.cards.map((c) => normalizeCard(c)) : [],
    maintainers: Array.isArray(raw.maintainers)
      ? raw.maintainers.map((m) => normalizeMaintainer(m))
      : [],
    services: Array.isArray(raw.services) ? raw.services.map((s) => normalizeService(s)) : [],
    transactions: Array.isArray(raw.transactions)
      ? raw.transactions.map((t) => normalizeTransaction(t))
      : [],
    devices: Array.isArray(raw.devices) ? raw.devices.map((d) => normalizeDevice(d)) : [],
  };
}

export function inferProductFromMagpieProvider(provider) {
  const p = String(provider || "").trim().toLowerCase();
  if (!p) return "other";
  if (p.includes("claude") || p.includes("anthropic")) return "claude";
  if (p.includes("agy") || p.includes("antigravity")) return "agy";
  if (p.includes("codex") || p.includes("openai") || p.includes("chatgpt")) return "openai";
  if (p.includes("gemini")) return "gemini";
  if (p.includes("copilot")) return "copilot";
  if (p.includes("cursor")) return "cursor";
  if (p.includes("grok") || p === "xai") return "grok";
  if (p.includes("kiro")) return "kiro";
  if (p.includes("deepseek")) return "deepseek";
  if (p.includes("openrouter")) return "openrouter";
  if (p.includes("zed")) return "zed";
  if (p.includes("devin")) return "devin";
  if (p.includes("factory")) return "factory";
  if (p.includes("zcode") || p.includes("bigmodel")) return "zcode";
  if (p.includes("qoder")) return "qoder";
  return normalizeProductSlug(p, "other");
}

/**
 * Generates neutral demo data showcasing both direct card subscriptions
 * and App Store / Google Play billing accounts, localized to en or zh.
 */
export function createDemoLedger(lang = "en") {
  const isZh = String(lang || "").toLowerCase().startsWith("zh");
  const now = new Date();
  const fmt = (deltaDays) => {
    const dt = new Date(now.getTime() + deltaDays * 86400000);
    return dt.toISOString().slice(0, 10);
  };
  const today = fmt(0);
  const d1 = ((now.getDate() + 2 - 1) % 28) + 1;
  const d2 = ((now.getDate() + 5 - 1) % 28) + 1;
  const d3 = ((now.getDate() + 11 - 1) % 28) + 1;
  const d4 = ((now.getDate() + 16 - 1) % 28) + 1;

  return normalizeLedger({
    version: SCHEMA_VERSION,
    updatedAt: now.toISOString(),
    settings: {
      displayCurrency: isZh ? "CNY" : "USD",
      ratesToCny: { ...DEFAULT_RATES_TO_CNY },
      cardWarnThreshold: 5,
      onlyRouted: false,
    },
    cards: [
      {
        id: "card_demo_1",
        name: isZh ? "主力 Visa 卡" : "Primary Visa",
        brand: "Visa",
        last4: "4242",
        currency: "USD",
        status: "active",
        note: isZh ? "官网直付与主力订阅" : "Direct web & primary AI subscriptions",
      },
      {
        id: "card_demo_2",
        name: isZh ? "备用 Mastercard" : "Backup Mastercard",
        brand: "Mastercard",
        last4: "8899",
        currency: "USD",
        status: "active",
        note: isZh ? "应用商店与副卡分流" : "App store & secondary billing",
      },
    ],
    devices: [
      {
        id: "dev_demo_1",
        name: "MacBook Pro",
        type: "desktop",
        serial: "",
        region: "US",
        status: "active",
        note: isZh ? "主力开发机" : "Primary workstation",
      },
      {
        id: "dev_demo_2",
        name: "iPhone 16 Pro",
        type: "phone",
        serial: "",
        region: "US",
        status: "active",
        note: isZh ? "App Store 订阅管理设备" : "App Store subscription device",
      },
    ],
    maintainers: [
      {
        id: "mnt_demo_1",
        channel: "apple",
        region: "US",
        email: "store-billing@example.com",
        status: "active",
        cardIds: ["card_demo_2"],
        balance: 25,
        balanceCurrency: "USD",
        deviceIds: ["dev_demo_2"],
        alertLevel: "none",
        alertText: "",
        notes: [
          {
            id: "n1",
            date: today,
            text: isZh
              ? "已绑定 Mastercard 8899，自动续费正常。"
              : "Bound to Mastercard 8899; auto-renewal healthy.",
          },
        ],
      },
      {
        id: "mnt_demo_2",
        channel: "google-play",
        region: "US",
        email: "play-billing@example.com",
        status: "active",
        cardIds: ["card_demo_2"],
        deviceIds: [],
        alertLevel: "none",
        alertText: "",
        notes: [
          {
            id: "n2",
            date: today,
            text: isZh
              ? "Google Play 订阅 Gemini / AI Pro。"
              : "Google Play billing for Gemini / AI Pro.",
          },
        ],
      },
      {
        id: "mnt_demo_3",
        channel: "apple",
        region: "JP",
        email: "jp-store@example.com",
        status: "warning",
        cardIds: ["card_demo_2"],
        alertLevel: "warn",
        alertText: isZh
          ? "示例提醒：付款方式待核验，下期续费前请确认"
          : "Sample alert: payment verification needed before next renewal",
        notes: [
          {
            id: "n3",
            date: today,
            text: isZh
              ? "已检查账单地址，等待下期扣款验证。"
              : "Checked billing address; verifying on next charge.",
          },
        ],
      },
    ],
    services: [
      {
        id: "svc_demo_1",
        product: "claude",
        email: "alex-max@example.com",
        status: "active",
        plan: "Max 5x",
        maintainerId: "",
        cardIds: ["card_demo_1"],
        price: 100,
        currency: "USD",
        billingCycle: "monthly",
        renewDay: d1,
        autoRenew: true,
        loginLocation: "Magpie / Claude Code",
        deviceIds: ["dev_demo_1"],
        usageTag: isZh ? "主力" : "Work",
      },
      {
        id: "svc_demo_2",
        product: "cursor",
        email: "alex-dev@example.com",
        status: "active",
        plan: "Pro",
        maintainerId: "",
        cardIds: ["card_demo_1"],
        price: 20,
        currency: "USD",
        billingCycle: "monthly",
        renewDay: d2,
        autoRenew: true,
        loginLocation: "Cursor IDE",
        deviceIds: ["dev_demo_1"],
        usageTag: isZh ? "开发" : "IDE",
      },
      {
        id: "svc_demo_3",
        product: "openai",
        email: "alex-codex@example.com",
        status: "active",
        plan: "Plus",
        maintainerId: "mnt_demo_1",
        cardIds: [],
        price: 20,
        currency: "USD",
        billingCycle: "monthly",
        renewDay: d3,
        autoRenew: true,
        loginLocation: "Codex CLI",
        usageTag: isZh ? "自用" : "Personal",
      },
      {
        id: "svc_demo_4",
        product: "gemini",
        email: "alex-gemini@example.com",
        status: "active",
        plan: "Google AI Pro",
        maintainerId: "mnt_demo_2",
        cardIds: [],
        price: 19.99,
        currency: "USD",
        billingCycle: "monthly",
        renewDay: d4,
        autoRenew: true,
        loginLocation: "Gemini CLI",
        usageTag: isZh ? "自用" : "Personal",
      },
      {
        id: "svc_demo_5",
        product: "claude",
        email: "team-backup@example.com",
        status: "active",
        plan: "Pro",
        maintainerId: "mnt_demo_3",
        cardIds: [],
        price: 3000,
        currency: "JPY",
        billingCycle: "monthly",
        renewDay: d2,
        autoRenew: true,
        loginLocation: "Browser",
        usageTag: isZh ? "备用" : "Backup",
      },
    ],
    transactions: [
      {
        id: "tx_demo_1",
        date: fmt(-18),
        product: "claude",
        serviceId: "svc_demo_1",
        cardId: "card_demo_1",
        accountEmail: "alex-max@example.com",
        plan: "Max 5x",
        amount: 100,
        currency: "USD",
        paymentMethod: isZh ? "官网直付 · 主力 Visa 卡 4242" : "Direct · Primary Visa 4242",
        status: "paid",
      },
      {
        id: "tx_demo_2",
        date: fmt(-14),
        product: "cursor",
        serviceId: "svc_demo_2",
        cardId: "card_demo_1",
        accountEmail: "alex-dev@example.com",
        plan: "Pro",
        amount: 20,
        currency: "USD",
        paymentMethod: isZh ? "官网直付 · 主力 Visa 卡 4242" : "Direct · Primary Visa 4242",
        status: "paid",
      },
      {
        id: "tx_demo_3",
        date: fmt(-9),
        product: "openai",
        serviceId: "svc_demo_3",
        maintainerId: "mnt_demo_1",
        cardId: "card_demo_2",
        accountEmail: "alex-codex@example.com",
        plan: "Plus",
        amount: 20,
        currency: "USD",
        paymentMethod: "App Store · Mastercard 8899",
        status: "paid",
      },
      {
        id: "tx_demo_4",
        date: fmt(-5),
        product: "gemini",
        serviceId: "svc_demo_4",
        maintainerId: "mnt_demo_2",
        accountEmail: "alex-gemini@example.com",
        plan: "Google AI Pro",
        amount: 0,
        currency: "USD",
        paymentMethod: "Google Play",
        status: "trial",
      },
    ],
  });
}

/**
 * ledger.json 存在但读不出或不是合法的账本 JSON。账本保持原样：在文件修好或移走之前，
 * 读取和写入都报这个错，不会用空账本覆盖它。
 */
export class LedgerUnreadableError extends Error {
  constructor(filePath, cause) {
    super(`ledger.json can't be read (${cause?.message || cause}); it was left as it is: ${filePath}`);
    this.name = "LedgerUnreadableError";
    this.code = "ledger_unreadable";
    this.statusCode = 503;
    this.filePath = filePath;
    this.cause = cause;
  }
}

async function readLedgerFile(filePath) {
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw new LedgerUnreadableError(filePath, err);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new LedgerUnreadableError(filePath, err);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new LedgerUnreadableError(filePath, new Error("not a ledger object"));
  }
  return raw;
}

// 同一个账本文件的读改写按文件路径排队：并发请求各自从同一份旧账本出发再保存，会互相覆盖。
// 用模块级 Map 而不是实例字段，切换数据目录后重建的 LedgerStore 也共用同一条队列。
const ledgerQueues = new Map();

function runExclusive(filePath, task) {
  const prev = ledgerQueues.get(filePath) || Promise.resolve();
  const next = prev.then(task, task);
  const settled = next.catch(() => {});
  ledgerQueues.set(filePath, settled);
  settled.then(() => {
    if (ledgerQueues.get(filePath) === settled) ledgerQueues.delete(filePath);
  });
  return next;
}

export class LedgerStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async #read() {
    return normalizeLedger(await readLedgerFile(this.filePath));
  }

  async #write(ledger) {
    const normalized = normalizeLedger({ ...ledger, updatedAt: new Date().toISOString() });
    await writeJsonAtomic(this.filePath, normalized);
    return normalized;
  }

  async load() {
    return await runExclusive(this.filePath, () => this.#read());
  }

  /** 整体替换账本（导入替换、示例数据、清空）。账本读不出时同样拒绝，原文件不动。 */
  async save(ledger) {
    return await runExclusive(this.filePath, async () => {
      await readLedgerFile(this.filePath);
      return await this.#write(ledger);
    });
  }

  async update(mutator) {
    return await runExclusive(this.filePath, async () => {
      const current = await this.#read();
      const next = (await mutator(current)) || current;
      return await this.#write(next);
    });
  }

  async upsertEntity(collection, normalizer, payload) {
    let saved = null;
    const ledger = await this.update((cur) => {
      const list = cur[collection];
      const idx = payload.id ? list.findIndex((x) => x.id === payload.id) : -1;
      if (idx >= 0) {
        saved = normalizer(payload, list[idx]);
        list[idx] = saved;
      } else {
        saved = normalizer(payload, null);
        list.unshift(saved);
      }
      return cur;
    });
    return { ledger, item: saved };
  }

  async deleteEntity(collection, id) {
    return await this.update((ledger) => {
      ledger[collection] = ledger[collection].filter((x) => x.id !== id);
      if (collection === "cards") {
        for (const m of ledger.maintainers) {
          m.cardIds = m.cardIds.filter((cid) => cid !== id);
        }
        for (const s of ledger.services) {
          s.cardIds = (s.cardIds || []).filter((cid) => cid !== id);
        }
        for (const t of ledger.transactions) {
          if (t.cardId === id) t.cardId = "";
        }
      } else if (collection === "maintainers") {
        for (const s of ledger.services) {
          if (s.maintainerId === id) s.maintainerId = "";
        }
        for (const t of ledger.transactions) {
          if (t.maintainerId === id) t.maintainerId = "";
        }
      } else if (collection === "services") {
        for (const t of ledger.transactions) {
          if (t.serviceId === id) t.serviceId = "";
        }
      } else if (collection === "devices") {
        for (const m of ledger.maintainers) {
          m.deviceIds = m.deviceIds.filter((did) => did !== id);
        }
        for (const s of ledger.services) {
          s.deviceIds = s.deviceIds.filter((did) => did !== id);
        }
      }
      return ledger;
    });
  }

  async appendMaintainerNote(maintainerId, text, date) {
    const cleanText = cleanLongStr(text, 4000);
    if (!cleanText) throw new Error("Note text cannot be empty");
    return await this.update((ledger) => {
      const m = ledger.maintainers.find((x) => x.id === maintainerId);
      if (!m) throw new Error("Billing account not found");
      m.notes.unshift({
        id: uid("note"),
        date: cleanStr(date || new Date().toISOString().slice(0, 10), 32),
        text: cleanText,
      });
      return ledger;
    });
  }

  async deleteMaintainerNote(maintainerId, noteId) {
    return await this.update((ledger) => {
      const m = ledger.maintainers.find((x) => x.id === maintainerId);
      if (!m) throw new Error("Billing account not found");
      m.notes = m.notes.filter((n) => n.id !== noteId);
      return ledger;
    });
  }

  /**
   * Records a confirmed renewal as a paid transaction.
   */
  async recordRenewal(serviceId, overrides = {}) {
    return await this.update((ledger) => {
      const svc = ledger.services.find((s) => s.id === serviceId);
      if (!svc) throw new Error("Subscription not found");
      const m = svc.maintainerId
        ? ledger.maintainers.find((x) => x.id === svc.maintainerId)
        : null;
      const directCardId = svc.cardIds?.[0] || m?.cardIds?.[0] || "";
      const card = directCardId ? ledger.cards.find((c) => c.id === directCardId) : null;
      const currency = cleanStr(overrides.currency || svc.currency || "USD", 12).toUpperCase();
      const amount = toNumOrNull(overrides.amount !== undefined ? overrides.amount : svc.price);
      const rate = ledger.settings.ratesToCny?.[currency] || null;
      const amountCny =
        toNumOrNull(overrides.amountCny) ??
        (amount !== null && rate ? Number((amount * rate).toFixed(2)) : null);

      const defaultPm = card
        ? `${card.name}${card.last4 ? ` ${card.last4}` : ""}`
        : m
          ? `${m.channel} · ${m.email}`
          : "";

      const tx = normalizeTransaction({
        date: overrides.date || new Date().toISOString().slice(0, 10),
        product: svc.product,
        serviceId: svc.id,
        maintainerId: m?.id || "",
        cardId: overrides.cardId !== undefined ? overrides.cardId : directCardId,
        accountEmail: svc.email,
        plan: overrides.plan || svc.plan || "Renewal",
        amount,
        currency,
        amountCny,
        paymentMethod: overrides.paymentMethod || defaultPm,
        status: "paid",
        receiptNo: overrides.receiptNo || "",
        note: overrides.note || "",
      });
      ledger.transactions.unshift(tx);
      return ledger;
    });
  }

  /**
   * Imports discovered live Magpie accounts into the local services list.
   */
  async importFromMagpie(magpieAccounts = []) {
    let added = 0;
    const ledger = await this.update((cur) => {
      for (const ma of magpieAccounts) {
        const provider = cleanStr(ma.provider, 64);
        const user = cleanStr(ma.user, 200);
        if (!provider || !user) continue;
        const already = cur.services.some(
          (s) =>
            (s.magpieProvider.toLowerCase() === provider.toLowerCase() &&
              s.magpieUser.toLowerCase() === user.toLowerCase()) ||
            (user.includes("@") &&
              s.email.toLowerCase() === user.toLowerCase() &&
              s.product === inferProductFromMagpieProvider(provider)),
        );
        if (already) continue;

        const product = inferProductFromMagpieProvider(provider);
        const alias = cleanStr(ma.alias, 120);
        const planFromAlias = alias.match(/\(([^)]+)\)/)?.[1] || "";
        cur.services.unshift(
          normalizeService({
            product,
            email: user.includes("@") ? user.toLowerCase() : alias || user,
            status: "active",
            plan: cleanStr(ma.plan || planFromAlias, 120),
            magpieProvider: provider,
            magpieUser: user,
            loginLocation: `Magpie (${provider})`,
            usageTag: "",
          }),
        );
        added++;
      }
      return cur;
    });
    return { ledger, importedCount: added };
  }

  /**
   * Imports a backup payload using replace or merge (deduplicated by ID).
   */
  async importBackup(payload, mode = "merge") {
    const incoming = normalizeLedger(payload);
    if (mode === "replace") {
      return await this.save(incoming);
    }
    return await this.update((ledger) => {
      for (const key of ["cards", "devices", "maintainers", "services", "transactions"]) {
        const existingIds = new Set(ledger[key].map((x) => x.id));
        for (const item of incoming[key]) {
          if (!existingIds.has(item.id)) {
            ledger[key].push(item);
            existingIds.add(item.id);
          }
        }
      }
      ledger.settings = {
        ...ledger.settings,
        ...incoming.settings,
        ratesToCny: { ...ledger.settings.ratesToCny, ...incoming.settings.ratesToCny },
      };
      return ledger;
    });
  }
}
