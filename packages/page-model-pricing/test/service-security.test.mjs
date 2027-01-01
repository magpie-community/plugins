import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { probeExistingService, SERVICE_BUILD, SERVICE_LIMITS, startFeesService } from "../src/service.js";

function makeMagpie({ catalog, state = {}, hidden = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-security-"));
  const catalogFile = path.join(dir, "plugin-providers.json");
  const stateFile = path.join(dir, "providers.json");
  const hiddenFilePath = path.join(dir, "hidden.json");
  fs.writeFileSync(catalogFile, JSON.stringify(catalog), "utf8");
  fs.writeFileSync(stateFile, JSON.stringify(state), "utf8");
  fs.writeFileSync(hiddenFilePath, JSON.stringify({ models: hidden }), "utf8");
  return {
    dir,
    catalogFile,
    stateFile,
    hiddenFile: hiddenFilePath,
    options: { magpieDir: dir, hiddenFile: hiddenFilePath, gateway: false },
    readHidden: () => JSON.parse(fs.readFileSync(hiddenFilePath, "utf8")).models,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const demoCatalog = [
  {
    id: "demo",
    name: "Demo Channel",
    accounts: [{ id: "a" }],
    signedIn: true,
    models: [
      { id: "m1", rate: 1, context: 128000, output: 8192 },
      { id: "m2", rate: 2, context: 64000, output: 4096 },
    ],
  },
];

const demoState = {
  groups: [],
  providers: [{ id: "demo", models: ["m1", "m2"] }],
};

function rawRequest(port, { method = "GET", pathname = "/", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

function writeHeaders(pageKey, contentType = "application/json") {
  return { "x-magpie-key": pageKey, "content-type": contentType };
}

async function withTimeout(promise, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitFor(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}

test("maps write content type, JSON shape, and body size errors to 415/400/413", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "body-key", intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  const endpoint = `${origin}/api/models/hide`;
  try {
    const wrongType = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("body-key", "text/plain"),
      body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
    });
    assert.equal(wrongType.status, 415);
    assert.match((await wrongType.json()).error, /application\/json/);

    const malformed = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("body-key"),
      body: "{",
    });
    assert.equal(malformed.status, 400);
    assert.match((await malformed.json()).error, /JSON/);

    const empty = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("body-key"),
      body: "",
    });
    assert.equal(empty.status, 400);

    for (const body of ["null", "[]", "\"text\""]) {
      const nonObject = await fetch(endpoint, {
        method: "POST",
        headers: writeHeaders("body-key"),
        body,
      });
      assert.equal(nonObject.status, 400, body);
      assert.match((await nonObject.json()).error, /对象/);
    }

    const oversized = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("body-key"),
      body: JSON.stringify({ channel: "demo", model: "m1", hidden: true, padding: "x".repeat(70 * 1024) }),
    });
    assert.equal(oversized.status, 413);
    assert.match((await oversized.json()).error, /请求体过大/);

    const withCharset = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("body-key", "application/json; charset=utf-8"),
      body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
    });
    assert.equal(withCharset.status, 200);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("clamps an oversized bodyLimitBytes option to the documented maximum", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({
    ...magpie.options,
    port: 0,
    pageKey: "body-clamp-key",
    intervalMs: 10000,
    bodyLimitBytes: 2 ** 31,
  });
  try {
    const response = await fetch(`http://127.0.0.1:${service.port}/api/models/hide`, {
      method: "POST",
      headers: writeHeaders("body-clamp-key"),
      body: JSON.stringify({
        channel: "demo",
        model: "m1",
        hidden: true,
        padding: "x".repeat(SERVICE_LIMITS.bodyBytesMax),
      }),
    });
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, new RegExp(String(SERVICE_LIMITS.bodyBytesMax)));
    assert.deepEqual(magpie.readHidden(), []);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("rate limits only write requests and returns Retry-After", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({
    ...magpie.options,
    port: 0,
    pageKey: "rate-key",
    intervalMs: 10000,
    writeRateLimitMax: 1,
    writeRateLimitWindowMs: 60000,
  });
  const origin = `http://127.0.0.1:${service.port}`;
  try {
    const unauthenticated = await fetch(`${origin}/api/models/hide`, {
      method: "POST",
      headers: writeHeaders("wrong-key"),
      body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
    });
    assert.equal(unauthenticated.status, 401);

    const first = await fetch(`${origin}/api/models/hide`, {
      method: "POST",
      headers: writeHeaders("rate-key"),
      body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
    });
    assert.equal(first.status, 200);

    const read = await fetch(`${origin}/api/data`, { headers: { "x-magpie-key": "rate-key" } });
    assert.equal(read.status, 200, "GET polling must not consume the write bucket");

    const limited = await fetch(`${origin}/api/models/hide`, {
      method: "POST",
      headers: writeHeaders("rate-key"),
      body: JSON.stringify({ channel: "demo", model: "m1", hidden: true }),
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    assert.match((await limited.json()).error, /频繁/);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("accepts only the exact page key without echoing it", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const pageKey = "timing-key-123";
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey, intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/data`;
  try {
    assert.equal((await fetch(endpoint, { headers: { "x-magpie-key": pageKey } })).status, 200);
    for (const supplied of ["timing-key-456", "short", ""]) {
      const response = await fetch(endpoint, { headers: { "x-magpie-key": supplied } });
      assert.equal(response.status, 401);
      assert.equal((await response.text()).includes(pageKey), false);
    }
    const missing = await fetch(endpoint);
    assert.equal(missing.status, 401);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("accepts channel case differences and unique wrong-case model spellings, then writes canonical ids", async () => {
  const catalog = [{
    id: "DemoChannel",
    name: "Demo",
    signedIn: true,
    models: [{ id: "ModelX", rate: 1, context: 1000, output: 100 }],
  }];
  const state = { providers: [{ id: "DemoChannel", models: ["ModelX"] }] };
  const magpie = makeMagpie({ catalog, state });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "model-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  try {
    const missing = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("model-key"),
      body: JSON.stringify({ channel: "demochannel", model: "missing", hidden: true }),
    });
    assert.equal(missing.status, 404);
    assert.deepEqual(magpie.readHidden(), []);

    const hidden = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("model-key"),
      body: JSON.stringify({ channel: "demochannel", model: "modelx", hidden: true }),
    });
    assert.equal(hidden.status, 200);
    assert.deepEqual(magpie.readHidden(), ["DemoChannel/ModelX"]);
    const hiddenData = await hidden.json();
    const canonical = hiddenData.channels.find((channel) => channel.id === "DemoChannel").models[0];
    assert.equal(canonical.model, "ModelX");
    assert.equal(canonical.hidden, true);

    fs.writeFileSync(magpie.catalogFile, JSON.stringify([{
      id: "DemoChannel",
      name: "Demo",
      signedIn: true,
      models: [{ id: "Other", rate: 1, context: 1000, output: 100 }],
    }]), "utf8");
    const removed = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("model-key"),
      body: JSON.stringify({ channel: "DemoChannel", model: "ModelX", hidden: false }),
    });
    assert.equal(removed.status, 404, "validation must refresh the catalog before writing");
    assert.deepEqual(magpie.readHidden(), ["DemoChannel/ModelX"]);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("prefers exact model ids when case variants coexist and rejects ambiguous spellings", async () => {
  const catalog = [{
    id: "demo",
    name: "Demo",
    signedIn: true,
    models: [
      { id: "Model", rate: 1, context: 1000, output: 100 },
      { id: "model", rate: 1, context: 1000, output: 100 },
    ],
  }];
  const state = { groups: [], providers: [{ id: "demo", models: ["Model", "model"] }] };
  const magpie = makeMagpie({ catalog, state });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "case-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (model, hidden) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("case-key"),
    body: JSON.stringify({ channel: "DEMO", model, hidden }),
  });
  const modelState = (data, id) => data.channels.find((channel) => channel.id === "demo")
    .models.find((model) => model.model === id);
  try {
    const hiddenLower = await send("model", true);
    assert.equal(hiddenLower.status, 200);
    assert.deepEqual(magpie.readHidden(), ["demo/model"]);
    const lowerData = await hiddenLower.json();
    assert.equal(modelState(lowerData, "Model").hidden, false);
    assert.equal(modelState(lowerData, "model").hidden, true);

    assert.equal((await send("model", false)).status, 200);
    assert.deepEqual(magpie.readHidden(), []);

    const hiddenUpper = await send("Model", true);
    assert.equal(hiddenUpper.status, 200);
    assert.deepEqual(magpie.readHidden(), ["demo/Model"]);
    const upperData = await hiddenUpper.json();
    assert.equal(modelState(upperData, "Model").hidden, true);
    assert.equal(modelState(upperData, "model").hidden, false);

    const ambiguous = await send("MODEL", false);
    assert.equal(ambiguous.status, 404, "multiple case-insensitive candidates must not pick the first row");
    assert.deepEqual(magpie.readHidden(), ["demo/Model"]);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("matches slash-containing model ids exactly without hiding sibling model names", async () => {
  const catalog = [{
    id: "demo",
    name: "Demo",
    signedIn: true,
    models: [
      { id: "Team/Model", rate: 1, context: 1000, output: 100 },
      { id: "team/model", rate: 1, context: 1000, output: 100 },
      { id: "model", rate: 1, context: 1000, output: 100 },
    ],
  }];
  const state = { groups: [], providers: [{ id: "demo", models: ["Team/Model", "team/model", "model"] }] };
  const magpie = makeMagpie({ catalog, state });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "slash-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (hidden) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("slash-key"),
    body: JSON.stringify({ channel: "demo", model: "team/model", hidden }),
  });
  try {
    const hidden = await send(true);
    assert.equal(hidden.status, 200);
    assert.deepEqual(magpie.readHidden(), ["demo/team/model"]);
    const hiddenData = await hidden.json();
    const models = hiddenData.channels[0].models;
    assert.equal(models.find((model) => model.model === "Team/Model").hidden, false);
    assert.equal(models.find((model) => model.model === "team/model").hidden, true);
    assert.equal(models.find((model) => model.model === "model").hidden, false);

    assert.equal((await send(false)).status, 200);
    assert.deepEqual(magpie.readHidden(), []);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("restoring a slash-bearing bare id preserves its separate full-id meaning", async () => {
  const catalog = [
    { id: "demo", name: "Demo", signedIn: true, models: [{ id: "team/model", rate: 1, context: 1000, output: 100 }] },
    { id: "team", name: "Team", signedIn: true, models: [{ id: "model", rate: 1, context: 1000, output: 100 }] },
  ];
  const state = { groups: [], providers: [{ id: "demo", models: ["team/model"] }, { id: "team", models: ["model"] }] };
  const magpie = makeMagpie({ catalog, state, hidden: ["team/model"] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "dual-bare-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (channel, model) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("dual-bare-key"),
    body: JSON.stringify({ channel, model, hidden: false }),
  });
  try {
    const restoredBare = await send("demo", "team/model");
    assert.equal(restoredBare.status, 200);
    assert.deepEqual(magpie.readHidden(), ["TEAM/model"]);
    const bareData = await restoredBare.json();
    assert.equal(bareData.channels.find((channel) => channel.id === "demo").models[0].hidden, false);
    assert.equal(bareData.channels.find((channel) => channel.id === "team").models[0].hidden, true);

    const restoredFull = await send("team", "model");
    assert.equal(restoredFull.status, 200);
    assert.deepEqual(magpie.readHidden(), []);
    const fullData = await restoredFull.json();
    assert.equal(fullData.channels.find((channel) => channel.id === "demo").models[0].hidden, false);
    assert.equal(fullData.channels.find((channel) => channel.id === "team").models[0].hidden, false);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("restoring a slash-bearing full id preserves its separate bare-model meaning", async () => {
  const catalog = [
    { id: "demo", name: "Demo", signedIn: true, models: [{ id: "team/model", rate: 1, context: 1000, output: 100 }] },
    { id: "team", name: "Team", signedIn: true, models: [{ id: "model", rate: 1, context: 1000, output: 100 }] },
  ];
  const state = { groups: [], providers: [{ id: "demo", models: ["team/model"] }, { id: "team", models: ["model"] }] };
  const magpie = makeMagpie({ catalog, state, hidden: ["team/model"] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "dual-full-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (channel, model) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("dual-full-key"),
    body: JSON.stringify({ channel, model, hidden: false }),
  });
  try {
    const restoredFull = await send("team", "model");
    assert.equal(restoredFull.status, 200);
    assert.deepEqual(magpie.readHidden(), ["demo/team/model"]);
    const fullData = await restoredFull.json();
    assert.equal(fullData.channels.find((channel) => channel.id === "demo").models[0].hidden, true);
    assert.equal(fullData.channels.find((channel) => channel.id === "team").models[0].hidden, false);

    const restoredBare = await send("demo", "team/model");
    assert.equal(restoredBare.status, 200);
    assert.deepEqual(magpie.readHidden(), []);
    const bareData = await restoredBare.json();
    assert.equal(bareData.channels.find((channel) => channel.id === "demo").models[0].hidden, false);
    assert.equal(bareData.channels.find((channel) => channel.id === "team").models[0].hidden, false);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("ordinary hide uses a safe provider spelling when the canonical full id is also a bare model", async () => {
  const catalog = [{
    id: "Demo",
    name: "Demo",
    signedIn: true,
    models: [
      { id: "team/Model", rate: 1, context: 1000, output: 100 },
      { id: "Demo/team/Model", rate: 1, context: 1000, output: 100 },
    ],
  }];
  const state = { groups: [], providers: [{ id: "Demo", models: ["team/Model", "Demo/team/Model"] }] };
  const magpie = makeMagpie({ catalog, state, hidden: [] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "hide-collision-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("hide-collision-key"),
      body: JSON.stringify({ channel: "Demo", model: "team/Model", hidden: true }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(magpie.readHidden(), ["demo/team/Model"]);
    const data = await response.json();
    const models = new Map(data.channels[0].models.map((model) => [model.model, model]));
    assert.equal(models.get("team/Model").hidden, true);
    assert.equal(models.get("Demo/team/Model").hidden, false);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("restoring a legacy bare id preserves its full meaning without hiding a colliding bare model", async () => {
  const catalog = [
    {
      id: "Demo",
      name: "Demo",
      signedIn: true,
      models: [
        { id: "team/Model", rate: 1, context: 1000, output: 100 },
        { id: "Demo/team/Model", rate: 1, context: 1000, output: 100 },
      ],
    },
    { id: "Other", name: "Other", signedIn: true, models: [{ id: "demo/team/Model", rate: 1, context: 1000, output: 100 }] },
  ];
  const state = {
    groups: [],
    providers: [
      { id: "Demo", models: ["team/Model", "Demo/team/Model"] },
      { id: "Other", models: ["demo/team/Model"] },
    ],
  };
  const magpie = makeMagpie({ catalog, state, hidden: ["demo/team/Model"] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "legacy-collision-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("legacy-collision-key"),
      body: JSON.stringify({ channel: "Other", model: "demo/team/Model", hidden: false }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(magpie.readHidden(), ["DEMO/team/Model"]);
    const data = await response.json();
    const demoModels = new Map(data.channels.find((channel) => channel.id === "Demo").models.map((model) => [model.model, model]));
    const otherModels = new Map(data.channels.find((channel) => channel.id === "Other").models.map((model) => [model.model, model]));
    assert.equal(otherModels.get("demo/team/Model").hidden, false);
    assert.equal(demoModels.get("team/Model").hidden, true);
    assert.equal(demoModels.get("Demo/team/Model").hidden, false);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("restoring a full id preserves its bare meaning without hiding a colliding bare model", async () => {
  const catalog = [
    { id: "Demo", name: "Demo", signedIn: true, models: [{ id: "team/Model", rate: 1, context: 1000, output: 100 }] },
    { id: "Other", name: "Other", signedIn: true, models: [{ id: "demo/team/Model", rate: 1, context: 1000, output: 100 }] },
    { id: "Third", name: "Third", signedIn: true, models: [{ id: "Other/demo/team/Model", rate: 1, context: 1000, output: 100 }] },
  ];
  const state = {
    groups: [],
    providers: [
      { id: "Demo", models: ["team/Model"] },
      { id: "Other", models: ["demo/team/Model"] },
      { id: "Third", models: ["Other/demo/team/Model"] },
    ],
  };
  const magpie = makeMagpie({ catalog, state, hidden: ["demo/team/Model"] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "full-collision-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("full-collision-key"),
      body: JSON.stringify({ channel: "Demo", model: "team/Model", hidden: false }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(magpie.readHidden(), ["other/demo/team/Model"]);
    const data = await response.json();
    const byChannel = (id) => new Map(data.channels.find((channel) => channel.id === id).models.map((model) => [model.model, model]));
    assert.equal(byChannel("Demo").get("team/Model").hidden, false);
    assert.equal(byChannel("Other").get("demo/team/Model").hidden, true);
    assert.equal(byChannel("Third").get("Other/demo/team/Model").hidden, false);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("preserved full ids skip the legacy entry when the provider is already lowercase", async () => {
  const catalog = [
    { id: "demo", name: "Demo", signedIn: true, models: [{ id: "team/Model", rate: 1, context: 1000, output: 100 }] },
    { id: "Other", name: "Other", signedIn: true, models: [{ id: "demo/team/Model", rate: 1, context: 1000, output: 100 }] },
  ];
  const state = {
    groups: [],
    providers: [
      { id: "demo", models: ["team/Model"] },
      { id: "Other", models: ["demo/team/Model"] },
    ],
  };
  const magpie = makeMagpie({ catalog, state, hidden: ["demo/team/Model"] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "lowercase-preserved-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("lowercase-preserved-key"),
      body: JSON.stringify({ channel: "Other", model: "demo/team/Model", hidden: false }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(magpie.readHidden(), ["DEMO/team/Model"]);
    const data = await response.json();
    const demoModels = new Map(data.channels.find((channel) => channel.id === "demo").models.map((model) => [model.model, model]));
    const otherModels = new Map(data.channels.find((channel) => channel.id === "Other").models.map((model) => [model.model, model]));
    assert.equal(otherModels.get("demo/team/Model").hidden, false);
    assert.equal(demoModels.get("team/Model").hidden, true);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("returns 409 when every provider spelling collides with an existing bare model id", async () => {
  const modelIds = ["team/Model", "Demo/team/Model", "demo/team/Model", "DEMO/team/Model", "DEmo/team/Model"];
  const catalog = [{
    id: "Demo",
    name: "Demo",
    signedIn: true,
    models: modelIds.map((id) => ({ id, rate: 1, context: 1000, output: 100 })),
  }];
  const state = { groups: [], providers: [{ id: "Demo", models: modelIds }] };
  const magpie = makeMagpie({ catalog, state, hidden: [] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "no-safe-full-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("no-safe-full-key"),
      body: JSON.stringify({ channel: "Demo", model: "team/Model", hidden: true }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(magpie.readHidden(), []);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("idempotent hide and restore do not rewrite the hidden file", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "idem-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (hidden) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("idem-key"),
    body: JSON.stringify({ channel: "demo", model: "m1", hidden }),
  });
  try {
    assert.equal((await send(true)).status, 200);
    const old = new Date("2001-01-01T00:00:00.000Z");
    fs.utimesSync(magpie.hiddenFile, old, old);
    const beforeHide = fs.statSync(magpie.hiddenFile).mtimeMs;
    assert.equal((await send(true)).status, 200);
    assert.equal(fs.statSync(magpie.hiddenFile).mtimeMs, beforeHide);

    assert.equal((await send(false)).status, 200);
    fs.utimesSync(magpie.hiddenFile, old, old);
    const beforeRestore = fs.statSync(magpie.hiddenFile).mtimeMs;
    assert.equal((await send(false)).status, 200);
    assert.equal(fs.statSync(magpie.hiddenFile).mtimeMs, beforeRestore);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("legacy restore reuses one bare model index per write", async () => {
  const catalog = Array.from({ length: 500 }, (_, index) => ({
    id: `p-${index}`,
    name: `p-${index}`,
    signedIn: true,
    models: [
      { id: "legacy", rate: 1, context: 1000, output: 100 },
      { id: `m-${index}`, rate: 1, context: 1000, output: 100 },
    ],
  }));
  const state = {
    groups: [],
    providers: catalog.map((channel) => ({ id: channel.id, models: channel.models.map((model) => model.id) })),
  };
  const magpie = makeMagpie({ catalog, state, hidden: ["legacy"] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "index-reuse-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (hidden) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("index-reuse-key"),
    body: JSON.stringify({ channel: "p-0", model: "legacy", hidden }),
  });
  const countChannelScans = async (request) => {
    const original = Array.prototype.flatMap;
    let scans = 0;
    Array.prototype.flatMap = function counted(callback, thisArg) {
      if (this.length && this[0] && Array.isArray(this[0].models)) scans += 1;
      return original.call(this, callback, thisArg);
    };
    try {
      const response = await request();
      return { response, scans };
    } finally {
      Array.prototype.flatMap = original;
    }
  };
  try {
    const baseline = await countChannelScans(() => send(true));
    assert.equal(baseline.response.status, 200);
    const restored = await countChannelScans(() => send(false));
    assert.equal(restored.response.status, 200);
    assert.equal(restored.scans, baseline.scans + 2);
    assert.equal(magpie.readHidden().length, 499);
    assert.equal(magpie.readHidden().includes("legacy"), false);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("legacy restore verifies migrated models through one channel index", async () => {
  const catalog = Array.from({ length: 500 }, (_, index) => ({
    id: `p-${index}`,
    name: `p-${index}`,
    signedIn: true,
    models: [
      { id: "legacy", rate: 1, context: 1000, output: 100 },
      { id: `m-${index}`, rate: 1, context: 1000, output: 100 },
    ],
  }));
  const state = {
    groups: [],
    providers: catalog.map((channel) => ({ id: channel.id, models: channel.models.map((model) => model.id) })),
  };
  const magpie = makeMagpie({ catalog, state, hidden: ["legacy"] });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "verified-index-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const originalFind = Array.prototype.find;
  let channelLookups = 0;
  Array.prototype.find = function counted(callback, thisArg) {
    if (this.length && this[0] && typeof this[0].id === "string" && Array.isArray(this[0].models)) {
      channelLookups += 1;
    }
    return originalFind.call(this, callback, thisArg);
  };
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: writeHeaders("verified-index-key"),
      body: JSON.stringify({ channel: "p-0", model: "legacy", hidden: false }),
    });
    assert.equal(response.status, 200);
    assert.equal(channelLookups, 1);
    assert.equal(magpie.readHidden().length, 499);
    assert.equal(magpie.readHidden().includes("legacy"), false);
  } finally {
    Array.prototype.find = originalFind;
    await service.close();
    magpie.cleanup();
  }
});

test("restoring a legacy bare hidden id migrates only exact model ids and keeps case decoys", async () => {
  const catalog = [
    {
      id: "Alpha",
      name: "Alpha",
      signedIn: true,
      models: [
        { id: "Shared", rate: 1, context: 1000, output: 100 },
        { id: "shared", rate: 1, context: 1000, output: 100 },
      ],
    },
    {
      id: "Beta",
      name: "Beta",
      signedIn: true,
      models: [
        { id: "Shared", rate: 1, context: 1000, output: 100 },
        { id: "shared", rate: 1, context: 1000, output: 100 },
        { id: "SHARED", rate: 1, context: 1000, output: 100 },
      ],
    },
  ];
  const state = {
    groups: [],
    providers: [
      { id: "Alpha", models: ["Shared", "shared"] },
      { id: "Beta", models: ["Shared", "shared", "SHARED"] },
    ],
  };
  const magpie = makeMagpie({
    catalog,
    state,
    hidden: ["Shared", "ALPHA/Shared", "SHARED", "alpha/shared", "Beta/shared"],
  });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "legacy-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (channel) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("legacy-key"),
    body: JSON.stringify({ channel, model: "Shared", hidden: false }),
  });
  const modelState = (data, channelId, modelId) => data.channels.find((channel) => channel.id === channelId)
    .models.find((model) => model.model === modelId);
  try {
    const restoredAlpha = await send("alpha");
    assert.equal(restoredAlpha.status, 200);
    const alphaData = await restoredAlpha.json();
    assert.deepEqual(magpie.readHidden(), ["Beta/Shared", "Beta/shared", "SHARED", "alpha/shared"]);
    assert.equal(modelState(alphaData, "Alpha", "Shared").hidden, false);
    assert.equal(modelState(alphaData, "Alpha", "shared").hidden, true);
    assert.equal(modelState(alphaData, "Beta", "Shared").hidden, true);
    assert.equal(modelState(alphaData, "Beta", "shared").hidden, true);
    assert.equal(modelState(alphaData, "Beta", "SHARED").hidden, true);

    const restoredBeta = await send("beta");
    assert.equal(restoredBeta.status, 200);
    const betaData = await restoredBeta.json();
    assert.deepEqual(magpie.readHidden(), ["Beta/shared", "SHARED", "alpha/shared"]);
    assert.equal(modelState(betaData, "Beta", "Shared").hidden, false);
    assert.equal(modelState(betaData, "Beta", "shared").hidden, true);
    assert.equal(modelState(betaData, "Beta", "SHARED").hidden, true);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("serializes concurrent writes for the same model to a correct final state", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "concat-key", intervalMs: 10000 });
  const endpoint = `http://127.0.0.1:${service.port}/api/models/hide`;
  const send = (hidden) => fetch(endpoint, {
    method: "POST",
    headers: writeHeaders("concat-key"),
    body: JSON.stringify({ channel: "demo", model: "m1", hidden }),
  });
  try {
    const hides = await Promise.all(Array.from({ length: 6 }, () => send(true)));
    assert.ok(hides.every((response) => response.status === 200));
    assert.deepEqual(magpie.readHidden(), ["demo/m1"]);

    const restores = await Promise.all(Array.from({ length: 6 }, () => send(false)));
    assert.ok(restores.every((response) => response.status === 200));
    assert.deepEqual(magpie.readHidden(), []);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("health exposes safe readiness fields and remains probe-compatible", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const pageKey = "health-secret-key";
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey, intervalMs: 10000 });
  try {
    await service.refresh();
    const response = await fetch(`http://127.0.0.1:${service.port}/_health`);
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.ok, true);
    assert.equal(health.ready, true);
    assert.equal(health.plugin, "model-pricing");
    assert.equal(health.build, SERVICE_BUILD);
    assert.equal(health.cache.loaded, true);
    assert.equal(health.cache.stale, false);
    assert.equal(typeof health.cache.ageMs, "number");
    assert.equal(health.gateway, "config");
    assert.deepEqual(health.counts, {
      channels: 1,
      models: 2,
      free: 0,
      unpriced: 0,
      enabled: 2,
      hidden: 0,
      pools: 0,
    });
    assert.ok(health.uptimeMs >= 0);
    assert.equal(typeof health.requests.total, "number");
    assert.equal(typeof health.requests.active, "number");
    assert.equal(typeof health.requests.clientErrors, "number");
    assert.equal(typeof health.requests.serverErrors, "number");
    assert.equal(typeof health.requests.avgDurationMs, "number");
    assert.equal(typeof health.requests.maxDurationMs, "number");
    const serialized = JSON.stringify(health);
    assert.equal(serialized.includes(pageKey), false);
    assert.equal(serialized.includes(magpie.dir), false);
    assert.equal(serialized.includes(magpie.hiddenFile), false);
    const probed = await probeExistingService(service.port, { build: SERVICE_BUILD });
    const { requests: healthRequests, ...healthStable } = health;
    const { requests: probedRequests, ...probedStable } = probed;
    assert.deepEqual({
      ...probedStable,
      cache: { ...probedStable.cache, ageMs: healthStable.cache.ageMs },
      uptimeMs: healthStable.uptimeMs,
    }, healthStable);
    assert.ok(probedRequests.total > healthRequests.total);
    assert.equal(probedRequests.active, 0);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("request ids correlate server errors and health metrics stay bounded", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const pageKey = "request-id-secret";
  const originalReadFileSync = fs.readFileSync;
  const originalConsoleError = console.error;
  let service;
  try {
    service = await startFeesService({ ...magpie.options, port: 0, pageKey, intervalMs: 10000 });
    await service.refresh();
    const origin = `http://127.0.0.1:${service.port}`;
    const before = await (await fetch(`${origin}/_health`)).json();

    const denied = await fetch(`${origin}/api/data`);
    assert.equal(denied.status, 401);
    const deniedId = denied.headers.get("x-request-id");
    assert.match(deniedId, /^[0-9a-f]{16}$/);

    const forbidden = await rawRequest(service.port, {
      pathname: "/",
      headers: { host: `evil.example:${service.port}`, origin: "http://evil.example" },
    });
    assert.equal(forbidden.status, 403);
    const forbiddenId = forbidden.headers["x-request-id"];
    assert.match(forbiddenId, /^[0-9a-f]{16}$/);
    assert.notEqual(deniedId, forbiddenId);

    let logs = "";
    console.error = (...args) => { logs += `${args.join(" ")}\n`; };
    fs.readFileSync = function patchedReadFileSync(file, ...args) {
      if (String(file).endsWith("app.js")) throw new Error("fixture static read failure");
      return originalReadFileSync.call(this, file, ...args);
    };
    const failed = await fetch(`${origin}/app.js`);
    assert.equal(failed.status, 500);
    const failedId = failed.headers.get("x-request-id");
    assert.match(failedId, /^[0-9a-f]{16}$/);
    assert.notEqual(forbiddenId, failedId);

    const after = await (await fetch(`${origin}/_health`)).json();
    assert.equal(after.requests.total, before.requests.total + 4);
    assert.equal(after.requests.active, 0);
    assert.equal(after.requests.clientErrors, 2);
    assert.equal(after.requests.serverErrors, 1);
    assert.ok(after.requests.avgDurationMs >= 0);
    assert.ok(after.requests.maxDurationMs >= after.requests.avgDurationMs);
    assert.ok(logs.includes(failedId), logs);
    assert.match(logs, /fixture static read failure/);
    assert.equal(logs.includes(pageKey), false);
    assert.equal(JSON.stringify(after).includes(pageKey), false);
  } finally {
    fs.readFileSync = originalReadFileSync;
    console.error = originalConsoleError;
    if (service) await service.close();
    magpie.cleanup();
  }
});

test("does not reuse an older build on the same port and reports the mismatch", async () => {
  const oldBuild = "model-pricing@0.0.0-old";
  let probes = 0;
  const occupant = http.createServer((req, res) => {
    probes += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, plugin: "model-pricing", build: oldBuild }));
  });
  await new Promise((resolve, reject) => {
    occupant.once("error", reject);
    occupant.listen(0, "127.0.0.1", resolve);
  });
  const port = occupant.address().port;
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  try {
    await assert.rejects(
      startFeesService({ ...magpie.options, port, pageKey: "build-key", intervalMs: 10000 }),
      (error) => {
        assert.equal(error.code, "EADDRINUSE");
        assert.ok(error.message.includes(oldBuild), error.message);
        assert.ok(error.message.includes(SERVICE_BUILD), error.message);
        return true;
      },
    );
    assert.equal(probes, 1, "an older build must be diagnosed with one bounded probe");
  } finally {
    await new Promise((resolve) => occupant.close(resolve));
    magpie.cleanup();
  }
});

test("rejects spoofed Host and malicious Origin and only emits trusted CORS headers", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const pageKey = "cors-secret-key";
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey, intervalMs: 10000 });
  const port = service.port;
  try {
    const forgedHost = await rawRequest(port, {
      pathname: "/",
      headers: { host: `evil.example:${port}`, origin: `http://evil.example:${port}` },
    });
    assert.equal(forgedHost.status, 403);
    assert.equal(forgedHost.body.includes(pageKey), false);
    assert.equal(forgedHost.headers["access-control-allow-origin"], undefined);

    const forgedHostOnly = await rawRequest(port, { headers: { host: `evil.example:${port}` } });
    assert.equal(forgedHostOnly.status, 403);

    const sandboxRoot = await rawRequest(port, {
      pathname: "/",
      headers: { host: `127.0.0.1:${port}`, origin: "null" },
    });
    assert.equal(sandboxRoot.status, 200);
    assert.equal(sandboxRoot.headers["access-control-allow-origin"], undefined,
      "static HTML with the injected key must not be readable through CORS");

    const sandboxApi = await rawRequest(port, {
      pathname: "/api/data",
      headers: { host: `127.0.0.1:${port}`, origin: "null", "x-magpie-key": pageKey },
    });
    assert.equal(sandboxApi.status, 200);
    assert.equal(sandboxApi.headers["access-control-allow-origin"], "null");
    assert.equal(sandboxApi.headers["access-control-expose-headers"], "x-request-id");
    assert.match(sandboxApi.headers["x-request-id"], /^[0-9a-f]{16}$/);

    const sandboxPreflight = await rawRequest(port, {
      method: "OPTIONS",
      pathname: "/api/data",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "null",
        "access-control-request-method": "GET",
      },
    });
    assert.equal(sandboxPreflight.status, 204);
    assert.equal(sandboxPreflight.headers["access-control-allow-origin"], "null");

    const staticPreflight = await rawRequest(port, {
      method: "OPTIONS",
      pathname: "/app.js",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "null",
        "access-control-request-method": "GET",
      },
    });
    assert.equal(staticPreflight.status, 204);
    assert.equal(staticPreflight.headers["access-control-allow-origin"], undefined);

    const evilOrigin = await rawRequest(port, {
      pathname: "/api/data",
      headers: { host: `127.0.0.1:${port}`, origin: "http://evil.example", "x-magpie-key": pageKey },
    });
    assert.equal(evilOrigin.status, 403);
    assert.equal(evilOrigin.headers["access-control-allow-origin"], undefined);

    const evilPreflight = await rawRequest(port, {
      method: "OPTIONS",
      pathname: "/api/data",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "http://evil.example",
        "access-control-request-method": "GET",
      },
    });
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers["access-control-allow-origin"], undefined);

    const loopbackPreflight = await rawRequest(port, {
      method: "OPTIONS",
      pathname: "/api/data",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: "http://127.0.0.1:1234",
        "access-control-request-method": "GET",
        "access-control-request-headers": "x-magpie-key, x-evil",
      },
    });
    assert.equal(loopbackPreflight.status, 204);
    assert.equal(loopbackPreflight.headers["access-control-allow-origin"], "http://127.0.0.1:1234");
    assert.doesNotMatch(loopbackPreflight.headers["access-control-allow-headers"], /x-evil/i);

    const plainOptions = await rawRequest(port, { method: "OPTIONS", pathname: "/api/data" });
    assert.equal(plainOptions.status, 204);
    assert.equal(plainOptions.headers["access-control-allow-origin"], undefined);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("static HEAD responses have GET content lengths and services expose hardened defaults", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({
    ...magpie.options,
    port: 0,
    pageKey: "head-key",
    intervalMs: 10000,
    requestTimeoutMs: 20000,
    headersTimeoutMs: 8000,
    keepAliveTimeoutMs: 4000,
  });
  const origin = `http://127.0.0.1:${service.port}`;
  try {
    const get = await fetch(`${origin}/app.js`);
    const head = await fetch(`${origin}/app.js`, { method: "HEAD" });
    assert.equal(get.status, 200);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), get.headers.get("content-length"));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    assert.equal(get.headers.get("x-content-type-options"), "nosniff");
    assert.equal(get.headers.get("referrer-policy"), "no-referrer");
    assert.match(get.headers.get("permissions-policy"), /camera=\(\)/);
    assert.match(get.headers.get("content-security-policy"), /object-src 'none'/);
    assert.match(get.headers.get("content-security-policy"), /frame-src 'none'/);
    assert.ok(get.headers.get("content-security-policy").endsWith(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`));
    assert.equal(service.server.requestTimeout, 20000);
    assert.equal(service.server.headersTimeout, 8000);
    assert.equal(service.server.keepAliveTimeout, 4000);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("close is idempotent and stops accepting connections", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "close-key", intervalMs: 10000 });
  const origin = `http://127.0.0.1:${service.port}`;
  await service.refresh();
  const first = service.close();
  const second = service.close();
  assert.equal(first, second);
  await Promise.all([first, second]);
  assert.equal(service.server.listening, false);
  await assert.rejects(fetch(`${origin}/_health`));
  magpie.cleanup();
});

