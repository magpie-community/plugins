import assert from "node:assert/strict";
import test from "node:test";
import { configuration } from "../lib/config.mjs";
import { browseMemories } from "../lib/memories.mjs";

const config = { ...configuration({ bank: "hermes" }), api_key: "fixture" };
const base = "/v1/default/banks/hermes";
const at = "2026-06-01T00:00:00.000Z";

function service(respond) {
  const calls = [];
  const fetcher = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ path: pathname, params: searchParams, init });
    return respond(pathname, searchParams);
  };
  return { calls, browse: input => browseMemories(config, input, { fetcher }) };
}

test("session listing exposes only identifiers, counts and timing, never details or metadata", async () => {
  const { browse, calls } = service(() => Response.json({
    total: 28, totals: { thought_count: 18, extra: "private" },
    items: [{ session_id: "s-1", message_count: 23, turn_count: 11, checked_count: 8, thought_count: 2,
      saved_turn_count: 10, unsaved_turn_count: 1, checking: true, last_event_at: at, created_at: at,
      document_id: "private", settings: { tags: ["private"] }, metadata: { label: "private" },
      messages: ["private"], request: "private", thoughts: ["private"] }, { session_id: "s-2" }]
  }));
  const result = await browse({ mode: "sessions", limit: 1, offset: 9, q: "#123", start_date: at, tags: ["ignore"] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, base + "/sessions");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.body, undefined);
  assert.equal(new Headers(calls[0].init.headers).get("Authorization"), "Bearer fixture");
  assert.deepEqual(Object.fromEntries(calls[0].params), { start_date: at, q: "#123", limit: "1", offset: "9" });
  assert.equal(result.total, 28);
  assert.deepEqual(result.totals, { thoughtCount: 18 });
  assert.deepEqual(result.items, [{ id: "s-1", messageCount: 23, turnCount: 11, checkedCount: 8,
    thoughtCount: 2, savedTurnCount: 10, unsavedTurnCount: 1, checking: true, createdAt: at, at }]);
  assert.doesNotMatch(JSON.stringify(result), /private|metadata|fixture/);
});

test("1.4 activity requests only aggregate counts, filtering extra fields and arbitrary verdicts", async () => {
  const { browse, calls } = service(path => path === "/version"
    ? Response.json({ api_version: "1.4.1", features: { sessions: true } })
    : Response.json({ bucket_minutes: 60, turns: [{ at, count: 12, content: "private" }],
      thoughts: [{ at, count: 2, verdict: "used" }, { at, count: 3, verdict: "private" }],
      metadata: { label: "private" } }));
  const data = await browse({ mode: "session-activity", role: "any", session_id: "s/a?b=1&c", bucket_minutes: 60,
    start_date: at, end_date: "2026-06-02T00:00:00Z" });
  assert.deepEqual(calls.map(c => c.path), ["/version", base + "/sessions/activity"]);
  assert.ok(calls.every(c => c.init.method === "GET" && !c.init.body));
  assert.deepEqual(Object.fromEntries(calls[1].params), { start_date: at, end_date: "2026-06-02T00:00:00.000Z",
    role: "any", session_id: "s/a?b=1&c", bucket_minutes: "60" });
  assert.equal(data.bucketMinutes, 60);
  assert.deepEqual(data.turns, [{ at, count: 12 }]);
  assert.deepEqual(data.thoughts, [{ at, count: 2, verdict: "used" }, { at, count: 3, verdict: null }]);
  assert.doesNotMatch(JSON.stringify(data), /private|metadata|fixture/);
});

test("older and disabled deployments never resolve activity as an individual session", async () => {
  for (const version of [{ api_version: "1.2.1" }, { api_version: "1.3.3", features: { sessions: true } },
    { api_version: "1.4.1", features: { sessions: false } }, {}]) {
    const { browse, calls } = service(() => Response.json(version));
    assert.equal((await browse({ mode: "session-activity" })).unsupported, true);
    assert.deepEqual(calls.map(c => c.path), ["/version"]);
  }
});

test("missing routes degrade independently of permission, service and validation errors", async () => {
  for (const mode of ["sessions", "session-activity"]) {
    for (const status of [404, 405, 401, 403, 422, 503]) {
      const { browse, calls } = service(path => path === "/version"
        ? Response.json({ api_version: "1.4.1" }) : Response.json({ secret: "private" }, { status }));
      if ([404, 405].includes(status)) assert.equal((await browse({ mode })).unsupported, true);
      else await assert.rejects(browse({ mode }), { code: status === 503 ? "unavailable" : status === 422 ? "invalid" : "unauthorized" });
      assert.equal(calls.length, mode === "sessions" ? 1 : 2);
    }
  }
});

test("invalid session filters fail locally without fetching any session", async () => {
  const { browse, calls } = service(() => Response.json({}));
  for (const args of [{ bucket_minutes: 61 }, { bucket_minutes: 0 }, { role: "system" }, { session_id: [] },
    { start_date: "invalid" }, { start_date: at, end_date: at }]) {
    await assert.rejects(browse({ mode: "session-activity", ...args }), { code: "invalid" });
  }
  assert.equal(calls.length, 0);
});

test("tag filtering and pagination use the supported parameter set for each endpoint", async () => {
  const { browse, calls } = service(() => Response.json({ total: 78, items: [{ id: "one" }, { id: "two" }],
    roots: [{ id: "one", kind: "page" }, { id: "two", kind: "page" }] }));
  for (const mode of ["list", "documents", "mental-models", "directives", "pages"]) {
    const data = await browse({ mode, tags_match: "all_strict", tags: ["a", "b", "b"], limit: 1, offset: 1 });
    const { params } = calls.at(-1);
    assert.deepEqual(params.getAll("tags"), ["a", "b"]);
    assert.equal(params.get("tags_match"), ["mental-models", "directives"].includes(mode) ? "all" : "all_strict");
    assert.equal(data.items.length, 1);
    assert.equal(data.offset, 1);
    assert.equal(data.limit, 1);
    if (mode === "pages") {
      assert.equal(data.items[0].id, "two");
      assert.equal(data.total, 2);
      assert.equal(params.has("offset"), false);
    } else {
      assert.equal(params.get("offset"), "1");
      assert.equal(params.get("limit"), "1");
      assert.equal(data.total, 78);
    }
    if (mode === "mental-models") assert.equal(params.get("detail"), "content");
  }
  for (const mode of ["list", "documents", "pages", "recall", "reflect"]) {
    await browse({ mode, tags_match: "exact", q: "test" });
    const { params, init } = calls.at(-1);
    assert.equal(init.body ? JSON.parse(init.body).tags_match : params.get("tags_match"), "exact");
  }
  await assert.rejects(browse({ mode: "documents", tags: ["x".repeat(81)] }), { code: "invalid" });
});
