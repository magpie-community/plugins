import assert from "node:assert/strict";
import test from "node:test";
import { normalizeOptions } from "../src/config.mjs";
import { classifyFailure, ColabError } from "../src/colab.mjs";
import { AccountRouter } from "../src/router.mjs";

function fixture(options = {}) {
  let time = 10_000;
  const config = normalizeOptions({
    accounts: ["a", "b", "c"].map((id) => ({ id, home: `/mock/${id}` })),
    allowExecution: true, cooldownMs: 100, quotaCooldownMs: 200, authCooldownMs: 300,
    ...options,
  });
  const balances = { a: 10, b: 20, c: 30 };
  const usageErrors = {};
  const executeErrors = {};
  const calls = { usage: [], execute: [] };
  const cli = {
    async usage(account) {
      calls.usage.push(account.id);
      if (usageErrors[account.id]) throw usageErrors[account.id];
      return { balance: balances[account.id], consumptionRateHourly: 1, activeAssignments: 0 };
    },
    async execute(account) {
      calls.execute.push(account.id);
      if (executeErrors[account.id]) throw executeErrors[account.id];
      return { output: "mock execution result" };
    },
  };
  const router = new AccountRouter(config, cli, { now: () => time });
  return { router, cli, balances, usageErrors, executeErrors, calls, advance: (duration) => { time += duration; } };
}

const job = { code: "print(1)", session: "prepared-session", replaySafe: true };

test("poll all balances with TTL and bounded concurrency", async () => {
  const context = fixture({ pollConcurrency: 2 });
  let inFlight = 0;
  let highest = 0;
  context.cli.usage = async () => {
    inFlight += 1;
    highest = Math.max(highest, inFlight);
    await new Promise((resolve) => setImmediate(resolve));
    inFlight -= 1;
    return { balance: 7 };
  };
  const result = await context.router.refresh();
  assert.equal(highest, 2);
  assert.equal(result.availableComputeUnits, 21);
  assert.equal(result.unknownAccounts, 0);
  await context.router.refresh();
  context.advance(30_000);
  await context.router.refresh();
  assert.equal(context.router.snapshot().accounts.every((account) => account.available), true);
});

test("usage cache and forced polling preserve account isolation", async () => {
  const context = fixture();
  await context.router.refresh();
  await context.router.refresh();
  assert.deepEqual(context.calls.usage, ["a", "b", "c"]);
  const result = await context.router.usage("b");
  assert.equal(result.user, "b");
  assert.equal(result.windows[0].balance, 20);
  assert.equal(result.windows[0].unit, "CU");
  assert.equal(result.windows[0].used, undefined);
  await context.router.refresh({ force: true });
  assert.equal(context.calls.usage.length, 6);
});

test("zero polling interval disables caching without hiding a freshly observed balance", async () => {
  const context = fixture({ pollIntervalMs: 0 });
  assert.equal((await context.router.refresh()).availableComputeUnits, 60);
  await context.router.refresh();
  assert.equal(context.calls.usage.length, 6);
});

test("unknown CU is reported as unknown, never as a zero balance", async () => {
  const context = fixture();
  context.usageErrors.a = new ColabError("auth");
  const usage = await context.router.usage("a");
  assert.equal(usage.balance, undefined);
  assert.deepEqual(usage.windows, []);
  assert.equal(context.router.snapshot().unknownAccounts, 3);
});

test("usage polling is demand driven and stale readings stop counting as available", async () => {
  const context = fixture();
  await context.router.refresh();
  context.advance(30_001);
  assert.equal(context.calls.usage.length, 3);
  assert.equal(context.router.snapshot().availableComputeUnits, 0);
  assert.equal(context.router.snapshot().totalKnownComputeUnits, 60);
  await context.router.refresh();
  assert.equal(context.router.snapshot().availableComputeUnits, 60);
});

test("exhausted and negative balances are skipped before dispatch", async () => {
  const context = fixture();
  context.balances.a = 0;
  context.balances.b = -1;
  const result = await context.router.execute(job);
  assert.equal(result.accountId, "c");
  assert.deepEqual(context.calls.execute, ["c"]);
  assert.equal(context.router.snapshot().accounts[0].failureKind, "quota");
});

