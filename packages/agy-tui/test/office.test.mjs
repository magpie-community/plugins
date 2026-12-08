import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  IMAGE_LIMIT_DEFAULTS,
  IMAGE_LIMIT_ENV,
  IMAGE_LIMIT_OPTIONS,
  OFFICE_LIMITS,
  OfficeError,
  imageLimitsOf,
  officeKindOf,
  officeToText,
} from "../office.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const fixtureDir = path.resolve(here, "fixtures/office")
const INDEX = JSON.parse(fs.readFileSync(path.join(fixtureDir, "INDEX.json"), "utf8"))
const fixture = (name) => fs.readFileSync(path.join(fixtureDir, name))
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")
const parse = (name, limits) => officeToText(fixture(name), INDEX[name].kind, limits)
const caught = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error("expected an OfficeError")
}

function expectContains(text, values) {
  for (const value of values) expect(text).toContain(value)
}

test("exports the frozen limits and option names", () => {
  expect(OFFICE_LIMITS).toEqual({
    maxBytes: 50 * 2 ** 20,
    maxEntries: 5000,
    maxEntryBytes: 64 * 2 ** 20,
    maxTotalBytes: 128 * 2 ** 20,
    maxRatio: 200,
    ratioFloor: 2 ** 20,
    maxChars: 2_000_000,
    maxImages: 100,
    maxImageBytes: 10 * 2 ** 20,
  })
  expect(IMAGE_LIMIT_DEFAULTS).toEqual({ perDoc: 100, perTurn: 200 })
  expect(IMAGE_LIMIT_OPTIONS).toEqual({ perDoc: "office_images_per_doc", perTurn: "images_per_turn" })
  expect(IMAGE_LIMIT_ENV).toEqual({ perDoc: "AGY_TUI_OFFICE_IMAGES_PER_DOC", perTurn: "AGY_TUI_IMAGES_PER_TURN" })
  const error = new OfficeError("bomb", "boom")
  expect(error).toBeInstanceOf(Error)
  expect(error.name).toBe("OfficeError")
  expect(error.code).toBe("bomb")
})

test("imageLimitsOf reads env, then magpie options, then plugin options, then defaults", () => {
  expect(imageLimitsOf({}, {})).toEqual({ perDoc: 100, perTurn: 200 })
  expect(imageLimitsOf({}, { magpieOptions: { office_images_per_doc: 0, images_per_turn: 900 } })).toEqual({ perDoc: 0, perTurn: 900 })
  const env = { AGY_TUI_OFFICE_IMAGES_PER_DOC: "7", AGY_TUI_IMAGES_PER_TURN: "8" }
  const magpie = { office_images_per_doc: 70, images_per_turn: 80 }
  const plugin = { office_images_per_doc: 700, images_per_turn: 800 }
  expect(imageLimitsOf(env, { magpieOptions: magpie, pluginOptions: plugin })).toEqual({ perDoc: 7, perTurn: 8 })
  expect(imageLimitsOf({ AGY_TUI_OFFICE_IMAGES_PER_DOC: "x", AGY_TUI_IMAGES_PER_TURN: "8" }, { magpieOptions: magpie, pluginOptions: plugin })).toEqual({ perDoc: 70, perTurn: 8 })
  expect(imageLimitsOf({}, { magpieOptions: { office_images_per_doc: 1000, images_per_turn: 1.5 }, pluginOptions: plugin })).toEqual({ perDoc: 700, perTurn: 800 })
})

test("imageLimitsOf accepts whitespace-padded string integers and 0-900 bounds only", () => {
  expect(imageLimitsOf({ AGY_TUI_OFFICE_IMAGES_PER_DOC: " 12 ", AGY_TUI_IMAGES_PER_TURN: " 0 " }, {})).toEqual({ perDoc: 12, perTurn: 0 })
  expect(imageLimitsOf({ AGY_TUI_OFFICE_IMAGES_PER_DOC: "0", AGY_TUI_IMAGES_PER_TURN: "900" }, {})).toEqual({ perDoc: 0, perTurn: 900 })
  const invalid = { AGY_TUI_OFFICE_IMAGES_PER_DOC: "-1", AGY_TUI_IMAGES_PER_TURN: "901" }
  const fallback = { magpieOptions: { office_images_per_doc: 1.5, images_per_turn: "" }, pluginOptions: { office_images_per_doc: "12.0", images_per_turn: null } }
  expect(imageLimitsOf(invalid, fallback)).toEqual({ perDoc: 100, perTurn: 200 })
  expect(imageLimitsOf({ AGY_TUI_OFFICE_IMAGES_PER_DOC: 3 }, { magpieOptions: { images_per_turn: 4 } })).toEqual({ perDoc: 3, perTurn: 4 })
})

