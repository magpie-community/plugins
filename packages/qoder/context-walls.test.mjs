// A signed-in international account's model listing often carries no
// context_config windows: modelInfo then declares the upstream's measured
// input wall (INTL_WALLS) so magpie's gateway routes from the real wall,
// while context_length is still sent as max_input_tokens (windowFor) —
// declaring more must not ask for more, since a larger context may change
// Qoder's rate. The table is measured for qoder.com only: Qoder CN's
// CN_MODELS takes `efficient` from MODELS and keeps its own values.
import { afterEach, expect, test } from "bun:test"
import { QoderAuthPlugin, QoderCNAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const { modelInfo, qoderBody, SITES } = _internal
const qoder = SITES.qoder
const cn = SITES["qoder-cn"]
const small = { messages: [{ role: "user", content: "hi" }] }

// 1. A signed-in listing with no windows declares the measured wall.
test("a no-window qoder.com listing declares the measured input wall", () => {
  const m = modelInfo({ key: "gmodel", display_name: "GLM-5.3", max_input_tokens: 180000 }, qoder)
  expect(m.context).toBe(1048576)
  expect(modelInfo({ key: "qfmodel", max_input_tokens: 180000 }, qoder).context).toBe(983616)
  expect(modelInfo({ key: "kmodel", max_input_tokens: 180000 }, qoder).context).toBe(1048576)
  // never measured, keeps max_input_tokens
  expect(modelInfo({ key: "smodel", max_input_tokens: 180000 }, qoder).context).toBe(180000)
  expect(modelInfo({ key: "unknown-model", max_input_tokens: 180000 }, qoder).context).toBe(180000)
})

// 2. Declaring more must not ask for more: context_length stays max_input_tokens.
test("context_length is still max_input_tokens while the declared context is the wall", () => {
  const raw = { key: "gmodel", max_input_tokens: 180000 }
  const m = modelInfo(raw, qoder)
  const body = qoderBody(small, { ...m, config: raw }, "", undefined, qoder)
  expect(m.context).toBe(1048576)
  expect(body.parameters.context_length).toBe(180000)
})

// A listing with windows still wins, and windowFor picks among those windows.
test("a listing that names windows keeps its largest window and its sent window", () => {
  const raw = {
    key: "qfmodel",
    max_input_tokens: 180000,
    context_config: {
      "1m": { token_count: 1000000 },
      "200k": { token_count: 200000, is_default: true },
      "400k": { token_count: 400000 },
    },
  }
  const m = modelInfo(raw, qoder)
  expect(m.context).toBe(1000000)
  expect(qoderBody(small, { ...m, config: raw }, "", undefined, qoder).parameters.context_length).toBe(200000)
})

// 3. Qoder CN is not affected, including `efficient` taken from MODELS.
test("the international table does not leak into Qoder CN", () => {
  const m = modelInfo({ key: "efficient", max_input_tokens: 250000 }, cn)
  expect(m.context).toBe(250000)
  expect(modelInfo({ key: "gmodel", max_input_tokens: 180000 }, cn).context).toBe(180000)
  expect(cn.models.find((m) => m.id === "efficient").context).toBe(200000)
  expect(qoder.models.find((m) => m.id === "ultimate").context).toBe(1000000)
})

// The declared wall must reach magpie through the provider.models hook —
// modelInfo alone isn't the contract magpie reads (limit.context is).
test("provider.models declares the wall for a no-window qoder.com listing", async () => {
  const auth = { type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000, accountId: "a@x", uid: "u1", machineId: "m1" }
  const listed = async (Plugin) => {
    globalThis.fetch = async (url) => {
      if (new URL(String(url)).pathname.endsWith("/model/list")) {
        return Response.json({ app: [{ key: "gmodel", display_name: "GLM-5.3", enable: true, max_input_tokens: 180000 }] })
      }
      return new Response("", { status: 404 })
    }
    const hooks = await Plugin({ client: { auth: { set: async () => {} } } })
    return hooks.provider.models({ models: {} }, { auth })
  }
  expect((await listed(QoderAuthPlugin)).gmodel.limit.context).toBe(1048576)
  globalThis.fetch = real
  expect((await listed(QoderCNAuthPlugin)).gmodel.limit.context).toBe(180000)
})