test("minimum reserve excludes accounts at the threshold", async () => {
  const context = fixture({ minComputeUnits: 10 });
  assert.equal((await context.router.execute(job)).accountId, "b");
});

for (const kind of ["quota", "auth", "transient"]) {
  test(`${kind} failure retries next healthy account and holds failed profile in cooldown`, async () => {
    const context = fixture();
    context.executeErrors.a = new ColabError(kind);
    const result = await context.router.execute(job);
    assert.equal(result.accountId, "b");
    assert.deepEqual(result.attempts, ["a", "b"]);
    assert.equal(context.router.snapshot().events.some((event) => event.type === "failover" && event.accountId === "b"), true);
    const failed = context.router.snapshot().accounts[0];
    assert.equal(failed.failureKind, kind);
    assert.ok(failed.cooldownUntil > 10_000);
    await context.router.refresh({ force: true });
    assert.equal(context.calls.usage.filter((id) => id === "a").length, 1);
    assert.equal((await context.router.execute(job)).accountId, "b");
  });
}

test("successful routing remains sticky across calls", async () => {
  const context = fixture();
  context.balances.a = 0;
  await context.router.execute(job);
  context.advance(300);
  context.balances.a = 40;
  assert.equal((await context.router.execute(job)).accountId, "b");
  assert.equal(context.router.snapshot().accounts[0].status, "healthy");
});

test("routing defaults to sticky and is exposed in snapshots and selection events", async () => {
  const context = fixture();
  assert.equal(context.router.snapshot().routing, "sticky");
  assert.equal((await context.router.execute(job)).accountId, "a");
  const selected = context.router.snapshot().events.find((event) => event.type === "selected");
  assert.equal(selected.routing, "sticky");
  assert.equal(selected.balance, 10);
});

test("explicit sticky routing keeps the successful account despite higher balances", async () => {
  const context = fixture({ routing: "sticky" });
  assert.equal((await context.router.execute(job)).accountId, "a");
  context.balances.c = 100;
  await context.router.refresh({ force: true });
  assert.equal((await context.router.execute(job)).accountId, "a");
});

test("highest-cu tries eligible accounts in descending fresh balance order", async () => {
  const context = fixture({ routing: "highest-cu" });
  context.executeErrors.c = new ColabError("quota");
  context.executeErrors.b = new ColabError("transient");
  const result = await context.router.execute(job);
  assert.equal(result.accountId, "a");
  assert.deepEqual(result.attempts, ["c", "b", "a"]);
  const snapshot = context.router.snapshot();
  assert.equal(snapshot.routing, "highest-cu");
  assert.deepEqual(snapshot.events.filter((event) => event.type === "attempt").map((event) => ({
    accountId: event.accountId, routing: event.routing, balance: event.balance,
  })), [
    { accountId: "c", routing: "highest-cu", balance: 30 },
    { accountId: "b", routing: "highest-cu", balance: 20 },
    { accountId: "a", routing: "highest-cu", balance: 10 },
  ]);
});

test("highest-cu rechecks the invalidated successful balance before selecting again", async () => {
  const context = fixture({ routing: "highest-cu" });
  assert.equal((await context.router.execute(job)).accountId, "c");
  context.balances.c = 5;
  assert.equal((await context.router.execute(job)).accountId, "b");
  assert.deepEqual(context.calls.usage, ["a", "b", "c", "c"]);
  assert.equal(context.router.snapshot().accounts[2].balance, 5);
});

test("highest-cu uses refreshed balances when the cached readings expire", async () => {
  const context = fixture({ routing: "highest-cu" });
  await context.router.refresh();
  context.balances.a = 100;
  context.balances.c = 0;
  context.advance(30_000);
  assert.equal((await context.router.execute(job)).accountId, "a");
  assert.equal(context.calls.usage.length, 6);
  assert.deepEqual(context.calls.execute, ["a"]);
});

test("highest-cu ties use configured order initially and rotate after the last success", async () => {
  const context = fixture({ routing: "highest-cu" });
  Object.assign(context.balances, { a: 20, b: 20, c: 20 });
  const selected = [];
  for (let index = 0; index < 7; index += 1) {
    selected.push((await context.router.execute(job)).accountId);
  }
  assert.deepEqual(selected, ["a", "b", "c", "a", "b", "c", "a"]);
});

