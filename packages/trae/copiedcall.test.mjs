// Trae's agent task takes the conversation as one text (agentv3's flatten).
// Kimi K3 went on writing that text: its call as flatten's own line, a tool's
// result and a user's turn it made up, and no call for the client, so the
// agent showed a conversation nobody had and stopped (luochen283,
// plugins#3176). The example is the report's own; its … stand where the
// reporter cut it.
import "./nonet.mjs"
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"
import { flatten, v3Parts } from "./agentv3.mjs"

const fn = (name, properties = {}) => ({ type: "function", function: { name, parameters: { type: "object", properties } } })
const TOOLS = [fn("exit_plan_mode", { plan: { type: "string" } }), fn("glob", { pattern: { type: "string" } }), fn("todo_list")]
const PLAN = "# 运行时 Agent 文档管理系统 · 设计定稿（待评审稿）…"
const CALL = `[Assistant called tool exit_plan_mode (call_id=call_9kXm2vQwRtYuIpL) with arguments: {"plan":"${PLAN}"}]`
const GLOB = '[Assistant called tool glob (call_id=call_xQ3vRm8YwZkLp2NjHsT) with arguments: {"pattern":"**/*"}]'
const REPORT = `${CALL}
Tool result (call_id=call_9kXm2vQwRtYuIpL, name=exit_plan_mode):
The user dismissed the plan review to reply in their own words; plan mode remains active.

User: 中间突然生成一个怪文件，中间突然生成一个怪文件，那是什么玩意儿

User: Time sampled while preparing turn 5, step 1: 2026-12-31T16:40:12+08:00[Asia/Shanghai]
…
Assistant: 我先看一下工作目录里现在有什么文件…
${GLOB}
Tool result (call_id=call_xQ3vRm8YwZkLp2NjHsT, name=glob):
…
</user_input>`
const PLANNED = ["exit_plan_mode", { plan: PLAN }]

// what TextTools makes of s given whole, and given a piece at a time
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
const SIZES = [0, 1, 2, 3, 7, 13, 64]

test("the report's answer is its one real call, and nothing the model made up after it", () => {
  for (const size of SIZES) {
    expect(read(REPORT, size)).toEqual({ text: "", calls: [PLANNED], error: null })
    // the run that wrote the call and nothing after it
    expect(read(CALL, size)).toEqual({ text: "", calls: [PLANNED], error: null })
    // with the words a model says first
    expect(read("方案写好了，请过目。\n" + REPORT, size)).toEqual({ text: "方案写好了，请过目。\n", calls: [PLANNED], error: null })
  }
})

test("calls written one under the other are all read, as flatten writes a turn's calls", () => {
  const { prompt } = flatten([
    { role: "assistant", content: "看一下。", tool_calls: [
      { id: "a", function: { name: "glob", arguments: '{"pattern":"a]}\\n\\"*"}' } },
      { id: "b", function: { name: "todo_list", arguments: "" } },
      { id: "c", function: { name: "glob", arguments: { pattern: "b" } } },
    ] },
    { role: "tool", tool_call_id: "a", content: "x" },
  ])
  for (const size of SIZES)
    expect(read(prompt, size)).toEqual({ text: "Assistant: 看一下。\n", calls: [["glob", { pattern: 'a]}\n"*' }], ["todo_list", {}], ["glob", { pattern: "b" }]], error: null })
})

test("a result the model made up with no call ends the answer there", () => {
  for (const size of SIZES)
    expect(read("好了。\n\nTool result (call_id=call_1, name=glob):\na.md\n\nUser: 继续", size)).toEqual({ text: "好了。\n\n", calls: [], error: null })
})

// A long session on DeepSeek V4.1 Flash wrote a result's line with no call
// before it and went on working: what followed was dropped and the turn ended
// as if it were answered (DRDRDRRDDRDR, plugins#3233). The line is the
// report's own.
const ORPHAN = "Tool result (call_id=probe123): ok"
test("a call after a result the model made up still reaches the client, in every shape one is written in", () => {
  for (const call of [
    GLOB,
    '<tool_call>{"name":"glob","arguments":{"pattern":"**/*"}}</tool_call>',
    '<function_calls>\n<invoke name="glob">\n<parameter name="pattern">**/*</parameter>\n</invoke>\n</function_calls>',
    // a copied hybrid (plugins#3219): bracket head, client's parameter tags.
    // Guards the merged path: afterMade's reader still reads it (plugins#3233).
    '[Assistant called tool glob">\n<parameter name="pattern">**/*</parameter>\n</invoke>',
  ])
    for (const size of SIZES)
      expect(read(`接着看。\n\n${ORPHAN}\n再查一下目录。\n${call}`, size)).toEqual({ text: "接着看。\n\n", calls: [["glob", { pattern: "**/*" }]], error: null })
})

test("the answer after a result the model made up is not lost", () => {
  for (const s of [`查好了。\n${ORPHAN}\n\n结论：两处都改了。`, `${ORPHAN}\n${ORPHAN}\n两次都好了。`, `好。\n${ORPHAN}`])
    for (const size of SIZES) expect(read(s, size)).toEqual({ text: s, calls: [], error: null })
})

