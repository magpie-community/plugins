import assert from "node:assert/strict";
import test from "node:test";
import { configuration } from "../lib/config.mjs";
import { Hindsight } from "../lib/hindsight.mjs";

const base = { hindsight_api: "http://127.0.0.1:8888", bank: "hermes" };

// A remote Hindsight with its ApiKeyTenantExtension turns away every request
// that has no Authorization: Bearer, so the plugin carries the key it is given
// and adds nothing when it is given none (plugins#2944).
test("every request carries the API key it was given, and none when it was given none (#2944)", async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers });
    return Response.json({ ok: true });
  };

  const plain = new Hindsight(configuration(base), fetcher);
  await plain.request("/health");
  await plain.request("/v1/x", { a: 1 });
  assert.deepEqual(seen.map((call) => call.headers.Authorization), [undefined, undefined]);

  seen.length = 0;
  const keyed = configuration({ ...base, api_key: "  k-123  " });
  assert.equal(keyed.api_key, "k-123");
  const client = new Hindsight(keyed, fetcher);
  await client.request("/health");
  await client.request("/v1/x", { a: 1 });
  assert.deepEqual(seen.map((call) => [call.method, call.headers.Authorization]), [
    ["GET", "Bearer k-123"],
    ["POST", "Bearer k-123"],
  ]);
  // the header is the only place it went: the body is the caller's own
  assert.equal(seen[1].url, "http://127.0.0.1:8888/v1/x");
});

test("the API key is trimmed, and a key with a control character is refused (#2944)", () => {
  assert.equal(configuration(base).api_key, "");
  assert.equal(configuration({ ...base, api_key: "  spaced  " }).api_key, "spaced");
  assert.throws(() => configuration({ ...base, api_key: "a\nb" }), /api_key/);
  assert.throws(() => configuration({ ...base, api_key: "x".repeat(600) }), /api_key/);
  assert.throws(() => configuration({ ...base, api_key: 42 }), /api_key/);
});