test("refresh failures return generic stale messages without paths or parser details", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "stale-key", intervalMs: 10000 });
  try {
    await service.refresh();
    fs.writeFileSync(magpie.catalogFile, "{broken", "utf8");
    await service.refresh();
    const response = await fetch(`http://127.0.0.1:${service.port}/api/data`, {
      headers: { "x-magpie-key": "stale-key" },
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    const data = JSON.parse(text);
    assert.equal(data.meta.stale, true);
    assert.match(data.meta.staleReason, /上次缓存/);
    assert.equal(data.meta.sourceFile, undefined);
    assert.equal(data.meta.stateFile, undefined);
    assert.equal(text.includes(magpie.catalogFile), false);
    assert.equal(text.includes("JSON"), false);

    const health = await (await fetch(`http://127.0.0.1:${service.port}/_health`)).json();
    assert.equal(health.ready, false);
    assert.equal(health.cache.stale, true);
    assert.equal(JSON.stringify(health).includes(magpie.dir), false);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("passes through a legal empty Magpie directory as ready data", async () => {
  const magpie = makeMagpie({ catalog: [], state: { providers: [] } });
  const service = await startFeesService({ ...magpie.options, port: 0, pageKey: "empty-key", intervalMs: 10000 });
  try {
    await service.refresh();
    const response = await fetch(`http://127.0.0.1:${service.port}/api/data`, {
      headers: { "x-magpie-key": "empty-key" },
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.meta.empty, true);
    assert.equal(data.error, undefined);
    assert.deepEqual(data.channels, []);
    const health = await (await fetch(`http://127.0.0.1:${service.port}/_health`)).json();
    assert.equal(health.ready, true);
    assert.equal(health.cache.stale, false);
    assert.equal(health.counts.channels, 0);
  } finally {
    await service.close();
    magpie.cleanup();
  }
});

test("probe rejects oversized health JSON instead of buffering an unbounded response", async () => {
  const occupant = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      ok: true,
      plugin: "model-pricing",
      build: SERVICE_BUILD,
      ready: true,
      padding: "x".repeat(70 * 1024),
    }));
  });
  await new Promise((resolve, reject) => {
    occupant.once("error", reject);
    occupant.listen(0, "127.0.0.1", resolve);
  });
  try {
    assert.equal(await probeExistingService(occupant.address().port), null);
  } finally {
    await new Promise((resolve) => {
      occupant.close(resolve);
      occupant.closeAllConnections?.();
    });
  }
});

