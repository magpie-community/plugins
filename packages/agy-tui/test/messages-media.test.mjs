import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { crc32, deflateRawSync } from "node:zlib"
import { documentRefusal, documentText } from "../documents.mjs"
import { MAX_IMAGE_BYTES, PASTE_LINES, stageAssets } from "../messages-media.mjs"
import { isShape } from "../refusal.mjs"

const roots = []
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy media 中文 "))
  roots.push(root)
  return root
}

function mediaAsset(id, kind, mime, bytes, title) {
  return { id, kind, mime, bytes, sha256: sha(bytes), path: [0, 0], ...(title === undefined ? {} : { title }) }
}

function textAsset(id, text, title) {
  return { id, kind: "text", mime: "text/plain", text, sha256: sha(Buffer.from(text)), path: [0, 0], ...(title === undefined ? {} : { title }) }
}

function pdfAsset(id, bytes) {
  return { id, kind: "pdf", mime: "application/pdf", bytes, sha256: sha(bytes), path: [0, 0] }
}

function binaryAsset(id, mime, bytes, title, path = [0, 0]) {
  return { id, kind: "binary", mime, bytes, sha256: sha(bytes), path, ...(title === undefined ? {} : { title }) }
}

function noteAsset(id, note, title, mime = "application/pdf") {
  return { id, kind: "note", mime, note, sha256: sha(Buffer.from(note)), path: [0, 0], ...(title === undefined ? {} : { title }) }
}

function decodedOf(assets, blocksByTurn, model = "gemini-4-hydrogen") {
  return {
    model,
    system: "",
    turns: blocksByTurn.map((blocks) => ({ role: "user", blocks })),
    tools: [],
    controls: { stream: false, toolChoice: { type: "auto" }, parallel: true },
    assets: new Map(assets.map((asset) => [asset.id, asset])),
    newUserTurn: 0,
    readablePdfIds: [],
  }
}

function refusalOf(fn) {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error("expected a Refusal")
}

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
const mp4 = Buffer.from("00000018667479706d703432", "hex")
const pdf = Buffer.from("%PDF-1.4\n% media fixture\n", "utf8")
const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

