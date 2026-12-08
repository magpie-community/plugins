import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { decodeMessages, legacyView } from "../messages-in.mjs"
import { resultOf, turnOf } from "../index.mjs"
import { isShape, Refusal } from "../refusal.mjs"

const fixture = (name) => JSON.parse(readFileSync(new URL("./fixtures/messages/" + name + ".json", import.meta.url), "utf8"))
const decode = (name) => decodeMessages(fixture(name))
const text = (value) => ({ type: "text", text: value })
const request = (messages) => ({ model: "gemini-test", messages })
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

function refused(body, shape) {
  let caught
  try { decodeMessages(body) } catch (error) { caught = error }
  expect(caught).toBeInstanceOf(Refusal)
  expect(caught.status).toBe(400)
  expect(isShape(caught)).toBe(shape)
  return caught
}

for (const [name, expected] of Object.entries(fixture("INDEX"))) {
  test("decode fixture: " + name, () => {
    const body = fixture(name)
    if (!expected.ok) {
      expect(refused(body, expected.shape).status).toBe(expected.status)
      return
    }
    const decoded = decodeMessages(body)
    expect(decoded.model).toBe(body.model)
    expect(decoded.controls.stream).toBe(body.stream ?? false)
    expect(decoded.tools).toEqual(body.tools ?? [])
  })
}

