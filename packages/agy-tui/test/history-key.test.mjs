import { expect, test } from "bun:test"
import { decodeMessages } from "../messages-in.mjs"
import { identityKey, replyKey } from "../history-key.mjs"

const user = (content) => ({ role: "user", content })
const assistant = (content) => ({ role: "assistant", content })
const text = (value) => ({ type: "text", text: value })
const use = (input) => ({ type: "tool_use", name: "apply_patch", id: "call_1", input })
const result = (is_error = false) => ({ type: "tool_result", tool_use_id: "call_1", content: "done", is_error })
const history = (messages, extra = {}) => decodeMessages({ model: "gemini-test", messages, ...extra })
const key = (messages, extra) => identityKey(history(messages, extra), { scope: "test" })

test("string and block text, cache marks, thinking and transport flags do not change identity", () => {
  const marked = { ...text("hello"), cache_control: { type: "ephemeral" } }
  const plain = key([user("hello"), assistant("answer")], { system: "system" })
  expect(plain).toMatch(/^[a-f0-9]{64}$/)
  expect(key([user([marked]), assistant([{ type: "thinking", thinking: "secret", signature: "sig" }, text("answer")])],
    { system: [{ ...marked, text: "system" }], stream: true })).toBe(plain)
  expect(key([user("hello "), assistant("answer")], { system: "system" })).not.toBe(plain)
  expect(key([user("hello"), assistant("answer")], { system: "another" })).not.toBe(plain)
})

test("canonical object keys are recursive, but array order and freeform input whitespace are significant", () => {
  const patch = "  *** Begin Patch\n+value  \n*** End Patch\n"
  const toolKey = (input) => key([user("edit"), assistant([use(input)])])
  expect(toolKey({ input: patch, options: [{ alpha: 1, beta: 2 }] })).toBe(toolKey({ options: [{ beta: 2, alpha: 1 }], input: patch }))
  expect(toolKey({ input: patch })).not.toBe(toolKey({ input: patch.trim() }))
  expect(toolKey({ items: ["b", "a"] })).not.toBe(toolKey({ items: ["a", "b"] }))
  expect(key([assistant([use({})]), user([result()])])).not.toBe(key([assistant([use({})]), user([result(true)])]))
})

test("a thinking-only assistant keeps its role boundary; image titles do not change identity", () => {
  const thinking = (value) => assistant([{ type: "thinking", thinking: value, signature: "sig" }])
  expect(key([user("x"), thinking("a")])).not.toBe(key([user("x")]))
  expect(key([user("x"), thinking("a")])).toBe(key([user("x"), thinking("b")]))
  const image = (title) => ({ type: "image", ...(title ? { title } : {}), source: { type: "base64", media_type: "image/png", data: "AAAA" } })
  expect(key([user([image("shot.png")])])).toBe(key([user([image()])]))
})

test("exclusive prefixes match the original history and include system, scope and version", () => {
  const messages = [user("first"), assistant([text("before tool"), use({ input: "patch" })]), user([result()])]
  const decoded = history(messages, { system: "system" })
  const options = { scope: "same", upTo: [1, 1] }
  const prefix = identityKey(decoded, options)
  expect(prefix).toBe(identityKey(history([messages[0], assistant("before tool")], { system: "system" }), { scope: "same" }))
  expect(identityKey(history([user("edited"), ...messages.slice(1)], { system: "system" }), options)).not.toBe(prefix)
  expect(identityKey(history([messages[0], assistant([text("before tool"), use({ input: "different" })])], { system: "system" }), options)).toBe(prefix)
  expect(identityKey(decoded, { ...options, scope: "other" })).not.toBe(prefix)
  expect(identityKey(decoded, { ...options, version: "m2" })).not.toBe(prefix)
  expect(identityKey(decoded, { scope: "same", upTo: [1, 0] })).toBe(identityKey(history([messages[0]], { system: "system" }), { scope: "same" }))
})

test("asset identity includes content, MIME, position and meaningful document title", () => {
  const doc = { type: "document", title: "notes", source: { type: "text", media_type: "text/plain", data: "A" } }
  const original = key([user([doc, text("read")])])
  expect(key([user([{ ...doc, source: { type: "base64", media_type: "text/plain", data: "QQ==" } }, text("read")])])).toBe(original)
  expect(key([user([text("read"), doc])])).not.toBe(original)
  expect(key([user([{ ...doc, title: "different" }, text("read")])])).not.toBe(original)
  for (const fields of [{ data: "B" }, { media_type: "text/html" }]) {
    expect(key([user([{ ...doc, source: { ...doc.source, ...fields } }, text("read")])])).not.toBe(original)
  }
})

test("reply matching uses only the client-visible assistant text", () => {
  expect(replyKey("  A\n B ")).toBe(replyKey("A B"))
  expect(replyKey("A\n\nQuestion?")).not.toBe(replyKey("A"))
})

test("ordinary text history keeps the identity key it had before v2", () => {
  expect(identityKey(history([user("hello")], { system: "system" }), { scope: "golden" })).toBe(
    "a66efdf383d9bdf97235003cfa9bc725f56cfbd680be09ea3dba00cf786c60e3",
  )
})

test("binary and note assets enter the identity view through kind, MIME, hash and title", () => {
  const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  const doc = (source, title) => ({ type: "document", ...(title === undefined ? {} : { title }), source })
  const binary = (data, title) => key([user([doc({ type: "base64", media_type: docx, data }, title)])])
  const first = Buffer.from("PK\u0003\u0004\u0000more", "utf8")
  const second = Buffer.from("PK\u0003\u0004\u0000other", "utf8").toString("base64")
  const same = binary(first.toString("base64"), "a.docx")
  expect(same).toMatch(/^[a-f0-9]{64}$/)
  expect(binary(first.toString("base64"), "a.docx")).toBe(same)
  expect(binary(first.toString("base64"), "b.docx")).not.toBe(same)
  expect(binary(second, "a.docx")).not.toBe(same)

  const note = (url, title) => key([user([doc({ type: "url", url }, title)])])
  expect(note("https://example.com/a.docx", "a")).toBe(note("https://example.com/a.docx", "a"))
  expect(note("https://example.com/a.docx", "a")).not.toBe(note("https://example.com/b.docx", "a"))
  expect(note("https://example.com/a.docx", "a")).not.toBe(note("https://example.com/a.docx", "b"))
})
