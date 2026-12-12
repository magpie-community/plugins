// A native call's arguments streamed as pieces where a piece is a start of
// what came before (plugins#2348, Kindreem: trae-global gpt-6-luna and
// deepseek-v4.1-flash sent update_steps `{"steps": [title": ...` and
// apply_patch ` Update File:` — the `{"` opening the array's first object,
// and the `***` opening the patch's second line, were read as repeats)
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeGlobalAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, signedIn, sse } from "./fake.mjs"

let f
afterEach(() => f?.close())

// the reporter's update_steps arguments, as their rawInput had them with the
// lost `{"` put back
const STEPS = '{"steps": [{"title": "读取 proxy.js", "status": "done"}, {"title": "读取 proxy.test.js 和 README.md", "status": "done"}, {"title": "运行测试脚本验证", "status": "done"}, {"title": "一句话总结并收尾", "status": "done"}]}'
const PATCH = "*** Begin Patch\n*** Update File: proxy.js\n@@\n-const a = 1\n+const a = 2\n*** End Patch\n"

// pieces as a chat model's tokens come: `{"`, `steps`, `":`, ` [`, `{"`, …
const tokens = (s) => s.match(/\s?\{"|"\}\]?\}?,?|":|",|\s?\[|\s"|\*\*\*|\n|\s?[^\s{}"[\],:*\n]+|./gsu)
const widths = (s, n) => Array.from({ length: Math.ceil([...s].length / n) }, (_, i) => [...s].slice(i * n, i * n + n).join(""))
const splits = (s) => [["tokens", tokens(s)], ["chars", widths(s, 1)], ["pairs", widths(s, 2)], ["triples", widths(s, 3)]]

// the shapes Trae's events give a piece in: OpenAI's (the id and name on the
// first only), or the id and name on every one
const shapes = {
  openai: (p, i) => (i === 0 ? { id: "c1", index: 0, function: { name: "update_steps", arguments: p } } : { index: 0, function: { arguments: p } }),
  named: (p) => ({ id: "c1", index: 0, function: { name: "update_steps", arguments: p } }),
  id: (p, i) => ({ id: "c1", function: i === 0 ? { name: "update_steps", arguments: p } : { arguments: p } }),
}

const STEP_TOOLS = [{ type: "function", function: { name: "update_steps", parameters: { type: "object", properties: { steps: { type: "array", items: { type: "object", properties: { title: { type: "string" }, status: { type: "string" } } } } } } } }]

test("the fixture's pieces are what the reporter's call was made of", () => {
  for (const [, ps] of [...splits(STEPS), ...splits(PATCH)]) expect(ps.length).toBeGreaterThan(1)
  for (const [, ps] of splits(STEPS)) expect(ps.join("")).toBe(STEPS)
  for (const [, ps] of splits(PATCH)) expect(ps.join("")).toBe(PATCH)
  // the piece that was lost: `{"` alone, after `{"steps": [`
  const t = tokens(STEPS)
  expect(t.slice(0, 5)).toEqual(['{"', "steps", '":', " [", '{"'])
  expect(tokens(PATCH).filter((p) => p === "***").length).toBe(3)
})

test("an array's first object keeps its opening `{\"` when it comes as a piece of its own (plugins#2348)", () => {
  for (const [shape, ev] of Object.entries(shapes)) {
    for (const [how, ps] of splits(STEPS)) {
      const nc = new _internal.NativeCalls()
      ps.forEach((p, i) => nc.push(ev(p, i)))
      const got = nc.take(STEP_TOOLS)
      expect([shape, how, got.length]).toEqual([shape, how, 1])
      expect([shape, how, JSON.parse(got[0].arguments)]).toEqual([shape, how, JSON.parse(STEPS)])
    }
  }
})

test("a patch's later lines keep their `***` when it comes as a piece of its own (plugins#2348)", () => {
  for (const [shape, ev] of Object.entries(shapes)) {
    for (const [how, ps] of splits(PATCH)) {
      const nc = new _internal.NativeCalls()
      ps.forEach((p, i) => nc.push(ev(p, i)))
      expect([shape, how, nc.take()[0].arguments]).toEqual([shape, how, PATCH])
    }
  }
})

test("a call cut short keeps every piece it got, its opening `{\"` too", () => {
  const ps = tokens(STEPS)
  for (let n = 5; n < ps.length; n++) {
    const nc = new _internal.NativeCalls()
    ps.slice(0, n).forEach((p, i) => nc.push(shapes.openai(p, i)))
    expect(nc.take(STEP_TOOLS)[0].arguments).toBe(ps.slice(0, n).join(""))
  }
})

test("snapshots read as before: an earlier one again, or the whole call again, is nothing new", () => {
  // the arguments so far, then an earlier snapshot again, then the whole call
  const nc = new _internal.NativeCalls()
  for (const s of ['{"steps": [', '{"steps": [{"title": "a"', '{"steps": [', '{"steps": [{"title": "a"}]}', '{"steps": [{"title": "a"'])
    nc.push({ id: "s1", function: { name: "update_steps", arguments: s } })
  expect(JSON.parse(nc.take()[0].arguments)).toEqual({ steps: [{ title: "a" }] })
  // pieces, then the whole call sent again (#799)
  const ps = tokens(STEPS)
  const again = new _internal.NativeCalls()
  ps.forEach((p, i) => again.push(shapes.openai(p, i)))
  again.push(shapes.named(STEPS))
  again.push(shapes.named(tokens(STEPS).slice(0, 5).join("")))
  expect(JSON.parse(again.take()[0].arguments)).toEqual(JSON.parse(STEPS))
})

test("through trae-global's stream: update_steps reaches the agent whole (plugins#2348)", async () => {
  f = fakeTrae("trae-global")
  const ps = tokens(STEPS)
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse([
    ...ps.map((p, i) => ["output", { tool_calls: [shapes.openai(p, i)] }]),
    ["done", { finish_reason: "tool_calls" }],
  ]))
  const hooks = await TraeGlobalAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => signedIn())
  const res = await opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify({ model: "gpt-6-luna", stream: true, tools: STEP_TOOLS, messages: [{ role: "user", content: "hi" }] }) })
  const calls = []
  for (const line of (await res.text()).split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue
    for (const c of JSON.parse(line.slice(6)).choices?.[0]?.delta?.tool_calls ?? []) calls.push(c)
  }
  expect(calls.map((c) => c.function.name)).toEqual(["update_steps"])
  expect(JSON.parse(calls[0].function.arguments)).toEqual(JSON.parse(STEPS))
})
