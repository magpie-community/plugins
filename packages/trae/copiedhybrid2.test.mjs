// Round 2 of plugins#3219 — three gaps the first hybrid pass left, verified directly
// through _internal.TextTools.
//
// 1) A complete hybrid call that takes NO arguments. paramArgs reports closed=false for
//    an empty region, so an unconditional "return CUT_SHORT when not closed" rejected a
//    well-formed call whose invoke close had arrived. xmlInvoke reads a complete invoke
//    with no parameter as a call with empty args; copiedCall must agree.
// 2) The head may close with a bare > (flatten writes Bash", a model copying another line
//    drops the quote). COPIED_PARAMS already accepted it; COPIED_AT only found the quoted
//    "> form, so a bare > never reached copiedCall and leaked as text.
// 3) The whitelist used "k in props", true for every Object.prototype name (constructor,
//    toString, valueOf), so a parameter merely sharing such a name was kept as if declared.
//    Read the schema's own properties, and build the result on a null prototype so a
//    __proto__ parameter can neither pollute it nor slip in.
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"
import { v3Parts } from "./agentv3.mjs"

const fn = (name, properties = {}, required = []) => ({ type: "function", function: { name, parameters: { type: "object", properties, required } } })
const TOOLS = [fn("Bash", { command: { type: "string" }, description: { type: "string" } }, ["command"]), fn("Read", { file_path: { type: "string" } }, ["file_path"])]
const HEAD = '[Assistant called tool Bash">'
const BARE = '[Assistant called tool Bash>'
const PC = "<" + "/parameter>"
const IC = "<" + "/invoke>"
const param = (k, v) => '<parameter name="' + k + '">' + v + PC
const SIZES = [0, 1, 3, 7, 13, 64]

function read(s, size = 0, tools = TOOLS) {
  const t = new _internal.TextTools(tools)
  const out = { text: "", calls: [], error: null }
  const pieces = size ? Array.from({ length: Math.ceil(s.length / size) }, (_, k) => s.slice(k * size, (k + 1) * size)) : [s]
  for (const [k, p] of [...pieces, ""].entries()) {
    const r = t.push(p, k === pieces.length)
    out.text += r.text
    out.calls.push(...r.calls.map((c) => [c.name, JSON.parse(c.arguments)]))
    if (r.error) {
      out.error = r.error
      break
    }
  }
  return out
}

test("a complete zero-parameter hybrid call is its tool with empty args, not cut short", () => {
  for (const head of [HEAD, BARE])
    for (const size of SIZES) {
      const r = read("先跑一下。\n" + head + "\n" + IC, size)
      expect(r.error).toBeNull()
      expect(r.calls).toEqual([["Bash", {}]])
      expect(r.text.includes(head)).toBe(false)
    }
})

test("a zero-parameter head the stream ends inside is not sent on as a call", () => {
  // No invoke close and no parameter: xmlInvoke's text (a head named in passing),
  // never a successful empty-args call and never a spurious cut-short failure.
  for (const head of [HEAD, BARE])
    for (const size of SIZES) {
      const r = read(head + "\n后面没有参数也没有收尾标记", size)
      expect(r.calls).toEqual([])
      expect(r.error).toBeNull()
    }
})

test("a hybrid head closed by a bare > is read like the quoted one", () => {
  const call = (head) => head + "\n" + param("command", "echo hi") + "\n" + param("description", "打招呼") + "\n" + IC
  for (const head of [BARE, HEAD])
    for (const size of SIZES) {
      const r = read("命令：\n" + call(head), size)
      expect(r.error).toBeNull()
      expect(r.calls).toEqual([["Bash", { command: "echo hi", description: "打招呼" }]])
    }
})

test("a bare > hybrid head in code, in a sentence, or for an undeclared tool stays text", () => {
  const bare = BARE + "\n" + param("command", "echo hi") + "\n" + IC
  const lines = [
    "例子：\n\n```\n" + bare + "\n```\n完",
    "它写成 `" + bare + "` 这样。",
    '[Assistant called tool nobody_has_it>\n' + param("command", "echo hi") + "\n" + IC,
  ]
  for (const s of lines)
    for (const size of [0, 7]) expect(read(s, size)).toEqual({ text: s, calls: [], error: null })
})

test("the whitelist keeps only the schema's own properties, not inherited names", () => {
  const tools = [fn("Bash", { command: { type: "string" }, description: { type: "string" } })]
  const body =
    HEAD + "\n" +
    param("command", "echo hi") + "\n" +
    param("description", "打招呼") + "\n" +
    param("call_id", "c1") + "\n" +
    param("_raw", "x") + "\n" +
    param("constructor", "y") + "\n" +
    param("toString", "z") + "\n" +
    param("valueOf", "w") + "\n" +
    param("__proto__", '{"polluted":1}') + "\n" +
    IC
  for (const size of SIZES) {
    const r = read(body, size, tools)
    expect(r.error).toBeNull()
    expect(r.calls).toEqual([["Bash", { command: "echo hi", description: "打招呼" }]])
    const args = r.calls[0][1]
    for (const bad of ["call_id", "_raw", "constructor", "toString", "valueOf", "__proto__"])
      expect(Object.hasOwn(args, bad)).toBe(false)
    // a JSON object in a __proto__ parameter must not reach the result either
    expect(args.polluted).toBeUndefined()
    expect(Object.getPrototypeOf(args)).toBe(Object.prototype)
  }
})

test("a schema that really declares a special-named field still keeps it", () => {
  const tools = [fn("Bash", { command: { type: "string" }, toString: { type: "string" } })]
  const body = HEAD + "\n" + param("toString", "保留") + "\n" + param("command", "echo hi") + "\n" + IC
  for (const size of SIZES) {
    const r = read(body, size, tools)
    expect(r.error).toBeNull()
    expect(r.calls).toEqual([["Bash", { toString: "保留", command: "echo hi" }]])
  }
})

// Through the plugin: a complete zero-parameter hybrid call reaches the client as a tool
// call with finish_reason=tool_calls, and its head/close are not sent on as the answer.
test("through the plugin, a zero-parameter hybrid call is a call with finish tool_calls", async () => {
  const helpers = { tokensOf: (u) => u, callId: () => "call_new", TextTools: _internal.TextTools }
  const s = "跑一下。\n" + HEAD + "\n" + IC
  const events = async function* () {
    for (let k = 0; k < s.length; k += 9) yield { event: "output", data: { response: s.slice(k, k + 9) } }
    yield { event: "turn_completion", data: { task_completion: true, finish_reason: "stop" } }
  }
  const out = []
  for await (const p of v3Parts(events(), TOOLS, helpers)) out.push(p)
  const calls = out.filter((p) => p.call).map((p) => [p.call.name, JSON.parse(p.call.arguments)])
  const joined = out.filter((p) => p.text).map((p) => p.text).join("")
  expect(calls).toEqual([["Bash", {}]])
  expect(joined.includes(HEAD)).toBe(false)
  expect(joined.includes(IC)).toBe(false)
  expect(out.at(-1)).toEqual({ finish: "tool_calls" })
})