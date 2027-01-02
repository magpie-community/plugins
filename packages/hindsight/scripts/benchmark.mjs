// No network, model calls or real user history. Measure injected UTF-8 bytes,
// exact wire prefix preservation and local hook time separately from model KV hits.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { createPlugin } from "../lib/plugin.mjs";

const variants = [["current", createPlugin]];
for (const [i, path] of process.argv.slice(2).entries()) {
  const old = await import(pathToFileURL(resolve(path, "lib/plugin.mjs")).href);
  variants.splice(i, 0, [i === 0 ? "baseline" : "comparison" + i, old.createPlugin]);
}
const user = content => ({ role: "user", content });
const ctx = (session, options) => ({
  state: {}, session, origin: "local", protocol: "chat", agent: "claude", success: true, options
});
const us = (series, p) => Math.round(series.sort((a, b) => a - b)[Math.floor(series.length * p)] * 1000);

async function bench(create, length, count = 96) {
  const history = [], runtime = [];
  let calls = 0, bytes = 0, peak = 0, stable = 0, tools = 0, previous;
  const gateway = create({ fetcher: async () => {
    calls++;
    return Response.json({ results: [{ text: "x".repeat(length) }] });
  } });
  const make = () => ctx("bench", { agents: ["claude"], capture: false });
  const send = async () => {
    const wire = structuredClone({ messages: history });
    const input = JSON.stringify(wire);
    const state = make();
    const t = performance.now();
    await gateway.onRequest(wire, state);
    runtime.push(performance.now() - t);
    const delta = Buffer.byteLength(JSON.stringify(wire)) - Buffer.byteLength(input);
    bytes += delta;
    peak = Math.max(peak, wire.messages.filter(m => m.content?.includes("<hindsight-memories>")).length);
    return { wire, state };
  };
  for (let i = 0; i < count; i++) {
    history.push(user("synthetic request " + i));
    const { wire, state } = await send();
    if (previous && JSON.stringify(wire.messages.slice(0, previous.length)) === JSON.stringify(previous)) stable++;
    const id = "call_" + i;
    const message = { role: "assistant", tool_calls: [{id}] };
    await gateway.onResponse({ choices: [{ finish_reason: "tool_calls", message }] }, state);
    history.push(message, { role: "tool", tool_call_id: id, content: "tool".repeat(300) });
    const next = await send();
    if (JSON.stringify(next.wire.messages.slice(0, -2)) === JSON.stringify(wire.messages)) tools++;
    previous = next.wire.messages;
    history.push({ role: "assistant", content: "done" });
  }
  return { length, requests: runtime.length, calls, bytes, peak, stable, boundaries: count-1, tools,
    hookMedianUs: us(runtime, .5), hookP95Us: us(runtime, .95) };
}

async function native(create) {
  const gateway = create({ nativePolicy: () => ({ recall: "active", capture: "active" }),
    fetcher: () => assert.fail("native request must never reach Hindsight") });
  const messages = Array.from({length: 200}, () => user("test".repeat(1000)));
  const durations = [];
  for (let i = 0; i < 2000; i++) {
    const state = ctx("native", { agent_mode: "auto" });
    const start = performance.now();
    await gateway.onRequest({ messages }, state);
    durations.push(performance.now() - start);
  }
  return { requests: durations.length, nativeMedianUs: us(durations, .5), nativeP95Us: us(durations, .95) };
}
for (const [variant, create] of variants) {
  await bench(create, 32, 8);
  for (const size of [64, 1800]) {
    const metrics = await bench(create, size);
    if (variant === "current") {
      assert.equal(metrics.calls, 96);
      assert.equal(metrics.tools, 96);
      assert.ok(metrics.peak <= 8);
      assert.ok(metrics.stable >= 80);
    }
    console.log(variant, JSON.stringify(metrics));
  }
  console.log(variant, JSON.stringify(await native(create)));
}
