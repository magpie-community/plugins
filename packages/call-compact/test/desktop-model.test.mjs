import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { desktopAliasNumber, modelOf } from "../src/desktop-model.mjs";
import { onRequest } from "../src/counter.hooks.mjs";
import { listSessions } from "../src/store.mjs";
import { BRIDGE } from "../src/bridge.js";
import { CLAUDE_SUMMARY_PREFIX } from "../src/protocol.mjs";

test("Claude Desktop aliases resolve before prefix matching and share the real provider counter", async t => {
  // The real Desktop model observed on the user's gateway (not a test-only ID).
  assert.equal(desktopAliasNumber("xingchiapi/gpt-6.1-sol"), "5831405508");
  let catalogReads = 0;
  const server = createServer((req, res) => {
    assert.equal(req.url, "/v1/models");
    assert.notEqual(req.headers.authorization, "Bearer magpie-claude-desktop");
    catalogReads++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "xingchiapi/gpt-6.1-sol" }, { id: "other/claude-opus-5-5" }] }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const previous = process.env.MAGPIE_ADDR;
  process.env.MAGPIE_ADDR = `127.0.0.1:${server.address().port}`;
  t.after(() => {
    if (previous === undefined) delete process.env.MAGPIE_ADDR; else process.env.MAGPIE_ADDR = previous;
    server.closeAllConnections(); return new Promise(resolve => server.close(resolve));
  });
  const ctx = { agent: "claude-desktop", protocol: "anthropic", state: {}, session: "", options: { providers: ["xingchiapi"], interval: 3, stateDir: await mkdtemp(join(tmpdir(), "call-compact-alias-unit-")) } };
  const number = "5831405508";
  const aliases = [`mythos-magpie-${number}[1m]`, `anthropic/magpie-${number}`, `magpie-${number}.anthropic.claude-opus-5-5`];
  for (const [i, alias] of aliases.entries()) {
    const body = { model: alias, metadata: { user_id: JSON.stringify({ session_id: "desktop-real-shape" }) }, messages: [{ role: "user", content: "fixture" }] };
    const rewritten = await onRequest(body, { ...ctx, model: alias, state: {} });
    assert.equal(rewritten.model, alias, "the alias and [1m] sent to Magpie must stay intact");
    assert.equal(rewritten[BRIDGE].trigger, i === 2);
  }
  const next = await onRequest({ model: aliases[0], metadata: { session_id: "desktop-real-shape" }, messages: [{ role: "user", content: CLAUDE_SUMMARY_PREFIX + " Fresh context." }] }, { ...ctx, state: {} });
  assert.equal(next[BRIDGE].trigger, false);
  const [state] = await listSessions(ctx.options.stateDir);
  assert.equal(state.provider, "xingchiapi");
  assert.equal(state.model, "xingchiapi/gpt-6.1-sol");
  assert.equal(state.clientModel, aliases[0]);
  assert.equal(state.count, 1); assert.equal(state.cycle, 1);
  assert.equal(catalogReads, 1, "tool loops reuse the local catalog");
  const tierAlias = `mythos-magpie-${desktopAliasNumber("xingchiapi/gpt-6.1-sol\0haiku")}[1m]`;
  assert.equal(await modelOf(tierAlias, ctx), state.model);
  const other = `mythos-magpie-${desktopAliasNumber("other/claude-opus-5-5")}`;
  assert.equal(await onRequest({ model: other }, { ...ctx, session: "different", state: {} }), undefined);
  assert.equal((await listSessions(ctx.options.stateDir)).length, 1, "other providers must stay outside the policy");
});
