import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { getEventListeners } from "node:events";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { loopbackFetch } from "../lib/loopback.mjs";
import { identityOf, publishOwner } from "../lib/lifecycle.mjs";
import { combineSignals } from "../lib/signals.mjs";

async function local(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test("loopback transport bypasses a real trap proxy per request, including child runtime env proxy opt-in", async (t) => {
  let targetHits = 0;
  let proxyHits = 0;
  const home = await mkdtemp(join(tmpdir(), "pelican-proxy-product-"));
  t.after(async () => {
    assert.equal(dirname(resolve(home)), resolve(tmpdir()));
    assert.ok(basename(home).startsWith("pelican-proxy-product-"));
    await rm(home, { recursive: true, force: true });
  });
  const target = await local(t, (req, res) => {
    targetHits++;
    if (req.url === "/") { res.end("local-only"); return; }
    assert.equal(req.headers.authorization, "Bearer local-test-only");
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") res.end(JSON.stringify({ data: [{ id: "mock/local" }] }));
    else if (req.url === "/v1/responses") res.end(JSON.stringify({ status: "completed", output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "mock-responses" }] },
    ] }));
    else res.end(JSON.stringify({ choices: [{ message: { content: "mock-chat" }, finish_reason: "stop" }] }));
  });
  let handoverHits = 0;
  const owner = identityOf();
  const handover = await local(t, (req, res) => {
    assert.equal(req.url, "/internal/handover");
    assert.equal(req.headers["x-pelican-control"], owner.controlToken);
    handoverHits++;
    res.writeHead(202); res.end("{}");
  });
  const handoverPort = Number(new URL(handover).port);
  await publishOwner(home, owner, handoverPort);
  const candidate = { ...identityOf(), parentPid: owner.parentPid,
    generation: { at: owner.generation.at + 1, nonce: "f".repeat(32) } };
  const proxy = await local(t, (_req, res) => { proxyHits++; res.writeHead(502); res.end("proxy trap"); });
  const original = { ...process.env };
  const script = `import { loopbackFetch } from ${JSON.stringify(new URL("../lib/loopback.mjs", import.meta.url).href)};
    import { createGateway } from ${JSON.stringify(new URL("../lib/gateway.mjs", import.meta.url).href)};
    import { requestHandover } from ${JSON.stringify(new URL("../lib/lifecycle.mjs", import.meta.url).href)};
    const r = await loopbackFetch(${JSON.stringify(target)}); console.log(r.status, await r.text());
    const options = { configDir: ${JSON.stringify(join(home, "empty-config"))},
      env: { MAGPIE_ADDR: ${JSON.stringify(target)}, MAGPIE_API_KEY: 'local-test-only' } };
    const chat = createGateway(options);
    const models = await chat.listModels();
    let text = '';
    await chat.generate({ model: models[0], prompt: 'offline', onText: chunk => { text += chunk; } });
    if (text !== 'mock-chat') throw new Error('chat failed');
    text = '';
    await createGateway({ ...options, requestMode: 'responses' }).generate({ model: models[0], prompt: 'offline',
      onText: chunk => { text += chunk; } });
    if (text !== 'mock-responses') throw new Error('responses failed');
    await requestHandover({ dataDir: ${JSON.stringify(home)}, port: ${handoverPort}, identity: ${JSON.stringify(candidate)} });
    console.log('product gateway and handover direct');`;
  const child = spawn(process.execPath, ["--eval", script, ...(process.versions.bun ? [] : ["--input-type=module"])], {
    env: { ...process.env, HOME: home, MAGPIE_CONFIG_DIR: join(home, "empty-config"), XDG_CONFIG_HOME: join(home, ".config"),
      HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy,
      http_proxy: proxy, https_proxy: proxy, all_proxy: proxy, NO_PROXY: "", no_proxy: "", NODE_USE_ENV_PROXY: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let error = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { error += chunk; });
  const result = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
  assert.equal(result, 0, error);
  assert.match(output, /200 local-only/);
  assert.match(output, /product gateway and handover direct/);
  assert.equal(targetHits, 4);
  assert.equal(handoverHits, 1);
  assert.equal(proxyHits, 0);
  assert.deepEqual({ ...process.env }, original, "shared process environment is unchanged");
});