test("officeKindOf classifies every fixture by bytes before title", () => {
  for (const [name, expected] of Object.entries(INDEX)) {
    expect(officeKindOf({ title: name, bytes: fixture(name) })).toBe(expected.kind)
  }
  expect(officeKindOf({ bytes: fixture("docx.docx"), title: "really-an-xlsx.xlsx" })).toBe("docx")
  expect(officeKindOf({ bytes: fixture("epub.epub"), title: "book.docx" })).toBe("epub")
  expect(officeKindOf({ bytes: fixture("corrupt.docx"), title: "corrupt.docx" })).toBe("docx")
  expect(officeKindOf({ bytes: fixture("legacy.doc"), title: "renamed.docx" })).toBe("encrypted")
})

test("officeKindOf maps macro-enabled MIME types and extensions without changing kind", () => {
  expect(officeKindOf({ mediaType: "application/vnd.ms-word.document.macroEnabled.12" })).toBe("docx")
  expect(officeKindOf({ mediaType: "application/vnd.ms-excel.sheet.macroEnabled.12" })).toBe("xlsx")
  expect(officeKindOf({ mediaType: "application/vnd.ms-powerpoint.presentation.macroEnabled.12" })).toBe("pptx")
  expect(officeKindOf({ title: "report.docm" })).toBe("docx")
  expect(officeKindOf({ title: "report.xlsm" })).toBe("xlsx")
  expect(officeKindOf({ title: "report.pptm" })).toBe("pptx")
  expect(officeKindOf({ mediaType: "application/vnd.oasis.opendocument.text" })).toBe("odt")
  expect(officeKindOf({ mediaType: "application/epub+zip" })).toBe("epub")
  expect(officeKindOf({ mediaType: "application/octet-stream", title: "plain.bin" })).toBeNull()
})

test("officeKindOf classifies by bytes alone and prefers MIME over extension", () => {
  const byBytes = [
    "docx.docx", "docx-alt.docx", "docx-rels.docx", "docx-32-images.docx", "total-limit.docx",
    "xlsx.xlsx", "xlsx-fallback.xlsx", "pptx.pptx", "odt.odt", "ods.ods", "odp.odp", "epub.epub",
    "bomb.docx", "bomb-lying.docx", "entries-over-limit.docx",
  ]
  for (const name of byBytes) expect(officeKindOf({ bytes: fixture(name) })).toBe(INDEX[name].kind)
  expect(officeKindOf({ bytes: fixture("encrypted.docx") })).toBe("encrypted")
  expect(officeKindOf({ bytes: fixture("legacy.doc") })).toBe("legacy")
  expect(officeKindOf({ bytes: fixture("corrupt.docx") })).toBeNull()
  expect(officeKindOf({ bytes: fixture("untyped.txt") })).toBeNull()
  expect(officeKindOf({ bytes: fixture("docx.docx"), mediaType: "application/epub+zip" })).toBe("docx")
  expect(officeKindOf({ mediaType: "application/epub+zip", title: "report.xlsx", bytes: Buffer.from("plain") })).toBe("epub")
  expect(officeKindOf({ mediaType: "application/vnd.oasis.opendocument.text", title: "report.xlsx", bytes: Buffer.from("plain") })).toBe("odt")
  expect(officeKindOf({ mediaType: "application/octet-stream", title: "report.xlsx", bytes: Buffer.from("plain") })).toBe("xlsx")
})

