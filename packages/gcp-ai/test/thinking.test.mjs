import "./network.mjs"
import { restoreFetchAfterEach } from "./restore-fetch.mjs"
import assert from "node:assert/strict"
import test from "./serial.mjs"
import plugin from "../index.mjs"
import { fakeGcloud } from "./gcloud.mjs"
import { checkModel, summarize } from "../lib/endpoint.mjs"
import { prepareThinking } from "../lib/thinking.mjs"

restoreFetchAfterEach()

// Promise.withResolvers is Node 22; the suite still runs on Node 20.
function deferred() {
  let resolve
  const promise = new Promise((res) => { resolve = res })
  return { promise, resolve }
}

// What magpie's Test button sends a plugin for a model the plugin serves on
// Gemini's protocol: the smallest question there is, with sixteen tokens
// for the answer and no thinking asked for (internal/provider/test.go).
const PROBE = JSON.stringify({
  contents: [{ role: "user", parts: [{ text: "hi" }] }],
  generationConfig: { maxOutputTokens: 16 },
})

// A regular call, as an agent's client sends it.
const call = (thinking) => JSON.stringify({
  contents: [{ role: "user", parts: [{ text: "hi" }] }],
  generationConfig: thinking ? { thinkingConfig: thinking } : {},
})

test("a Gemini 3 or later model is asked at a level, a 2.5 at a budget", () => {
  // a budget is turned away by a Gemini 3 or later ("Thinking budget is not
  // supported for this model. Use thinking level instead.")
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingBudget: 10000 } } }, "gemini-4-argon").body.generationConfig.thinkingConfig, { thinkingLevel: "medium" })
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingBudget: 4096, includeThoughts: true } } }, "gemini-3.8-flash").body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: "low" })
  // a level is turned away by a 2.5 ("thinking_level is not supported by this model")
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingLevel: "high" } } }, "gemini-2.5-flash").body.generationConfig.thinkingConfig, { thinkingBudget: 24000 })
  // the budget that turns the thinking off is the model's own
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }, "gemini-2.5-pro").body.generationConfig.thinkingConfig, { thinkingBudget: 128 })
  // a model that doesn't think keeps the request as it came
  const old = { generationConfig: { thinkingConfig: { thinkingBudget: 1024 } } }
  assert.equal(prepareThinking(old, "gemini-2.0-flash").changed, false)
  assert.equal(prepareThinking(old, "gemini-1.5-pro").changed, false)
  // the caller's body is never changed
  const body = { generationConfig: { thinkingConfig: { thinkingBudget: 10000 } } }
  const before = structuredClone(body)
  assert.equal(prepareThinking(body, "gemini-4-argon").changed, true)
  assert.deepEqual(body, before)
})

test("a request that leaves the model no room to think is asked at the least it takes", () => {
  // left untold, a Gemini 3 or later model thinks at medium, past the room a
  // small request leaves; a 2.5 Flash's thinking is turned off
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, "gemini-3.8-flash").body.generationConfig.thinkingConfig, { thinkingLevel: "low" })
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, "gemini-4-argon").body.generationConfig.thinkingConfig, { thinkingLevel: "low" })
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, "gemini-2.5-flash").body.generationConfig.thinkingConfig, { thinkingBudget: 0 })
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, "gemini-2.5-pro").body.generationConfig.thinkingConfig, { thinkingBudget: 128 })
  // a request with room for the answer is left as the caller sent it
  const room = { generationConfig: { maxOutputTokens: 4096 } }
  assert.equal(prepareThinking(room, "gemini-3.8-flash").changed, false)
  assert.equal(prepareThinking({ contents: [] }, "gemini-3.8-flash").changed, false)
})

test("a 2.5 left to choose how long it thinks stays that way", () => {
  // -1 is Google's "dynamic": every 2.5 takes it, and its least instead
  // would all but turn the thinking off
  for (const model of ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"]) {
    const body = { generationConfig: { thinkingConfig: { thinkingBudget: -1, includeThoughts: true } } }
    assert.equal(prepareThinking(body, model).changed, false, model)
  }
  // a model asked at a level chooses for itself when none is named
  assert.deepEqual(prepareThinking({ generationConfig: { temperature: 1, thinkingConfig: { thinkingBudget: -1, includeThoughts: true } } }, "gemini-3.8-flash").body.generationConfig, { temperature: 1, thinkingConfig: { includeThoughts: true } })
  assert.deepEqual(prepareThinking({ generationConfig: { temperature: 1, thinkingConfig: { thinkingBudget: -1 } } }, "gemini-4-argon").body.generationConfig, { temperature: 1 })
})