test("loopback transport streams bytes, supports cancellation and never follows a redirect", async (t) => {
  let closed;
  const disconnected = new Promise((resolve) => { closed = resolve; });
  let writes = 0;
  const target = await local(t, (req, res) => {
    if (req.url === "/redirect") { res.writeHead(302, { location: "https://example.invalid" }); res.end(); return; }
    res.write("first");
    writes++;
    if (req.url === "/complete") { res.end("last"); return; }
    res.on("close", closed);
  });
  assert.equal(await (await loopbackFetch(`${target}/complete`)).text(), "firstlast");
  await assert.rejects(loopbackFetch(`${target}/redirect`, { redirect: "error" }), /重定向/);
  const controller = new AbortController();
  const response = await loopbackFetch(`${target}/stream`, { signal: controller.signal });
  const reader = response.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "first");
  controller.abort();
  await assert.rejects(reader.read());
  await disconnected;
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  const cancelled = await loopbackFetch(`${target}/stream`);
  await cancelled.body.cancel();
  assert.equal(writes, 3);
  await assert.rejects(loopbackFetch("https://example.invalid"), /本机/);
  await assert.rejects(loopbackFetch("http://userinfo@127.0.0.1"), /本机/);
});

test("loopback transport decodes bounded parser inputs with gzip/deflate/br and rejects unknown or malformed encodings", async (t) => {
  const text = "本机流式响应 ".repeat(100);
  const encoders = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync };
  const target = await local(t, (req, res) => {
    const encoding = req.url.slice(1);
    const payload = encoders[encoding] ? encoders[encoding](text) : Buffer.from("invalid compressed payload");
    res.writeHead(200, { "content-encoding": encoding === "broken" ? "gzip" : encoding, "content-length": payload.length });
    res.end(payload);
  });
  for (const encoding of Object.keys(encoders)) {
    const response = await loopbackFetch(`${target}/${encoding}`);
    assert.equal(await response.text(), text);
    assert.equal(response.headers.get("content-encoding"), null);
    assert.equal(response.headers.get("content-length"), null);
  }
  await assert.rejects(loopbackFetch(`${target}/unknown`), /不支持的内容编码/);
  await assert.rejects((await loopbackFetch(`${target}/broken`)).text());
});

test("scoped signal fan-in deduplicates inputs and removes every listener on abort or dispose", () => {
  const first = new AbortController();
  const second = new AbortController();
  const joined = combineSignals([first.signal, second.signal, first.signal, undefined]);
  assert.equal(getEventListeners(first.signal, "abort").length, 1);
  assert.equal(getEventListeners(second.signal, "abort").length, 1);
  const reason = new Error("cancel fan-in");
  first.abort(reason);
  assert.equal(joined.signal.reason, reason);
  assert.equal(getEventListeners(first.signal, "abort").length, 0);
  assert.equal(getEventListeners(second.signal, "abort").length, 0);
  const disposed = combineSignals([second.signal, second.signal]);
  disposed.dispose();
  assert.equal(getEventListeners(second.signal, "abort").length, 0);
});

test("startup retry completes in an otherwise handle-free process instead of exiting with a pending promise", async () => {
  const script = `import { waitForRetry } from ${JSON.stringify(new URL("../lib/lifecycle.mjs", import.meta.url).href)};
    await waitForRetry(new AbortController().signal, 1); console.log('retry completed');`;
  const child = spawn(process.execPath, ["--eval", script, ...(process.versions.bun ? [] : ["--input-type=module"])],
    { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  const result = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
  assert.equal(result, 0);
  assert.match(output, /retry completed/);
});
