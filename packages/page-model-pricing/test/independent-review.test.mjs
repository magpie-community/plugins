import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { collectMagpie } from "../src/magpie.js";
import { diffSnapshots, snapshotFromData } from "../src/changes.js";
import { startFeesService } from "../src/service.js";

function fixture(catalog, providers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-review-"));
  fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify(catalog));
  fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify({ providers, groups: [] }));
  return {
    dir,
    hiddenFile: path.join(dir, "hidden.json"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function channel(id, models) {
  return { id, label: id, models: models.map((model) => ({ model, displayName: model })) };
}

test("explicit Select none hides built-in models when the gateway is unavailable", () => {
  const magpie = fixture([], [{
    id: "builtin",
    name: "Built-in",
    models: [],
    noModels: true,
    pickedFrom: ["cached-model"],
  }]);
  try {
    const data = collectMagpie({ dir: magpie.dir, hiddenFile: magpie.hiddenFile });
    assert.equal(data.channels.length, 1);
    assert.equal(data.channels[0].models.length, 1);
    assert.equal(data.channels[0].models[0].badge, "未暴露");
    assert.match(data.channels[0].models[0].note, /选择不暴露模型/);
  } finally {
    magpie.cleanup();
  }
});

test("removing a complete channel still reports its models as removed", () => {
  const previous = snapshotFromData({ channels: [channel("demo", ["m1", "m2"])] });
  const current = snapshotFromData({ channels: [] });
  const changes = diffSnapshots(previous, current);
  assert.equal(changes.removedCount, 2);
  assert.equal(changes.removedChannels, 1);
  assert.deepEqual(changes.removed[0].models.map((model) => model.id), ["m1", "m2"]);
});

test("a transient gateway failure retries once and keeps the catalog ready", async () => {
  const magpie = fixture([
    { id: "demo", name: "Demo", models: [{ id: "m1", name: "M1", rate: 1 }] },
  ], [{ id: "demo", models: ["m1"] }]);
  let modelRequests = 0;
  let failNext = false;
  const gateway = http.createServer((req, res) => {
    if (req.url !== "/v1/models") {
      res.writeHead(404).end();
      return;
    }
    modelRequests += 1;
    if (failNext) {
      failNext = false;
      res.writeHead(503, { "content-type": "application/json" }).end("{}");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      data: [{ id: "demo/m1" }],
    }));
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const service = await startFeesService({
    magpieDir: magpie.dir,
    hiddenFile: magpie.hiddenFile,
    gatewayUrl: `http://127.0.0.1:${gateway.address().port}`,
    port: 0,
    pageKey: "review-key",
    intervalMs: 60_000,
  });
  try {
    const initial = await service.getData();
    assert.equal(initial.meta.gateway, "magpie");
    assert.equal(modelRequests, 1);

    failNext = true;
    const recovered = await service.refresh();
    assert.equal(recovered.meta.gateway, "magpie");
    assert.equal(recovered.meta.stale, false);
    assert.equal(modelRequests, 3, "initial read, one failed refresh, one successful retry");
    const health = await fetch(`http://127.0.0.1:${service.port}/_health`).then((response) => response.json());
    assert.equal(health.ready, true);
  } finally {
    await service.close();
    await new Promise((resolve) => gateway.close(resolve));
    magpie.cleanup();
  }
});
