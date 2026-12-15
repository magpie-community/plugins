// WorkBuddy's /v2/chat/completions only accepts `text` and `image_url` content
// parts; unsupported parts like `file` return HTTP 400 / 11101 ("Parse message
// failed: unsupported content type at index 2: file") on every subsequent turn
// of a conversation (plugins #2573).
import { expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin, _internal } from "./index.mjs"
import { unz } from "./testdata/unz.mjs"

const { normalizeParts, withSystem, prepared, FILE_TEXT_MAX } = _internal

const b64 = (s) => Buffer.from(s, "utf8").toString("base64")

async function forward(plugin, url, body) {
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (u, init) => {
    if (String(u).includes("/v2/chat/completions") || String(u).includes("/v2/messages")) {
      sent.push(JSON.parse(unz(init.body)))
    }
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }
  try {
    const hooks = await plugin({ client: {} })
    const loader = await hooks.auth.loader(async () => ({
      type: "oauth",
      access: "access",
      uid: "uid",
      expires: Date.now() + 3600_000,
    }))
    const res = await loader.fetch(url, { method: "POST", body: JSON.stringify(body) })
    expect(res.status).toBe(200)
  } finally {
    globalThis.fetch = realFetch
  }
  expect(sent.length).toBe(1)
  return sent[0]
}

test("fast path leaves text and image_url parts untouched without rewriting body", () => {
  const raw = JSON.stringify({
    model: "glm-5.4",
    messages: [
      { role: "system", content: "You are helpful." },
      {
        role: "user",
        content: [
          { type: "text", text: "Look at this" },
          { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
        ],
      },
    ],
  })
  expect(withSystem(raw)).toBe(raw)
  const msgs = JSON.parse(raw).messages
  expect(normalizeParts(msgs)).toBe(false)
})

test("decodes text-like file/input_file/document parts into text blocks and caps large files", () => {
  const msgs = [
    {
      role: "user",
      content: [
        { type: "text", text: "Review these:" },
        {
          type: "file",
          file: {
            filename: "notes.md",
            file_data: `data:text/markdown;base64,${b64("# Hello\nworld")}`,
          },
        },
        {
          type: "file",
          file: {
            filename: "config.json",
            file_data: `data:application/json;base64,${b64('{"ok":true}')}`,
          },
        },
        {
          type: "input_file",
          filename: "main.go",
          file_data: b64("package main\nfunc main() {}\n"),
        },
        {
          type: "document",
          title: "spec.txt",
          source: { type: "text", media_type: "text/plain", data: "plain document body" },
        },
        {
          type: "file",
          file: {
            filename: "big.log",
            file_data: `data:text/plain;base64,${b64("a".repeat(FILE_TEXT_MAX + 5000))}`,
          },
        },
      ],
    },
  ]

  expect(normalizeParts(msgs)).toBe(true)
  const parts = msgs[0].content
  expect(parts.every((p) => p.type === "text")).toBe(true)
  expect(parts[0]).toEqual({ type: "text", text: "Review these:" })
  expect(parts[1]).toEqual({ type: "text", text: "[file: notes.md]\n# Hello\nworld" })
  expect(parts[2]).toEqual({ type: "text", text: '[file: config.json]\n{"ok":true}' })
  expect(parts[3]).toEqual({ type: "text", text: "[file: main.go]\npackage main\nfunc main() {}\n" })
  expect(parts[4]).toEqual({ type: "text", text: "[file: spec.txt]\nplain document body" })
  expect(parts[5].text.startsWith("[file: big.log]\n" + "a".repeat(100))).toBe(true)
  expect(parts[5].text).toContain("...[truncated")
  expect(parts[5].text.length).toBeLessThan(FILE_TEXT_MAX + 200)
})

test("degrades binary PDF/Office, NUL-containing files, file_id, and remote URLs to explicit placeholders", () => {
  const pdfBytes = Buffer.alloc(123 * 1024, 0x25) // ~123 KB
  const fakeBinaryTxt = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02])
  const msgs = [
    {
      role: "user",
      content: [
        {
          type: "file",
          file: {
            filename: "report.pdf",
            file_data: `data:application/pdf;base64,${pdfBytes.toString("base64")}`,
          },
        },
        {
          type: "file",
          file: {
            filename: "misnamed.txt",
            file_data: `data:text/plain;base64,${fakeBinaryTxt.toString("base64")}`,
          },
        },
        {
          type: "file",
          file: {
            filename: "remote.docx",
            file_id: "file-abc123",
          },
        },
        {
          type: "input_file",
          filename: "deck.pptx",
          file_url: "https://example.com/deck.pptx",
        },
        {
          type: "document",
          title: "invoice.pdf",
          source: { type: "base64", media_type: "application/pdf", data: Buffer.from("%PDF-1.7").toString("base64") },
        },
      ],
    },
  ]

  expect(normalizeParts(msgs)).toBe(true)
  const texts = msgs[0].content.map((p) => {
    expect(p.type).toBe("text")
    return p.text
  })
  expect(texts[0]).toBe("[attachment: report.pdf, application/pdf, 123 KB]")
  expect(texts[1]).toBe("[attachment: misnamed.txt, text/plain, 7 B]")
  expect(texts[2]).toBe("[attachment: remote.docx, file_id=file-abc123]")
  expect(texts[3]).toBe("[attachment: deck.pptx, https://example.com/deck.pptx]")
  expect(texts[4]).toBe("[attachment: invoice.pdf, application/pdf, 8 B]")
})

