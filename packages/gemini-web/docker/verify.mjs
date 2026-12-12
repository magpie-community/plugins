import assert from "node:assert/strict"
import plugin from "../opencode.mjs"

assert.ok(process.env.GEMINI_WEB_BROWSER_CDP || process.env.MAGPIE_BROWSER_CDP, "Set MAGPIE_BROWSER_CDP or GEMINI_WEB_BROWSER_CDP to the shared browser CDP endpoint")
const first = await plugin()
const flow = await first.auth.methods[0].authorize()
assert.equal(flow.method, "auto")
console.log(flow.instructions)
const auth = await flow.callback()
assert.equal(auth.type, "success", auth.error)
assert.ok(auth.access && auth.access !== "anonymous", "Expected a signed-in account")

const { provider, auth: { loader } } = await plugin()
const models = await provider.models({}, { auth })
assert.ok(!models[Symbol.for("magpie.fellBack")], "Gemini did not return the account's model picker")
const [model] = Object.keys(models)
assert.ok(model, "The account has no models")
const client = await loader(async () => auth)
const response = await client.fetch(client.baseURL + "/chat/completions", {
  method: "POST",
  body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply only with pong." }] }),
  signal: AbortSignal.timeout(120_000),
})
assert.equal(response.status, 200, `Chat failed: HTTP ${response.status}`)
const answer = (await response.json()).choices[0].message.content
assert.match(answer, /pong/i)
console.log(`OK: ${model} replied to a signed-in request via the shared browser kernel.`)