test("highest-cu tie rotation stays within the highest balance group", async () => {
  const context = fixture({ routing: "highest-cu" });
  Object.assign(context.balances, { a: 30, b: 5, c: 30 });
  const selected = [];
  for (let index = 0; index < 4; index += 1) {
    selected.push((await context.router.execute(job)).accountId);
  }
  assert.deepEqual(selected, ["a", "c", "a", "c"]);
});

test("round-robin rotates after each successful account and wraps to configured order", async () => {
  const context = fixture({ routing: "round-robin" });
  const selected = [];
  for (let index = 0; index < 7; index += 1) {
    selected.push((await context.router.execute(job)).accountId);
  }
  assert.deepEqual(selected, ["a", "b", "c", "a", "b", "c", "a"]);
  assert.deepEqual(context.calls.usage, ["a", "b", "c", "a", "b", "c", "a", "b", "c"]);
  assert.equal(context.router.snapshot().routing, "round-robin");
});

test("round-robin resumes after the successful failover account", async () => {
  const context = fixture({ routing: "round-robin" });
  context.executeErrors.a = classifyFailure("HTTP 429\nRetry-After: 1");
  const first = await context.router.execute(job);
  assert.equal(first.accountId, "b");
  assert.deepEqual(first.attempts, ["a", "b"]);
  assert.equal((await context.router.execute(job)).accountId, "c");
  assert.equal((await context.router.execute(job)).accountId, "b");
});

test("unsuccessful round-robin dispatch does not advance the successful-account cursor", async () => {
  const context = fixture({ routing: "round-robin" });
  await context.router.execute(job);
  context.executeErrors.b = new ColabError("quota");
  await assert.rejects(context.router.execute({ ...job, replaySafe: false }), /replaySafe/);
  assert.equal(context.router.snapshot().currentAccount, "a");
  context.advance(201);
  delete context.executeErrors.b;
  assert.equal((await context.router.execute(job)).accountId, "b");
});

for (const routing of ["sticky", "highest-cu", "round-robin"]) {
  test(`${routing} skips zero, unknown, cooling and reserve balances before dispatch`, async () => {
    const context = fixture({
      routing, minComputeUnits: 10,
      accounts: ["a", "b", "c", "d", "e"].map((id) => ({ id, home: `/mock/${id}` })),
    });
    Object.assign(context.balances, { a: 0, b: undefined, c: 1000, d: 10, e: 11 });
    context.router.fail(context.router.states.get("c"), new ColabError("auth"));
    const result = await context.router.execute(job);
    assert.equal(result.accountId, "e");
    assert.deepEqual(result.attempts, ["e"]);
    assert.deepEqual(context.calls.execute, ["e"]);
    assert.equal(context.calls.usage.includes("c"), false);
    const snapshot = context.router.snapshot();
    assert.equal(snapshot.accounts[1].balance, null);
    assert.equal(snapshot.accounts[1].failureKind, "parse");
    assert.equal(snapshot.accounts[3].failureKind, "quota");
  });

  test(`${routing} fails over on 429 and respects Retry-After cooldown`, async () => {
    const context = fixture({ routing });
    const first = routing === "highest-cu" ? "c" : "a";
    const next = "b";
    context.executeErrors[first] = classifyFailure("HTTP 429\nRetry-After: 1");
    const result = await context.router.execute(job);
    assert.deepEqual(result.attempts, [first, next]);
    const failed = context.router.snapshot().accounts.find((account) => account.id === first);
    assert.equal(failed.failureKind, "quota");
    assert.equal(failed.cooldownUntil, 11_000);
    await context.router.execute(job);
    assert.equal(context.calls.execute.filter((id) => id === first).length, 1);
    assert.equal(context.calls.usage.filter((id) => id === first).length, 1);
  });

  test(`${routing} requires replaySafe=true after a dispatched failure`, async () => {
    for (const replaySafe of [undefined, false]) {
      const context = fixture({ routing });
      const first = routing === "highest-cu" ? "c" : "a";
      context.executeErrors[first] = classifyFailure("HTTP 429\nsynthetic-private-value");
      await assert.rejects(context.router.execute({ ...job, replaySafe }), /replaySafe=true/);
      assert.deepEqual(context.calls.execute, [first]);
      assert.equal(JSON.stringify(context.router.snapshot()).includes("synthetic-private-value"), false);
    }
  });

  test(`${routing} exhausts each candidate once and returns sanitized unavailability`, async () => {
    const context = fixture({ routing });
    for (const id of ["a", "b", "c"]) context.executeErrors[id] = new ColabError("quota");
    const result = await context.router.execute(job);
    assert.deepEqual(result.attempts, routing === "highest-cu" ? ["c", "b", "a"] : ["a", "b", "c"]);
    assert.match(result.error, /No healthy/);
    assert.equal(result.state.routing, routing);
    assert.deepEqual((await context.router.execute(job)).attempts, []);
    assert.equal(context.calls.execute.length, 3);
  });

  test(`${routing} rechecks freshness before each failover dispatch`, async () => {
    const context = fixture({ routing, pollIntervalMs: 10 });
    context.cli.execute = async (account) => {
      context.calls.execute.push(account.id);
      context.advance(10);
      throw new ColabError("quota");
    };
    const result = await context.router.execute(job);
    assert.deepEqual(result.attempts, [routing === "highest-cu" ? "c" : "a"]);
    assert.match(result.error, /No healthy/);
  });
}

