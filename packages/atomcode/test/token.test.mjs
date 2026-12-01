// plugins#1813: after a host swap the diagnostics page holds a token the
// service no longer has. It loads itself again once for the new one, and
// doesn't loop on a token that stays refused. The page's own script runs, in
// a frame whose storage throws as magpie's sandboxed one does, against real
// copies of the service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

import { startDiagnosticsService } from "../diagnostics.mjs";
import { openPage } from "../../../scripts/fake-page.mjs";

const app = readFileSync(new URL("../page/app.js", import.meta.url), "utf8");

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function copy(port) {
  const service = startDiagnosticsService({ port });
  await service.ready;
  return service;
}

async function open(url, answers, token) {
  if (token === undefined) {
    const html = await (await fetch(url)).text();
    token = /name="atomcode-token" content="([0-9a-f]+)"/.exec(html)?.[1];
  }
  const page = openPage({
    url,
    scripts: [app],
    meta: { "atomcode-token": token },
    fetch: async (u, init) => {
      const res = await fetch(u, init);
      if (new URL(u).pathname === "/api/state") answers.push(res.status);
      return res;
    },
  });
  await page.settle();
  assert.deepEqual(page.errors, []);
  return page;
}

test("a page served by a copy that went away loads itself again for the new token", async () => {
  const port = await freePort();
  let service = await copy(port);
  try {
    const url = `http://127.0.0.1:${port}/?theme=dark&lang=en`;
    const answers = [];
    const page = await open(url, answers);
    assert.deepEqual(answers, [200]);

    await service.stop();
    service = await copy(port);
    await page.fire("refresh");
    await page.fire("refresh"); // a second refusal before the page goes doesn't reload twice
    assert.deepEqual(answers, [200, 403, 403]);
    assert.equal(page.replaced.length, 1, "the page loads itself again");
    assert.equal(page.reloads, 0);
    const next = new URL(page.replaced[0]);
    assert.equal(next.searchParams.get("theme"), "dark", "the address keeps what the launcher sent");
    assert.ok(next.searchParams.has("reauth"));

    const again = await open(next.href, answers);
    assert.deepEqual(answers, [200, 403, 403, 200], "the new document carries the new token");
    assert.deepEqual(again.replaced, []);

    // a later swap recovers too: this document's token was let in
    await service.stop();
    service = await copy(port);
    await again.fire("refresh");
    assert.equal(again.replaced.length, 1);
  } finally {
    await service.stop();
  }
});

test("a token that stays refused shows the error instead of reloading again", async () => {
  const port = await freePort();
  const service = await copy(port);
  try {
    const answers = [];
    const url = `http://127.0.0.1:${port}/?lang=en`;
    const stuck = await open(`${url}&reauth=1`, answers, "0".repeat(64));
    await stuck.fire("refresh");
    assert.deepEqual(answers, [403, 403]);
    assert.deepEqual(stuck.replaced, [], "no reload loop");
    assert.equal(stuck.reloads, 0);

    // the first refusal of a document that no reload brought does reload
    const fresh = await open(url, answers, "0".repeat(64));
    assert.equal(fresh.replaced.length, 1);
  } finally {
    await service.stop();
  }
});