test("legacy turnOf and resultOf retain a parallel batch, exact arguments and out-of-order outputs", () => {
  const body = fixture("tools-result")
  const view = legacyView(decodeMessages(body), new Map())
  const calls = view[2].tool_calls
  expect(view.map((message) => message.role)).toEqual(["system", "user", "assistant", "tool", "tool"])
  expect(calls.map((call) => call.id)).toEqual(["call_1", "call_2"])
  expect(calls.map((call) => call.function.arguments)).toEqual(body.messages[1].content.slice(1).map((block) => JSON.stringify(block.input)))
  const { tool, notes } = resultOf(view)
  expect(tool.tool_call_id).toBe("call_2")
  expect(tool.content).toBe("diff --git a/notes.txt b/notes.txt")
  expect(notes.map((note) => [note.tool_call_id, note.content])).toEqual([["call_1", "Success."]])
  expect(turnOf(view).prompt).toMatch(/\[result of the assistant's call apply_patch \{.*\} \(call_1\)\]\nSuccess\./)
})

test("legacy error results retain is_error and a following user message", () => {
  const view = legacyView(decode("tools-result-error"), new Map())
  const { tool, notes } = resultOf(view)
  expect(tool.is_error).toBe(true)
  expect(notes).toEqual([{ role: "user", content: "Fix it." }])
  expect(turnOf(view).prompt).toContain("[error result of the assistant's call exec_command {\"cmd\":\"npm test\"} (call_9)]\nexit 1")
})

test("a tool result's inline image is addressable in the decoded tree and returns as real media", () => {
  const body = fixture("image-in-tool-result")
  const source = body.messages[2].content[0].content[1].source
  const decoded = decodeMessages(body)
  const asset = decoded.assets.get("a2.0.1")
  expect(asset.path).toEqual([2, 0, 1])
  const [turnIndex, blockIndex, partIndex] = asset.path
  expect(decoded.turns[turnIndex].blocks[blockIndex].content[partIndex]).toEqual({ type: "asset", ref: asset.id })
  expect(asset.sha256).toBe(createHash("sha256").update(Buffer.from(source.data, "base64")).digest("hex"))
  const view = legacyView(decoded, new Map())
  expect(resultOf(view).tool.content).toEqual([text("image:"), { type: "image_url", image_url: { url: "data:image/png;base64," + source.data } }])
  const turn = turnOf(view)
  expect(turn.media[0].data.toString("base64")).toBe(source.data)
  expect(turn.prompt).toContain("image:\n[Image 1]")
})

test("only a newly attached PDF gets a readable reference, in its original position", () => {
  const current = decode("pdf-new-turn")
  expect(current.newUserTurn).toBe(0)
  expect(current.readablePdfIds).toEqual(["a0.0"])
  const file = resolve("ws/attachments/example.pdf")
  const view = legacyView(current, new Map([["a0.0", { readable: file }]]))
  expect(resultOf(view)).toBeNull()
  const turn = turnOf(view)
  expect(turn.prompt).toContain("[PDF attachment: " + file + "]\nWhat is the pass phrase")
  expect(turn.media).toHaveLength(0)
  const old = decode("pdf-history")
  expect(old.newUserTurn).toBe(2)
  expect(old.readablePdfIds).toEqual([])
  expect(old.assets.get("a0.0").sha256).toBe(current.assets.get("a0.0").sha256)
  expect(turnOf(legacyView(old, new Map([["a0.0", { identityOnly: true }]]))).prompt).toContain("ask the user to attach it again")
})

test("adjacent user messages merge without extending PDF authorization; explicit reattachment renews it", () => {
  const body = fixture("pdf-new-turn")
  const pdf = body.messages[0].content[0]
  body.messages.push({ role: "user", content: "A new instruction." })
  const merged = decodeMessages(body)
  expect(merged.turns).toHaveLength(1)
  expect(merged.readablePdfIds).toEqual([])
  body.messages.push({ role: "user", content: [pdf] })
  expect(decodeMessages(body).readablePdfIds).toEqual(["a0.3"])
  body.messages.push({ role: "assistant", content: "A prefill" })
  expect(decodeMessages(body).readablePdfIds).toEqual(["a0.3"])
  body.messages.push({ role: "user", content: "Next instruction." })
  expect(decodeMessages(body).readablePdfIds).toEqual([])
})

test("controls preserve the wire options; history contains no thinking text", () => {
  expect(decode("tool-choice-serial").controls.parallel).toBe(false)
  expect(decode("tool-choice-none").controls.toolChoice).toEqual({ type: "none" })
  expect(decode("thinking-disabled").controls.thinking).toEqual({ type: "disabled" })
  expect(decode("effort-output-config").controls.effort).toBe("high")
  const decoded = decode("thinking-history")
  expect(decoded.turns[1].blocks.slice(0, 2)).toEqual([
    { type: "thinking", meta: { redacted: false, signature: "sig" } },
    { type: "thinking", meta: { redacted: true } },
  ])
  expect(legacyView(decoded, new Map())[1]).toEqual({ role: "assistant", content: "A1" })
})

test("text documents and videos remain at their original positions", () => {
  const doc = decode("text-document")
  const asset = doc.assets.get("a0.0")
  expect([asset.kind, asset.mime, asset.title, asset.text]).toEqual(["text", "text/plain", "a.txt", "plain text body"])
  expect(turnOf(legacyView(doc, new Map([[asset.id, { inline: asset.text }]]))).prompt).toBe("plain text body\nRead it.")
  const video = { type: "video", source: { type: "base64", media_type: "video/mp4", data: "AQID" } }
  const decoded = decodeMessages(request([{ role: "user", content: [text("before"), video, text("after")] }]))
  const turn = turnOf(legacyView(decoded, new Map()))
  expect(turn.prompt).toBe("before\n[Video 1]\nafter")
  expect(turn.media[0].type).toBe("video/mp4")
})

test("bad calls, stale or duplicate results are malformed rather than shape refusals", () => {
  const use = { type: "tool_use", id: "one", name: "read", input: {} }
  const answer = { type: "tool_result", tool_use_id: "one", content: "ok" }
  const assistant = (...content) => ({ role: "assistant", content })
  const user = (...content) => ({ role: "user", content })
  refused(request([assistant(use, use)]), false)
  refused(request([assistant({ ...use, id: "" })]), false)
  refused(request([assistant(use), user(answer, answer)]), false)
  refused(request([assistant(use), user(text("interrupted")), assistant(text("done")), user(answer)]), false)
  const pdf = fixture("pdf-new-turn").messages[0].content[0]
  expect(decodeMessages(request([assistant(use), user({ ...answer, content: [pdf] })])).readablePdfIds).toEqual(["a1.0.0"])
})

test("noncanonical base64 is not silently decoded, and unknown block types are not ignored", () => {
  for (const data of ["Zg", "Zh==", "Zg==\n"]) {
    refused(request([{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] }]), false)
  }
  refused(request([{ role: "user", content: [{ type: "unknown" }] }]), false)
})

test("decoded turns own frozen inputs without freezing the caller's request", () => {
  const body = fixture("tools-result")
  const decoded = decodeMessages(body)
  const call = decoded.turns[1].blocks[1]
  expect(Object.isFrozen(decoded.turns)).toBe(true)
  expect(Object.isFrozen(decoded.turns[1].blocks)).toBe(true)
  expect(Object.isFrozen(call.input)).toBe(true)
  body.messages[1].content[1].input.input = "changed"
  expect(call.input.input).not.toBe("changed")
})

test("a PDF inside the latest user message's tool_result is readable; one in history is not", () => {
  const pdf = fixture("pdf-new-turn").messages[0].content[0]
  const use = { type: "tool_use", id: "read_1", name: "Read", input: { path: "source.pdf" } }
  const messages = [
    { role: "user", content: "Read source.pdf." },
    { role: "assistant", content: [use] },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "read_1", content: [text("read"), pdf] },
        text("What is the pass phrase?"),
      ],
    },
  ]
  const decoded = decodeMessages(request(messages))
  expect(decoded.newUserTurn).toBe(2)
  expect(decoded.readablePdfIds).toEqual(["a2.0.1"])
  expect(decoded.assets.get("a2.0.1")).toMatchObject({ kind: "pdf", mime: "application/pdf", path: [2, 0, 1] })
  expect(decoded.turns[2].blocks[0].content[1]).toEqual({ type: "asset", ref: "a2.0.1" })
  const file = resolve("ws/attachments/source.pdf")
  const view = legacyView(decoded, new Map([["a2.0.1", { readable: file }]]))
  expect(resultOf(view).tool.content).toEqual([text("read"), text("[PDF attachment: " + file + "]")])

  messages.push({ role: "assistant", content: "The phrase is in the PDF." }, { role: "user", content: "Next question." })
  const later = decodeMessages(request(messages))
  expect(later.newUserTurn).toBe(4)
  expect(later.readablePdfIds).toEqual([])
  expect(turnOf(legacyView(later, new Map([["a2.0.1", { identityOnly: true }]]))).prompt).toContain("ask the user to attach it again")
})

