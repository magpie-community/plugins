import assert from "node:assert/strict";
import { homedir } from "node:os";
import { parse, resolve } from "node:path";
import test from "node:test";
import { normalizeOptions } from "../src/config.mjs";

test("defaults are inert and execution is disabled", () => {
  const config = normalizeOptions();
  assert.deepEqual(config.accounts, []);
  assert.equal(config.allowExecution, false);
  assert.equal(config.routing, "sticky");
  assert.equal(config.colabAuth, "adc");
  assert.equal(config.wsl, null);
  assert.ok(Object.isFrozen(config));
});

test("account profiles are copied and frozen", () => {
  const input = { accounts: [{ id: "research-a", home: "/tmp/colab-a" }] };
  const config = normalizeOptions(input);
  input.accounts[0].home = "/tmp/changed";
  assert.equal(config.accounts[0].home, resolve("/tmp/colab-a"));
  assert.ok(Object.isFrozen(config.accounts[0]));
});

for (const [description, options] of [
  ["unknown field", { token: "synthetic-test-value" }],
  ["bad object", []],
  ["null options", null],
  ["duplicate ids", { accounts: [{ id: "a", home: "/tmp/a" }, { id: "a", home: "/tmp/b" }] }],
  ["invalid id", { accounts: [{ id: "../escape", home: "/tmp/a" }] }],
  ["relative directory", { accounts: [{ id: "a", home: "./a" }] }],
  ["nested directories", { accounts: [{ id: "a", home: "/tmp/a" }, { id: "b", home: "/tmp/a/b" }] }],
  ["same directory", { accounts: [{ id: "a", home: "/tmp/a" }, { id: "b", home: "/tmp/a/../a" }] }],
  ["host home", { accounts: [{ id: "a", home: homedir() }] }],
  ["host ancestor", { accounts: [{ id: "a", home: parse(homedir()).root }] }],
  ["credential option", { accounts: [{ id: "a", home: "/tmp/a", token: "synthetic-test-value" }] }],
  ["shell executable", { colabExecutable: "colab; echo unexpected" }],
  ["negative threshold", { minComputeUnits: -1 }],
  ["nonfinite threshold", { minComputeUnits: Infinity }],
  ["invalid boolean", { allowExecution: "yes" }],
  ["invalid polling", { pollConcurrency: 0 }],
  ["invalid timeout", { probeTimeoutMs: 50_000 }],
  ["invalid cooldown", { maxCooldownMs: 1 }],
  ["too many profiles", { accounts: Array.from({ length: 33 }, (_, index) => ({ id: `profile-${index}`, home: `/tmp/profile-${index}` })) }],
]) {
  test(`reject ${description}`, () => assert.throws(() => normalizeOptions(options)));
}

const wsl = {
  distribution: "Ubuntu", user: "tester",
  executable: "/home/tester/.local/bin/colab",
  profilesRoot: "/home/tester/.local/share/magpie-colab/accounts",
};

test("WSL derives isolated Linux homes on every host and freezes config", () => {
  const config = normalizeOptions({
    wsl, colabAuth: "oauth2", routing: "highest-cu",
    accounts: [{ id: "a" }, { id: "b", home: `${wsl.profilesRoot}/custom b` }],
  });
  assert.equal(config.accounts[0].home, `${wsl.profilesRoot}/a`);
  assert.equal(config.accounts[1].home, `${wsl.profilesRoot}/custom b`);
  assert.ok(Object.isFrozen(config.wsl));
  assert.equal(config.colabAuth, "oauth2");
  assert.equal(config.routing, "highest-cu");
  assert.equal(normalizeOptions({ routing: "round-robin" }).routing, "round-robin");
});

test("WSL trailing slashes normalize before profile containment checks", () => {
  const config = normalizeOptions({
    wsl: { ...wsl, profilesRoot: `${wsl.profilesRoot}/` },
    accounts: [{ id: "a", home: `${wsl.profilesRoot}/a/` }],
  });
  assert.equal(config.wsl.profilesRoot, wsl.profilesRoot);
  assert.equal(config.accounts[0].home, `${wsl.profilesRoot}/a`);
});

for (const [description, options] of [
  ["invalid routing", { routing: "random" }],
  ["unsupported auth", { colabAuth: "token" }],
  ["invalid WSL object", { wsl: null }],
  ["unknown WSL field", { wsl: { ...wsl, token: "synthetic" } }],
  ["ambiguous executable", { wsl, colabExecutable: "colab" }],
  ["invalid distro", { wsl: { ...wsl, distribution: "--exec" } }],
  ["invalid user", { wsl: { ...wsl, user: "bad user" } }],
  ["Windows executable", { wsl: { ...wsl, executable: "C:\\colab.exe" } }],
  ["relative executable", { wsl: { ...wsl, executable: "colab" } }],
  ["mount profile root", { wsl: { ...wsl, profilesRoot: "/mnt/d/accounts" } }],
  ["root profile root", { wsl: { ...wsl, profilesRoot: "/" } }],
  ["traversal root", { wsl: { ...wsl, profilesRoot: "/home/tester/../accounts" } }],
  ["double-slash path", { wsl: { ...wsl, profilesRoot: "//home/tester/accounts" } }],
  ["control path", { wsl: { ...wsl, executable: "/bin/colab\n" } }],
  ["relative WSL home", { wsl, accounts: [{ id: "a", home: "a" }] }],
  ["Windows WSL home", { wsl, accounts: [{ id: "a", home: "D:\\profiles\\a" }] }],
  ["escaping WSL home", { wsl, accounts: [{ id: "a", home: "/tmp/a" }] }],
  ["root WSL home", { wsl, accounts: [{ id: "a", home: wsl.profilesRoot }] }],
  ["nested WSL home", { wsl, accounts: [{ id: "a" }, { id: "b", home: `${wsl.profilesRoot}/a/b` }] }],
]) {
  test(`reject ${description}`, () => assert.throws(() => normalizeOptions(options)));
}
