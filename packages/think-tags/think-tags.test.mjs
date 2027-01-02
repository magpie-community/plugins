import * as mod from "./think-tags.middleware.js"
import { check } from "../../scripts/middleware.mjs"
import { expect, test } from "bun:test"

check(import.meta.dir, mod)

// #176: the reply in Kane-Kuroneko's yetone/magpie#2634, as its bytes were
// (magpie's internal/gateway/think_code_test.go): thinking that writes the
// close tag out as an inline-code example, then the answer.
const exampleClose = "<think>开始分析。使用 `<think>...</think>` 标签。\n继续分析。</think>\n最终正文。"

// streamed runs text through strip as a Chat stream of the given deltas,
// then a finish, and gives back the text that came out
function streamed(parts) {
  const ctx = { protocol: "chat", stream: true, options: {}, state: {} }
  let out = ""
  const evs = parts.map((p) => ({ choices: [{ index: 0, delta: { content: p } }] }))
  evs.push({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
  for (const ev of evs) {
    const r = mod.onEvent(ev, ctx) ?? ev
    out += r.choices[0].delta.content ?? ""
  }
  return out
}

// anthropic is streamed for an Anthropic stream's text deltas
function anthropic(parts) {
  const ctx = { protocol: "anthropic", stream: true, options: {}, state: {} }
  let out = ""
  for (const p of parts) {
    const ev = { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: p } }
    out += (mod.onEvent(ev, ctx) ?? ev).delta.text
  }
  return out
}

const chars = (s) => Array.from(s)
// a byte a delta: each UTF-8 byte its own piece (as a Latin-1 character),
// read back as UTF-8 once joined
const bytes = (s) => Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b))
const utf8 = (s) => new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)))

test("#176: a </think> in inline code doesn't end the block, whole", () => {
  expect(streamed([exampleClose])).toBe("最终正文。")
  expect(anthropic([exampleClose])).toBe("最终正文。")
  const ctx = { protocol: "chat", options: {}, state: {}, status: 200 }
  expect(mod.onResponse({ choices: [{ message: { content: exampleClose } }] }, ctx).choices[0].message.content).toBe("最终正文。")
  expect(mod.onResponse({ content: [{ type: "text", text: exampleClose }] }, ctx).content[0].text).toBe("最终正文。")
  expect(mod.onResponse({ output: [{ type: "message", content: [{ type: "output_text", text: exampleClose }] }] }, ctx).output[0].content[0].text).toBe("最终正文。")
})

test("#176: a character a delta", () => {
  expect(streamed(chars(exampleClose))).toBe("最终正文。")
  expect(anthropic(chars(exampleClose))).toBe("最终正文。")
})

test("#176: a byte a delta", () => {
  expect(utf8(streamed(bytes(exampleClose)))).toBe("最终正文。")
  expect(utf8(anthropic(bytes(exampleClose)))).toBe("最终正文。")
})

// magpie's TestChatThinkCloseInCode, the answer each leaves
const more = [
  ["a double-backtick span", ["<think>a ``x`</think>`` b</think>c"], "c"],
  ["a fenced block", chars("<think>like\n```xml\n</think>\n```\nso</think>\nok"), "ok"],
  ["a tilde-fenced block", chars("<think>like\n~~~xml\n</think>\n~~~\nso</think>\nok"), "ok"],
  ["a tilde fence isn't closed by backticks", chars("<think>like\n~~~\n```\n</think>\n~~~\nso</think>\nok"), "ok"],
  ["a backtick fence isn't closed by tildes", chars("<think>like\n```\n~~~\n</think>\n```\nso</think>\nok"), "ok"],
  ["a longer tilde fence needs at least as many tildes", chars("<think>like\n~~~~\n~~~\n</think>\n~~~~\nso</think>\nok"), "ok"],
  ["a tilde run inside a line isn't a fence", ["<think>a ~~~b</think>c"], "c"],
  ["tildes held at the end stay thinking", ["<think>a ~~~"], ""],
  ["a span ends with its line", ["<think>a `b\n</think>\nok"], "ok"],
  ["backticks after the close", chars("<think>a</think>\n`x` y"), "`x` y"],
  ["a close tag split by a chunk", ["<think>a `", "x` b</th", "ink>c"], "c"],
  ["backticks held at the end stay thinking", ["<think>a ``"], ""],
]
for (const [name, parts, want] of more) {
  test(name, () => {
    expect(streamed(parts)).toBe(want)
    expect(anthropic(parts)).toBe(want)
  })
}

test("a whole reply with a close only in code keeps its text", () => {
  const ctx = { protocol: "chat", options: {}, state: {}, status: 200 }
  const t = "<think>use `</think>` here"
  expect(mod.onResponse({ choices: [{ message: { content: t } }] }, ctx)).toBeUndefined()
  expect(mod.onResponse({ choices: [{ message: { content: "<think>like\n```\n</think>\n```\n</think>\n\nok" } }] }, ctx).choices[0].message.content).toBe("ok")
  expect(mod.onResponse({ choices: [{ message: { content: "<think>like\n~~~\n</think>\n~~~\n</think>\n\nok" } }] }, ctx).choices[0].message.content).toBe("ok")
  expect(mod.onResponse({ choices: [{ message: { content: "<think>like\n~~~\n```\n</think>\n~~~\n</think>\n\nok" } }] }, ctx).choices[0].message.content).toBe("ok")
})