test("probe requires ready by default but supports an explicit legacy allowance", async () => {
  let payload = { ok: true, plugin: "model-pricing", build: SERVICE_BUILD, ready: true };
  const occupant = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve, reject) => {
    occupant.once("error", reject);
    occupant.listen(0, "127.0.0.1", resolve);
  });
  try {
    const port = occupant.address().port;
    assert.equal((await probeExistingService(port, { build: SERVICE_BUILD })).ready, true);

    payload = { ...payload, ready: false };
    assert.equal(await probeExistingService(port, { build: SERVICE_BUILD }), null);
    assert.equal((await probeExistingService(port, { build: SERVICE_BUILD, requireReady: false })).ready, false);

    delete payload.ready;
    assert.equal(await probeExistingService(port, { build: SERVICE_BUILD }), null);
    assert.equal((await probeExistingService(port, { build: SERVICE_BUILD, requireReady: false })).ready, undefined);
  } finally {
    await new Promise((resolve) => {
      occupant.close(resolve);
      occupant.closeAllConnections?.();
    });
  }
});

test("probe does not follow redirects", async () => {
  let targetHits = 0;
  const target = http.createServer((req, res) => {
    targetHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, plugin: "model-pricing", build: SERVICE_BUILD, ready: true }));
  });
  await new Promise((resolve, reject) => {
    target.once("error", reject);
    target.listen(0, "127.0.0.1", resolve);
  });
  let redirect;
  try {
    redirect = http.createServer((req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${target.address().port}/_health` });
      res.end();
    });
    await new Promise((resolve, reject) => {
      redirect.once("error", reject);
      redirect.listen(0, "127.0.0.1", resolve);
    });
    assert.equal(await probeExistingService(redirect.address().port), null);
    assert.equal(targetHits, 0);
  } finally {
    if (redirect) {
      await new Promise((resolve) => {
        redirect.close(resolve);
        redirect.closeAllConnections?.();
      });
    }
    await new Promise((resolve) => {
      target.close(resolve);
      target.closeAllConnections?.();
    });
  }
});

test("probe clamps bodyLimitBytes to its documented maximum", async () => {
  const occupant = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      ok: true,
      plugin: "model-pricing",
      build: SERVICE_BUILD,
      ready: true,
      padding: "x".repeat(70 * 1024),
    }));
  });
  await new Promise((resolve, reject) => {
    occupant.once("error", reject);
    occupant.listen(0, "127.0.0.1", resolve);
  });
  try {
    const payload = await probeExistingService(occupant.address().port, {
      build: SERVICE_BUILD,
      bodyLimitBytes: 2 ** 31,
    });
    assert.equal(payload.build, SERVICE_BUILD);
    assert.equal(payload.padding.length, 70 * 1024);
  } finally {
    await new Promise((resolve) => {
      occupant.close(resolve);
      occupant.closeAllConnections?.();
    });
  }
});

test("timer options above Node's maximum fall back to safe defaults", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const originalSetInterval = globalThis.setInterval;
  const delays = [];
  globalThis.setInterval = function patchedSetInterval(callback, delay, ...args) {
    delays.push(delay);
    return originalSetInterval.call(this, callback, delay, ...args);
  };
  let service;
  try {
    service = await startFeesService({
      ...magpie.options,
      port: 0,
      pageKey: "timer-key",
      intervalMs: 2 ** 31,
      requestTimeoutMs: 2 ** 31,
      headersTimeoutMs: 2 ** 31,
      keepAliveTimeoutMs: 2 ** 31,
    });
    assert.equal(delays.at(-1), 60000);
    assert.equal(service.server.requestTimeout, 30000);
    assert.equal(service.server.headersTimeout, 10000);
    assert.equal(service.server.keepAliveTimeout, 5000);
  } finally {
    globalThis.setInterval = originalSetInterval;
    if (service) await service.close();
    magpie.cleanup();
  }
});

test("close waits for an in-flight refresh and does not persist a post-close snapshot", async () => {
  const magpie = makeMagpie({ catalog: demoCatalog, state: demoState });
  const snapshotFile = path.join(magpie.dir, "snapshot.json");
  let releaseGateway;
  const gatewayGate = new Promise((resolve) => { releaseGateway = resolve; });
  let markGatewayStarted;
  const gatewayStarted = new Promise((resolve) => { markGatewayStarted = resolve; });
  const gateway = http.createServer((req, res) => {
    if (req.url !== "/v1/models") {
      res.writeHead(404).end();
      return;
    }
    markGatewayStarted();
    void gatewayGate.then(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
    });
  });
  await new Promise((resolve, reject) => {
    gateway.once("error", reject);
    gateway.listen(0, "127.0.0.1", resolve);
  });
  let service;
  try {
    service = await startFeesService({
      ...magpie.options,
      port: 0,
      pageKey: "refresh-close-key",
      intervalMs: 10000,
      gateway: true,
      gatewayUrl: `http://127.0.0.1:${gateway.address().port}`,
      snapshotFile,
    });
    await withTimeout(gatewayStarted, 3000, "gateway refresh did not start");
    let closeSettled = false;
    const closing = service.close().then(() => { closeSettled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closeSettled, false, "close must wait for the active refresh");
    releaseGateway();
    await closing;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fs.existsSync(snapshotFile), false, "a closed service must not persist a late refresh");
  } finally {
    releaseGateway?.();
    if (service) {
      await service.close();
      await service.refresh();
    }
    await new Promise((resolve) => {
      gateway.close(resolve);
      gateway.closeAllConnections?.();
    });
    magpie.cleanup();
  }
});