test("documents become text, binary or note assets by their bytes and sources", () => {
  const bin = Buffer.from("PK\u0003\u0004\u0000payload", "utf8")
  const decoded = decodeMessages(request([{
    role: "user",
    content: [{ type: "document", title: "a.docx", source: { type: "base64", media_type: docx, data: bin.toString("base64") } }],
  }]))
  const asset = decoded.assets.get("a0.0")
  expect(asset).toMatchObject({ kind: "binary", mime: docx, title: "a.docx" })
  expect(asset.bytes).toEqual(bin)
  expect(asset.sha256).toBe(createHash("sha256").update(bin).digest("hex"))

  const sniffed = decodeMessages(request([{
    role: "user",
    content: [{ type: "document", source: { type: "base64", media_type: "application/octet-stream", data: Buffer.from("print(1)\n").toString("base64") } }],
  }])).assets.get("a0.0")
  expect([sniffed.kind, sniffed.text]).toEqual(["text", "print(1)\n"])

  const url = decodeMessages(request([{
    role: "user",
    content: [{ type: "document", title: "spec.pdf", source: { type: "url", url: "https://example.com/[spec].pdf" } }],
  }])).assets.get("a0.0")
  expect(url.kind).toBe("note")
  expect(url.note).toContain("does not download URLs")
  expect(url.note).toContain("https://example.com/spec.pdf")

  const file = decodeMessages(request([{
    role: "user",
    content: [{ type: "document", title: "spec.pdf", source: { type: "file_id", file_id: "file_abc" } }],
  }])).assets.get("a0.0")
  expect(file.kind).toBe("note")
  expect(file.note).toContain("file_abc")
  expect(file.sha256).toBe(createHash("sha256").update(JSON.stringify(["file_id", "file_abc", "spec.pdf"])).digest("hex"))

  const heic = decodeMessages(request([{
    role: "user",
    content: [{ type: "image", source: { type: "base64", media_type: "image/heic", data: "AAAA" } }],
  }])).assets.get("a0.0")
  expect(heic.kind).toBe("note")
  expect(heic.note).toContain("cannot send that image type")
  expect(heic.sha256).toBe(createHash("sha256").update(Buffer.from("AAAA", "base64")).digest("hex"))
})

