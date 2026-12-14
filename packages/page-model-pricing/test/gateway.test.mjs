import assert from "node:assert/strict";
import test from "node:test";

import { readServedModels } from "../src/gateway.js";

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("gateway provider ids merge case-insensitively while model ids stay exact", async () => {
  const calls = [];
  const result = await readServedModels("http://fixture.invalid/", 50, {
    reachable: async () => true,
    fetch: async (url) => {
      calls.push(url);
      return jsonResponse({ data: [
        { id: "Qoder/GLM-5.3" },
        { id: "qoder/glm-5.3" },
        { id: "QODER/Other" },
        { id: "Auto/ignored" },
        { id: "GROUP/ignored" },
        { id: "malformed" },
      ] });
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["http://fixture.invalid/v1/models"]);
  assert.equal(result.byProvider.size, 1);
  assert.deepEqual([...result.byProvider.get("Qoder")], ["GLM-5.3", "glm-5.3", "Other"]);
  assert.deepEqual([...result.all], ["Qoder/GLM-5.3", "Qoder/glm-5.3", "Qoder/Other"]);
});

test("a malformed success payload falls back instead of claiming an empty gateway", async () => {
  const result = await readServedModels("http://fixture.invalid", 50, {
    reachable: async () => true,
    fetch: async () => jsonResponse({}),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /data 数组/);
});

test("a valid empty gateway list is still an authoritative empty answer", async () => {
  const result = await readServedModels("http://fixture.invalid", 50, {
    reachable: async () => true,
    fetch: async () => jsonResponse({ data: [] }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.byProvider.size, 0);
  assert.deepEqual([...result.all], []);
});

test("an invalid gateway url fails without throwing", async () => {
  const result = await readServedModels("not a url", 50);
  assert.equal(result.ok, false);
  assert.match(result.reason, /网关未监听/);
});

test("gateway failures stay non-throwing and actionable", async () => {
  const unreachable = await readServedModels("http://fixture.invalid", 50, {
    reachable: async () => false,
    fetch: async () => { throw new Error("must not fetch"); },
  });
  assert.equal(unreachable.ok, false);
  assert.match(unreachable.reason, /网关未监听/);

  const failed = await readServedModels("http://fixture.invalid", 50, {
    reachable: async () => true,
    fetch: async () => jsonResponse({}, 503),
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /HTTP 503/);
});
