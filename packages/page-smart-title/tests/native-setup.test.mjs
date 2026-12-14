import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const setup = fileURLToPath(new URL("../native/setup.mjs", import.meta.url));
async function fixture(t, client, initial, ...args) {
  const dir = await mkdtemp(join(tmpdir(), "smart-title-setup-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, "test-config");
  await writeFile(file, initial);
  return {
    read: () => readFile(file, "utf8"),
    run(action, expected = 0) {
      const { status, stderr } = spawnSync(process.execPath, [setup, action, client, file, ...args], { encoding: "utf8" });
      assert.equal(status, expected, stderr);
    },
  };
}

test("OpenCode registration is idempotent and preserves existing plugins", async t => {
  const original = { plugins: ["other"], unrelated: true };
  const f = await fixture(t, "opencode", JSON.stringify(original));
  f.run("install");
  f.run("install");
  const result = JSON.parse(await f.read());
  assert.equal(result.plugins.length, 2);
  assert.match(result.plugins[1].package, /^file:.*\/native\/opencode$/);
  f.run("uninstall");
  assert.deepEqual(JSON.parse(await f.read()), original);
});

test("DSH removes only its own title patch and keeps line endings", async t => {
  const original = "# local\r\n- id: keep\r\n  disabled: true\r\n";
  const f = await fixture(t, "dsh", original, "optional-session-title-all-prompts");
  f.run("install");
  f.run("install");
  assert.equal((await f.read()).match(/id: smart-title-dsh/g).length, 1);
  f.run("uninstall");
  assert.equal(await f.read(), original);
});

test("setup refuses to replace an unrelated Pi extension or invalid OpenCode settings", async t => {
  for (const client of ["pi", "opencode"]) {
    const f = await fixture(t, client, "// local customization");
    f.run("install", 1);
    assert.equal(await f.read(), "// local customization");
  }
});
