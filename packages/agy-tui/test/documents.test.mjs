import { expect, test } from "bun:test"
import { ATTACHMENT_MARK, attachmentNoteOf, sniffText, unreadableNote } from "../documents.mjs"

test("sniffText takes strict UTF-8 and BOM-marked UTF-16, and rejects everything else", () => {
  expect(sniffText(Buffer.from("plain ünïcode 文本", "utf8"))).toBe("plain ünïcode 文本")
  expect(sniffText(Buffer.from([0x61, 0xff, 0x62]))).toBeNull()
  expect(sniffText(Buffer.from("a\u0000b", "utf8"))).toBeNull()
  expect(sniffText(Buffer.from("hi", "utf16le"))).toBeNull()
  expect(sniffText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("wide 文本", "utf16le")]))).toBe("wide 文本")
  expect(sniffText(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("wide", "utf16le").swap16()]))).toBe("wide")
  expect(sniffText(Buffer.alloc(0))).toBe("")
  expect(sniffText("not bytes")).toBeNull()
})

test("sniffText accepts exactly two million characters and refuses one more", () => {
  const atLimit = "a".repeat(2_000_000)
  expect(sniffText(Buffer.from(atLimit, "utf8"))).toBe(atLimit)
  expect(sniffText(Buffer.from(atLimit + "a", "utf8"))).toBeNull()
})

test("sniffText refuses binary control characters but keeps whitespace and ESC", () => {
  for (const code of [0x01, 0x08, 0x0e, 0x1a, 0x1c, 0x1f, 0x7f]) {
    expect(sniffText(Buffer.from([0x61, code, 0x62]))).toBeNull()
  }
  expect(sniffText(Buffer.from("a\tb\vc\fd\re\n"))).toBe("a\tb\vc\fd\re\n")
  expect(sniffText(Buffer.from([0x61, 0x1b, 0x62]))).toBe("a\u001Bb")
})

test("the dropped note is the fixed English sentence", () => {
  expect(unreadableNote({ reason: "dropped", mediaType: "application/pdf", name: "spec.pdf" })).toBe(
    '[The user attached a PDF "spec.pdf", but its content did not reach this session. If it is in the workspace, read it with your tools; otherwise ask the user to paste it or give its path.]',
  )
  expect(unreadableNote({ reason: "dropped", mediaType: "application/pdf" })).toBe(
    "[The user attached a PDF, but its content did not reach this session. If it is in the workspace, read it with your tools; otherwise ask the user to paste it or give its path.]",
  )
})

test("every reason gets its own bracketed explanation", () => {
  const office = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  const cases = {
    binary: [office, "notes.docx", "binary data this route cannot read"],
    url: ["application/pdf", "spec.pdf", "does not download URLs"],
    file_id: ["application/pdf", "spec.pdf", "cannot open Files API file IDs"],
    image_type: ["image/heic", "shot.heic", "cannot send that image type"],
    office_error: [office, "broken.docx", "could not be read as an Office document"],
    legacy: ["application/msword", "old.doc", "legacy Office format"],
    encrypted: [office, "locked.docx", "encrypted"],
    too_large: [office, "huge.docx", "larger than this route can read"],
  }
  for (const [reason, [mediaType, name, text]] of Object.entries(cases)) {
    const note = unreadableNote({ reason, mediaType, name, url: reason === "url" ? "https://example.com/spec.pdf" : undefined })
    expect(note.startsWith("[")).toBe(true)
    expect(note.endsWith("]")).toBe(true)
    expect(note).toContain(text)
    expect(note).toContain(name)
  }
  expect(unreadableNote({ reason: "url", mediaType: "application/pdf", url: "https://example.com/spec.pdf" })).toContain("https://example.com/spec.pdf")
  expect(unreadableNote({ reason: "file_id", mediaType: "application/pdf", url: "file_abc" })).toContain("file_abc")
  expect(unreadableNote({ reason: "legacy", mediaType: "application/msword", name: "old.doc" })).toContain(".docx, .xlsx or .pptx")
  expect(unreadableNote({ reason: "encrypted", mediaType: office, name: "locked.docx" })).toContain("remove the password")
  expect(unreadableNote({ reason: "dropped", mediaType: "application/pdf", name: "x", inToolResult: true })).toStartWith(
    "[The tool's result contained a PDF",
  )
})

test("names and URLs lose control characters, square brackets and newlines, and are truncated", () => {
  const name = "bad\u0000[name]\r\n" + "x".repeat(200)
  const note = unreadableNote({ reason: "dropped", mediaType: "application/pdf", name })
  const said = /"([^"]*)"/.exec(note)[1]
  expect(said.startsWith("bad name x")).toBe(true)
  expect(said).not.toMatch(/[\u0000-\u001F\u007F]|[\[\]]/)
  expect(said.length).toBe(120)
  expect(note).not.toContain("\n")

  const url = "https://example.com/[a]\u0000b" + "y".repeat(400)
  const linked = unreadableNote({ reason: "url", mediaType: "application/pdf", url })
  const shown = /at ([^,]*),/.exec(linked)[1]
  expect(shown.startsWith("https://example.com/a b")).toBe(true)
  expect(shown.length).toBe(300)
  expect(linked.endsWith("]")).toBe(true)
})

test("ATTACHMENT_MARK matches magpie's markers and attachmentNoteOf reads type and name", () => {
  const text = "before [attachment application/pdf: https://example.com/a.pdf] and [attachment application/msword] after"
  const replaced = text.replace(ATTACHMENT_MARK, attachmentNoteOf)
  expect(replaced).toContain('[The user attached a PDF "https://example.com/a.pdf"')
  expect(replaced).toContain("[The user attached a file of type application/msword, but its content did not reach")
  expect(replaced.startsWith("before ")).toBe(true)
  expect(replaced.endsWith(" after")).toBe(true)

  expect(attachmentNoteOf("[attachment application/pdf]")).toBe(
    "[The user attached a PDF, but its content did not reach this session. If it is in the workspace, read it with your tools; otherwise ask the user to paste it or give its path.]",
  )
  expect(attachmentNoteOf("no marker here")).toBe(
    "[The user attached a file, but its content did not reach this session. If it is in the workspace, read it with your tools; otherwise ask the user to paste it or give its path.]",
  )
})