test("binary file headers win over a declared text media type", () => {
  const doc = (media, bytes, title) => decodeMessages(request([{
    role: "user",
    content: [{ type: "document", title, source: { type: "base64", media_type: media, data: Buffer.from(bytes).toString("base64") } }],
  }])).assets.get("a0.0")
  const zip = doc("text/plain", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]), "a.zip")
  expect(zip.kind).toBe("binary")
  const ole = doc("text/plain", Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(8)]), "old.doc")
  expect(ole.kind).toBe("binary")
  const pdf = doc("text/plain", Buffer.from("%PDF-1.7\n"), "s.pdf")
  expect([pdf.kind, pdf.mime]).toEqual(["pdf", "text/plain"])
  expect(pdf.bytes.subarray(0, 5).toString()).toBe("%PDF-")
})

test("declared text that is not valid UTF-8 becomes binary instead of lossy text", () => {
  const bytes = Buffer.from([0x61, 0xff, 0x62])
  const asset = decodeMessages(request([{
    role: "user",
    content: [{ type: "document", source: { type: "base64", media_type: "text/plain", data: bytes.toString("base64") } }],
  }])).assets.get("a0.0")
  expect(asset.kind).toBe("binary")
  expect(asset.bytes).toEqual(bytes)
  expect(asset.text).toBeUndefined()
})

test("tool_choice any/tool, typed tools, format and stop sequences are decoded, not refused", () => {
  const base = { model: "gemini-test", messages: [{ role: "user", content: "hi" }] }
  const any = decodeMessages({ ...base, tool_choice: { type: "any" }, tools: [{ name: "a" }] })
  expect(any.controls.toolChoice).toEqual({ type: "any" })
  expect(any.tools).toEqual([{ name: "a" }])

  const plain = decodeMessages({ ...base, tools: [{ name: "plain", description: "No input schema." }] })
  expect(plain.tools).toEqual([{ name: "plain", description: "No input schema." }])

  const tool = decodeMessages({ ...base, tool_choice: { type: "tool", name: "get_weather" } })
  expect(tool.controls.toolChoice).toEqual({ type: "tool", name: "get_weather" })

  const typed = decodeMessages({
    ...base,
    tools: [{ type: "custom", name: "get_weather", input_schema: { type: "object", properties: {} } }, { type: "web_search_20250305", name: "web_search" }],
  })
  expect(typed.tools).toEqual([
    { type: "custom", name: "get_weather", input_schema: { type: "object", properties: {} } },
    { type: "web_search_20250305", name: "web_search" },
  ])

  const schema = { type: "json_schema", schema: { type: "object", properties: { a: { type: "string" } } } }
  const formatted = decodeMessages({ ...base, output_config: { format: schema } })
  expect(formatted.controls.format).toEqual(schema)
  expect(formatted.controls.stopSequences).toEqual([])

  const stopped = decodeMessages({ ...base, stop_sequences: ["\n\nHuman:", "END"] })
  expect(stopped.controls.stopSequences).toEqual(["\n\nHuman:", "END"])
})

