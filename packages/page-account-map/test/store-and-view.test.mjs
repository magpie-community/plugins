import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import plugin from "../index.mjs";
import {
  LedgerStore,
  createDemoLedger,
  createEmptyLedger,
  inferProductFromMagpieProvider,
  normalizeCard,
  normalizeDevice,
  normalizeMaintainer,
  normalizeProductSlug,
  normalizeService,
  normalizeTransaction,
} from "../lib/store.mjs";
import { resolveMagpieConfigDir } from "../lib/config.mjs";
import {
  buildViewModel,
  convertCurrency,
  daysUntilDayOfMonth,
  formatEquivalent,
  formatMoney,
} from "../lib/view-model.mjs";
import { startServer } from "../server.mjs";

const PKG_VERSION = JSON.parse(
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
).version;

async function withTempStore(fn) {
  const dir = realpathSync(await mkdtemp(path.join(os.tmpdir(), "magpie-billing-test-")));
  const store = new LedgerStore(path.join(dir, "ledger.json"));
  try {
    await fn(store, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("LedgerStore CRUD + cascading cleanup across all 5 collections", async () => {
  await withTempStore(async (store) => {
    // 初始加载应返回空账本
    const initial = await store.load();
    assert.equal(initial.cards.length, 0);
    assert.equal(initial.maintainers.length, 0);
    assert.equal(initial.services.length, 0);

    // 创建卡片、设备、付款账号、AI 服务账号、流水
    const { item: createdCard } = await store.upsertEntity("cards", normalizeCard, {
      id: "card_1",
      name: "Visa 4242",
      brand: "Visa",
      last4: "4242",
      currency: "USD",
    });
    assert.equal(createdCard.id, "card_1");
    await store.upsertEntity("devices", normalizeDevice, {
      id: "dev_1",
      name: "iPhone 15",
      type: "phone",
      region: "US",
    });
    await store.upsertEntity("maintainers", normalizeMaintainer, {
      id: "mnt_1",
      channel: "apple-us",
      region: "US",
      email: "us-pay@example.com",
      cardIds: ["card_1"],
      deviceIds: ["dev_1"],
      balance: 30,
      balanceCurrency: "USD",
    });
    await store.upsertEntity("services", normalizeService, {
      id: "svc_1",
      product: "claude",
      email: "alice99@example.com",
      status: "active",
      plan: "Max 5x",
      maintainerId: "mnt_1",
      deviceIds: ["dev_1"],
      price: 100,
      currency: "USD",
      billingCycle: "monthly",
      renewDay: 15,
      autoRenew: true,
    });
    await store.upsertEntity("transactions", normalizeTransaction, {
      id: "tx_1",
      date: "2026-12-01",
      product: "claude",
      serviceId: "svc_1",
      maintainerId: "mnt_1",
      accountEmail: "alice99@example.com",
      amount: 100,
      currency: "USD",
      amountCny: 720,
      status: "paid",
    });

    // 更新卡片名称（upsert 覆盖现有 ID）
    await store.upsertEntity("cards", normalizeCard, {
      id: "card_1",
      name: "Visa 4242 主卡",
    });
    let cur = await store.load();
    assert.equal(cur.cards.length, 1);
    assert.equal(cur.cards[0].name, "Visa 4242 主卡");
    assert.equal(cur.cards[0].last4, "4242");

    // 删除卡片 -> 级联清理 maintainer.cardIds
    await store.deleteEntity("cards", "card_1");
    cur = await store.load();
    assert.equal(cur.cards.length, 0);
    assert.deepEqual(cur.maintainers[0].cardIds, []);

    // 删除设备 -> 级联清理 maintainer.deviceIds & service.deviceIds
    await store.deleteEntity("devices", "dev_1");
    cur = await store.load();
    assert.deepEqual(cur.maintainers[0].deviceIds, []);
    assert.deepEqual(cur.services[0].deviceIds, []);

    // 删除付款账号 -> 级联清理 service.maintainerId & transaction.maintainerId
    await store.deleteEntity("maintainers", "mnt_1");
    cur = await store.load();
    assert.equal(cur.services[0].maintainerId, "");
    assert.equal(cur.transactions[0].maintainerId, "");

    // 删除服务账号 -> 级联清理 transaction.serviceId，保留邮箱历史
    await store.deleteEntity("services", "svc_1");
    cur = await store.load();
    assert.equal(cur.services.length, 0);
    assert.equal(cur.transactions[0].serviceId, "");
    assert.equal(cur.transactions[0].accountEmail, "alice99@example.com");
  });
});

test("LedgerStore notes, recordRenewal, importFromMagpie, and backup merge/replace", async () => {
  await withTempStore(async (store) => {
    await store.upsertEntity("maintainers", normalizeMaintainer, {
      id: "mnt_tr",
      channel: "apple-tr",
      region: "TR",
      email: "tr-pay@example.com",
    });
    await store.upsertEntity("services", normalizeService, {
      id: "svc_agy",
      product: "agy",
      email: "ultra@example.com",
      status: "active",
      plan: "Google AI Ultra 20x",
      maintainerId: "mnt_tr",
      price: 2949.99,
      currency: "TRY",
      billingCycle: "monthly",
      renewDay: 4,
      autoRenew: true,
    });

    // 追加并删除运维日志
    await assert.rejects(() => store.appendMaintainerNote("mnt_tr", "   "));
    await store.appendMaintainerNote("mnt_tr", "土区礼品卡余额充足", "2026-12-07");
    let cur = await store.load();
    assert.equal(cur.maintainers[0].notes.length, 1);
    assert.equal(cur.maintainers[0].notes[0].text, "土区礼品卡余额充足");
    const noteId = cur.maintainers[0].notes[0].id;
    await store.deleteMaintainerNote("mnt_tr", noteId);
    cur = await store.load();
    assert.equal(cur.maintainers[0].notes.length, 0);

    // 确认续费入账（按汇率自动折算 CNY）
    await store.recordRenewal("svc_agy", { date: "2026-12-04" });
    cur = await store.load();
    assert.equal(cur.transactions.length, 1);
    assert.equal(cur.transactions[0].serviceId, "svc_agy");
    assert.equal(cur.transactions[0].maintainerId, "mnt_tr");
    assert.equal(cur.transactions[0].currency, "TRY");
    assert.equal(cur.transactions[0].amount, 2949.99);
    assert.equal(cur.transactions[0].amountCny, Number((2949.99 * 0.135).toFixed(2)));

    // 从 Magpie 一键导入（含去重 & 套餐推断）
    const { importedCount: c1 } = await store.importFromMagpie([
      { provider: "claude", user: "setup-token-1", alias: "bob (Max 5x)" },
      { provider: "agy-cli", user: "ultra@example.com", alias: "" }, // 已按邮箱存在，应跳过
      { provider: "codex", user: "dev@example.com", alias: "dev (Plus)" },
    ]);
    assert.equal(c1, 2);

    const { importedCount: c2 } = await store.importFromMagpie([
      { provider: "claude", user: "setup-token-1", alias: "bob (Max 5x)" },
    ]);
    assert.equal(c2, 0);

    cur = await store.load();
    const bobSvc = cur.services.find((s) => s.magpieUser === "setup-token-1");
    assert.ok(bobSvc);
    assert.equal(bobSvc.product, "claude");
    assert.equal(bobSvc.plan, "Max 5x");

    // 备份导入：merge 模式不丢原数据，replace 模式完全覆盖
    const demo = createDemoLedger();
    await store.importBackup(demo, "merge");
    cur = await store.load();
    assert.ok(cur.services.some((s) => s.id === "svc_agy"));
    assert.ok(cur.services.some((s) => s.id === "svc_demo_1"));

    await store.importBackup(demo, "replace");
    cur = await store.load();
    assert.equal(cur.services.some((s) => s.id === "svc_agy"), false);
    assert.equal(cur.services.length, demo.services.length);
  });
});

test("buildViewModel computes multi-currency costs, Magpie matching, alerts, and renewals accurately", () => {
  const emptyVm = buildViewModel({
    ledger: createEmptyLedger(),
    magpieLive: { connected: true, accounts: [{ provider: "claude", user: "tok-1", alias: "newuser (Pro)" }] },
    now: new Date("2026-12-07T08:00:00Z"),
  });
  assert.equal(emptyVm.summary.isEmpty, true);
  assert.equal(emptyVm.summary.magpieUnmatched, 1);
  assert.equal(emptyVm.summary.monthlyTotalCny, 0);

  const ledger = createEmptyLedger();
  ledger.settings.cardWarnThreshold = 2;
  ledger.cards.push({
    id: "card_1",
    name: "Visa 1234",
    brand: "Visa",
    last4: "1234",
    currency: "USD",
    status: "active",
    note: "",
  });
  ledger.devices.push({
    id: "dev_1",
    name: "iPhone 15",
    type: "phone",
    serial: "",
    region: "US",
    status: "active",
    note: "",
  });
  ledger.maintainers.push(
    normalizeMaintainer({
      id: "m1",
      channel: "apple-us",
      region: "US",
      email: "pay1@example.com",
      status: "active",
      cardIds: ["card_1"],
      deviceIds: ["dev_1"],
    }),
    normalizeMaintainer({
      id: "m2",
      channel: "apple-us",
      region: "US",
      email: "pay2@example.com",
      status: "locked",
      cardIds: ["card_1"],
      alertLevel: "critical",
      alertText: "账号被封禁，影响次月续费",
    }),
  );
  ledger.services.push(
    // 1) 通过 alias 词根匹配 ("alice (Max 5x)" -> "alice99@example.com")，月付 $100
    normalizeService({
      id: "s1",
      product: "claude",
      email: "alice99@example.com",
      status: "active",
      plan: "Max 5x",
      maintainerId: "m1",
      deviceIds: ["dev_1"],
      price: 100,
      currency: "USD",
      billingCycle: "monthly",
      renewDay: 10,
      autoRenew: true,
    }),
    // 2) 同词根但已封禁，不应误匹配 Magpie，且不计入月度费用
    normalizeService({
      id: "s_banned",
      product: "claude",
      email: "alice11@example.com",
      status: "banned",
      plan: "Pro",
      maintainerId: "m1",
      price: 20,
      currency: "USD",
      billingCycle: "monthly",
      renewDay: 12,
      autoRenew: true,
    }),
    // 3) 显式绑定 + 年付 ¥1200 -> 月均 ¥100；年付按 nextRenewDate 续费，而不是每月 5 日
    normalizeService({
      id: "s2",
      product: "openai",
      email: "codex-user@example.com",
      status: "active",
      plan: "Annual Pro",
      maintainerId: "m2",
      price: 1200,
      currency: "CNY",
      billingCycle: "yearly",
      renewDay: 5,
      nextRenewDate: "2027-01-05",
      autoRenew: true,
      magpieProvider: "codex",
      magpieUser: "custom-codex-id",
    }),
    // 4) 已取消自动续费，不计入月度费用
    normalizeService({
      id: "s3",
      product: "agy",
      email: "trial@example.com",
      status: "active",
      plan: "Pro",
      maintainerId: "m1",
      price: 20,
      currency: "USD",
      billingCycle: "monthly",
      renewDay: 9,
      autoRenew: false,
    }),
  );

  // 默认 onlyRouted=true 时：只展示路由中已录入的 2 个账号及其关联的付款主体/卡片/设备/续费
  const vmRouted = buildViewModel({
    ledger,
    magpieLive: {
      connected: true,
      accounts: [
        { provider: "claude", user: "setup-token-a", alias: "alice (Max 5x)", windows: [] },
        { provider: "codex", user: "custom-codex-id", alias: "work", windows: [] },
        { provider: "agy-cli", user: "orphan@example.com", alias: "", windows: [] },
      ],
    },
    now: new Date(2026, 11, 7), // 2026-12-07 local
  });

  assert.equal(vmRouted.scope.active, true);
  assert.equal(vmRouted.services.length, 2);
  assert.equal(vmRouted.scope.hiddenServicesCount, 2); // s_banned 和 s3 未在路由中，被自动隐藏
  assert.equal(vmRouted.summary.magpieMatched, 2);
  assert.equal(vmRouted.summary.magpieUnmatched, 1);
  assert.equal(vmRouted.unmatchedMagpie[0].user, "orphan@example.com");
  assert.equal(vmRouted.summary.monthlyTotalCny, 820);
  assert.equal(vmRouted.catalog.services.length, 4);
  const catS1 = vmRouted.catalog.services.find((x) => x.id === "s1");
  assert.equal(catS1.price, 100);
  assert.equal(catS1.currency, "USD");

  // 关闭 onlyRouted 时：展示全部 4 个本地账本账号，同时依然保持精准匹配与费用口径
  const vm = buildViewModel({
    ledger,
    onlyRouted: false,
    magpieLive: {
      connected: true,
      accounts: [
        { provider: "claude", user: "setup-token-a", alias: "alice (Max 5x)", windows: [] },
        { provider: "codex", user: "custom-codex-id", alias: "work", windows: [] },
        { provider: "agy-cli", user: "orphan@example.com", alias: "", windows: [] },
      ],
    },
    now: new Date(2026, 11, 7), // 2026-12-07 local
  });

  assert.equal(vm.scope.active, false);
  assert.equal(vm.services.length, 4);
  assert.equal(vm.summary.isEmpty, false);
  // 匹配数：s1 (alias stem) + s2 (explicit) = 2，s_banned 未匹配，orphan 未建档
  assert.equal(vm.summary.magpieMatched, 2);
  assert.equal(vm.summary.magpieUnmatched, 1);
  assert.equal(vm.unmatchedMagpie[0].user, "orphan@example.com");
  assert.equal(vm.services.find((s) => s.id === "s_banned").magpie, null);

  // 月度订阅估值：s1 (100 * 7.2 = 720) + s2 (1200 / 12 = 100) = 820 CNY
  assert.equal(vm.summary.monthlyTotalCny, 820);
  assert.equal(vm.summary.monthlyTotalUsd, Number((820 / 7.2).toFixed(2)));

  // 卡片告警阈值 = 2，card_1 绑了 2 个付款账号应触发 overThreshold
  assert.equal(vm.paymentCards[0].overThreshold, true);
  assert.equal(vm.paymentCards[0].activeMaintainerCount, 2);

  // 续费日历：s1 (12/10 -> 3天) 排在 s2 (1/5 -> 29天) 之前
  assert.equal(vm.renewals.length, 2);
  assert.equal(vm.renewals[0].serviceId, "s1");
  assert.equal(vm.renewals[0].daysUntil, 3);
  assert.equal(vm.renewals[0].renewsMonthly, true);
  assert.equal(vm.renewals[1].serviceId, "s2");
  assert.equal(vm.renewals[1].daysUntil, 29);
  assert.equal(vm.renewals[1].renewsOn, "2027-01-05");
  assert.equal(vm.renewals[1].renewsMonthly, false);
  assert.equal(vm.renewals[1].hasCriticalAlert, true);

  // 设备反查
  assert.equal(vm.devices[0].maintainers.length, 1);
  assert.equal(vm.devices[0].services.length, 1);

  // 告警包含 critical
  assert.ok(vm.summary.criticalAlertsCount >= 1);
});

test("daysUntilDayOfMonth & formatMoney edge cases", () => {
  // 2026 年 2 月只有 28 天，31 号应 clamp 到 2 月 28 日
  assert.equal(daysUntilDayOfMonth(31, new Date(2026, 1, 25)), 3);
  assert.equal(daysUntilDayOfMonth(7, new Date(2026, 11, 7)), 0);
  assert.equal(daysUntilDayOfMonth(null), null);
  assert.equal(formatMoney(100, "USD"), "$100 USD");
  assert.equal(formatMoney(2949.99, "TRY"), "₺2949.99 TRY");
  assert.equal(formatMoney(null, "USD"), "");
});

test("Direct-card subscriptions, custom products, all billing cycles, and multi-currency display", async () => {
  await withTempStore(async (store) => {
    assert.equal(normalizeProductSlug("Perplexity Pro!"), "perplexity-pro");
    assert.equal(normalizeProductSlug("   ", "other"), "other");
    assert.equal(inferProductFromMagpieProvider("cursor"), "cursor");
    assert.equal(inferProductFromMagpieProvider("deepseek-api"), "deepseek");
    assert.equal(inferProductFromMagpieProvider("openrouter"), "openrouter");
    assert.equal(inferProductFromMagpieProvider("my_custom_llm"), "my-custom-llm");

    await store.upsertEntity("cards", normalizeCard, {
      id: "card_direct",
      name: "Primary Visa",
      brand: "Visa",
      last4: "4242",
      currency: "USD",
    });

    // 1) Direct card subscription with custom product & quarterly cycle ($60/qtr = $20/mo)
    await store.upsertEntity("services", normalizeService, {
      id: "svc_direct_qtr",
      product: "Perplexity",
      email: "user@example.com",
      status: "active",
      plan: "Pro Quarterly",
      maintainerId: "",
      cardIds: ["card_direct"],
      price: 60,
      currency: "USD",
      billingCycle: "quarterly",
      renewDay: 12,
      autoRenew: true,
    });

    // 2) Direct card weekly subscription ($12/wk = $52/mo)
    await store.upsertEntity("services", normalizeService, {
      id: "svc_weekly",
      product: "cursor",
      email: "dev@example.com",
      status: "active",
      plan: "Weekly Boost",
      maintainerId: "",
      cardIds: ["card_direct"],
      price: 12,
      currency: "USD",
      billingCycle: "weekly",
      renewDay: 14,
      nextRenewDate: "2026-12-03",
      autoRenew: true,
    });

    // 3) Pay-as-you-go subscription (excluded from monthly fixed total & renewal calendar)
    await store.upsertEntity("services", normalizeService, {
      id: "svc_payg",
      product: "openrouter",
      email: "api@example.com",
      status: "active",
      plan: "API Credits",
      maintainerId: "",
      cardIds: ["card_direct"],
      price: 50,
      currency: "USD",
      billingCycle: "payg",
      renewDay: 10,
      autoRenew: true,
    });

    // Transaction referencing cardId directly
    await store.upsertEntity("transactions", normalizeTransaction, {
      id: "tx_direct_1",
      date: "2026-12-01",
      product: "perplexity",
      serviceId: "svc_direct_qtr",
      cardId: "card_direct",
      accountEmail: "user@example.com",
      amount: 60,
      currency: "USD",
      status: "paid",
    });

    // Switch displayCurrency to USD
    await store.update((l) => {
      l.settings.displayCurrency = "USD";
      l.settings.onlyRouted = false;
      return l;
    });

    const ledger = await store.load();
    const vm = buildViewModel({
      ledger,
      magpieLive: { connected: false, accounts: [] },
      now: new Date(2026, 11, 7),
    });

    assert.equal(vm.summary.displayCurrency, "USD");
    // Monthly USD: $20 (quarterly) + $52 (weekly) = $72; payg excluded
    assert.equal(vm.summary.monthlyTotalDisplay, 72);
    assert.equal(vm.renewals.length, 2);
    assert.equal(vm.renewals.some((r) => r.serviceId === "svc_payg"), false);
    assert.equal(vm.renewals[0].maintainerChannel, "direct");
    assert.match(vm.renewals[0].maintainerEmail, /Primary Visa 4242/);
    // weekly: 12-03 + 7 days; quarterly: last paid 12-01 + 3 months on renewDay 12
    assert.deepEqual(
      vm.renewals.map((r) => [r.serviceId, r.renewsOn, r.daysUntil]),
      [
        ["svc_weekly", "2026-12-10", 3],
        ["svc_direct_qtr", "2027-03-12", 95],
      ],
    );

    // Direct card aggregation
    assert.equal(vm.paymentCards.length, 1);
    assert.equal(vm.paymentCards[0].directServiceCount, 3);
    assert.equal(vm.paymentCards[0].activeBindingCount, 3);
    assert.equal(vm.paymentCards[0].monthlyDisplay, 72);

    // Custom product preserved
    const perp = vm.services.find((s) => s.id === "svc_direct_qtr");
    assert.equal(perp.product, "perplexity");
    assert.equal(perp.cards.length, 1);
    const payg = vm.services.find((s) => s.id === "svc_payg");
    assert.equal(payg.priceKind, "payg");

    // Deleting card cascades to service.cardIds AND transaction.cardId
    await store.deleteEntity("cards", "card_direct");
    const afterDel = await store.load();
    assert.deepEqual(afterDel.services.find((s) => s.id === "svc_direct_qtr").cardIds, []);
    assert.equal(afterDel.transactions[0].cardId, "");
  });
});

test("convertCurrency, formatEquivalent, bilingual demo ledger, and resolveMagpieConfigDir", () => {
  const rates = { CNY: 1, USD: 7.2, EUR: 7.8, JPY: 0.048 };
  assert.equal(convertCurrency(100, "USD", "USD", rates), 100);
  assert.equal(Number(convertCurrency(720, "CNY", "USD", rates).toFixed(2)), 100);
  assert.equal(formatEquivalent(720, "CNY"), "¥720");
  assert.equal(formatEquivalent(99.5, "USD"), "$99.50");
  assert.equal(formatEquivalent(100, "USD"), "$100");

  const enDemo = createDemoLedger("en");
  const zhDemo = createDemoLedger("zh");
  assert.equal(enDemo.settings.displayCurrency, "USD");
  assert.equal(zhDemo.settings.displayCurrency, "CNY");
  assert.ok(enDemo.services.some((s) => !s.maintainerId && s.cardIds.length > 0));
  assert.ok(enDemo.maintainers.some((m) => m.channel === "apple"));
  assert.ok(zhDemo.cards[0].name.includes("主力"));

  const explicit = resolveMagpieConfigDir("/tmp/plugin-root", "/tmp/custom-magpie-dir");
  assert.equal(explicit, path.resolve("/tmp/custom-magpie-dir"));
});

// fetch() does not let a test choose the Host header, so raw node:http is used for it.
function rawGet(port, requestPath, headers) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path: requestPath, headers }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      })
      .on("error", reject);
  });
}