for (const routing of ["highest-cu", "round-robin"]) {
  test(`${routing} serializes selection and probes the last success before queued dispatch`, async () => {
    const context = fixture({ routing });
    let running = 0;
    let maximum = 0;
    context.cli.execute = async (account) => {
      context.calls.execute.push(account.id);
      running += 1;
      maximum = Math.max(maximum, running);
      await new Promise((resolve) => setImmediate(resolve));
      context.balances[account.id] = 0;
      running -= 1;
      return { output: "done" };
    };
    const results = await Promise.all([
      context.router.execute(job), context.router.execute(job), context.router.execute(job),
    ]);
    const expected = routing === "highest-cu" ? ["c", "b", "a"] : ["a", "b", "c"];
    assert.deepEqual(results.map((result) => result.accountId), expected);
    assert.equal(maximum, 1);
    assert.deepEqual(context.calls.usage, ["a", "b", "c", ...expected.slice(0, 2)]);
  });
}

test("cooldown expiry triggers a new probe and allows account recovery", async () => {
  const context = fixture();
  context.usageErrors.a = new ColabError("auth");
  await context.router.refresh();
  assert.equal((await context.router.usage("a")).signIn, "expired");
  context.advance(301);
  assert.equal(context.router.snapshot().accounts[0].status, "needs-probe");
  delete context.usageErrors.a;
  await context.router.refresh();
  assert.equal(context.router.snapshot().accounts[0].status, "healthy");
  assert.equal((await context.router.usage("a")).signIn, "kept");
});

test("Retry-After sets rest period and is capped", async () => {
  const context = fixture({ maxCooldownMs: 1000 });
  context.executeErrors.a = new ColabError("quota", 5000);
  await context.router.execute(job);
  assert.equal(context.router.snapshot().accounts[0].cooldownUntil, 11_000);
});

test("post-dispatch retries require explicit replaySafe, preflight skips do not", async () => {
  const context = fixture();
  context.executeErrors.a = new ColabError("quota");
  await assert.rejects(context.router.execute({ ...job, replaySafe: false }), /replaySafe/);
  assert.deepEqual(context.calls.execute, ["a"]);
  context.executeErrors.b = undefined;
  assert.equal((await context.router.execute({ ...job, replaySafe: false })).accountId, "b");
});

test("user code errors do not penalize account or replay", async () => {
  const context = fixture();
  context.executeErrors.a = new ColabError("command");
  await assert.rejects(context.router.execute(job), { kind: "command" });
  assert.deepEqual(context.calls.execute, ["a"]);
  assert.equal(context.router.snapshot().accounts[0].status, "healthy");
});

test("local installation failures fail closed without rotating accounts", async () => {
  const context = fixture();
  context.usageErrors.a = new ColabError("local");
  await assert.rejects(context.router.execute(job), { kind: "local" });
  assert.deepEqual(context.calls.execute, []);
});