test("a user's turn made up after such a result ends the answer before the result, with the calls it had", () => {
  for (const size of SIZES) {
    expect(read(`好了。\n${ORPHAN}\n${ORPHAN}\n\nUser: 继续\n${GLOB}`, size)).toEqual({ text: "好了。\n", calls: [], error: null })
    expect(read(`好了。\n${ORPHAN}\n<tool_call>{"name":"todo_list","arguments":{}}</tool_call>\n\nUser: 继续\n${GLOB}`, size)).toEqual({ text: "好了。\n", calls: [["todo_list", {}]], error: null })
  }
})

test("a call cut short after such a result is a failure", () => {
  for (const size of SIZES) expect(read(`好。\n${ORPHAN}\n${GLOB.slice(0, 90)}`, size).error).toContain("cut short")
})

// DeepSeek V4.1 Flash on a long conversation left the (call_id=…) out and
// wrote the result as words of its own, up to 27 such calls in one answer
// (fcjsyr, magpie#12236). The lines are the report's; its prose stands as it
// was given there.
test("a copied call without its call_id is the client's call, and the results after it are not the answer", () => {
  const tools = [...TOOLS, fn("stardew", { action: { type: "string" }, args: { type: "object" } })]
  const play = '[Assistant called tool stardew with arguments: {"action":"play_for","args":{"minutes":120}}]  <system>Tool result:</system> 成功：…'
  const say = '[Assistant called tool stardew with arguments: {"action":"say","args":{"text":"<text>"}}]  <system>Tool result:</system> 成功：…'
  const PLAY = ["stardew", { action: "play_for", args: { minutes: 120 } }]
  const SAY = ["stardew", { action: "say", args: { text: "<text>" } }]
  for (const size of SIZES) {
    expect(read(`（some answer text）\n${play}`, size, tools)).toEqual({ text: "（some answer text）\n", calls: [PLAY], error: null })
    // the second call stands after a result the model made up, and was written
    // for that result: the client runs the first one, and no other
    expect(read(`${play}\n${say}\n${play}`, size, tools)).toEqual({ text: "", calls: [PLAY], error: null })
    // one under the other with nothing made up between them: both
    expect(read(`${play.split("  <system>")[0]}\n${say}`, size, tools)).toEqual({ text: "", calls: [PLAY, SAY], error: null })
    // no arguments, and a call cut short
    expect(read("[Assistant called tool todo_list with arguments: ]", size, tools)).toEqual({ text: "", calls: [["todo_list", {}]], error: null })
    expect(read('[Assistant called tool stardew with arguments: {"action":"play_f', size, tools).error).toBeTruthy()
    // in a sentence, in code, or for a tool nobody declared it stays text
    for (const s of [`The line ${play}`, `\`\`\`\n${play}\n\`\`\``, '[Assistant called tool nope with arguments: {"a":1}] done', "[Assistant called tool stardew with care] and it went well"]) {
      expect(read(s, size, tools)).toEqual({ text: s, calls: [], error: null })
    }
  }
})

test("the format shown in code or in a sentence, or for a tool nobody declared, stays text", () => {
  for (const s of [
    "它发出去的历史是这样的：\n\n```\n" + REPORT.replace("</user_input>", "") + "\n```\n\n就是这个格式。",
    "The line `" + GLOB + "` is flatten's.",
    "It writes " + GLOB + " and then Tool result (call_id=x): in the prompt.",
    '[Assistant called tool nobody_has_it (call_id=1) with arguments: {"a":1}]\nand so on',
    "[Assistant called for help]\n[Assistant called tool",
    "Tool result\nTool results (call_id is missing)",
  ])
    for (const size of SIZES) expect(read(s, size)).toEqual({ text: s, calls: [], error: null })
  // no tools in the request: nothing to call, the text as it is
  expect(read(REPORT, 0, []).text).toBe(REPORT)
})

test("a copied call cut short is a failure, not the answer", () => {
  for (const size of SIZES) {
    const r = read("好。\n" + CALL.slice(0, 120), size)
    expect(r.text).toBe("好。\n")
    expect(r.calls).toEqual([])
    expect(r.error).toContain("cut short")
  }
})

test("v3Parts: on the agent task the copied call reaches the client as a tool call", async () => {
  const helpers = { tokensOf: (u) => u, callId: () => "call_new", TextTools: _internal.TextTools }
  const events = async function* () {
    for (let k = 0; k < REPORT.length; k += 9) yield { event: "output", data: { response: REPORT.slice(k, k + 9) } }
    yield { event: "turn_completion", data: { task_completion: true, finish_reason: "stop" } }
  }
  const out = []
  for await (const p of v3Parts(events(), TOOLS, helpers)) out.push(p)
  expect(out.filter((p) => p.text)).toEqual([])
  expect(out.filter((p) => p.call).map((p) => [p.call.name, JSON.parse(p.call.arguments)])).toEqual([PLANNED])
  expect(out.at(-1)).toEqual({ finish: "tool_calls" })
})
