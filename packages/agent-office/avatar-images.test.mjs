import { test, afterAll } from "bun:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync, existsSync, statSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { materializeAvatarImages } from "./lib/avatar-images.mjs"

const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex")
function pngFile(dir, name, size) {
  const pad = Buffer.alloc(Math.max(0, size - 8), 0x41)
  const buf = Buffer.concat([PNG_MAGIC, pad]).subarray(0, size)
  const p = join(dir, name)
  writeFileSync(p, buf)
  return p
}
let dir
function freshRoot(name) {
  const root = join(tmpdir(), "fnnp-avatar-roots-" + (dir = dir || Date.now().toString(36)), name)
  mkdirSync(root, { recursive: true })
  return root
}
function freshPage(name) {
  const page = join(tmpdir(), "fnnp-avatar-page-" + (dir = dir || Date.now().toString(36)), name)
  mkdirSync(page, { recursive: true })
  return page
}
afterAll(() => { try { rmSync(join(tmpdir(), "fnnp-avatar-roots-" + (dir || "")), { recursive: true, force: true }) } catch {} })
afterAll(() => { try { rmSync(join(tmpdir(), "fnnp-avatar-page-" + (dir || "")), { recursive: true, force: true }) } catch {} })

const AV_FILE = /^avatars\/[a-f0-9]{64}\.(png|jpg|webp|gif)$/

test("a valid PNG inside an allowed root becomes a page file with the same bytes", () => {
  const root = freshRoot("ok")
  const page = freshPage("ok")
  const p = pngFile(root, "a.png", 64)
  const out = materializeAvatarImages({ Alpha: { color: "#2563EB", shape: "bloom", imgPath: p } }, [root], page)
  assert.match(out.Alpha.img, AV_FILE, "img is a page-relative file name")
  const written = readFileSync(join(page, out.Alpha.img))
  assert.equal(written.length, 64, "written bytes match the source size")
  assert.ok(written.subarray(0, 8).equals(PNG_MAGIC), "written bytes keep the PNG magic")
})