function zipOf(entries) {
  const parts = []
  const central = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name, "utf8")
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8")
    const data = deflateRawSync(raw)
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    parts.push(local, nameBytes, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(raw.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

function gif(index) {
  return Buffer.concat([
    Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64"),
    Buffer.from([index]),
  ])
}

function docxOf(text, images) {
  const drawings = images.map((_, index) => (
    `<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rIdImg${index + 1}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  )).join("")
  return zipOf([
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p>${drawings}<w:sectPr/></w:body></w:document>`],
    ["word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${images.map((_, index) => `<Relationship Id="rIdImg${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${index + 1}.${images[index].subarray(0, 3).toString() === "GIF" ? "gif" : "png"}"/>`).join("")}</Relationships>`],
    ...images.map((bytes, index) => [`word/media/image${index + 1}.${bytes.subarray(0, 3).toString() === "GIF" ? "gif" : "png"}`, bytes]),
  ])
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

test("writes an image once under its sha256 in a Chinese and space workspace", () => {
  const ws = workspace()
  const image = mediaAsset("a0.0", "image", "image/png", png, "../../client name.png")
  const decoded = decodedOf([image], [[{ type: "asset", ref: image.id }]])
  const rendered = stageAssets(decoded, new Set(), ws)
  const result = rendered.get(image.id)

  expect(result).toEqual({ paste: path.join(ws, "attachments", `${image.sha256}.png`) })
  expect(path.isAbsolute(result.paste)).toBe(true)
  expect(fs.readFileSync(result.paste)).toEqual(png)
  expect(fs.readdirSync(path.join(ws, "attachments"))).toEqual([`${image.sha256}.png`])
  expect(fs.existsSync(path.join(ws, "attachments", "client name.png"))).toBe(false)
})

test("writes videos only for Gemini and keeps the existing extension map", () => {
  const ws = workspace()
  const video = mediaAsset("a0.0", "video", "video/quicktime", mp4)
  const decoded = decodedOf([video], [[{ type: "asset", ref: video.id }]])
  expect(stageAssets(decoded, [], ws).get(video.id)).toEqual({
    paste: path.join(ws, "attachments", `${video.sha256}.mov`),
  })

  const refused = refusalOf(() => stageAssets(decodedOf([video], [[{ type: "asset", ref: video.id }]], "claude-sonnet-4-6"), [], workspace()))
  expect(refused.status).toBe(400)
  expect(isShape(refused)).toBe(true)
})

test("refuses an unsupported MIME type before writing anything", () => {
  const ws = workspace()
  const bad = mediaAsset("a0.0", "image", "image/heic", png)
  const refused = refusalOf(() => stageAssets(decodedOf([bad], [[{ type: "asset", ref: bad.id }]]), [], ws))
  expect(refused.status).toBe(400)
  expect(isShape(refused)).toBe(true)
  expect(fs.existsSync(path.join(ws, "attachments"))).toBe(false)
})

test("refuses an oversized image with the shape header and writes nothing", () => {
  const ws = workspace()
  const huge = mediaAsset("a0.0", "image", "image/png", Buffer.alloc(MAX_IMAGE_BYTES + 1, 1))
  const refused = refusalOf(() => stageAssets(decodedOf([huge], [[{ type: "asset", ref: huge.id }]]), [], ws))
  expect(refused.status).toBe(400)
  expect(isShape(refused)).toBe(true)
  expect(fs.existsSync(path.join(ws, "attachments"))).toBe(false)
})

test("writes one file for the same readable PDF twice and returns one path", () => {
  const ws = workspace()
  const first = pdfAsset("a0.0", pdf)
  const second = pdfAsset("a0.2", pdf)
  const decoded = decodedOf([first, second], [[{ type: "asset", ref: first.id }, { type: "asset", ref: second.id }]])
  const rendered = stageAssets(decoded, new Set([first.id, second.id]), ws)
  const expected = path.join(ws, "attachments", `${first.sha256.slice(0, 16)}.pdf`)

  expect(rendered.get(first.id)).toEqual({ readable: expected })
  expect(rendered.get(second.id)).toEqual({ readable: expected })
  expect(fs.readdirSync(path.join(ws, "attachments"))).toEqual([`${first.sha256.slice(0, 16)}.pdf`])
  expect(fs.readFileSync(expected)).toEqual(pdf)
})

test("does not write a history PDF and marks it identity-only", () => {
  const ws = workspace()
  const old = pdfAsset("a0.0", pdf)
  const rendered = stageAssets(decodedOf([old], [[{ type: "asset", ref: old.id }]]), new Set(), ws)
  expect(rendered.get(old.id)).toEqual({ identityOnly: true })
  expect(fs.existsSync(path.join(ws, "attachments"))).toBe(false)
})

test("keeps original asset positions across text, images and a nested tool result", () => {
  const ws = workspace()
  const image = mediaAsset("a0.0", "image", "image/png", png)
  const nested = mediaAsset("a0.3", "image", "image/png", Buffer.concat([png, Buffer.from([0])]))
  const plain = textAsset("a0.1", "第一行\nsecond", "../client.txt")
  const paper = pdfAsset("a0.2", pdf)
  const decoded = decodedOf([paper, nested, plain, image], [[
    { type: "asset", ref: image.id },
    { type: "asset", ref: plain.id },
    {
      type: "tool_result",
      toolUseId: "call-1",
      isError: false,
      content: [{ type: "asset", ref: nested.id }],
    },
    { type: "asset", ref: paper.id },
  ]])
  const rendered = stageAssets(decoded, new Set([paper.id]), ws)

  expect([...rendered.keys()]).toEqual([image.id, plain.id, nested.id, paper.id])
  expect(rendered.get(image.id).paste.endsWith(`${image.sha256}.png`)).toBe(true)
  expect(rendered.get(nested.id).paste.endsWith(`${nested.sha256}.png`)).toBe(true)
  expect(rendered.get(plain.id)).toEqual({
    inline: "[document: ../client.txt]\n第一行\nsecond\n[end of document]",
  })
  expect(rendered.get(paper.id)).toEqual({
    readable: path.join(ws, "attachments", `${paper.sha256.slice(0, 16)}.pdf`),
  })
  expect(fs.readdirSync(path.join(ws, "attachments")).sort()).toEqual([
    `${image.sha256}.png`,
    `${nested.sha256}.png`,
    `${paper.sha256.slice(0, 16)}.pdf`,
  ].sort())
  expect(fs.existsSync(path.join(ws, "client.txt"))).toBe(false)
})

test("never creates a missing workspace and reports a failed write as 500", () => {
  const missing = path.join(workspace(), "missing ws")
  const image = mediaAsset("a0.0", "image", "image/png", png)
  const decoded = decodedOf([image], [[{ type: "asset", ref: image.id }]])
  const missingRefusal = refusalOf(() => stageAssets(decoded, [], missing))
  expect(missingRefusal.status).toBe(500)
  expect(fs.existsSync(missing)).toBe(false)

  const ws = workspace()
  fs.writeFileSync(path.join(ws, "attachments"), "not a directory")
  const writeRefusal = refusalOf(() => stageAssets(decoded, [], ws))
  expect(writeRefusal.status).toBe(500)
})

test("exports the existing paste batch size", () => {
  expect(PASTE_LINES).toBe(20)
})

test("documents.mjs extracts plain text and refuses URLs and binary documents", () => {
  const titled = { type: "document", title: "paper.txt", source: { type: "text", data: "HELLO" } }
  expect(documentText(titled)).toBe("[document: paper.txt]\nHELLO\n[end of document]")
  expect(documentText({ type: "document", source: { type: "content", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] } })).toBe("a\nb")
  expect(documentText({ type: "document", source: { type: "base64", media_type: "text/plain", data: Buffer.from("PLAIN ünïcode").toString("base64") } })).toBe("PLAIN ünïcode")
  expect(documentText({ type: "document", source: { type: "base64", media_type: "text/plain", data: Buffer.from([0xff, 0xfe, 0]).toString("base64") } })).toBeNull()
  expect(documentText({ type: "document", source: { type: "base64", media_type: "text/plain", data: Buffer.from("%PDF-1.7\n").toString("base64") } })).toBeNull()
  expect(documentText({ type: "document", source: { type: "url", url: "https://example.com/spec.pdf" } })).toBeNull()
  expect(documentText({ type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK" } }, { inToolResult: true })).toBeNull()
  expect(documentRefusal({ type: "document", source: { type: "url", url: "https://example.com/spec.pdf" } }).hint).toContain("does not fetch")
  expect(documentRefusal({ type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK" } }).hint).toContain("latest user message")
})

test("a note asset is inlined as the text it carries", () => {
  const ws = workspace()
  const note = noteAsset("a0.0", '[The user attached a PDF "spec.pdf", but its content did not reach this session.]', "spec.pdf")
  const rendered = stageAssets(decodedOf([note], [[{ type: "asset", ref: note.id }]]), [], ws)
  expect(rendered.get(note.id)).toEqual({ inline: note.note })
  expect(fs.existsSync(path.join(ws, "attachments"))).toBe(false)
})

test("a binary Office cannot name and a broken Office archive become notes", () => {
  const ws = workspace()
  const plain = binaryAsset("a0.0", "application/octet-stream", Buffer.from("plain bytes"), "notes.bin")
  const plainRendered = stageAssets(decodedOf([plain], [[{ type: "asset", ref: plain.id }]]), [], ws)
  expect(plainRendered.get(plain.id).inline).toContain("binary data this route cannot read")

  const broken = binaryAsset("a1.0", docxMime, Buffer.concat([Buffer.from("PK\u0003\u0004", "utf8"), Buffer.from("broken")]), "broken.docx")
  const brokenRendered = stageAssets(decodedOf([broken], [[{ type: "asset", ref: broken.id }]]), [], ws)
  expect(brokenRendered.get(broken.id).inline).toContain("could not be read as an Office document")
  expect(fs.existsSync(path.join(ws, "attachments"))).toBe(false)
})

test("a legacy OLE document becomes a note that asks for a new format", () => {
  const ws = workspace()
  const ole = binaryAsset("a0.0", "application/msword", Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(512)]), "old.doc")
  const rendered = stageAssets(decodedOf([ole], [[{ type: "asset", ref: ole.id }]]), [], ws)
  expect(rendered.get(ole.id).inline).toContain("legacy Office format")
  expect(rendered.get(ole.id).inline).toContain(".docx, .xlsx or .pptx")
})

test("an OLE container labelled as OOXML is an encrypted note", () => {
  const ws = workspace()
  const ole = binaryAsset("a0.0", docxMime, Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(512)]), "locked.docx")
  const rendered = stageAssets(decodedOf([ole], [[{ type: "asset", ref: ole.id }]]), [], ws)
  expect(rendered.get(ole.id).inline).toContain("encrypted and this route cannot read it")
  expect(rendered.get(ole.id).inline).toContain("remove the password")
})

test("image limits must be 0 to 900 whole numbers", () => {
  const ws = workspace()
  const image = mediaAsset("a0.0", "image", "image/png", png)
  const decoded = decodedOf([image], [[{ type: "asset", ref: image.id }]])
  for (const limits of [{ imagesPerDoc: 901 }, { imagesPerTurn: -1 }, { imagesPerDoc: 1.5 }, { imagesPerTurn: "3" }]) {
    expect(refusalOf(() => stageAssets(decoded, [], ws, limits)).status).toBe(500)
  }
  expect(stageAssets(decoded, [], ws, { imagesPerDoc: 0, imagesPerTurn: 0 }).get(image.id).paste).toBeDefined()
})

test("Office images are written under their sha256 inside the workspace", () => {
  const ws = workspace()
  const bytes = docxOf("Headline", [gif(1), gif(2), gif(3), gif(4), gif(5)])
  const doc = binaryAsset("a0.0", docxMime, bytes, "report.docx")
  const rendered = stageAssets(decodedOf([doc], [[{ type: "asset", ref: doc.id }]]), [], ws, { imagesPerDoc: 2, imagesPerTurn: 10 })
  const office = rendered.get(doc.id)
  expect(office.inline).toContain("Headline")
  expect(office.inline).toContain("[Images 3–5 of this document were not attached (image limit).]")
  expect(office.inline.endsWith("[Images 3–5 of this document were not attached (image limit).]")).toBe(true)
  expect(office.inline).not.toContain("skipped: image limit")
  expect(office.images).toHaveLength(2)
  for (const image of office.images) {
    expect(image.mime).toBe("image/gif")
    expect(image.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(image.sha256).toBe(sha(image.bytes))
    expect(path.isAbsolute(image.file)).toBe(true)
    expect(image.file.startsWith(path.join(ws, "attachments") + path.sep)).toBe(true)
    expect(path.basename(image.file)).toBe(`${image.sha256}.gif`)
    expect(fs.readFileSync(image.file)).toEqual(image.bytes)
  }
  expect(fs.readdirSync(path.join(ws, "attachments")).sort()).toEqual(office.images.map((image) => path.basename(image.file)).sort())
})

test("direct images are never truncated but do use up the per-turn image budget", () => {
  const ws = workspace()
  const first = mediaAsset("a0.0", "image", "image/png", png)
  const second = mediaAsset("a0.1", "image", "image/png", Buffer.concat([png, Buffer.from([1])]))
  const doc = binaryAsset("a0.2", docxMime, docxOf("Budgeted", [gif(1), gif(2), gif(3), gif(4), gif(5)]), "b.docx")
  const decoded = decodedOf([first, second, doc], [[
    { type: "asset", ref: first.id },
    { type: "asset", ref: second.id },
    { type: "asset", ref: doc.id },
  ]])
  const rendered = stageAssets(decoded, [], ws, { imagesPerDoc: 100, imagesPerTurn: 3 })
  expect(rendered.get(first.id).paste).toContain(first.sha256)
  expect(rendered.get(second.id).paste).toContain(second.sha256)
  const office = rendered.get(doc.id)
  expect(office.images).toHaveLength(1)
  expect(office.inline).toContain("[Images 2–5 of this document were not attached (image limit).]")

  const none = stageAssets(decoded, [], workspace(), { imagesPerDoc: 100, imagesPerTurn: 2 })
  expect(none.get(doc.id).images).toBeUndefined()
  expect(none.get(doc.id).inline).toContain("[Images 1–5 of this document were not attached (image limit).]")
  expect(none.get(first.id).paste).toContain(first.sha256)
})

test("an Office image with the same sha256 is written once", () => {
  const ws = workspace()
  const bytes = docxOf("Same picture", [png])
  const first = binaryAsset("a0.0", docxMime, bytes, "a.docx")
  const second = binaryAsset("a0.1", docxMime, bytes, "b.docx")
  const rendered = stageAssets(decodedOf([first, second], [[
    { type: "asset", ref: first.id },
    { type: "asset", ref: second.id },
  ]]), [], ws)
  const one = rendered.get(first.id).images[0]
  const two = rendered.get(second.id).images[0]
  expect(one.file).toBe(two.file)
  expect(fs.readdirSync(path.join(ws, "attachments"))).toEqual([`${sha(png)}.png`])
  expect(fs.readFileSync(one.file)).toEqual(png)
})

test("the truncation note counts the real Office fixture's skipped images", () => {
  const ws = workspace()
  const bytes = fs.readFileSync(new URL("./fixtures/office/docx-32-images.docx", import.meta.url))
  const doc = binaryAsset("a0.0", docxMime, bytes, "docx-32-images.docx")
  const rendered = stageAssets(decodedOf([doc], [[{ type: "asset", ref: doc.id }]]), [], ws, { imagesPerDoc: 5, imagesPerTurn: 200 })
  const office = rendered.get(doc.id)
  expect(office.images).toHaveLength(5)
  expect(office.inline.endsWith("[Images 6–32 of this document were not attached (image limit).]")).toBe(true)
  expect(office.inline).not.toContain("skipped: image limit")
  expect(fs.readdirSync(path.join(ws, "attachments"))).toHaveLength(5)
})

const emf = Buffer.from("EMF not an image", "binary")

function noise(size) {
  const bytes = Buffer.alloc(size)
  let state = 0x12345678
  for (let index = 0; index < size; index++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    bytes[index] = state & 0xff
  }
  return bytes
}

test("Office image budgets accumulate across documents in order", () => {
  const ws = workspace()
  const first = binaryAsset("a0.0", docxMime, docxOf("First", [1, 2, 3, 4].map(gif)), "first.docx")
  const second = binaryAsset("a0.1", docxMime, docxOf("Second", [5, 6, 7, 8, 9, 10, 11, 12].map(gif)), "second.docx")
  const third = binaryAsset("a0.2", docxMime, docxOf("Third", [13, 14, 15].map(gif)), "third.docx")
  const decoded = decodedOf([first, second, third], [[
    { type: "asset", ref: first.id },
    { type: "asset", ref: second.id },
    { type: "asset", ref: third.id },
  ]])
  const rendered = stageAssets(decoded, [], ws, { imagesPerDoc: 100, imagesPerTurn: 10 })
  expect(rendered.get(first.id).images).toHaveLength(4)
  expect(rendered.get(first.id).inline).not.toContain("were not attached (image limit)")
  expect(rendered.get(second.id).images).toHaveLength(6)
  expect(rendered.get(second.id).inline).toContain("[Images 7–8 of this document were not attached (image limit).]")
  expect(rendered.get(third.id).images).toBeUndefined()
  expect(rendered.get(third.id).inline).toContain("[Images 1–3 of this document were not attached (image limit).]")
})

test("unsupported or oversized images never produce a false limit note", () => {
  const ws = workspace()
  const mixed = binaryAsset("a0.0", docxMime, docxOf("Mixed", [emf, gif(1), gif(2)]), "  mixed.docx  ")
  let rendered = stageAssets(decodedOf([mixed], [[{ type: "asset", ref: mixed.id }]]), [], ws, { imagesPerDoc: 2, imagesPerTurn: 200 })
  let office = rendered.get(mixed.id)
  expect(office.images).toHaveLength(2)
  expect(office.inline.startsWith("[document: mixed.docx]\n")).toBe(true)
  expect(office.inline).toContain("unsupported format")
  expect(office.inline).not.toContain("were not attached (image limit)")

  const unsupported = binaryAsset("a1.0", docxMime, docxOf("Unsupported", [emf]), "u.docx")
  rendered = stageAssets(decodedOf([unsupported], [[{ type: "asset", ref: unsupported.id }]]), [], ws, { imagesPerDoc: 0, imagesPerTurn: 200 })
  office = rendered.get(unsupported.id)
  expect(office.images).toBeUndefined()
  expect(office.inline).toContain("unsupported format")
  expect(office.inline).not.toContain("were not attached (image limit)")

  const huge = binaryAsset("a2.0", docxMime, docxOf("Huge", [noise(10 * 2 ** 20 + 1)]), "big.docx")
  rendered = stageAssets(decodedOf([huge], [[{ type: "asset", ref: huge.id }]]), [], ws, { imagesPerDoc: 0, imagesPerTurn: 200 })
  office = rendered.get(huge.id)
  expect(office.images).toBeUndefined()
  expect(office.inline).toContain("larger than")
  expect(office.inline).not.toContain("were not attached (image limit)")
})

test("tool_result Office failures say the tool's result contained the file", () => {
  const ws = workspace()
  const ole = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(512)])
  const cases = [
    ["application/octet-stream", Buffer.from("plain bytes"), "binary data"],
    ["application/msword", ole, "legacy Office format"],
    [docxMime, ole, "encrypted and this route cannot read it"],
    [docxMime, Buffer.concat([Buffer.from("PK\u0003\u0004", "utf8"), Buffer.from("broken")]), "could not be read as an Office document"],
  ]
  for (const [mime, bytes, expected] of cases) {
    const asset = binaryAsset("a1.0", mime, bytes, "file.bin", [1, 0, 0])
    const decoded = decodedOf([asset], [[{
      type: "tool_result",
      toolUseId: "call_1",
      isError: false,
      content: [{ type: "asset", ref: asset.id }],
    }]])
    const inline = stageAssets(decoded, [], ws).get(asset.id).inline
    expect(inline.startsWith("[The tool's result contained ")).toBe(true)
    expect(inline).toContain(expected)
  }
})

test("limit notes list only limit-skipped images, segmented when gaps appear", () => {
  const ws = workspace()
  const two = binaryAsset("a0.0", docxMime, docxOf("Two", [gif(1), gif(2), emf, gif(3)]), "two.docx")
  let office = stageAssets(decodedOf([two], [[{ type: "asset", ref: two.id }]]), [], ws, { imagesPerDoc: 1, imagesPerTurn: 200 }).get(two.id)
  expect(office.images).toHaveLength(1)
  expect(office.inline).toContain("[Images 2, 4 of this document were not attached (image limit).]")

  const many = binaryAsset("a1.0", docxMime, docxOf("Many", [gif(1), gif(2), gif(3), emf, gif(4), gif(5), emf, gif(6), gif(7)]), "many.docx")
  office = stageAssets(decodedOf([many], [[{ type: "asset", ref: many.id }]]), [], workspace(), { imagesPerDoc: 2, imagesPerTurn: 200 }).get(many.id)
  expect(office.images).toHaveLength(2)
  expect(office.inline).toContain("[Images 3, 5–6, 8–9 of this document were not attached (image limit).]")
})
