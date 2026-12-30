// Live only. Run against a dedicated, already signed-in Magpie gateway.
// Each task requests a real random marker, issued only after its tool call.
// A replayed marker or a cross-session response cannot pass this check.
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"

const url = process.env.MAGPIE_E2E_URL
assert(url && new URL(url).hostname === "127.0.0.1", "Set MAGPIE_E2E_URL to an isolated local Magpie gateway")
const model = process.env.MAGPIE_E2E_MODEL || "agy-tui/gemini-4-neon"
const n = Number(process.argv[2])
assert(Number.isInteger(n) && n > 0 && n <= 128, "Specify the number of real tasks (1-128)")
const run = randomBytes(6).toString("hex")
const branches = Array.from({ length: n }, (_, i) => {
  const key = "branch" + i + "_" + randomBytes(4).toString("hex")
  return { i, key, messages: [{ role: "user", content: "Call issue_marker exactly once with key " + key +
    ". Reply only with the exact marker returned by that tool, without formatting. Never guess it or use other tools." }] }
})
const tools = [{ type: "function", function: { name: "issue_marker", description: "Issue a new random marker for a branch",
  parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] } } }]
const ids = new Set()
const start = Date.now()
function log(...args) { console.log(Math.round((Date.now() - start)/1000), ...args) }

async function request(b, signal = AbortSignal.timeout(210000)) {
  const response = await fetch(new URL("/v1/chat/completions", url), {
    method: "POST", signal,
    headers: { "content-type": "application/json", "x-magpie-session": run + "-" + b.i, "x-magpie-subagent": String(b.i) },
    body: JSON.stringify({ model, stream: true, reasoning_effort: "low", messages: b.messages, tools }),
  })
  const raw = await response.text()
  if (!response.ok) throw Error("HTTP " + response.status + ": " + raw.slice(0, 170))
  let text = "", reasoning = "", finish, done
  const calls = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue
    if (line.slice(5).trim() === "[DONE]") { done = true; continue }
    const obj = JSON.parse(line.slice(5))
    if (obj.error) throw Error("stream: " + obj.error.message.slice(0, 180))
    const choice = obj.choices?.[0]
    if (!choice) continue
    const d = choice.delta ?? {}
    text += d.content || ""
    reasoning += d.reasoning_content || ""
    for (const c of d.tool_calls || []) {
      const call = calls[c.index ?? 0] ??= { type: "function", function: { name: "", arguments: "" } }
      if (c.id) call.id = c.id
      call.function.name += c.function?.name || ""
      call.function.arguments += c.function?.arguments || ""
    }
    if (choice.finish_reason) finish = choice.finish_reason
  }
  assert(done, "incomplete SSE")
  for (const other of branches) {
    if (other === b) continue
    for (const tag of [other.key, other.marker].filter(Boolean))
      if ((text + reasoning + JSON.stringify(calls)).includes(tag)) throw Error("foreign branch content")
  }
  return { text, calls, finish }
}

async function first(b) {
  const { text, calls, finish } = await request(b)
  if (finish !== "tool_calls" || calls.length !== 1) throw Error("expected one tool, got " + finish + ": " + text.slice(0, 160))
  const [call] = calls
  assert(call.id && !ids.has(call.id), "missing or duplicate call id")
  ids.add(call.id)
  assert.equal(call.function.name, "issue_marker")
  assert.deepEqual(JSON.parse(call.function.arguments), { key: b.key })
  b.marker = randomBytes(8).toString("hex")
  b.messages.push({ role: "assistant", content: text || null, tool_calls: calls }, { role: "tool", tool_call_id: call.id, content: b.marker })
  log("parked", b.i)
}
async function last(b) {
  const { text, finish } = await request(b)
  if (finish !== "stop" || text.trim() !== b.marker) throw Error("wrong marker or finish reason: " + finish + " " + text.slice(0, 125))
  log("ok", b.i)
}
async function phase(list, fn) {
  const results = await Promise.allSettled(list.map(fn))
  for (const [i, r] of results.entries()) if (r.status === "rejected") log("FAIL",list[i].i, String(r.reason).slice(0,230))
  return list.filter((b,i) => results[i].status === "fulfilled")
}
const parked = await phase(branches, first)
log("barrier", parked.length, "/", n)
await new Promise(resolve => setTimeout(resolve, 2000))
const ok = await phase(parked.reverse(), last)
log("complete", ok.length, "/", n)
if (ok.length !== n) process.exitCode = 1