test("docx converts headings, lists, tables, header, footer, footnote, comment, image and entities", () => {
  const expected = INDEX["docx.docx"]
  const result = parse("docx.docx")
  expectContains(result.text, expected.textContains)
  for (const value of expected.notContains ?? []) expect(result.text).not.toContain(value)
  expect(result.text).not.toContain("SHOULD NOT EXPAND")
  expect(result.text).not.toContain("separator")
  expect(result.images).toHaveLength(1)
  expect(result.imagesFound).toBe(1)
  expect(result.imagesSkipped).toEqual([])
  expect(result.images[0].mime).toBe("image/png")
  expect(result.images[0].name).toBe("word/media/image1.png")
  expect(result.images[0].bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  expect(result.truncated).toBe(false)
})

test("AlternateContent uses the first Choice, falls back only without Choice, and counts images once", () => {
  const expected = INDEX["docx-alt.docx"]
  const docx = parse("docx-alt.docx")
  expectContains(docx.text, expected.textContains)
  for (const value of expected.notContains ?? []) expect(docx.text).not.toContain(value)
  expect(docx.images).toHaveLength(1)
  expect(docx.imagesFound).toBe(1)
  expect(docx.images.map((image) => image.name)).toEqual(expected.imageNames)

  const pptx = parse("pptx.pptx")
  for (const value of INDEX["pptx.pptx"].notContains ?? []) expect(pptx.text).not.toContain(value)
  expect(pptx.text).toContain("Choice alt")
  expect(pptx.images).toHaveLength(1)
  expect(pptx.imagesFound).toBe(1)
})

test("docx relationships clamp traversal inside the package and skip URLs and TargetMode External", () => {
  const expected = INDEX["docx-rels.docx"]
  const result = parse("docx-rels.docx")
  expectContains(result.text, expected.textContains)
  for (const value of expected.notContains ?? []) expect(result.text).not.toContain(value)
  expect(result.images.map((image) => image.name)).toEqual(expected.imageNames)
  expect(result.imagesFound).toBe(2)
})

test("maxTotalBytes rejects entries that each fit but together exceed the limit", () => {
  const error = caught(() => parse("total-limit.docx", { ...OFFICE_LIMITS, maxTotalBytes: 1500 }))
  expect(error).toBeInstanceOf(OfficeError)
  expect(error.code).toBe("too_large")
  const allowed = parse("total-limit.docx")
  expect(allowed.text).toContain("Kestrel")
  expect(allowed.text).toContain("Header")
})

test("docx extracts 32 images in order and the 31st is magenta", () => {
  const expected = INDEX["docx-32-images.docx"]
  const result = parse("docx-32-images.docx")
  for (const word of expected.tableWords) expect(result.text).toContain(word)
  expect(result.text).toContain("Image 31")
  expect(result.text).toContain("Image 32")
  expect(result.text.indexOf("[image 1]")).toBeLessThan(result.text.indexOf("[image 32]"))
  expect(result.images).toHaveLength(32)
  expect(result.imagesFound).toBe(32)
  expect(result.images.map((image) => image.name)).toEqual(expected.imageNames)
  expect(result.images.every((image) => image.mime === "image/png")).toBe(true)
  expect(sha256(result.images[30].bytes)).toBe(expected.magentaSha256)
  expect(sha256(result.images[29].bytes)).not.toBe(expected.magentaSha256)
  expect(sha256(result.images[31].bytes)).not.toBe(expected.magentaSha256)
})

test("maxImages truncates the 32 images and reports every skipped index", () => {
  const result = parse("docx-32-images.docx", { ...OFFICE_LIMITS, maxImages: 10 })
  expect(result.images).toHaveLength(10)
  expect(result.imagesFound).toBe(32)
  expect(result.imagesSkipped).toHaveLength(22)
  expect(result.imagesSkipped[0]).toEqual({ index: 11, reason: "limit" })
  expect(result.imagesSkipped[21]).toEqual({ index: 32, reason: "limit" })
  expect(result.text).toContain("[image 11]")
  expect(result.text).toContain("[image 32]")
  expect(result.notes).toContain("image 32 skipped: image limit")
  const none = parse("docx-32-images.docx", { ...OFFICE_LIMITS, maxImages: 0 })
  expect(none.images).toEqual([])
  expect(none.imagesSkipped).toHaveLength(32)
  expect(none.text).toContain("[image 1]")
})

test("maxImageBytes skips one image but keeps its placeholder and a note", () => {
  const result = parse("docx.docx", { ...OFFICE_LIMITS, maxImageBytes: 10 })
  expect(result.images).toEqual([])
  expect(result.imagesFound).toBe(1)
  expect(result.imagesSkipped).toEqual([{ index: 1, reason: "too_large" }])
  expect(result.text).toContain("[image 1]")
  expect(result.notes).toContain("image 1 skipped: larger than 10 bytes")
})

test("unsupported image formats are counted but not attached", () => {
  const expected = INDEX["docx-emf.docx"]
  const result = parse("docx-emf.docx")
  expectContains(result.text, expected.textContains)
  expect(result.images).toEqual([])
  expect(result.imagesFound).toBe(expected.imagesFound)
  expect(result.imagesSkipped).toEqual(expected.imagesSkipped)
  expect(result.notes).toContain("image 1 skipped: unsupported format")
})

test("maxChars truncates text and keeps the final length within the limit", () => {
  const result = parse("docx.docx", { ...OFFICE_LIMITS, maxChars: 50 })
  expect(result.truncated).toBe(true)
  expect(result.text.length).toBeLessThanOrEqual(50)
  expect(result.text).toContain("[text truncated]")
  expect(result.notes).toContain("text truncated at 50 characters")
  const empty = parse("docx.docx", { ...OFFICE_LIMITS, maxChars: 0 })
  expect(empty.text).toBe("")
  expect(empty.truncated).toBe(true)
})

test("maxBytes rejects an archive before reading any entry", () => {
  const error = caught(() => parse("docx.docx", { ...OFFICE_LIMITS, maxBytes: 100 }))
  expect(error).toBeInstanceOf(OfficeError)
  expect(error.code).toBe("too_large")
})

test("maxEntries rejects more than 5000 entries and honors a tighter override", () => {
  const error = caught(() => parse("entries-over-limit.docx"))
  expect(error.code).toBe("too_large")
  expect(error.message).toContain("5001")
  const tighter = caught(() => parse("docx.docx", { ...OFFICE_LIMITS, maxEntries: 2 }))
  expect(tighter.code).toBe("too_large")
})

test("maxEntryBytes rejects one large entry and maxTotalBytes rejects the running total", () => {
  const entry = caught(() => parse("docx.docx", { ...OFFICE_LIMITS, maxEntryBytes: 100 }))
  expect(entry.code).toBe("too_large")
  const total = caught(() => parse("docx.docx", { ...OFFICE_LIMITS, maxTotalBytes: 100 }))
  expect(total.code).toBe("too_large")
})

test("bomb fixtures stop with code bomb, and a lying header is caught by maxOutputLength", () => {
  const honest = caught(() => parse("bomb.docx"))
  expect(honest).toBeInstanceOf(OfficeError)
  expect(honest.code).toBe("bomb")
  const before = process.memoryUsage().rss
  const lying = caught(() => parse("bomb-lying.docx"))
  const after = process.memoryUsage().rss
  expect(lying).toBeInstanceOf(OfficeError)
  expect(lying.code).toBe("bomb")
  expect(after - before).toBeLessThan(32 * 2 ** 20)
  const relaxed = parse("bomb.docx", { ...OFFICE_LIMITS, maxRatio: 1e9 })
  expect(relaxed.truncated).toBe(true)
  expect(relaxed.text.length).toBe(2_000_000)
  const belowFloor = parse("bomb.docx", { ...OFFICE_LIMITS, ratioFloor: 100 * 2 ** 20 })
  expect(belowFloor.truncated).toBe(true)
})

test("a lying-header bomb aborts at maxOutputLength without inflating the full entry", () => {
  const bytes = fixture("bomb-lying.docx")
  const before = process.memoryUsage().rss
  const error = caught(() => officeToText(bytes, "docx", { ...OFFICE_LIMITS, maxEntryBytes: 32 * 2 ** 20, maxTotalBytes: 32 * 2 ** 20 }))
  const after = process.memoryUsage().rss
  expect(error).toBeInstanceOf(OfficeError)
  expect(error.code).toBe("bomb")
  expect(after - before).toBeLessThan(64 * 2 ** 20)
})

test("encrypted, legacy, corrupt and unknown kinds throw their documented codes", () => {
  const cases = [
    ["encrypted.docx", "encrypted"],
    ["legacy.doc", "legacy"],
    ["corrupt.docx", "corrupt"],
  ]
  for (const [name, code] of cases) {
    const error = caught(() => parse(name))
    expect(error).toBeInstanceOf(OfficeError)
    expect(error.code).toBe(code)
  }
  expect(caught(() => officeToText(fixture("untyped.txt"), null)).code).toBe("unsupported")
  expect(caught(() => officeToText(fixture("docx.docx"), "docx", { ...OFFICE_LIMITS, maxEntryBytes: 1, maxTotalBytes: 1 })).code).toBe("too_large")
})

test("xlsx converts two sheets, shared strings, numbers, booleans, dates and cached formulas", () => {
  const expected = INDEX["xlsx.xlsx"]
  const result = parse("xlsx.xlsx")
  expectContains(result.text, expected.textContains)
  expect(result.text).toContain("| Gadget | 20 |")
  expect(result.text).toContain("| Total | 30 |")
  const amounts = [...result.text.matchAll(/^\| (?:Widget|Gadget|Total) \| (\d+) \|/gm)].map((match) => Number(match[1]))
  expect(amounts).toEqual([10, 20, 30])
  expect(amounts.reduce((sum, value) => sum + value, 0)).toBe(expected.numberColumnSum)
  for (const date of expected.dates) expect(result.text).toContain(date)
  expect(result.text).toContain("TRUE")
  expect(result.text).toContain("FALSE")
  expect(result.text).toContain("60 (=SUM(B2:B4))")
  const salesLines = result.text.split("## Notes")[0].split("\n").filter((line) => line.startsWith("|"))
  expect(salesLines.at(-1)).toContain("60 (=SUM(B2:B4))")
})

test("xlsx worksheet fallback sorts sheet numbers numerically", () => {
  const result = parse("xlsx-fallback.xlsx")
  for (const name of INDEX["xlsx-fallback.xlsx"].sheetOrder) expect(result.text).toContain(`## ${name}`)
  const position = (name) => result.text.indexOf(`## ${name}`)
  expect(position("sheet1.xml")).toBeLessThan(position("sheet2.xml"))
  expect(position("sheet2.xml")).toBeLessThan(position("sheet10.xml"))
  expectContains(result.text, ["One", "Two", "Ten"])
})

test("pptx converts slides in order, images and speaker notes", () => {
  const expected = INDEX["pptx.pptx"]
  const result = parse("pptx.pptx")
  expectContains(result.text, expected.textContains)
  expect(result.text.indexOf("[slide 1]")).toBeLessThan(result.text.indexOf("[slide 2]"))
  expect(result.images).toHaveLength(1)
  expect(result.imagesFound).toBe(1)
})

test("odt, ods and epub convert their own structures", () => {
  const odt = parse("odt.odt")
  expectContains(odt.text, INDEX["odt.odt"].textContains)
  expect(odt.images).toHaveLength(1)
  expect(odt.images[0].name).toBe("Pictures/kestrel.png")

  const ods = parse("ods.ods")
  expectContains(ods.text, INDEX["ods.ods"].textContains)

  const epub = parse("epub.epub")
  expectContains(epub.text, INDEX["epub.epub"].textContains)
  expect(epub.text.indexOf("Chapter Two")).toBeLessThan(epub.text.indexOf("Chapter One"))
  expect(epub.text).not.toContain(INDEX["epub.epub"].unexpandedEntity)
  expect(epub.images).toHaveLength(1)
  expect(epub.images[0].name).toBe("OEBPS/images/kestrel.png")
})

test("odp converts top-level pages, notes and images without counting notes pages as slides", () => {
  const expected = INDEX["odp.odp"]
  const result = parse("odp.odp")
  expectContains(result.text, expected.textContains)
  expect(result.text.match(/\[slide \d+\]/g)).toHaveLength(2)
  expect(result.images).toHaveLength(1)
})

test("office.mjs uses no child process, network or file-writing APIs", () => {
  const source = fs.readFileSync(path.resolve(here, "../office.mjs"), "utf8")
  expect(source).not.toMatch(/node:child_process|node:https?|node:net|new Function|eval\(/)
  expect(source).not.toMatch(/writeFile|createWriteStream|appendFile/)
})

test("the process LRU returns the same object and evicts after 32 entries", () => {
  const bytes = fixture("docx.docx")
  const first = officeToText(bytes, "docx")
  expect(officeToText(bytes, "docx")).toBe(first)
  const bounded = officeToText(bytes, "docx", { ...OFFICE_LIMITS, maxImages: 0 })
  expect(bounded).not.toBe(first)
  for (let index = 0; index < 33; index++) {
    officeToText(bytes, "docx", { ...OFFICE_LIMITS, maxChars: 1000 + index })
  }
  const again = officeToText(bytes, "docx")
  expect(again).not.toBe(first)
  expect(officeToText(bytes, "docx")).toBe(again)
})