test("HTTP server honors configDir, X-Plugin-Key auth, CORS, settings, and localized demo APIs", async () => {
  const tmpDir = realpathSync(await mkdtemp(path.join(os.tmpdir(), "magpie-billing-srv-")));
  const { port, close, pageKey } = await startServer({
    port: 0,
    configDir: tmpDir,
    gateway: "http://127.0.0.1:1",
    returnServer: true,
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    // 1. Ping & static assets
    const ping = await fetch(`${base}/api/ping`).then((r) => r.json());
    assert.equal(ping.ok, true);
    assert.equal(ping.service, "magpie-account-map");
    assert.equal(ping.version, PKG_VERSION);

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(htmlRes.headers.get("referrer-policy"), "no-referrer");
    assert.ok(htmlRes.headers.get("content-security-policy").includes("connect-src 'self'"));
    const html = await htmlRes.text();
    assert.ok(html.includes(JSON.stringify(pageKey)));

    const i18nRes = await fetch(`${base}/i18n.js`);
    assert.equal(i18nRes.status, 200);

    // 2. Unauthorized without key & rejected cross-origin
    const unauth = await fetch(`${base}/api/state`);
    assert.equal(unauth.status, 401);

    const evilApi = await fetch(`${base}/api/state`, {
      headers: { Origin: "https://evil.example", "X-Plugin-Key": pageKey },
    });
    assert.equal(evilApi.status, 403);

    const evilRoot = await fetch(`${base}/`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evilRoot.status, 403);

    // DNS rebinding: same-origin GETs from a rebound attacker domain carry no Origin,
    // so a non-loopback Host (or smuggled userinfo Host) must be refused before leaking pageKey.
    const rebindRoot = await rawGet(port, "/", { Host: `evil.example:${port}` });
    assert.equal(rebindRoot.status, 421);
    assert.ok(!rebindRoot.body.includes(pageKey));
    const smuggledHost = await rawGet(port, "/", { Host: `evil.example@127.0.0.1:${port}` });
    assert.equal(smuggledHost.status, 421);
    assert.ok(!smuggledHost.body.includes(pageKey));
    const rebindExport = await rawGet(port, "/api/export", {
      Host: `evil.example:${port}`,
      "X-Plugin-Key": pageKey,
    });
    assert.equal(rebindExport.status, 421);
    for (const host of [`localhost:${port}`, `[::1]:${port}`]) {
      assert.equal((await rawGet(port, "/", { Host: host })).status, 200);
    }

    // 3. Authorized state points to temp configDir
    const st = await fetch(`${base}/api/state`, {
      headers: { "X-Plugin-Key": pageKey, Origin: "null" },
    }).then((r) => r.json());
    assert.equal(st.meta.configDir, tmpDir);
    assert.equal(st.meta.ledgerFile, path.join(tmpDir, "magpie-account-map", "ledger.json"));
    assert.equal(st.summary.isEmpty, true);

    // 4. Settings update + rate reset
    const setRes = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "X-Plugin-Key": pageKey, "Content-Type": "application/json" },
      body: JSON.stringify({ displayCurrency: "EUR", ratesToCny: { USD: 9.9 } }),
    }).then((r) => r.json());
    assert.equal(setRes.ok, true);
    assert.equal(setRes.state.settings.displayCurrency, "EUR");
    assert.equal(setRes.state.settings.ratesToCny.USD, 9.9);

    const resetRes = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "X-Plugin-Key": pageKey, "Content-Type": "application/json" },
      body: JSON.stringify({ resetRates: true }),
    }).then((r) => r.json());
    assert.equal(resetRes.state.settings.ratesToCny.USD, 7.2);
    assert.equal(resetRes.state.settings.displayCurrency, "EUR");

    // 5. Demo load (en) & clear preserving displayCurrency
    const demoRes = await fetch(`${base}/api/demo`, {
      method: "POST",
      headers: { "X-Plugin-Key": pageKey, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "load", lang: "en" }),
    }).then((r) => r.json());
    assert.equal(demoRes.state.summary.isEmpty, false);
    assert.equal(demoRes.state.settings.displayCurrency, "USD");

    const clearRes = await fetch(`${base}/api/demo`, {
      method: "POST",
      headers: { "X-Plugin-Key": pageKey, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear" }),
    }).then((r) => r.json());
    assert.equal(clearRes.state.summary.isEmpty, true);
    assert.equal(clearRes.state.settings.displayCurrency, "USD");
  } finally {
    await close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("OpenCode v1 plugin.server() starts in-process on options.port and closes cleanly", async () => {
  const tmpDir = realpathSync(await mkdtemp(path.join(os.tmpdir(), "magpie-billing-host-")));
  assert.equal(typeof plugin.id, "string");
  assert.equal(typeof plugin.server, "function");
  const handle = await plugin.server(
    { directory: tmpDir },
    { port: 0, gateway: "http://127.0.0.1:1" },
  );
  try {
    assert.equal(handle.ok, true);
    assert.ok(Number.isInteger(handle.port) && handle.port > 0);
    const ping = await fetch(`http://127.0.0.1:${handle.port}/api/ping`).then((r) => r.json());
    assert.equal(ping.ok, true);
    assert.equal(ping.version, PKG_VERSION);
  } finally {
    await handle.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