test("normalizes input_text, output_text, input_image, input_audio, and unknown part types", () => {
  const msgs = [
    {
      role: "user",
      content: [
        { type: "input_text", text: "hello" },
        { type: "output_text", text: "prev" },
        { type: "input_image", image_url: "https://example.com/pic.png", detail: "high" },
        { type: "input_image", file_id: "img-99" },
        { type: "input_audio", input_audio: { data: b64("RIFFxxxx"), format: "wav" } },
        { type: "custom_widget", value: 42 },
      ],
    },
  ]

  expect(normalizeParts(msgs)).toBe(true)
  expect(msgs[0].content).toEqual([
    { type: "text", text: "hello" },
    { type: "text", text: "prev" },
    { type: "image_url", image_url: { url: "https://example.com/pic.png", detail: "high" } },
    { type: "text", text: "[attachment: image, file_id=img-99]" },
    { type: "text", text: "[attachment: audio, wav, 8 B]" },
    { type: "text", text: "[unsupported content: custom_widget]" },
  ])
})

test("both WorkBuddy CN and WorkBuddy AI normalize file blocks before sending to /v2/chat/completions", async () => {
  const body = {
    model: "glm-5.4",
    stream: true,
    messages: [
      { role: "system", content: "You are helpful." },
      { role: "user", content: "hi" },
      {
        role: "user",
        content: [
          { type: "text", text: "Attached:" },
          { type: "file", file: { filename: "hello.txt", file_data: `data:text/plain;base64,${b64("hello workbuddy")}` } },
          { type: "file", file: { filename: "scan.pdf", file_data: `data:application/pdf;base64,${b64("%PDF-1.4")}` } },
        ],
      },
    ],
  }

  for (const [plugin, url] of [
    [WorkBuddyAuthPlugin, "https://copilot.tencent.com/v2/chat/completions"],
    [WorkBuddyAIAuthPlugin, "https://www.workbuddy.ai/v2/chat/completions"],
  ]) {
    const sent = await forward(plugin, url, body)
    const content = sent.messages[2].content
    expect(content).toEqual([
      { type: "text", text: "Attached:" },
      { type: "text", text: "[file: hello.txt]\nhello workbuddy" },
      { type: "text", text: "[attachment: scan.pdf, application/pdf, 8 B]" },
    ])
  }
})

test("native Anthropic /v1/messages requests keep document blocks untouched", () => {
  const raw = JSON.stringify({
    model: "claude-sonnet-5-5",
    messages: [
      {
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64("%PDF-1.4") } },
          { type: "text", text: "Summarize this PDF" },
        ],
      },
    ],
  })
  const p = prepared(raw, true)
  expect(p.changed).toBe(false)
  expect(p.chat.messages[0].content[0].type).toBe("document")
})