// #777: the three tags magpie's gateway reads a leading block between
// (yetone/magpie#5106), each closed by its own end tag, magpie's
// TestChatThoughtTags cases for <thinking>
const tagged = [
  ["<thinking> whole", ["<thinking>Let me think</thinking>Hi"], "Hi"],
  ["<thinking> split tags", ["<thin", "king>Let me", " think</thin", "king>Hi"], "Hi"],
  ["<thinking> the open tag a chunk alone", ["<thinking>", "Let me think", "</thinking>", "Hi"], "Hi"],
  ["<thinking> a character a delta", chars("<thinking>ab</thinking>\n\ncd"), "cd"],
  ["<thinking> never closed stays thinking", ["<thinking>half", " a thought</thi"], ""],
  ["<thought> whole", ["<thought>Greeting.</thought>Hello"], "Hello"],
  ["<thought> split tags", ["<tho", "ught>Let me", " think</tho", "ught>\n\nHello", " there"], "Hello there"],
  ["<thought> a character a delta", chars("\n<thought>ab</thought>cd"), "cd"],
  ["<think> split where <thinking> could still start", ["<think", ">a</think>b"], "b"],
  ["a <thinking> block ends at </thinking>, not </think>", ["<thinking>a </think> b</thinking>c"], "c"],
  ["a <think> block ends at </think>, not </thinking>", ["<think>a </thinking> b</think>c"], "c"],
  ["a <thought> block ends at </thought>, not </think>", ["<thought>a </think> b</thought>c"], "c"],
  ["a </thinking> in inline code doesn't end the block", ["<thinking>use `</thinking>` here</thinking>\nok"], "ok"],
  ["a <thinking> later on stays", ["Hi <thinking>x</thinking>"], "Hi <thinking>x</thinking>"],
  ["a tag that only looks like one stays", ["<thinkingx>a</thinkingx>b"], "<thinkingx>a</thinkingx>b"],
  ["<thoughts> is not <thought>", chars("<thoughts>a</thoughts>b"), "<thoughts>a</thoughts>b"],
]
for (const [name, parts, want] of tagged) {
  test("#777: " + name, () => {
    expect(streamed(parts)).toBe(want)
    expect(anthropic(parts)).toBe(want)
  })
}

test("#777: whole replies with <thinking> and <thought>", () => {
  const ctx = { protocol: "chat", options: {}, state: {}, status: 200 }
  for (const [t, want] of [
    ["<thinking>a</thinking>\nb", "b"],
    ["<thought>a</thought>b", "b"],
    [" <thinking>\na\n</thinking>\n\nb", "b"],
    ["<thinking>a </think> b</thinking>c", "c"],
  ]) {
    expect(mod.onResponse({ choices: [{ message: { content: t } }] }, ctx).choices[0].message.content).toBe(want)
    expect(mod.onResponse({ content: [{ type: "text", text: t }] }, ctx).content[0].text).toBe(want)
    expect(mod.onResponse({ output: [{ type: "message", content: [{ type: "output_text", text: t }] }] }, ctx).output[0].content[0].text).toBe(want)
  }
  // never closed: the text stays as it was, as magpie's afterThought leaves it
  expect(mod.onResponse({ choices: [{ message: { content: "<thinking>never closed" } }] }, ctx)).toBeUndefined()
  expect(mod.onResponse({ choices: [{ message: { content: "<thinking>a </think> b" } }] }, ctx)).toBeUndefined()
})

// #3191: consecutive leading thinking blocks are all stripped, whole and streamed
const consecutive = [
  ["two blocks back to back", "<think>A</think><think>B</think>\n\nanswer", "answer"],
  ["three blocks with mixed tags", "<think>A</think>\n<thinking>B</thinking><thought>C</thought>\n\nanswer", "answer"],
  ["block followed by fenced code", "<think>A</think>\n```js\n<think>keep</think>\n```", "```js\n<think>keep</think>\n```"],
  ["empty block before second block", "<think></think><thinking>B</thinking>ok", "ok"],
  ["code fence state resets between blocks", "<think>```\n</think>\n```\n</think><think>use `</think>` here</think>ok", "ok"],
]
for (const [name, text, want] of consecutive) {
  test("#3191: " + name, () => {
    const ctx = { protocol: "chat", options: {}, state: {}, status: 200 }
    expect(mod.onResponse({ choices: [{ message: { content: text } }] }, ctx).choices[0].message.content).toBe(want)
    expect(mod.onResponse({ content: [{ type: "text", text }] }, ctx).content[0].text).toBe(want)
    expect(mod.onResponse({ output: [{ type: "message", content: [{ type: "output_text", text }] }] }, ctx).output[0].content[0].text).toBe(want)
    expect(streamed([text])).toBe(want)
    expect(anthropic([text])).toBe(want)
    expect(streamed(chars(text))).toBe(want)
    expect(anthropic(chars(text))).toBe(want)
    expect(utf8(streamed(bytes(text)))).toBe(want)
    expect(utf8(anthropic(bytes(text)))).toBe(want)
  })
}

