import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import plugin from "../src/plugin.mjs";

test("the scoped market package loads its saved settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "call-compact-market-"));
  process.env.XDG_CONFIG_HOME = root;
  const config = join(root, "magpie");
  await mkdir(config);
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const pagePort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const options = { stateDir: join(root, "state"), pagePort };
  const entry = { spec: "@magpie-community/middleware-call-compact@0.3.8", options };
  await writeFile(join(config, "plugins.json"), JSON.stringify({ plugins: [entry] }));

  await plugin({}, options);
  const page = await fetch(`http://127.0.0.1:${pagePort}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /name="call-compact-token"/);
});

test("a replacement host serves the saved port after the old host releases it", async () => {
  const root = await mkdtemp(join(tmpdir(), "call-compact-handover-"));
  process.env.XDG_CONFIG_HOME = root;
  const config = join(root, "magpie");
  await mkdir(config);
  const oldHost = createServer();
  await new Promise(resolve => oldHost.listen(0, "127.0.0.1", resolve));
  const pagePort = oldHost.address().port;
  const options = { stateDir: join(root, "state"), pagePort };
  const entry = { spec: fileURLToPath(new URL("../", import.meta.url)), options };
  await writeFile(join(config, "plugins.json"), JSON.stringify({ plugins: [entry] }));
  try { await plugin({}, options); }
  finally { await new Promise(resolve => oldHost.close(resolve)); }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const page = await fetch(`http://127.0.0.1:${pagePort}/`);
      assert.match(await page.text(), /name="call-compact-token"/);
      return;
    } catch (error) {
      if ((error.cause?.code ?? error.code) !== "ECONNREFUSED") throw error;
    }
    await delay(100);
  }
  assert.fail("The replacement plugin did not take over the saved port");
});