test("a level the model doesn't have goes as its nearest", () => {
  const at = (thinkingLevel, model) => prepareThinking({ generationConfig: { thinkingConfig: { thinkingLevel } } }, model).body.generationConfig.thinkingConfig
  // every Gemini 3 turns xhigh away, and no Gemini has a "max"
  for (const model of ["gemini-3.8-flash", "gemini-3.1-pro-preview", "gemini-3.9-new", "gemini-helium", "gemini-4-argon"]) {
    assert.deepEqual(at("xhigh", model), { thinkingLevel: "high" }, model)
    assert.deepEqual(at("max", model), { thinkingLevel: "high" }, model)
  }
  // a Gemini 4 that takes xhigh is asked at it, one not in the table too
  for (const model of ["gemini-4-neon", "gemini-4-new"]) {
    assert.deepEqual(at("xhigh", model), { thinkingLevel: "xhigh" }, model)
    assert.deepEqual(at("max", model), { thinkingLevel: "xhigh" }, model)
  }
  // minimal stays where the model takes it, and is low where it doesn't
  assert.deepEqual(at("minimal", "gemini-3.6-flash"), { thinkingLevel: "minimal" })
  assert.deepEqual(at("minimal", "gemini-3.8-flash"), { thinkingLevel: "low" })
  assert.deepEqual(at("MINIMAL", "gemini-3.9-new"), { thinkingLevel: "low" })
  // a 2.5 asked for minimal thinks its least, not a medium's budget
  assert.deepEqual(at("minimal", "gemini-2.5-pro"), { thinkingBudget: 128 })
  assert.deepEqual(at("minimal", "gemini-2.5-flash-lite"), { thinkingBudget: 512 })
  // a word that is no level is the caller's to answer for
  assert.deepEqual(at("loud", "gemini-3.8-flash"), { thinkingLevel: "loud" })
})

test("a request whose thinking isn't this file's to say goes as it came", () => {
  const small = { generationConfig: { maxOutputTokens: 16 } }
  for (const model of ["gemini-2.5-flash-image", "gemini-2.5-flash-preview-tts", "gemini-2.0-flash", "text-embedding-005"]) assert.equal(prepareThinking(small, model).changed, false, model)
  const snake = { generationConfig: { maxOutputTokens: 16, thinking_config: { thinking_level: "low" } } }
  assert.equal(prepareThinking(snake, "gemini-3.8-flash").changed, false)
})

// End to end through the loader's fetch, as magpie's Test button and an
// agent's call go: the body Vertex is sent is the prepared one.
test("the Test button's probe is asked the way the model takes its thinking (#2791)", { timeout: 30000 }, async () => {
  const fixture = await fakeGcloud()
  const original = globalThis.fetch
  const sent = []
  // the loader's background probe asks the endpoint behind the plugin's back;
  // it is the last request it makes, so the stub stays until it is answered
  const probed = deferred()
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input)
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "token", expires_in: 3600 })
    if (url.includes(":countTokens")) { probed.resolve(); return Response.json({ totalTokens: 1 }) }
    if (url.includes("/v1/projects/")) return Response.json({}, { status: 200 })
    const text = input instanceof Request ? await input.text() : String(init?.body ?? "")
    sent.push({ url, text })
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "hi" }] }, finishReason: "STOP" }] })
  }
  try {
    await fixture.setAdc()
    const hooks = await plugin()
    const auth = { project: "probe-project", accountId: "probe@example.com", authMode: "adc", cloudsdkConfig: fixture.sdk }
    const loaded = await hooks.auth.loader(async () => auth)
    const ask = (model, body) => loaded.fetch(`${loaded.baseURL}/models/${model}:generateContent`, {
      method: "POST", body, headers: { "content-type": "application/json" },
    })

    // the Test button's probe: the model is asked at the least thinking it
    // takes, so it answers inside the sixteen tokens it was given
    assert.equal((await ask("gemini-3.8-flash", PROBE)).status, 200)
    assert.match(sent.at(-1).url, /:generateContent$/)
    assert.deepEqual(JSON.parse(sent.at(-1).text).generationConfig, { maxOutputTokens: 16, thinkingConfig: { thinkingLevel: "low" } })

    // a regular call that named a budget for a model that turns one away is
    // asked at a level
    assert.equal((await ask("gemini-4-argon", call({ thinkingBudget: 10000, includeThoughts: true }))).status, 200)
    assert.deepEqual(JSON.parse(sent.at(-1).text).generationConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: "medium" })

    // a 2.5 model is asked at a budget
    assert.equal((await ask("gemini-2.5-flash", call({ thinkingLevel: "high" }))).status, 200)
    assert.deepEqual(JSON.parse(sent.at(-1).text).generationConfig.thinkingConfig, { thinkingBudget: 24000 })

    // a regular call that asks for room to answer is sent as it came
    const plain = JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] })
    assert.equal((await ask("gemini-3.8-flash", plain)).status, 200)
    assert.equal(sent.at(-1).text, plain)
  } finally {
    await Promise.race([probed.promise, new Promise((resolve) => setTimeout(resolve, 2000))])
    globalThis.fetch = original
    await fixture.close()
  }
})

test("a 429 is a quota or capacity answer, not a plain failure (#2791)", async () => {
  const original = globalThis.fetch
  const asked = []
  globalThis.fetch = async (input, init) => {
    asked.push(String(input?.url ?? input))
    return Response.json({ error: { code: 429, message: "Quota exceeded for quota metric 'Generate requests'.", status: "RESOURCE_EXHAUSTED" } }, { status: 429 })
  }
  try {
    const probe = await checkModel("token", "probe-project", "global", "gemini-4-neon")
    assert.match(asked.at(-1), /models\/gemini-4-neon:countTokens$/)
    assert.equal(probe.ok, false)
    assert.equal(probe.status, 429)
    // the caller is told the quota it is, not a failure with no name
    assert.equal(probe.quota, true)
    assert.match(probe.error, /RESOURCE_EXHAUSTED/)
    const said = summarize({
      project: "probe-project", location: "global", reachable: true, quota: true,
      locationTest: { ok: true, status: 200, ms: 5 },
      models: [probe], served: [],
    })
    assert.match(said, /quota exhausted \(429\)/)
    assert.doesNotMatch(said, /failed \(429\)/)
    assert.match(said, /RESOURCE_EXHAUSTED/)
  } finally { globalThis.fetch = original }
})