test("imgPath is disabled when no roots are configured", () => {
  const root = freshRoot("disabled")
  const page = freshPage("disabled")
  const p = pngFile(root, "a.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, undefined, page)
  assert.equal(out.Alpha.img, undefined)
  const out2 = materializeAvatarImages({ Alpha: { imgPath: p } }, [], page)
  assert.equal(out2.Alpha.img, undefined)
  assert.equal(existsSync(join(page, "avatars")), false, "no avatars dir is created while nothing passes")
})

test("a path outside every allowed root is rejected", () => {
  const root = freshRoot("inside")
  const outside = freshRoot("outside")
  const page = freshPage("outside")
  const p = pngFile(outside, "b.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, [root], page)
  assert.equal(out.Alpha.img, undefined)
})

test("a symlink pointing outside the root is rejected (path traversal)", () => {
  const root = freshRoot("linkroot")
  const outside = freshRoot("linktarget")
  const page = freshPage("linkroot")
  const p = pngFile(outside, "c.png", 64)
  const link = join(root, "escape.png")
  let linked = true
  try { symlinkSync(p, link, "file") } catch { linked = false }
  if (!linked) { console.log("(symlink unavailable on this host; traversal covered by realpath containment case above)"); return }
  const out = materializeAvatarImages({ Alpha: { imgPath: link } }, [root], page)
  assert.equal(out.Alpha.img, undefined)
})

test("a relative imgPath is rejected (not an absolute path)", () => {
  const page = freshPage("relative")
  const out = materializeAvatarImages({ Alpha: { imgPath: "relative/beta.png" } }, [], page)
  assert.equal(out.Alpha.img, undefined)
})

test("a missing configured root is skipped and a valid sibling root still works", () => {
  const missing = join(tmpdir(), "fnnp-avatar-missing-root-" + Date.now().toString(36))
  const valid = freshRoot("valid")
  const page = freshPage("valid")
  const p = pngFile(valid, "e.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, [missing, valid], page)
  assert.match(out.Alpha.img, AV_FILE, "valid sibling root still materializes")
})

test("non-PNG magic, undersized and oversized files are rejected", () => {
  const root = freshRoot("magic")
  const page = freshPage("magic")
  const bad = join(root, "bad.bin"); writeFileSync(bad, Buffer.alloc(64, 0x41))
  const tiny = pngFile(root, "tiny.png", 10)
  const big = join(root, "big.png"); writeFileSync(big, Buffer.concat([PNG_MAGIC, Buffer.alloc(120 * 1024, 0x41)]))
  const out = materializeAvatarImages({
    A: { imgPath: bad }, B: { imgPath: tiny }, C: { imgPath: big }, D: { imgPath: join(root, "missing.png") },
  }, [root], page)
  for (const k of ["A", "B", "C", "D"]) assert.equal(out[k].img, undefined, k)
})

test("the mtime/size cache is invalidated when the file changes", () => {
  const root = freshRoot("cache")
  const page = freshPage("cache")
  const p = join(root, "d.png")
  writeFileSync(p, Buffer.concat([PNG_MAGIC, Buffer.alloc(56, 0x41)]))
  const roots = [root]
  const first = materializeAvatarImages({ Alpha: { imgPath: p } }, roots, page).Alpha.img
  assert.match(first, AV_FILE)
  const again = materializeAvatarImages({ Alpha: { imgPath: p } }, roots, page).Alpha.img
  assert.equal(again, first)
  writeFileSync(p, Buffer.concat([PNG_MAGIC, Buffer.alloc(64, 0x42)]))
  const changed = materializeAvatarImages({ Alpha: { imgPath: p } }, roots, page).Alpha.img
  assert.notEqual(changed, first, "changed bytes mean a different content-addressed file")
})

test("an unchanged image is written to the page exactly once", () => {
  const root = freshRoot("once")
  const page = freshPage("once")
  const p = pngFile(root, "a.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, [root], page)
  const file = join(page, out.Alpha.img)
  const past = new Date(Date.now() - 3600e3)
  utimesSync(file, past, past) // a known old stamp: a rewrite would bump it
  materializeAvatarImages({ Alpha: { imgPath: p } }, [root], page)
  const st = statSync(file)
  assert.equal(st.mtimeMs, past.getTime(), "the file was not rewritten")
})

test("inline img entries become page files keyed by real bytes", () => {
  const page = freshPage("inline")
  const jpeg = "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(28, 0x51)]).toString("base64")
  const gif = "data:image/gif;base64," + Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(18, 0x52)]).toString("base64")
  const webp = "data:image/webp;base64," + Buffer.concat([Buffer.from("RIFF\x00\x00\x00\x00WEBP", "latin1"), Buffer.alloc(12, 0x53)]).toString("base64")
  const svg = "data:image/svg+xml;base64," + Buffer.alloc(40, 0x43).toString("base64")
  const html = "data:text/html;base64," + Buffer.alloc(40, 0x44).toString("base64")
  const oversize = "data:image/png;base64," + "E".repeat(160 * 1024 + 1)
  const lying = "data:image/png;base64," + Buffer.alloc(40, 0x45).toString("base64") // decodes to no image magic
  const out = materializeAvatarImages({
    J: { img: jpeg }, G: { img: gif }, W: { img: webp }, S: { img: svg }, H: { img: html }, O: { img: oversize }, L: { img: lying },
  }, [], page)
  assert.match(out.J.img, /^avatars\/[a-f0-9]{64}\.jpg$/)
  assert.match(out.G.img, /^avatars\/[a-f0-9]{64}\.gif$/)
  assert.match(out.W.img, /^avatars\/[a-f0-9]{64}\.webp$/)
  assert.equal(out.S.img, undefined)
  assert.equal(out.H.img, undefined)
  assert.equal(out.O.img, undefined)
  assert.equal(out.L.img, undefined, "a lying MIME cannot smuggle non-image bytes through")
  const written = readFileSync(join(page, out.J.img))
  assert.ok(written.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), "jpg bytes match the declared image")
})

test("at most 16 entries carry images and the rest are silently dropped", () => {
  const page = freshPage("cap")
  const map = {}
  for (let i = 0; i < 18; i++) map["Agent " + i] = { img: "data:image/png;base64," + Buffer.concat([PNG_MAGIC, Buffer.alloc(24, 0x61 + i)]).toString("base64") }
  const out = materializeAvatarImages(map, [], page)
  let withImg = 0
  for (const v of Object.values(out)) if (v.img) withImg++
  assert.equal(withImg, 16)
  assert.equal(out["Agent 16"].img, undefined, "entry 17 dropped without any hint")
  assert.equal(out["Agent 17"].img, undefined, "entry 18 dropped without any hint")
})

test("imgPath and img never reach the page map for any entry", () => {
  const root = freshRoot("strip")
  const page = freshPage("strip")
  const p = pngFile(root, "a.png", 64)
  const out = materializeAvatarImages({
    Alpha: { color: "#2563EB", shape: "bloom", imgPath: p },
    Beta: { img: "data:image/png;base64," + Buffer.concat([PNG_MAGIC, Buffer.alloc(24, 0x62)]).toString("base64") },
    Gamma: { imgPath: "relative/no.png" },
  }, [root], page)
  for (const [k, v] of Object.entries(out)) {
    assert.equal("imgPath" in v, false, k + " keeps no imgPath")
    if (v.img !== undefined) assert.match(v.img, AV_FILE, k + " img is a page file name")
  }
  assert.match(out.Alpha.img, AV_FILE)
  assert.match(out.Beta.img, AV_FILE)
})

test("orphaned avatar files are swept only after the age threshold", () => {
  const root = freshRoot("orphan")
  const page = freshPage("orphan")
  const p = pngFile(root, "a.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, [root], page)
  const avDir = join(page, "avatars")
  const oldOrphan = "0".repeat(64) + ".png"
  const freshOrphan = "1".repeat(64) + ".png"
  const staleTmp = "stale.tmp"
  writeFileSync(join(avDir, oldOrphan), PNG_MAGIC)
  writeFileSync(join(avDir, freshOrphan), PNG_MAGIC)
  writeFileSync(join(avDir, staleTmp), PNG_MAGIC)
  const past = new Date(Date.now() - 2 * 3600e3)
  utimesSync(join(avDir, oldOrphan), past, past)
  utimesSync(join(avDir, staleTmp), past, past)
  materializeAvatarImages({ Alpha: { imgPath: p } }, [root], page)
  assert.equal(existsSync(join(avDir, oldOrphan)), false, "old orphan swept")
  assert.equal(existsSync(join(avDir, staleTmp)), false, "stale .tmp swept")
  assert.equal(existsSync(join(avDir, freshOrphan)), true, "fresh orphan kept")
  assert.equal(existsSync(join(avDir, out.Alpha.img.split("/")[1])), true, "the live image is kept")
})

test("entries without image fields pass through unchanged", () => {
  const page = freshPage("pass")
  const out = materializeAvatarImages({ Alpha: { color: "#2563EB", shape: "bloom" } }, [], page)
  assert.deepEqual(out.Alpha, { color: "#2563EB", shape: "bloom" })
})

test("avatar.js forTitle accepts only page file names, never a path or a data URL", async () => {
  await import("./page/avatar.js")
  const A = globalThis.AgentOfficeAvatar
  A.apply({ enabled: true, map: { Alpha: { color: "#2563EB", shape: "bloom", img: "avatars/" + "a".repeat(64) + ".png" } } })
  const look = A.forTitle("Alpha")
  assert.equal(look.img, "avatars/" + "a".repeat(64) + ".png")
  assert.equal("svg" in look, false)
  const base = { color: "#2563EB", shape: "bloom" }
  A.apply({ enabled: true, map: { Alpha: { ...base, img: "data:image/png;base64,QQ==" } } })
  assert.equal(A.forTitle("Alpha").img, undefined, "a data URL is no longer a page image")
  A.apply({ enabled: true, map: { Alpha: { ...base, img: "avatars/../escape.png" } } })
  assert.equal(A.forTitle("Alpha").img, undefined, "path traversal rejected")
  A.apply({ enabled: true, map: { Alpha: { ...base, img: "avatars/not-a-hash" } } })
  assert.equal(A.forTitle("Alpha").img, undefined, "an arbitrary name is rejected")
  A.apply({ enabled: true, map: { Alpha: { color: "#2563EB", shape: "bloom" } } })
  const look2 = A.forTitle("Alpha")
  assert.equal(look2.color, "#2563EB")
  assert.ok(look2.clip.startsWith("polygon("))
})

test("icons.js mark: a broken dsLook image falls back to colour+shape, not the letter", async () => {
  const calls = []
  const makeEl = (tag) => ({
    tag,
    style: {},
    classList: { add() {} },
    className: "",
    children: [],
    textContent: "",
    alt: "",
    width: 0,
    height: 0,
    decoding: "",
    draggable: false,
    onerror: null,
    src: "",
    append(child) { this.children.push(child); child.__parent = this },
    remove() { this.removed = true; if (this.__parent) { const i = this.__parent.children.indexOf(this); if (i >= 0) this.__parent.children.splice(i, 1) } },
  })
  globalThis.document = {
    createElement(tag) { const el = makeEl(tag); calls.push(el); return el },
  }
  try {
    await import("./page/icons.js")
    const I = globalThis.AgentOfficeIcons
    const look = { color: "#2563EB", clip: "polygon(1% 1%, 99% 1%, 99% 99%, 1% 99%)", img: "avatars/" + "b".repeat(64) + ".png" }
    const s = I.mark({ dsLook: look, color: "#000000", name: "Alpha" }, 16)
    const img = s.children[0]
    assert.ok(img && img.tag === "img", "an img element is appended")
    assert.equal(img.src, look.img, "the page file name is the src")
    img.onerror()
    assert.equal(s.children.length, 0, "broken img removed")
    assert.equal(s.style.background, "#2563EB", "colour fallback")
    assert.equal(s.style.clipPath, look.clip, "shape fallback")
    assert.equal(s.textContent, "", "letter mark NOT used while colour/shape exist")
    // without an img the colour+shape drawing happens directly
    const s2 = I.mark({ dsLook: { color: "#FF3E51", clip: "polygon(50% 0%, 100% 100%, 0% 100%)" }, name: "Beta" }, 16)
    assert.equal(s2.style.background, "#FF3E51")
    assert.equal(s2.children.length, 0)
    // without any dsLook the letter mark remains (upstream behaviour)
    const s3 = I.mark({ color: "#FF3E51", name: "Gamma" }, 16)
    assert.equal(s3.textContent, "G")
  } finally {
    delete globalThis.document
  }
})
