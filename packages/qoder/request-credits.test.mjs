// The credits Qoder charged a request reach magpie as usage.credit, the
// figure its Usage page shows on the request's row (Jiabubu on Discord:
// Qoder CN's requests showed only magpie's estimate). Qoder's usage chunk
// has credits, original_credits and billable; the figures below are a real
// Qoder reply's (yetone/magpie#6000: 0.03917757782857143, billable).
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const line = (body) => `data:${JSON.stringify({ headers: {}, body: typeof body === "string" ? body : JSON.stringify(body), statusCodeValue: 200, statusCode: "OK" })}\n\n`
const text = line({ choices: [{ delta: { content: "Hi" }, index: 0 }], object: "chat.completion.chunk" })
const finish = line({ choices: [{ delta: { content: "" }, finish_reason: "stop", index: 0 }], object: "chat.completion.chunk" })
const usage = (extra) => line({ choices: [], object: "chat.completion.chunk", usage: { prompt_tokens: 40, completion_tokens: 6, total_tokens: 46, ...extra } })
const done = line("[DONE]")
const CHARGED = { credits: 0.03917757782857143, original_credits: 0.03917757782857143, billable: true }

async function last(sse) {
  const out = []
  for await (const e of _internal.events(new Response(sse).body)) out.push(e)
  return out.at(-1)
}

test("the credits Qoder charged are the usage's credit", async () => {
  const end = await last(text + finish + usage(CHARGED) + done)
  expect(end.usage.credit).toBe(0.03917757782857143)
  // only magpie's word for it goes on: Qoder's own fields stay behind
  expect(end.usage.credits).toBeUndefined()
  expect(end.usage.original_credits).toBeUndefined()
})

test("a discounted request is what was charged, not the price before it", async () => {
  const end = await last(text + finish + usage({ credits: 0.4, original_credits: 1, billable: true }) + done)
  expect(end.usage.credit).toBe(0.4)
})

test("a request Qoder charged nothing says 0", async () => {
  const end = await last(text + finish + usage({ credits: 0, original_credits: 0.2, billable: false }) + done)
  expect(end.usage.credit).toBe(0)
})

test("a usage that says no credits says none, not 0", async () => {
  for (const extra of [{}, { credits: null }, { credits: -1 }, { credits: "0.5" }, { billable: false }]) {
    const end = await last(text + finish + usage(extra) + done)
    expect(end.usage).toBeDefined()
    expect("credit" in end.usage).toBe(false)
  }
})

test("a later usage without credits keeps the ones said before", async () => {
  const end = await last(text + usage(CHARGED) + finish + usage({}) + done)
  expect(end.usage.credit).toBe(0.03917757782857143)
  expect(end.usage.prompt_tokens).toBe(40)
})

test("the credit is in the reply, streamed or whole", async () => {
  for (const stream of [false, true]) {
    const it = _internal.events(new Response(text + finish + usage(CHARGED) + done).body)
    const first = await it.next()
    const res = await _internal.answer({ it, first }, { model: "ultimate", stream })
    expect(res.status).toBe(200)
    const body = await res.text()
    const said = stream
      ? body
          .split("\n")
          .filter((l) => l.startsWith("data: {"))
          .map((l) => JSON.parse(l.slice(6)))
          .find((c) => c.usage)?.usage
      : JSON.parse(body).usage
    expect(said?.credit).toBe(0.03917757782857143)
  }
})
