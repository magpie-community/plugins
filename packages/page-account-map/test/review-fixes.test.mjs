// Regression tests for the issues found in the magpie-community/plugins#2179 review:
// env-controlled binding, corrupt ledgers, lost concurrent writes, unread quota windows,
// live vendor reads on every request, providers.json reads, and monthly renewals for
// quarterly / yearly subscriptions.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";

import plugin from "../index.mjs";
import { normalizeWindow, readMagpieLive } from "../lib/magpie-live.mjs";
import {
  LedgerStore,
  LedgerUnreadableError,
  createEmptyLedger,
  normalizeCard,
  normalizeService,
} from "../lib/store.mjs";
import { buildViewModel, nextRenewal } from "../lib/view-model.mjs";
import { loopbackPeer, startServer } from "../server.mjs";

async function tempDir(prefix) {
  return realpathSync(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

// A gateway that answers /v1/magpie/quotas in magpie's shape and records what it was asked.
async function fakeGateway(items) {
  const asked = [];
  const server = createServer((req, res) => {
    asked.push(req.url);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: items }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => server.close() };
}

async function pageKeyOf(base) {
  const page = await fetch(`${base}/`);
  // only magpie's window may put the ledger in a frame
  assert.ok(page.headers.get("content-security-policy").includes(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`));
  const html = await page.text();
  return JSON.parse(html.match(/=("[0-9a-f]{48}")/)[1]);
}

test("inside Magpie the service ignores HOST / PORT / PAGE_KEY and binds loopback only", async () => {
  const saved = { HOST: process.env.HOST, PORT: process.env.PORT, PAGE_KEY: process.env.PAGE_KEY };
  process.env.HOST = "0.0.0.0";
  process.env.PORT = "1";
  process.env.PAGE_KEY = "leaked-from-env";
  const dir = await tempDir("magpie-billing-env-");
  let handle;
  try {
    handle = await plugin.server({ directory: dir }, { port: 0 });
    assert.notEqual(handle.port, 1);
    const base = `http://127.0.0.1:${handle.port}`;
    const key = await pageKeyOf(base);
    assert.notEqual(key, "leaked-from-env");
    // the listening socket is on 127.0.0.1, not every interface
    const { server } = await startServer({ port: 0, configDir: dir, returnServer: true });
    assert.equal(server.address().address, "127.0.0.1");
    server.close();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await handle?.close();
    await rm(dir, { recursive: true, force: true });
  }

  // a spoofed Host header can't stand in for the peer address
  assert.equal(loopbackPeer({ remoteAddress: "127.0.0.1" }), true);
  assert.equal(loopbackPeer({ remoteAddress: "::ffff:127.0.0.1" }), true);
  assert.equal(loopbackPeer({ remoteAddress: "::1" }), true);
  assert.equal(loopbackPeer({ remoteAddress: "192.168.1.20" }), false);
  assert.equal(loopbackPeer({ remoteAddress: "::ffff:10.0.0.5" }), false);
  assert.equal(loopbackPeer({}), false);
});

test("a corrupt ledger.json is never treated as empty or overwritten", async () => {
  const dir = await tempDir("magpie-billing-corrupt-");
  const file = path.join(dir, "magpie-account-map", "ledger.json");
  try {
    // a missing file is a new, empty ledger
    const store = new LedgerStore(path.join(dir, "absent.json"));
    assert.equal((await store.load()).cards.length, 0);

    const { port, server } = await startServer({ port: 0, configDir: dir, gateway: "http://127.0.0.1:1", returnServer: true });
    const base = `http://127.0.0.1:${port}`;
    const key = await pageKeyOf(base);
    const post = (body) =>
      fetch(`${base}/api/cards`, {
        method: "POST",
        headers: { "X-Plugin-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const n of [1, 2, 3]) assert.equal((await post({ name: `Card ${n}`, last4: `000${n}` })).status, 200);

    // truncate the file by 5 bytes, as in the review's repro
    const whole = await readFile(file, "utf8");
    const broken = whole.slice(0, -5);
    await writeFile(file, broken);

    const state = await fetch(`${base}/api/state`, { headers: { "X-Plugin-Key": key } });
    assert.equal(state.status, 503);
    assert.equal((await state.json()).code, "ledger_unreadable");
    assert.equal((await post({ name: "Card 4" })).status, 503);
    const replace = await fetch(`${base}/api/import`, {
      method: "POST",
      headers: { "X-Plugin-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "replace", data: createEmptyLedger() }),
    });
    assert.equal(replace.status, 503);
    assert.equal(await readFile(file, "utf8"), broken, "the unreadable file is left byte for byte");

    // valid JSON that isn't a ledger object is refused too
    await writeFile(file, "[]");
    await assert.rejects(new LedgerStore(file).load(), LedgerUnreadableError);

    // once the file is fixed, the ledger is back
    await writeFile(file, whole);
    const fixed = await fetch(`${base}/api/state`, { headers: { "X-Plugin-Key": key } }).then((r) => r.json());
    assert.equal(fixed.catalog.cards.length, 3);
    server.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent writes are applied one after another, none lost", async () => {
  const dir = await tempDir("magpie-billing-race-");
  try {
    const store = new LedgerStore(path.join(dir, "ledger.json"));
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.upsertEntity("cards", normalizeCard, { name: `Card ${i}` })),
    );
    assert.equal((await store.load()).cards.length, 20);

    // two LedgerStore objects on one file (the server rebuilds its store) share the queue
    const other = new LedgerStore(path.join(dir, "ledger.json"));
    await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => store.upsertEntity("cards", normalizeCard, { name: `A${i}` })),
      ...Array.from({ length: 10 }, (_, i) => other.upsertEntity("cards", normalizeCard, { name: `B${i}` })),
    ]);
    assert.equal((await store.load()).cards.length, 40);

    // and through HTTP, as in the review's repro
    const { port, server } = await startServer({ port: 0, configDir: dir, gateway: "http://127.0.0.1:1", returnServer: true });
    const base = `http://127.0.0.1:${port}`;
    const key = await pageKeyOf(base);
    const res = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        fetch(`${base}/api/cards`, {
          method: "POST",
          headers: { "X-Plugin-Key": key, "Content-Type": "application/json" },
          body: JSON.stringify({ name: `Http ${i}` }),
        }),
      ),
    );
    assert.ok(res.every((r) => r.status === 200));
    const saved = JSON.parse(await readFile(path.join(dir, "magpie-account-map", "ledger.json"), "utf8"));
    assert.equal(saved.cards.length, 20);
    server.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unread, text-only, unlimited and balance windows carry no percentage", () => {
  const unread = normalizeWindow({ name: "5 hours", used: 0, remaining: 100, notReadSince: "2026-12-08T00:00:00Z" });
  assert.equal(unread.used, null);
  assert.equal(unread.remaining, null);
  assert.equal(unread.notReadSince, "2026-12-08T00:00:00Z");

  const text = normalizeWindow({ name: "Credits", used: 0, remaining: 0, text: true, display: "1.2k / 3k" });
  assert.deepEqual([text.used, text.remaining, text.text, text.display], [null, null, true, "1.2k / 3k"]);

  const unlimited = normalizeWindow({ name: "Daily", unlimited: true, used: 0, remaining: 100 });
  assert.deepEqual([unlimited.used, unlimited.remaining, unlimited.unlimited], [null, null, true]);

  const wallet = normalizeWindow({ name: "Wallet", used: 0, remaining: 0, balance: 4.2, unit: "USD" });
  assert.deepEqual([wallet.used, wallet.remaining, wallet.balance, wallet.unit], [null, null, 4.2, "USD"]);

  const reading = normalizeWindow({ name: "7 days", used: 37.5, remaining: 62.5 });
  assert.deepEqual([reading.used, reading.remaining], [37.5, 62.5]);
});

test("quotas come from ?kept=1 with the gateway's alias, and providers.json is never read", async () => {
  const gw = await fakeGateway([
    {
      provider: "claude",
      name: "Claude",
      kind: "subscription",
      user: "me@example.com",
      alias: "from-gateway",
      windows: [{ name: "5 hours", used: 0, remaining: 100, notReadSince: "2026-12-08T00:00:00Z" }],
    },
  ]);
  const dir = await tempDir("magpie-billing-kept-");
  try {
    // a providers.json holding a key and an alias the plugin must not pick up
    await writeFile(
      path.join(dir, "providers.json"),
      JSON.stringify({ providers: [{ id: "claude", apiKey: "sk-secret", accountNames: { "me@example.com": "FROM_FILE" } }] }),
    );
    const live = await readMagpieLive({ gatewayUrl: gw.url });
    assert.equal(live.connected, true);
    assert.equal(live.accounts[0].alias, "from-gateway");
    assert.equal("active" in live.accounts[0], false);
    assert.equal("on" in live.accounts[0], false);

    const { port, server } = await startServer({ port: 0, configDir: dir, gateway: gw.url, returnServer: true });
    const base = `http://127.0.0.1:${port}`;
    const key = await pageKeyOf(base);
    for (let i = 0; i < 3; i++) await fetch(`${base}/api/state`, { headers: { "X-Plugin-Key": key } });
    const body = await fetch(`${base}/api/cards`, {
      method: "POST",
      headers: { "X-Plugin-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Visa" }),
    }).then((r) => r.text());
    assert.ok(!body.includes("FROM_FILE") && !body.includes("sk-secret"));
    assert.ok(gw.asked.length >= 5);
    assert.ok(gw.asked.every((u) => u === "/v1/magpie/quotas?kept=1"), gw.asked.join(", "));
    server.close();
  } finally {
    gw.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("quarterly, yearly and weekly subscriptions don't renew every month", () => {
  const now = new Date(2026, 5, 1); // 2026-06-01
  const svc = (extra) => normalizeService({ status: "active", autoRenew: true, ...extra });
  const paid = (date) => ({ date, status: "paid" });

  // yearly with only a renewDay: no anchor, so no renewal is invented
  assert.equal(nextRenewal(svc({ billingCycle: "yearly", renewDay: 3 }), [], now), null);
  // yearly from its last payment, on its renewDay
  assert.deepEqual(nextRenewal(svc({ billingCycle: "yearly", renewDay: 3 }), [paid("2026-03-03")], now), {
    date: "2027-03-03",
    days: 275,
  });
  // quarterly from an explicit next date, stepped past today
  assert.deepEqual(nextRenewal(svc({ billingCycle: "quarterly", nextRenewDate: "2026-02-15" }), [], now), {
    date: "2026-08-15",
    days: 75,
  });
  // a 31st that falls on a short month comes back to the 31st afterwards
  assert.equal(
    nextRenewal(svc({ billingCycle: "quarterly", renewDay: 31 }), [paid("2025-11-30")], new Date(2026, 2, 1)).date,
    "2026-05-31",
  );
  // weekly
  assert.equal(nextRenewal(svc({ billingCycle: "weekly", nextRenewDate: "2026-05-20" }), [], now).date, "2026-06-03");
  // monthly keeps its day of month
  assert.deepEqual(nextRenewal(svc({ billingCycle: "monthly", renewDay: 3 }), [], now), { date: "2026-06-03", days: 2 });
  // no renewal for one-time, pay-as-you-go, cancelled or a trial that has ended
  assert.equal(nextRenewal(svc({ billingCycle: "one-time", renewDay: 3 }), [], now), null);
  assert.equal(nextRenewal(svc({ billingCycle: "payg", renewDay: 3 }), [], now), null);
  assert.equal(nextRenewal(svc({ billingCycle: "monthly", renewDay: 3, status: "cancelled" }), [], now), null);
  assert.equal(nextRenewal(svc({ billingCycle: "trial", nextRenewDate: "2026-05-01", renewDay: 3 }), [], now), null);

  // the review's repro: a yearly service with renewDay 3 shows up in no month but its own
  const ledger = createEmptyLedger();
  ledger.settings.onlyRouted = false;
  ledger.services.push(svc({ id: "y1", product: "claude", email: "y@example.com", billingCycle: "yearly", renewDay: 3, price: 200 }));
  ledger.transactions.push({ id: "t1", serviceId: "y1", date: "2025-03-03", status: "paid", product: "claude", amount: 200, currency: "USD" });
  const months = [];
  for (let m = 0; m < 12; m++) {
    const vm = buildViewModel({ ledger, magpieLive: { connected: false, accounts: [] }, now: new Date(2026, m, 1) });
    if (vm.renewals.some((r) => r.daysUntil <= 31)) months.push(m + 1);
    assert.equal(vm.alerts.length, 0);
  }
  assert.deepEqual(months, [2, 3]); // Feb 1 and Mar 1 are within a month of 2026-03-03; nothing after
});
