import { expect, test } from "bun:test"
import { onRequest } from "./service-tier.hooks.mjs"

// asked calls the hook the way magpie's host does: a request body in its
// API, and a context with the package options and its protocol.
async function asked(protocol, options, body) {
  const ctx = { protocol, options: options || {}, state: {} }
  const out = await onRequest(JSON.parse(JSON.stringify(body)), ctx)
  return out === undefined ? body : out
}

test("pass leaves a turn as it came", async () => {
  const body = { model: "gpt-6.1-sol", input: "hi", service_tier: "priority" }
  expect(await asked("responses", { policy: "pass" }, body)).toEqual(body)
  expect(await asked("responses", {}, body)).toEqual(body)
})

test("a policy magpie doesn't know changes nothing", async () => {
  const body = { model: "gpt-6.1-sol", input: "hi", service_tier: "flex" }
  expect(await asked("responses", { policy: "force_fex" }, body)).toEqual(body)
})

test("filter takes the field out, keeping every other member", async () => {
  const out = await asked("responses", { policy: "filter" }, { model: "gpt-6.1-sol", input: "hi", service_tier: "flex", instructions: "be brief" })
  expect(out).toEqual({ model: "gpt-6.1-sol", input: "hi", instructions: "be brief" })
})

test("filter leaves a turn that asks no tier alone", async () => {
  const body = { model: "gpt-6.1-sol", input: "hi" }
  expect(await asked("responses", { policy: "filter" }, body)).toEqual(body)
})

test("force_default is filter", async () => {
  const out = await asked("chat", { policy: "force_default" }, { model: "gpt-6.1-sol", messages: [], service_tier: "priority" })
  expect(out).toEqual({ model: "gpt-6.1-sol", messages: [] })
})

test("force_priority adds the tier a turn asks no tier for", async () => {
  const out = await asked("responses", { policy: "force_priority" }, { model: "gpt-6.1-sol", input: "hi" })
  expect(out).toEqual({ model: "gpt-6.1-sol", input: "hi", service_tier: "priority" })
})

test("force_ultrafast replaces a client's priority", async () => {
  const out = await asked("responses", { policy: "force_ultrafast" }, { model: "gpt-6.2-sol", input: "hi", service_tier: "priority" })
  expect(out).toEqual({ model: "gpt-6.2-sol", input: "hi", service_tier: "ultrafast" })
})

test("force_flex sets the tier too; magpie's native lane takes it out afterwards", async () => {
  const out = await asked("chat", { policy: "force_flex" }, { model: "gpt-6.1-sol", messages: [] })
  expect(out).toEqual({ model: "gpt-6.1-sol", messages: [], service_tier: "flex" })
})

test("block is the middleware's: a turn goes as it came", async () => {
  const body = { model: "gpt-6.1-sol", input: "hi", service_tier: "priority" }
  expect(await asked("responses", { policy: "block" }, body)).toEqual(body)
})

test("service_tier is the OpenAI APIs' field: other protocols are left alone", async () => {
  for (const protocol of ["anthropic", "gemini"]) {
    const body = { model: "claude-opus-5-5", messages: [] }
    expect(await asked(protocol, { policy: "force_priority" }, body)).toEqual(body)
  }
})