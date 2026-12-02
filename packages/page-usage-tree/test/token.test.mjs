// plugins#1813: after a host swap the page holds a token the service no
// longer has. It loads itself again once for the new one, and doesn't loop
// on a token that stays refused. The page's own scripts run against real
// copies of the service.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "../lib/server.mjs";
import { openPage } from "../../../scripts/fake-page.mjs";

const ui = join(import.meta.dirname, "..", "ui");
const scripts = ["i18n.js", "view.js", "app.js"].map((file) => readFileSync(join(ui, file), "utf8"));
const load = async () => ({ summary: {}, providers: [], accounts: [] });

function served(answers) {
  return async (url, init) => {
    const res = await fetch(url, init);
    if (new URL(url).pathname.endsWith("/api/tree")) answers.push(res.status);
    return res;
  };
}

async function open(url, answers) {
  const html = await (await fetch(url)).text();
  const meta = {};
  for (const m of html.matchAll(/<meta name="([^"]+)" content="([^"]*)">/g)) meta[m[1]] = m[2];
  const page = openPage({ url, scripts, meta, fetch: served(answers) });
  await page.settle();
  assert.deepEqual(page.errors, []);
  return page;
}

test("a page served by a copy that went away loads itself again for the new token", async (t) => {
  const first = await startServer({ port: 0, load });
  const port = first.port;
  const url = `http://127.0.0.1:${port}/?theme=light&lang=en`;
  const answers = [];
  const page = await open(url, answers);
  assert.deepEqual(answers, [200]);
  assert.deepEqual(page.replaced, []);

  await first.close();
  const second = await startServer({ port, load });
  t.after(() => second.close());
  assert.notEqual(second.token, first.token);

  await page.fire("refresh");
  assert.deepEqual(answers, [200, 401]);
  assert.equal(page.replaced.length, 1, "the page loads itself again");
  const next = new URL(page.replaced[0]);
  assert.equal(next.searchParams.get("theme"), "light", "the address keeps what the launcher sent");
  assert.ok(next.searchParams.has("reauth"));

  const again = await open(next.href, answers);
  assert.deepEqual(answers, [200, 401, 200], "the new document carries the new token");
  assert.deepEqual(again.replaced, []);

  // A second swap later in the same frame recovers too: this document's
  // token was let in, so the mark from the first reload doesn't hold it.
  await second.close();
  const third = await startServer({ port, load });
  t.after(() => third.close());
  await again.fire("refresh");
  assert.equal(again.replaced.length, 1);
});

test("a token that stays refused shows the error instead of reloading again", async (t) => {
  const info = await startServer({ port: 0, load });
  t.after(() => info.close());
  const answers = [];
  const url = `http://127.0.0.1:${info.port}/?theme=light&lang=en`;
  const html = await (await fetch(url)).text();
  // A document as a reload would bring it, whose token is refused anyway.
  const meta = { "usage-tree-token": "not-the-token", "usage-tree-lang": "en" };
  assert.match(html, /usage-tree-token/);
  const page = openPage({ url: `${url}&reauth=1`, scripts, meta, fetch: served(answers) });
  await page.settle();
  await page.fire("refresh");
  assert.deepEqual(answers, [401, 401]);
  assert.deepEqual(page.replaced, [], "no reload loop");
  assert.equal(page.reloads, 0);

  // The first refusal of a document that wasn't reloaded yet does reload.
  const fresh = openPage({ url, scripts, meta, fetch: served(answers) });
  await fresh.settle();
  assert.equal(fresh.replaced.length, 1);
});
