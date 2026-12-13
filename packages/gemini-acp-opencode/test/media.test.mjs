import { test } from "node:test"
import assert from "node:assert/strict"
import { documentRefusal, documentText, hasImageSignature, imageTypeOf, searchResultText, validateImageBlock } from "../lib/media.mjs"
import { blockToAcpParts, estimateInputTokens, toolResultToMcpContent, validateBody } from "../lib/anthropic.mjs"

const image = (data, media_type = "image/png") => ({ type: "image", source: { type: "base64", data, media_type } })
const doc = (source) => ({ type: "document", source })
const body = (block) => ({ messages: [{ role: "user", content: [block] }] })
const badImage = { statusCode: 400, code: "invalid_image", noRetry: true, message: /^google-ai-plan: / }

test("sniffs supported image signatures and corrects the MIME type", () => {
  for (const [hex, mime] of [["89504e470d0a1a0a", "png"], ["ffd8ffd9", "jpeg"], ["474946383961", "gif"], ["524946460000000057454250", "webp"]]) {
    const buf = Buffer.from(hex, "hex")
    const type = "image/" + mime
    assert.equal(imageTypeOf(buf.toString("base64")), type)
    assert.equal(hasImageSignature(buf, type), true)
    assert.equal(hasImageSignature(buf, "image/unknown"), false)
  }
  assert.equal(imageTypeOf(null), null)
  assert.equal(imageTypeOf("ABCD"), null)
  assert.equal(validateImageBlock(image("/9j/2Q==")).part.mimeType, "image/jpeg")
})

test("refuses malformed user images and keeps tool output when an image is unreadable", () => {
  for (const bad of [image("ABCD"), image("%%%="), image(""), { type: "image", source: { type: "url", url: "file:///tmp/a" } }]) {
    assert.throws(() => validateBody(body(bad)), badImage)
    assert.match(toolResultToMcpContent({ type: "tool_result", content: [bad] })[0].text, /image that could not be read/)
    assert.equal(estimateInputTokens(body(bad)), 1024)
  }
  const remote = { type: "image", source: { type: "url", url: "https://example.test/a" } }
  assert.equal(blockToAcpParts([remote])[0].text, "[Image URL: https://example.test/a]")
})

test("carries readable documents and gives actionable notes for unsupported attachments", () => {
  assert.equal(documentText(doc({ type: "text", data: "first" })), "first")
  assert.equal(documentText(doc({ type: "content", content: "second" })), "second")
  assert.equal(documentText(doc({ type: "content", content: [{ type: "text", text: "third" }] })), "third")
  for (const media_type of ["text/plain", "application/json", "application/xml", "application/manifest+json", "application/atom+xml"]) {
    const value = doc({ type: "base64", media_type, data: Buffer.from("café").toString("base64") })
    assert.equal(documentText(value), "café")
  }
  assert.match(documentText(doc({ type: "url", url: "https://example.test/a" })), /Fetch the URL/)
  for (const source of [
    { type: "file", file_id: "file_1" },
    { type: "url", url: "file:///tmp/a" },
    { type: "base64", media_type: "application/pdf", data: "JVBERg==" },
    { type: "base64", media_type: "text/plain", data: "/w==" },
  ]) {
    assert.ok(documentRefusal(doc(source)).hint)
    assert.throws(() => validateBody(body(doc(source))), { code: "unsupported_document", noRetry: true, message: /^google-ai-plan: / })
    assert.match(toolResultToMcpContent({ content: [doc(source)] })[0].text, /document/i)
  }
})

test("formats search results and tool references as text", () => {
  const search = { type: "search_result", title: "Example", source: "https://example.test", content: [{ type: "text", text: "Excerpt" }] }
  const reference = { type: "tool_reference", tool_name: "Read", irrelevant: "do not show" }
  assert.equal(searchResultText(search), "[Search result: Example ? https://example.test]\nExcerpt")
  assert.deepEqual(blockToAcpParts([reference]), [{ type: "text", text: "[Tool reference: Read]" }])
  assert.match(toolResultToMcpContent({ content: [search, reference] })[1].text, /Tool reference: Read/)
})
