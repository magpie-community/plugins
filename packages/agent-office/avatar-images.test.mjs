import { test, afterAll } from "bun:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { materializeAvatarImages } from "./office.hooks.mjs"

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
afterAll(() => { try { rmSync(join(tmpdir(), "fnnp-avatar-roots-" + (dir || "")), { recursive: true, force: true }) } catch {} })

test("a valid PNG inside an allowed root is materialized as a data URL", () => {
  const root = freshRoot("ok")
  const p = pngFile(root, "a.png", 64)
  const out = materializeAvatarImages({ Alpha: { color: "#2563EB", shape: "bloom", imgPath: p } }, [root])
  assert.ok(out.Alpha.img.startsWith("data:image/png;base64,"), "img data URL")
})

test("imgPath is disabled when no roots are configured", () => {
  const root = freshRoot("disabled")
  const p = pngFile(root, "a.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, undefined)
  assert.equal(out.Alpha.img, undefined)
  const out2 = materializeAvatarImages({ Alpha: { imgPath: p } }, [])
  assert.equal(out2.Alpha.img, undefined)
})

test("a path outside every allowed root is rejected", () => {
  const root = freshRoot("inside")
  const outside = freshRoot("outside")
  const p = pngFile(outside, "b.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, [root])
  assert.equal(out.Alpha.img, undefined)
})

test("a symlink pointing outside the root is rejected (path traversal)", () => {
  const root = freshRoot("linkroot")
  const outside = freshRoot("linktarget")
  const p = pngFile(outside, "c.png", 64)
  const link = join(root, "escape.png")
  let linked = true
  try { symlinkSync(p, link, "file") } catch { linked = false }
  if (!linked) { console.log("(symlink unavailable on this host; traversal covered by realpath containment case above)"); return }
  const out = materializeAvatarImages({ Alpha: { imgPath: link } }, [root])
  assert.equal(out.Alpha.img, undefined)
})

test("a relative imgPath is rejected (not an absolute path)", () => {
  const root = freshRoot("relative")
  const out = materializeAvatarImages({ Alpha: { imgPath: "relative/beta.png" } }, [root])
  assert.equal(out.Alpha.img, undefined)
})

test("a missing configured root is skipped and a valid sibling root still works", () => {
  const missing = join(tmpdir(), "fnnp-avatar-missing-root-" + Date.now().toString(36))
  const valid = freshRoot("valid")
  const p = pngFile(valid, "e.png", 64)
  const out = materializeAvatarImages({ Alpha: { imgPath: p } }, [missing, valid])
  assert.ok(out.Alpha.img && out.Alpha.img.startsWith("data:image/png;base64,"), "valid sibling root still materializes")
})

test("non-PNG magic, undersized and oversized files are rejected", () => {
  const root = freshRoot("magic")
  const bad = join(root, "bad.bin"); writeFileSync(bad, Buffer.alloc(64, 0x41))
  const tiny = pngFile(root, "tiny.png", 10)
  const big = join(root, "big.png"); writeFileSync(big, Buffer.concat([PNG_MAGIC, Buffer.alloc(120 * 1024, 0x41)]))
  const out = materializeAvatarImages({
    A: { imgPath: bad }, B: { imgPath: tiny }, C: { imgPath: big }, D: { imgPath: join(root, "missing.png") },
  }, [root])
  for (const k of ["A", "B", "C", "D"]) assert.equal(out[k].img, undefined, k)
})

test("the mtime/size cache is invalidated when the file changes", () => {
  const root = freshRoot("cache")
  const p = join(root, "d.png")
  writeFileSync(p, Buffer.concat([PNG_MAGIC, Buffer.alloc(56, 0x41)]))
  const roots = [root]
  const first = materializeAvatarImages({ Alpha: { imgPath: p } }, roots).Alpha.img
  const again = materializeAvatarImages({ Alpha: { imgPath: p } }, roots).Alpha.img
  assert.equal(again, first)
  writeFileSync(p, Buffer.concat([PNG_MAGIC, Buffer.alloc(64, 0x42)]))
  const changed = materializeAvatarImages({ Alpha: { imgPath: p } }, roots).Alpha.img
  assert.notEqual(changed, first)
})

test("inline img entries pass through within MIME and size limits", () => {
  const okPng = "data:image/png;base64," + "A".repeat(1000)
  const okJpeg = "data:image/jpeg;base64," + "B".repeat(1000)
  const svg = "data:image/svg+xml;base64," + "C".repeat(1000)
  const html = "data:text/html;base64," + "D".repeat(1000)
  const oversize = "data:image/png;base64," + "E".repeat(160 * 1024 + 1)
  const out = materializeAvatarImages({
    P: { img: okPng }, J: { img: okJpeg }, S: { img: svg }, H: { img: html }, O: { img: oversize },
  }, [])
  assert.equal(out.P.img, okPng)
  assert.equal(out.J.img, okJpeg)
  assert.equal(out.S.img, undefined)
  assert.equal(out.H.img, undefined)
  assert.equal(out.O.img, undefined)
})

test("at most 16 entries carry images", () => {
  const map = {}
  for (let i = 0; i < 17; i++) map["Agent " + i] = { img: "data:image/png;base64," + "A".repeat(100) + i }
  const out = materializeAvatarImages(map, [])
  let withImg = 0
  for (const [k, v] of Object.entries(out)) if (v.img) withImg++
  assert.equal(withImg, 16)
})

test("entries without image fields pass through unchanged", () => {
  const map = { Alpha: { color: "#2563EB", shape: "bloom" } }
  const out = materializeAvatarImages(map, [])
  assert.deepEqual(out.Alpha, { color: "#2563EB", shape: "bloom" })
})

test("avatar.js forTitle resolves img and no longer renders standalone SVGs", async () => {
  await import("./page/avatar.js")
  const A = globalThis.AgentOfficeAvatar
  A.apply({ enabled: true, map: { Alpha: { color: "#2563EB", shape: "bloom", img: "data:image/png;base64,QQ==" } } })
  const look = A.forTitle("Alpha")
  assert.equal(look.img, "data:image/png;base64,QQ==")
  assert.equal("svg" in look, false)
  A.apply({ enabled: true, map: { Alpha: { color: "#2563EB", shape: "bloom", img: "not-a-data-url" } } })
  const look2 = A.forTitle("Alpha")
  assert.equal(look2.img, undefined)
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
    const look = { color: "#2563EB", clip: "polygon(1% 1%, 99% 1%, 99% 99%, 1% 99%)", img: "data:image/png;base64,QQ==" }
    const s = I.mark({ dsLook: look, color: "#000000", name: "Alpha" }, 16)
    const img = s.children[0]
    assert.ok(img && img.tag === "img", "an img element is appended")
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
