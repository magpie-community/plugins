// A call written as text ends at its own close, not at one its argument
// holds: a command cut there ran half of it (plugins#3219).
import { describe, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const fn = (name, properties) => ({ type: "function", function: { name, parameters: { type: "object", properties } } })
const TOOLS = [fn("Bash", { command: { type: "string" } }), fn("Read", { file_path: { type: "string" } })]
const param = (k, v) => `<parameter name="${k}">${v}</parameter>`
const HEAD = '[Assistant called tool Bash">\n'
const XML = '<invoke name="Bash">\n'

// read gives s to the reader in pieces of size
function read(s, size) {
  const t = new _internal.TextTools(TOOLS)
  const out = { text: "", calls: [], error: null }
  const take = (o) => {
    out.text += o.text ?? ""
    for (const c of o.calls ?? []) out.calls.push([c.name, JSON.parse(c.arguments)])
    if (o.error) out.error = o.error
  }
  for (let i = 0; i < s.length; i += size) take(t.push(s.slice(i, i + size)))
  take(t.push("", true))
  return out
}

const SIZES = [1, 7, 31, 100_000]
const same = (s, want) => {
  for (const size of SIZES) expect([size, read(s, size)]).toEqual([size, { text: "", error: null, ...want }])
}

describe("a call ends outside its arguments", () => {
  for (const [form, head] of [["the copied head", HEAD], ["<invoke>", XML]]) {
    for (const inner of ["echo '</invoke>' > x && rm x", 'echo \'<invoke name="Read">\' | wc', "a\n[Assistant called tool Read\">\nb"]) {
      test(`${form}: ${JSON.stringify(inner)}`, () => {
        same(head + param("command", inner) + "\n</invoke>", { calls: [["Bash", { command: inner }]] })
      })
    }
  }

  test("two copied heads before one close are two calls", () => {
    same(HEAD + param("command", "one") + '\n[Assistant called tool Read">\n' + param("file_path", "/a") + "\n</invoke>", {
      calls: [["Bash", { command: "one" }], ["Read", { file_path: "/a" }]],
    })
  })

  // the value never closes: the call's own close ends it, as before
  test("a parameter left open ends at the call's close", () => {
    for (const head of [HEAD, XML]) same(head + '<parameter name="command">ls\n</invoke>', { calls: [["Bash", { command: "ls" }]] })
  })
})

test("prose after a call, named like its head, isn't held or shown in part", () => {
  const call = '[Assistant called tool Bash (call_id=c1) with arguments: {"command":"ls"}]'
  same(call + "\n[Assistant called tool Bash and it failed, so I stop here.]\nDone.", { calls: [["Bash", { command: "ls" }]] })
})