test("unknown usage, unknown job errors and malformed usage fail without leaking messages", async () => {
  const context = fixture();
  context.usageErrors.a = new Error("synthetic-private-value");
  context.cli.usage = async () => ({ balance: NaN });
  await context.router.refresh();
  assert.equal(context.router.snapshot().availableComputeUnits, 0);
  assert.equal(JSON.stringify(context.router.snapshot()).includes("synthetic-private-value"), false);
  const second = fixture();
  second.executeErrors.a = new Error("synthetic-private-value");
  await assert.rejects(second.router.execute(job), { kind: "command" });
});

test("all unavailable accounts return finite attempts and observable state", async () => {
  const context = fixture();
  for (const id of ["a", "b", "c"]) context.executeErrors[id] = new ColabError("quota");
  const result = await context.router.execute(job);
  assert.deepEqual(result.attempts, ["a", "b", "c"]);
  assert.match(result.error, /No healthy/);
  assert.equal(result.state.availableComputeUnits, 0);
  assert.equal((await context.router.execute(job)).attempts.length, 0);
});

test("empty configuration is inert and clearly unavailable", async () => {
  const context = fixture({ accounts: [] });
  assert.equal((await context.router.execute(job)).state.accounts.length, 0);
  await assert.rejects(context.router.usage("a"), /Unknown configured/);
});

test("execution gate and argument validation run before any subprocess", async () => {
  const blocked = fixture({ allowExecution: false });
  await assert.rejects(blocked.router.execute(job), /disabled/);
  assert.deepEqual(blocked.calls.usage, []);
  const context = fixture();
  for (const invalid of [
    { ...job, code: "" }, { ...job, code: "x".repeat(131073) },
    { ...job, session: "--gpu" }, { ...job, replaySafe: "yes" },
  ]) {
    await assert.rejects(context.router.execute(invalid));
  }
  assert.deepEqual(context.calls.usage, []);
});

test("cancelled requests never change account health or dispatch", async () => {
  const context = fixture();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(context.router.execute(job, { signal: controller.signal }), { kind: "aborted" });
  assert.deepEqual(context.calls.usage, []);
  assert.equal(context.router.snapshot().accounts[0].failures, 0);
});

test("in-flight cancelled probe does not cool down a healthy profile", async () => {
  const context = fixture();
  const controller = new AbortController();
  context.cli.usage = async () => { controller.abort(); throw new ColabError("aborted"); };
  await assert.rejects(context.router.refresh({ signal: controller.signal }), { kind: "aborted" });
  assert.equal(context.router.snapshot().accounts[0].failures, 0);
});

test("concurrent executions serialize and invalidate the successful balance", async () => {
  const context = fixture();
  let running = 0;
  let maximum = 0;
  context.cli.execute = async () => {
    running += 1;
    maximum = Math.max(maximum, running);
    await new Promise((resolve) => setImmediate(resolve));
    running -= 1;
    return { output: "done" };
  };
  await Promise.all([context.router.execute(job), context.router.execute(job)]);
  assert.equal(maximum, 1);
  assert.equal(context.calls.usage.filter((id) => id === "a").length, 2);
  assert.equal(context.router.snapshot().accounts[0].stale, true);
});

test("concurrent usage probes deduplicate per account", async () => {
  const context = fixture();
  await Promise.all([context.router.usage("a"), context.router.usage("a")]);
  assert.deepEqual(context.calls.usage, ["a"]);
});

test("an older successful probe cannot erase a newer dispatch failure", async () => {
  const context = fixture();
  await context.router.refresh();
  let complete;
  context.cli.usage = () => new Promise((resolve) => { complete = resolve; });
  const pending = context.router.poll(context.router.account("a"), { force: true });
  context.router.fail(context.router.states.get("a"), new ColabError("quota"));
  complete({ balance: 100 });
  await pending;
  assert.equal(context.router.snapshot().accounts[0].status, "cooling");
});

test("event log is bounded and snapshots cannot mutate events", () => {
  const context = fixture();
  for (let index = 0; index < 120; index += 1) context.router.record("test", "a");
  const snapshot = context.router.snapshot();
  assert.equal(snapshot.events.length, 100);
  snapshot.events[0].type = "changed";
  assert.equal(context.router.snapshot().events[0].type, "test");
});
