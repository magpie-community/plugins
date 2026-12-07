import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import * as entry from "../index.mjs";

test("exactly one plugin function is exported, importing does no work", async () => {
  assert.deepEqual(Object.keys(entry), ["ColabCliPlugin"]);
  const hooks = await entry.ColabCliPlugin({});
  assert.equal(Object.keys(hooks.tool).length, 2);
  assert.deepEqual(JSON.parse(await hooks.tool.status.execute()).accounts, []);
});

test("config hook adds an empty compute provider without inventing model IDs", async () => {
  const hooks = await entry.ColabCliPlugin({});
  const config = {};
  await hooks.config(config);
  assert.deepEqual(config.provider["colab-cli"].models, {});
  assert.equal((await (await hooks.auth.loader()).fetch()).status, 501);
});

test("host's multi-account OAuth hook stores profile aliases without Google secrets", async () => {
  const hooks = await entry.ColabCliPlugin({}, { accounts: [{ id: "a", home: "/mock/a" }] });
  const method = hooks.auth.methods[0];
  assert.equal(method.type, "oauth");
  assert.equal((await method.authorize({ profileId: "absent" })).type, "failed");
  const result = await (await method.authorize({ profileId: "a" })).callback();
  assert.equal(result.accountId, "a");
  assert.equal(result.profileId, "a");
  assert.equal(result.access, "");
  assert.equal(result.refresh, "");
  const unknown = await hooks.auth.usage(async () => undefined);
  assert.deepEqual(unknown.windows, []);
});

test("default execution is gated before looking for colab", async () => {
  const hooks = await entry.ColabCliPlugin({});
  await assert.rejects(hooks.tool.execute.execute({ code: "print(1)", session: "session" }), /disabled/);
});

test("full plugin flow uses only fake CLI profiles for CU polling and quota failover", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "magpie-colab-tests-"));
  try {
    const executable = fileURLToPath(new URL("./fixtures/fake-colab.mjs", import.meta.url));
    const hooks = await entry.ColabCliPlugin({}, {
      colabExecutable: executable, allowExecution: true,
      accounts: ["mock-empty", "mock-quota", "mock-healthy"].map((id) => ({ id, home: join(root, id) })),
    });
    const before = JSON.parse(await hooks.tool.status.execute({ refresh: true }));
    assert.equal(before.totalKnownComputeUnits, 50);
    assert.equal(before.accounts[0].status, "cooling");
    const result = JSON.parse(await hooks.tool.execute.execute({
      code: 'print("mock-only")', session: "shared", replaySafe: true,
    }));
    assert.deepEqual(result.attempts, ["mock-quota", "mock-healthy"]);
    assert.equal(JSON.parse(result.output).profile, "mock-healthy");
    assert.equal(JSON.parse(result.output).config, join(root, "mock-healthy", ".config/colab-cli/sessions.json"));
    const usage = await hooks.auth.usage(async () => ({ profileId: "mock-healthy" }));
    assert.equal(usage.windows[0].balance, 25);
    const state = JSON.parse(await hooks.tool.status.execute());
    assert.equal(state.accounts[1].failureKind, "quota");
    assert.equal(state.currentAccount, "mock-healthy");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
