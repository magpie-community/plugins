// Writes test/fixtures/office/*: small Office/ODF/EPUB packages and malformed samples.
// Run from packages/agy-tui: node test/fixtures/make-office-fixtures.mjs. Only node: built-ins are used.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(here, "office")
fs.mkdirSync(out, { recursive: true })

const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 7
const DOS_TIME = 0
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

function zipOf(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8")
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "", "utf8")
    const method = entry.method ?? 8
    const compressed = method === 8 ? zlib.deflateRawSync(data, { level: 9 }) : data
    const crc = zlib.crc32(data) >>> 0
    const declared = entry.declaredSize ?? data.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(declared, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(DOS_TIME, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(declared, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + compressed.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, directory, end])
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const kind = Buffer.from(type, "ascii")
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([kind, data])) >>> 0, 0)
  return Buffer.concat([length, kind, data, crc])
}

function solidPng(width, height, red, green, blue) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  header[10] = 0
  header[11] = 0
  header[12] = 0
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)
  for (let row = 0; row < height; row++) {
    raw[row * stride] = 0
    for (let column = 0; column < width; column++) {
      const at = row * stride + 1 + column * 3
      raw[at] = red
      raw[at + 1] = green
      raw[at + 2] = blue
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

function write(name, data) {
  fs.writeFileSync(path.join(out, name), data)
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
const A = "http://schemas.openxmlformats.org/drawingml/2006/main"
const PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships"
const CT = "http://schemas.openxmlformats.org/package/2006/content-types"

const grayPng = solidPng(2, 2, 120, 120, 120)
const kestrelPng = solidPng(8, 8, 0, 128, 96)
const colors = Array.from({ length: 32 }, (_, index) => {
  const number = index + 1
  if (number === 31) return solidPng(8, 8, 255, 0, 255)
  const gray = number === 32 ? 244 : 20 + number * 7
  return solidPng(8, 8, gray, gray, gray)
})

function pngDrawing(relId) {
  return `<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${relId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}

function docxFiles(body, options = {}) {
  const relationships = [
    `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>`,
  ]
  if (options.imageRel) relationships.push(options.imageRel)

  const documentRels = [`<Relationship Id="rIdHeader1" Type="${R}/header" Target="header1.xml"/>`,
    `<Relationship Id="rIdFooter1" Type="${R}/footer" Target="footer1.xml"/>`,
    `<Relationship Id="rIdImg1" Type="${R}/image" Target="media/image1.png"/>`]

  return [
    {
      name: "[Content_Types].xml",
      data: `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    { name: "_rels/.rels", data: `<Relationships xmlns="${RELS}">${relationships.join("")}</Relationships>` },
    {
      name: "word/document.xml",
      data: `<!DOCTYPE w:document [<!ENTITY custom "SHOULD NOT EXPAND">]><w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader1"/><w:footerReference w:type="default" r:id="rIdFooter1"/></w:sectPr></w:body></w:document>`,
    },
    { name: "word/_rels/document.xml.rels", data: `<Relationships xmlns="${RELS}">${documentRels.join("")}</Relationships>` },
    {
      name: "word/header1.xml",
      data: `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>ACME Confidential</w:t></w:r></w:p></w:hdr>`,
    },
    {
      name: "word/footer1.xml",
      data: `<w:ftr xmlns:w="${W}"><w:p><w:r><w:t>Page 1</w:t></w:r></w:p></w:ftr>`,
    },
    {
      name: "word/footnotes.xml",
      data: `<w:footnotes xmlns:w="${W}"><w:footnote w:id="-1"><w:p><w:r><w:t>separator</w:t></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>Figures are unaudited.</w:t></w:r></w:p></w:footnote></w:footnotes>`,
    },
    {
      name: "word/endnotes.xml",
      data: `<w:endnotes xmlns:w="${W}"><w:endnote w:id="-1"><w:p><w:r><w:t>separator</w:t></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:r><w:t>Endnote source.</w:t></w:r></w:p></w:endnote></w:endnotes>`,
    },
    {
      name: "word/comments.xml",
      data: `<w:comments xmlns:w="${W}"><w:comment w:id="1" w:author="Alice"><w:p><w:r><w:t>Please verify the totals.</w:t></w:r></w:p></w:comment></w:comments>`,
    },
    { name: "word/media/image1.png", data: grayPng },
  ]
}

function docxParagraph(text, style, list, level) {
  const properties = []
  if (style) properties.push(`<w:pStyle w:val="${style}"/>`)
  if (list) properties.push(`<w:numPr><w:ilvl w:val="${level ?? 0}"/><w:numId w:val="1"/></w:numPr>`)
  return `<w:p><w:pPr>${properties.join("")}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
}

function docxCell(text) {
  return `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
}

const docxBody = [
  docxParagraph("Quarterly Report", "Heading1"),
  docxParagraph("Highlights", "Heading2"),
  docxParagraph("Revenue grew 12%.", null, true, 0),
  docxParagraph("Kestrel launch shipped.", null, true, 1),
  `<w:p><w:r><w:t>Table:</w:t></w:r></w:p>`,
  `<w:tbl><w:tr>${docxCell("Region")}${docxCell("Revenue")}</w:tr><w:tr>${docxCell("North")}${docxCell("120")}</w:tr><w:tr>${docxCell("South")}${docxCell("90")}</w:tr></w:tbl>`,
  `<w:p><w:r><w:t>Chart: </w:t></w:r>${pngDrawing("rIdImg1")}</w:p>`,
  `<w:p><w:r><w:t>Note reference</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:commentReference w:id="1"/></w:r></w:p>`,
  `<w:p><w:r><w:t>Endnote reference</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>`,
  `<w:p><w:r><w:t>Line one</w:t><w:br></w:br><w:t>Line two</w:t></w:r></w:p>`,
  `<w:p><w:r><w:t>Entities: &amp; &#65; &#x42; &quot; &apos; &lt; &gt; &custom; &#0;</w:t></w:r></w:p>`,
].join("")

write("docx.docx", zipOf(docxFiles(docxBody)))

const emfBytes = Buffer.concat([Buffer.from([0x01, 0x00, 0x00, 0x00, 0x58, 0x00, 0x00, 0x00]), Buffer.alloc(96)])
const emfBody = [
  docxParagraph("EMF Example", "Heading1"),
  `<w:p><w:r><w:t>Logo: </w:t></w:r>${pngDrawing("rIdImg1")}</w:p>`,
].join("")
const emfFiles = docxFiles(emfBody).map((file) => file.name === "word/media/image1.png"
  ? { name: "word/media/image1.emf", data: emfBytes }
  : file)
const emfRels = emfFiles.findIndex((file) => file.name === "word/_rels/document.xml.rels")
emfFiles[emfRels] = {
  name: "word/_rels/document.xml.rels",
  data: `<Relationships xmlns="${RELS}"><Relationship Id="rIdHeader1" Type="${R}/header" Target="header1.xml"/><Relationship Id="rIdFooter1" Type="${R}/footer" Target="footer1.xml"/><Relationship Id="rIdImg1" Type="${R}/image" Target="media/image1.emf"/></Relationships>`,
}
write("docx-emf.docx", zipOf(emfFiles))

const altBody = [
  docxParagraph("Alternate Content", "Heading1"),
  `<mc:AlternateContent><mc:Choice Requires="wps"><w:p><w:r><w:t>Choice block</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>Fallback block</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>`,
  `<w:p><w:r><w:t>Before </w:t></w:r><mc:AlternateContent><mc:Choice Requires="wps">${pngDrawing("rIdImg1")}</mc:Choice><mc:Fallback>${pngDrawing("rIdImg2")}</mc:Fallback></mc:AlternateContent><w:r><w:t> After</w:t></w:r></w:p>`,
  `<mc:AlternateContent><mc:Fallback><w:p><w:r><w:t>Fallback only</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>`,
].join("")
const altFiles = [
  {
    name: "[Content_Types].xml",
    data: `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  },
  { name: "_rels/.rels", data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>` },
  {
    name: "word/document.xml",
    data: `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:mc="${MC}"><w:body>${altBody}</w:body></w:document>`,
  },
  {
    name: "word/_rels/document.xml.rels",
    data: `<Relationships xmlns="${RELS}"><Relationship Id="rIdImg1" Type="${R}/image" Target="media/image1.png"/><Relationship Id="rIdImg2" Type="${R}/image" Target="media/image2.png"/></Relationships>`,
  },
  { name: "word/media/image1.png", data: kestrelPng },
  { name: "word/media/image2.png", data: grayPng },
]
write("docx-alt.docx", zipOf(altFiles))

const relsBody = [
  docxParagraph("Rel Targets", "Heading1"),
  ["rIdInside", "rIdTraversal", "rIdFile", "rIdHttp", "rIdMode"]
    .map((id, index) => `<w:p><w:r><w:t>Target ${index + 1}: </w:t></w:r>${pngDrawing(id)}</w:p>`)
    .join(""),
].join("")
const relsFiles = [
  {
    name: "[Content_Types].xml",
    data: `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  },
  { name: "_rels/.rels", data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>` },
  {
    name: "word/document.xml",
    data: `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>${relsBody}</w:body></w:document>`,
  },
  {
    name: "word/_rels/document.xml.rels",
    data: `<Relationships xmlns="${RELS}"><Relationship Id="rIdInside" Type="${R}/image" Target="../word/media/image1.png"/><Relationship Id="rIdTraversal" Type="${R}/image" Target="../../outside.png"/><Relationship Id="rIdFile" Type="${R}/image" Target="file:///C:/secret.png"/><Relationship Id="rIdHttp" Type="${R}/image" Target="http://example.com/secret.png"/><Relationship Id="rIdMode" Type="${R}/image" Target="pictures/local.png" TargetMode="External"/></Relationships>`,
  },
  { name: "word/media/image1.png", data: kestrelPng },
  { name: "outside.png", data: grayPng },
  { name: "file:///C:/secret.png", data: grayPng },
  { name: "http://example.com/secret.png", data: grayPng },
  { name: "word/pictures/local.png", data: grayPng },
]
write("docx-rels.docx", zipOf(relsFiles))

const totalHeader = `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Header</w:t></w:r></w:p><!--${"A".repeat(1300)}--></w:hdr>`
const totalFiles = [
  {
    name: "[Content_Types].xml",
    data: `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  },
  { name: "_rels/.rels", data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>` },
  {
    name: "word/document.xml",
    data: `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Kestrel</w:t></w:r></w:p></w:body></w:document>`,
  },
  { name: "word/header1.xml", data: totalHeader },
]
write("total-limit.docx", zipOf(totalFiles))

const manyRelationships = Array.from({ length: 32 }, (_, index) => {
  const number = index + 1
  return `<Relationship Id="rIdImg${number}" Type="${R}/image" Target="media/image${number}.png"/>`
}).join("")
const manyParagraphs = Array.from({ length: 32 }, (_, index) => {
  const number = index + 1
  return `<w:p><w:r><w:t>Image ${number}</w:t></w:r>${pngDrawing(`rIdImg${number}`)}</w:p>`
}).join("")
const manyBody = [
  docxParagraph("Image Inventory", "Heading1"),
  `<w:tbl><w:tr>${docxCell("Kestrel")}${docxCell("Osprey")}</w:tr><w:tr>${docxCell("Merlin")}${docxCell("Harrier")}</w:tr></w:tbl>`,
  `<w:p><w:r><w:t>The table uses four call signs; the images follow in numbered order.</w:t></w:r></w:p>`,
  manyParagraphs,
].join("")
const manyFiles = docxFiles(manyBody)
  .filter((file) => file.name !== "word/media/image1.png" && !/^word\/(?:header|footer)\d+\.xml$/.test(file.name))
const documentIndex = manyFiles.findIndex((file) => file.name === "word/document.xml")
manyFiles[documentIndex] = {
  name: "word/document.xml",
  data: `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>${manyBody}<w:sectPr/></w:body></w:document>`,
}
const relsIndex = manyFiles.findIndex((file) => file.name === "word/_rels/document.xml.rels")
manyFiles[relsIndex] = { name: "word/_rels/document.xml.rels", data: `<Relationships xmlns="${RELS}">${manyRelationships}</Relationships>` }
for (let number = 1; number <= 32; number++) manyFiles.push({ name: `word/media/image${number}.png`, data: colors[number - 1] })
write("docx-32-images.docx", zipOf(manyFiles))

const serialOf = (iso) => {
  const [year, month, day] = iso.split("-").map(Number)
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000)
}
const dateOne = serialOf("2026-01-15")
const dateTwo = serialOf("2026-02-20")
const sharedStrings = [
  "Item", "Amount", "Date", "Status", "Widget", "Gadget", "Total", "Kestrel",
]
const sharedXml = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="8" uniqueCount="8">${sharedStrings.map((value) => `<si><t>${value}</t></si>`).join("")}</sst>`
const stylesXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`
const sheetOne = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>
<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2"><v>10</v></c><c r="C2" s="1"><v>${dateOne}</v></c><c r="D2" t="b"><v>1</v></c></row>
<row r="3"><c r="A3" t="s"><v>5</v></c><c r="B3"><v>20</v></c><c r="C3" s="1"><v>${dateTwo}</v></c><c r="D3" t="b"><v>0</v></c></row>
<row r="4"><c r="A4" t="s"><v>6</v></c><c r="B4"><v>30</v></c><c r="C4"/><c r="D4"/></row>
<row r="5"><c r="A5" t="inlineStr"><is><t>Sum</t></is></c><c r="B5"><f>SUM(B2:B4)</f><v>60</v></c><c r="C5"/><c r="D5"/></row>
<row r="9"><c r="A9"/></row>
</sheetData></worksheet>`
const sheetTwo = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>Plan</t></is></c><c r="B1" t="inlineStr"><is><t>Quarter</t></is></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>Kestrel</t></is></c><c r="B2" t="inlineStr"><is><t>Q1</t></is></c></row>
</sheetData></worksheet>`
const xlsxFiles = [
  {
    name: "[Content_Types].xml",
    data: `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
  },
  { name: "_rels/.rels", data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  {
    name: "xl/workbook.xml",
    data: `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>`,
  },
  {
    name: "xl/_rels/workbook.xml.rels",
    data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
  },
  { name: "xl/sharedStrings.xml", data: sharedXml },
  { name: "xl/styles.xml", data: stylesXml },
  { name: "xl/worksheets/sheet1.xml", data: sheetOne },
  { name: "xl/worksheets/sheet2.xml", data: sheetTwo },
]
write("xlsx.xlsx", zipOf(xlsxFiles))

const fallbackSheet = (value) => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${value}</t></is></c></row></sheetData></worksheet>`
const fallbackFiles = [
  {
    name: "[Content_Types].xml",
    data: `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
  },
  { name: "_rels/.rels", data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  {
    name: "xl/workbook.xml",
    data: `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets/></workbook>`,
  },
  { name: "xl/worksheets/sheet1.xml", data: fallbackSheet("One") },
  { name: "xl/worksheets/sheet2.xml", data: fallbackSheet("Two") },
  { name: "xl/worksheets/sheet10.xml", data: fallbackSheet("Ten") },
]
write("xlsx-fallback.xlsx", zipOf(fallbackFiles))

const slideOne = `<p:sld xmlns:a="${A}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${R}"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Welcome to Kestrel</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Slide one body</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
const slideTwo = `<p:sld xmlns:a="${A}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${R}" xmlns:mc="${MC}" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Second slide</a:t></a:r></a:p></p:txBody></p:sp><mc:AlternateContent><mc:Choice Requires="p14"><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Choice alt</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic></mc:Choice><mc:Fallback><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Fallback alt</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic></mc:Fallback></mc:AlternateContent></p:spTree></p:cSld></p:sld>`
const notesOne = `<p:notes xmlns:a="${A}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Speaker note one</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`
const notesTwo = `<p:notes xmlns:a="${A}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>Speaker note two</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`
const pptxFiles = [
  {
    name: "[Content_Types].xml",
    data: `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
  },
  { name: "_rels/.rels", data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>` },
  {
    name: "ppt/presentation.xml",
    data: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${R}"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst></p:presentation>`,
  },
  {
    name: "ppt/_rels/presentation.xml.rels",
    data: `<Relationships xmlns="${RELS}"><Relationship Id="rId2" Type="${R}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${R}/slide" Target="slides/slide2.xml"/></Relationships>`,
  },
  { name: "ppt/slides/slide1.xml", data: slideOne },
  {
    name: "ppt/slides/_rels/slide1.xml.rels",
    data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
  },
  { name: "ppt/slides/slide2.xml", data: slideTwo },
  {
    name: "ppt/slides/_rels/slide2.xml.rels",
    data: `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${R}/notesSlide" Target="../notesSlides/notesSlide2.xml"/><Relationship Id="rId2" Type="${R}/image" Target="../media/image2.png"/></Relationships>`,
  },
  { name: "ppt/notesSlides/notesSlide1.xml", data: notesOne },
  { name: "ppt/notesSlides/notesSlide2.xml", data: notesTwo },
  { name: "ppt/media/image2.png", data: kestrelPng },
]
write("pptx.pptx", zipOf(pptxFiles))

const ODF = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
const TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
const TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
const DRAW = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
const PRESENTATION = "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"
const XLINK = "http://www.w3.org/1999/xlink"
const odfNamespaces = `xmlns:office="${ODF}" xmlns:text="${TEXT}" xmlns:table="${TABLE}" xmlns:draw="${DRAW}" xmlns:presentation="${PRESENTATION}" xmlns:xlink="${XLINK}"`

const odtContent = `<office:document-content ${odfNamespaces}><office:body><office:text>
<text:h text:outline-level="1">Kestrel Manual</text:h>
<text:p>The Kestrel is a fast bird.</text:p>
<text:list><text:list-item><text:p>Alpha</text:p></text:list-item><text:list-item><text:p>Beta</text:p></text:list-item></text:list>
<table:table><table:table-header-rows><table:table-row><table:table-cell><text:p>Name</text:p></table:table-cell><table:table-cell><text:p>Value</text:p></table:table-cell></table:table-row></table:table-header-rows><table:table-row-group><table:table-row><table:table-cell><text:p>Kestrel</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row></table:table-row-group></table:table>
<text:p>Picture: <draw:frame><draw:image xlink:href="Pictures/kestrel.png"/></draw:frame></text:p>
</office:text></office:body></office:document-content>`
const odtFiles = [
  { name: "mimetype", data: "application/vnd.oasis.opendocument.text", method: 0 },
  { name: "content.xml", data: odtContent },
  { name: "Pictures/kestrel.png", data: kestrelPng },
  {
    name: "META-INF/manifest.xml",
    data: `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="Pictures/kestrel.png" manifest:media-type="image/png"/></manifest:manifest>`,
  },
]
write("odt.odt", zipOf(odtFiles))

const odsContent = `<office:document-content ${odfNamespaces}><office:body><office:spreadsheet>
<table:table table:name="Sales"><table:table-row><table:table-cell office:value-type="string"><text:p>Item</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Amount</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>Widget</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="10"><text:p>10</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>Gadget</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="20"><text:p>20</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>Total</text:p></table:table-cell><table:table-cell table:formula="of:=SUM([.B2:.B3])" office:value-type="float" office:value="30"><text:p>30</text:p></table:table-cell></table:table-row>
</table:table>
<table:table table:name="Notes"><table:table-row><table:table-cell office:value-type="string"><text:p>Kestrel</text:p></table:table-cell></table:table-row></table:table>
</office:spreadsheet></office:body></office:document-content>`
const odsFiles = [
  { name: "mimetype", data: "application/vnd.oasis.opendocument.spreadsheet", method: 0 },
  { name: "content.xml", data: odsContent },
  {
    name: "META-INF/manifest.xml",
    data: `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
  },
]
write("ods.ods", zipOf(odsFiles))

const odpContent = `<office:document-content ${odfNamespaces}><office:body><office:presentation>
<draw:page draw:name="Page1"><draw:frame><draw:text-box><text:p>Kestrel opening</text:p></draw:text-box></draw:frame><presentation:notes><draw:page><draw:frame><draw:text-box><text:p>Opening note</text:p></draw:text-box></draw:frame></draw:page></presentation:notes></draw:page>
<draw:page draw:name="Page2"><draw:frame><draw:text-box><text:p>Closing</text:p></draw:text-box></draw:frame><draw:frame><draw:image xlink:href="Pictures/kestrel.png"/></draw:frame></draw:page>
</office:presentation></office:body></office:document-content>`
const odpFiles = [
  { name: "mimetype", data: "application/vnd.oasis.opendocument.presentation", method: 0 },
  { name: "content.xml", data: odpContent },
  { name: "Pictures/kestrel.png", data: kestrelPng },
  {
    name: "META-INF/manifest.xml",
    data: `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.presentation"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="Pictures/kestrel.png" manifest:media-type="image/png"/></manifest:manifest>`,
  },
]
write("odp.odp", zipOf(odpFiles))

const epubContainer = `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
const epubOpf = `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Kestrel Book</dc:title></metadata><manifest><item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/><item id="img1" href="images/kestrel.png" media-type="image/png"/></manifest><spine><itemref idref="ch2"/><itemref idref="ch1"/></spine></package>`
const chapterOne = `<!DOCTYPE html [<!ENTITY custom "SHOULD NOT EXPAND">]><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter One</title><meta charset="utf-8"/></head><body><h1>Chapter One</h1><p>First chapter text.</p><p>&custom; &amp; literal.</p><p><img src="../images/kestrel.png" alt="Kestrel"/></p><table><colgroup><col></col></colgroup><tr><td>Cell</td></tr></table></body></html>`
const chapterTwo = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter Two</title><meta charset="utf-8"/></head><body><h1>Chapter Two</h1><p>Second chapter text.</p></body></html>`
const epubFiles = [
  { name: "mimetype", data: "application/epub+zip", method: 0 },
  { name: "META-INF/container.xml", data: epubContainer },
  { name: "OEBPS/content.opf", data: epubOpf },
  { name: "OEBPS/text/ch1.xhtml", data: chapterOne },
  { name: "OEBPS/text/ch2.xhtml", data: chapterTwo },
  { name: "OEBPS/images/kestrel.png", data: kestrelPng },
]
write("epub.epub", zipOf(epubFiles))

const bombText = Buffer.concat([
  Buffer.from(`<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>`),
  Buffer.alloc(8 * 2 ** 20, 0x41),
  Buffer.from("</w:t></w:r></w:p></w:body></w:document>"),
])
write("bomb.docx", zipOf([
  { name: "[Content_Types].xml", data: `<Types xmlns="${CT}"/>` },
  { name: "word/document.xml", data: bombText },
]))

const lyingBomb = Buffer.alloc(96 * 2 ** 20)
write("bomb-lying.docx", zipOf([
  { name: "[Content_Types].xml", data: `<Types xmlns="${CT}"/>` },
  { name: "word/document.xml", data: lyingBomb, declaredSize: 1024 },
]))

const manyEntries = [
  { name: "[Content_Types].xml", data: `<Types xmlns="${CT}"/>` },
  { name: "word/document.xml", data: `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Kestrel</w:t></w:r></w:p></w:body></w:document>` },
]
for (let index = 0; index < 4999; index++) manyEntries.push({ name: `x${index}.bin`, data: Buffer.alloc(0) })
write("entries-over-limit.docx", zipOf(manyEntries))

const oleHeader = Buffer.alloc(512)
OLE_MAGIC.copy(oleHeader, 0)
write("encrypted.docx", Buffer.concat([oleHeader, Buffer.from("EncryptionInfo", "utf16le")]))
write("legacy.doc", Buffer.concat([oleHeader, Buffer.from("WordDocument", "utf16le")]))
write("corrupt.docx", Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("this is not a zip")]))
write("untyped.txt", "PLAIN-UTF8: Kestrel says hello.\nSecond line.\n")

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")
const index = {
  "docx.docx": {
    kind: "docx",
    textContains: [
      "# Quarterly Report",
      "## Highlights",
      "- Revenue grew 12%.",
      "  - Kestrel launch shipped.",
      "| Region | Revenue |",
      "| North | 120 |",
      "[image 1]",
      "[header]",
      "ACME Confidential",
      "[footer]",
      "Page 1",
      "[^1]",
      "Figures are unaudited.",
      "[comment 1]",
      "comment 1 by Alice",
      "Please verify the totals.",
      "[^e1]",
      "[endnotes]",
      "Endnote source.",
      "Line one\nLine two",
      "Entities: & A B \" ' < > &custom; &#0;",
    ],
    images: 1,
    imageNames: ["word/media/image1.png"],
  },
  "docx-emf.docx": {
    kind: "docx",
    textContains: ["# EMF Example", "Logo: [image 1]"],
    images: 0,
    imagesFound: 1,
    imagesSkipped: [{ index: 1, reason: "unsupported" }],
  },
  "docx-alt.docx": {
    kind: "docx",
    textContains: ["# Alternate Content", "Choice block", "Before [image 1] After", "Fallback only"],
    notContains: ["Fallback block", "Fallback alt", "[image 2]"],
    images: 1,
    imageNames: ["word/media/image1.png"],
  },
  "docx-rels.docx": {
    kind: "docx",
    textContains: ["# Rel Targets", "[image 1]", "[image 2]"],
    notContains: ["[image 3]", "[image 4]", "[image 5]"],
    images: 2,
    imageNames: ["word/media/image1.png", "outside.png"],
  },
  "total-limit.docx": {
    kind: "docx",
    textContains: ["Kestrel", "Header"],
    cumulativeLimit: { maxTotalBytes: 1500 },
  },
  "docx-32-images.docx": {
    kind: "docx",
    tableWords: ["Kestrel", "Osprey", "Merlin", "Harrier"],
    images: 32,
    magentaIndex: 31,
    magentaSha256: sha256(colors[30]),
    imageNames: Array.from({ length: 32 }, (_, index) => `word/media/image${index + 1}.png`),
  },
  "xlsx.xlsx": {
    kind: "xlsx",
    textContains: [
      "## Sales",
      "| Item | Amount | Date | Status |",
      "| Widget | 10 | 2026-01-15 | TRUE |",
      "| Gadget | 20 | 2026-02-20 | FALSE |",
      "60 (=SUM(B2:B4))",
      "## Notes",
      "Kestrel",
    ],
    numberColumn: [10, 20, 30],
    numberColumnSum: 60,
    dates: ["2026-01-15", "2026-02-20"],
    trimsTrailingRows: true,
  },
  "xlsx-fallback.xlsx": {
    kind: "xlsx",
    sheetOrder: ["sheet1.xml", "sheet2.xml", "sheet10.xml"],
  },
  "pptx.pptx": {
    kind: "pptx",
    textContains: ["[slide 1]", "Welcome to Kestrel", "Speaker note one", "[slide 2]", "Second slide", "Choice alt", "[image 1]", "Speaker note two"],
    notContains: ["Fallback alt"],
    images: 1,
  },
  "odt.odt": {
    kind: "odt",
    textContains: ["# Kestrel Manual", "The Kestrel is a fast bird.", "- Alpha", "- Beta", "| Name | Value |", "Kestrel", "[image 1]"],
    images: 1,
  },
  "ods.ods": {
    kind: "ods",
    textContains: ["## Sales", "| Item | Amount |", "Widget", "30 (=SUM([.B2:.B3]))", "## Notes", "Kestrel"],
  },
  "odp.odp": {
    kind: "odp",
    textContains: ["[slide 1]", "Kestrel opening", "Notes:", "Opening note", "[slide 2]", "Closing", "[image 1]"],
    images: 1,
  },
  "epub.epub": {
    kind: "epub",
    textContains: ["# Chapter Two", "Second chapter text.", "# Chapter One", "First chapter text.", "&custom; & literal.", "Cell", "[image 1]"],
    spineOrder: ["Chapter Two", "Chapter One"],
    unexpandedEntity: "SHOULD NOT EXPAND",
    images: 1,
  },
  "bomb.docx": { kind: "docx", error: "bomb" },
  "bomb-lying.docx": { kind: "docx", error: "bomb", declaredSize: 1024, actualSize: 96 * 2 ** 20 },
  "entries-over-limit.docx": { kind: "docx", entries: 5001, error: "too_large" },
  "encrypted.docx": { kind: "encrypted", error: "encrypted" },
  "legacy.doc": { kind: "legacy", error: "legacy" },
  "corrupt.docx": { kind: "docx", error: "corrupt" },
  "untyped.txt": { kind: null, note: "UTF-8 text with no media type; documents.mjs sniffText should accept it" },
}
write("INDEX.json", `${JSON.stringify(index, null, 2)}\n`)

console.log(`office fixtures written to ${out}`)
