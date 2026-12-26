// The System One path: magpie's decision request, rewritten for the platform
// and sent with the plugin's key. Everything runs against the local fake.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { InkStoneAuthPlugin } from "./index.mjs"
import { systemOneBody, systemOneFetch } from "./lib/decision.mjs"
import { DECISION_MODEL_ID, decisionModel, isChatCandidate } from "./lib/models.mjs"
import { fakeInkStone, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

const parsed = (obj) => JSON.parse(systemOneBody(JSON.stringify(obj)))

test("the model is the platform id, whatever provider prefix magpie adds", () => {
  expect(parsed({ model: "intern-inkstone/intern-decision-4b", questions: {} }).model).toBe(DECISION_MODEL_ID)
  expect(parsed({ model: "intern-decision-4b", questions: {} }).model).toBe(DECISION_MODEL_ID)
  expect(parsed({ questions: {} }).model).toBe(DECISION_MODEL_ID)
})

test("a noul question without criteria gets the true/false pair; one with criteria keeps its own", () => {
  const out = parsed({
    model: "x",
    questions: {
      bare: { type: "noul", instructions: "Is it red?" },
      own: { type: "noul", instructions: "Is it red?", criteria: { true: "red", false: "not red" } },
    },
  })
  expect(out.questions.bare.criteria).toEqual({
    true: "The stated condition is true.",
    false: "The stated condition is false.",
  })
  expect(out.questions.own.criteria).toEqual({ true: "red", false: "not red" })
})

test("a choice's choices array becomes the criteria object", () => {
  const out = parsed({
    model: "x",
    questions: { route: { type: "choice", instructions: "Which?", choices: ["billing", "support"] } },
  })
  expect(out.questions.route).toEqual({
    type: "choice",
    instructions: "Which?",
    criteria: { billing: "billing", support: "support" },
  })
})

test("a body that is not a JSON object is passed on unchanged", () => {
  expect(systemOneBody("not json")).toBe("not json")
  expect(systemOneBody("[1,2]")).toBe("[1,2]")
})

test("the decision model is a decides row, never a chat candidate, even without metadata", () => {
  expect(decisionModel().decides).toBe(true)
  expect(isChatCandidate({ id: DECISION_MODEL_ID }, undefined)).toBe(false)
})

test("the fetch sends the plugin's key and hands the platform's reply back, errors included", async () => {
  f = fakeInkStone()
  f.route("POST /v1/systemone", () => json({ error: "bad" }, 422))
  const res = await systemOneFetch(
    f.origin + "/v1/systemone",
    { method: "POST", body: JSON.stringify({ model: "p/intern-decision-4b", questions: {} }) },
    "sk-test",
  )
  expect(res.status).toBe(422)
  expect(await res.json()).toEqual({ error: "bad" })
  expect(f.seen[0].headers.get("authorization")).toBe("Bearer sk-test")
  expect(f.seen[0].json.model).toBe(DECISION_MODEL_ID)
})

test("the loader's fetch takes {baseURL}/systemone, with the key and the normalised model", async () => {
  f = fakeInkStone()
  f.route("POST /v1/systemone", () => json({ model: DECISION_MODEL_ID, answers: {}, usage: {} }))
  const p = await InkStoneAuthPlugin({ client: { auth: { set: async () => {} } } })
  const loader = await p.auth.loader(async () => ({ type: "api", key: "sk-test" }))
  const res = await loader.fetch(loader.baseURL + "/systemone", {
    method: "POST",
    body: JSON.stringify({ model: "intern-inkstone/intern-decision-4b", questions: {} }),
  })
  expect(res.status).toBe(200)
  expect(f.seen[0].headers.get("authorization")).toBe("Bearer sk-test")
  expect(f.seen[0].json.model).toBe(DECISION_MODEL_ID)
})

test("systemOneFetch keeps Request headers and signal when init.body overrides the body", async () => {
  const ac = new AbortController()
  const realFetch = globalThis.fetch
  let seenUrl = null
  let seenHeaders = null
  let seenSignal = null
  globalThis.fetch = async (u, init) => {
    seenUrl = u
    seenHeaders = new Headers(init?.headers)
    seenSignal = init?.signal
    return json({ ok: true })
  }
  try {
    const req = new Request("http://127.0.0.1:9999/v1/systemone", {
      method: "POST",
      headers: { "x-trace": "keep-me", "content-length": "999" },
      body: JSON.stringify({ model: "old", questions: {} }),
      signal: ac.signal,
    })
    const res = await systemOneFetch(
      req,
      { body: JSON.stringify({ model: "p/intern-decision-4b", questions: {} }) },
      "sk-test",
    )
    expect(res.status).toBe(200)
    expect(typeof seenUrl).toBe("string")
    expect(seenHeaders.get("x-trace")).toBe("keep-me")
    expect(seenHeaders.get("content-length")).toBeNull()
    expect(seenHeaders.get("authorization")).toBe("Bearer sk-test")
    expect(seenSignal).toBe(ac.signal)
  } finally {
    globalThis.fetch = realFetch
  }
})