test("bad format and bad stop sequences are malformed requests", () => {
  const base = { model: "gemini-test", messages: [{ role: "user", content: "hi" }] }
  refused({ ...base, output_config: { format: "json" } }, false)
  refused({ ...base, output_config: { format: null } }, false)
  refused({ ...base, output_config: { format: [] } }, false)
  refused({ ...base, stop_sequences: "END" }, false)
  refused({ ...base, stop_sequences: Array(9).fill("x") }, false)
  refused({ ...base, stop_sequences: [""] }, false)
  refused({ ...base, stop_sequences: ["x".repeat(201)] }, false)
  refused({ ...base, stop_sequences: [1] }, false)
})

test("the shapes the Messages route turns away remain shape refusals", () => {
  const video = { type: "video", source: { type: "base64", media_type: "video/mp4", data: "AAAA" } }
  refused(request([{ role: "user", content: [{ type: "audio", source: { type: "base64", media_type: "audio/wav", data: "AAAA" } }] }]), true)
  refused(request([
    { role: "assistant", content: [{ type: "tool_use", id: "one", name: "read", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "one", content: [video] }] },
  ]), true)
  refused({ model: "gemini-test", messages: [{ role: "user", content: "hi" }], safeguards: { refuse: true } }, true)
  refused(fixture("bad-base64"), false)
})

test("rendered Office images follow their inline text as data URLs", () => {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
  const asset = { id: "a0.0", kind: "binary", mime: docx, bytes: Buffer.from("PK"), sha256: "0".repeat(64), path: [0, 0], title: "a.docx" }
  const decoded = {
    model: "gemini-test",
    system: "",
    turns: [{ role: "user", blocks: [{ type: "asset", ref: asset.id }] }],
    tools: [],
    controls: { stream: false, toolChoice: { type: "auto" }, parallel: true },
    assets: new Map([[asset.id, asset]]),
    newUserTurn: 0,
    readablePdfIds: [],
  }
  const rendered = new Map([[asset.id, {
    inline: "[document: a.docx]\ntext [image 1]\n[end of document]",
    images: [{ mime: "image/png", bytes: image, sha256: createHash("sha256").update(image).digest("hex"), file: resolve("ws/attachments/a.png") }],
  }]])
  const view = legacyView(decoded, rendered)
  expect(view[0].content).toEqual([
    text("[document: a.docx]\ntext [image 1]\n[end of document]"),
    { type: "image_url", image_url: { url: "data:image/png;base64," + image.toString("base64") } },
  ])
  const turn = turnOf(view)
  expect(turn.media).toHaveLength(1)
  expect(turn.prompt).toContain("[document: a.docx]\ntext [image 1]\n[end of document]")
  expect(turn.prompt).toContain("[Image 1]")
})

test("Office images in a tool_result follow its inline text", () => {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
  const asset = { id: "a1.0.0", kind: "binary", mime: docx, bytes: Buffer.from("PK"), sha256: "0".repeat(64), path: [1, 0, 0], title: "a.docx" }
  const decoded = {
    model: "gemini-test",
    system: "",
    turns: [{
      role: "user",
      blocks: [{ type: "tool_result", toolUseId: "call_1", isError: false, content: [{ type: "asset", ref: asset.id }] }],
    }],
    tools: [],
    controls: { stream: false, toolChoice: { type: "auto" }, parallel: true },
    assets: new Map([[asset.id, asset]]),
    newUserTurn: 1,
    readablePdfIds: [],
  }
  const rendered = new Map([[asset.id, {
    inline: "[document: a.docx]\ntext\n[end of document]",
    images: [{ mime: "image/png", bytes: image, sha256: createHash("sha256").update(image).digest("hex"), file: resolve("ws/attachments/a.png") }],
  }]])
  expect(legacyView(decoded, rendered)).toEqual([{
    role: "tool",
    tool_call_id: "call_1",
    is_error: false,
    content: [
      text("[document: a.docx]\ntext\n[end of document]"),
      { type: "image_url", image_url: { url: "data:image/png;base64," + image.toString("base64") } },
    ],
  }])
})
