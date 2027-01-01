import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { after, test } from "node:test"

// Expose private seams from an isolated copy, without adding production exports.
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "agy-image-slim-test-"))
const entry = new URL("../index.mjs", import.meta.url)
let source = fs.readFileSync(entry, "utf8")
source = source.replace(/from "(\.\/[^"\n]+)"/g, (_, target) => `from ${JSON.stringify(new URL(target, entry).href)}`)
fs.writeFileSync(path.join(workspace, "bridge.mjs"), source + "\nexport { sameHistoryUpToImages };\n")
const { sameHistoryUpToImages } = await import(pathToFileURL(path.join(workspace, "bridge.mjs")).href)
after(() => fs.rmSync(workspace, { recursive: true, force: true }))

const U = (content) => ({ role: "user", content })
const A = (content) => ({ role: "assistant", content })
const image = (data = "aW1hZ2VB") => ({ type: "image", source: { type: "base64", media_type: "image/png", data } })
const text = (value) => ({ type: "text", text: value })
const call = (id) => ({ type: "tool_use", id, name: "view_image", input: { path: `/tmp/${id}.png` } })
const result = (id, content) => ({ type: "tool_result", tool_use_id: id, content })

// What magpie's image-slim middleware writes where it took out an image the
// model has already seen.
const SLIM = "[1.42 MB image left out here: a view_image result, already seen earlier in this conversation. Rely on what you already said about it. It is the file /tmp/a.png; call view_image on that path if you need to look at it again.]"

test("an earlier image image-slim swapped for its placeholder is the same history", () => {
  const expected = [U("look at it"), A([call("a")]), U([result("a", [text("saved /tmp/a.png"), image()])]), A([text("the button is misaligned")])]
  const slimmed = [expected[0], expected[1], U([result("a", [text("saved /tmp/a.png"), text(SLIM)])]), expected[3]]
  assert.equal(sameHistoryUpToImages(expected, slimmed), true)
  const changed = [expected[0], expected[1], U([result("a", [text("saved /tmp/OTHER.png"), text(SLIM)])]), expected[3]]
  assert.equal(sameHistoryUpToImages(expected, changed), false, "a changed text is still a changed history")
})

test("on Codex image-slim swaps a whole view_image output for its placeholder as a plain string", () => {
  const expected = [U("look at it"), A([call("a")]), U([result("a", [image()])]), A([text("the button is misaligned")])]
  const slimmed = [expected[0], expected[1], U([result("a", SLIM)]), expected[3]]
  assert.equal(sameHistoryUpToImages(expected, slimmed), true)
  const other = [expected[0], expected[1], U([result("a", "some other output")]), expected[3]]
  assert.equal(sameHistoryUpToImages(expected, other), false, "a real string result is still a changed history")
})

test("magpie's own placeholders for an earlier image keep the history the same", () => {
  const expected = [U("look at it"), A([call("a")]), U([result("a", [image()])]), A([text("the button is misaligned")]), U("and now?")]
  for (const placeholder of [
    "[An earlier image was left out here to keep this request under its size limit.]",
    "[An earlier image was omitted here to keep this request within the model's image limit.]",
    "[This image is omitted here; the same image appears again later in this conversation.]",
  ]) {
    const swapped = [expected[0], expected[1], U([result("a", [text(placeholder)])]), expected[3], expected[4]]
    assert.equal(sameHistoryUpToImages(expected, swapped), true, placeholder)
  }
})

test("an image added to or taken out of an earlier message is still a changed history", () => {
  const expected = [U([text("look at it"), image()]), A([text("a cat")]), U("and now?")]
  const added = [U([text("look at it"), image(), image("aW1hZ2VC")]), expected[1], expected[2]]
  assert.equal(sameHistoryUpToImages(expected, added), false, "an extra image")
  const removed = [U([text("look at it")]), expected[1], expected[2]]
  assert.equal(sameHistoryUpToImages(expected, removed), false, "an image gone with no placeholder")
  const placeholderOnly = [U([text("look at it"), text(SLIM)]), expected[1], expected[2]]
  assert.equal(sameHistoryUpToImages(expected, placeholderOnly), true, "the image swapped for its placeholder")
})

// What Hermes Agent writes where it took the image out of an older tool
// result (agent/compaction/media.py, plugins#3108).
const REMOVED = "[screenshot removed to save context]"
const QUESTION = "Image loaded into your context — you can see it natively now. Use your built-in vision to answer the user.\n\nQuestion: what is on the page?"
const FLAT = "[screenshot removed] Image attached natively for the main model (87.4 KB). Answer using built-in vision."

test("an older tool image Hermes swapped for its text is the same history", () => {
  const expected = [U("look at it"), A([call("a")]), U([result("a", [text("saved /tmp/a.png"), image(), image("aW1hZ2VC")])]), A([text("the button is misaligned")]), U("and now?")]
  const swapped = (content) => [expected[0], expected[1], U([result("a", content)]), expected[3], expected[4]]
  assert.equal(sameHistoryUpToImages(expected, swapped([text("saved /tmp/a.png"), text(REMOVED), text(REMOVED)])), true)
  assert.equal(sameHistoryUpToImages(expected, swapped([text("saved /tmp/a.png"), text(REMOVED)])), false, "one image gone with nothing in its place")
  assert.equal(sameHistoryUpToImages(expected, swapped([text("saved /tmp/OTHER.png"), text(REMOVED), text(REMOVED)])), false, "a changed text")
})

test("a tool result with an image Hermes flattened to one string is the same history", () => {
  const read = result("b", [text("package.json")])
  const expected = [U("look at it"), A([call("a"), call("b")]), U([result("a", [text(QUESTION), image()]), read]), A([text("a login form")]), U("and now?")]
  const flat = (content, other = read) => [expected[0], expected[1], U([result("a", content), other]), expected[3], expected[4]]
  for (const content of [FLAT, [text(FLAT)], `[screenshot removed] ${REMOVED}`, `[screenshot removed] ${"字".repeat(200)}`]) {
    assert.equal(sameHistoryUpToImages(expected, flat(content)), true, JSON.stringify(content).slice(0, 80))
  }
  // one image already gone before Hermes flattened the result
  const slimmed = [expected[0], expected[1], U([result("a", [text(QUESTION), text(SLIM)]), read]), expected[3], expected[4]]
  assert.equal(sameHistoryUpToImages(slimmed, flat(FLAT)), true, "its image already a placeholder")
  assert.equal(sameHistoryUpToImages(expected, flat(FLAT, result("b", [text("other.json")]))), false, "another result changed")
  assert.equal(sameHistoryUpToImages(expected, [...flat(FLAT).slice(0, 3), A([text("a settings page")]), expected[4]]), false, "the answer changed")
  assert.equal(sameHistoryUpToImages(expected, flat(FLAT.slice(1))), false, "not Hermes' text")
  assert.equal(sameHistoryUpToImages(expected, flat(FLAT + "x".repeat(200))), false, "longer than Hermes writes")
  assert.equal(sameHistoryUpToImages(expected, flat([text(FLAT), text("more")])), false, "a text beside it")
})

test("Hermes' text where there was no tool image is still a changed history", () => {
  const plain = [U("look at it"), A([call("a")]), U([result("a", [text("saved /tmp/a.png")])]), A([text("done")])]
  assert.equal(sameHistoryUpToImages(plain, [plain[0], plain[1], U([result("a", FLAT)]), plain[3]]), false, "a text result")
  const user = [U([text("look at it"), image()]), A([text("a cat")]), U("and now?")]
  assert.equal(sameHistoryUpToImages(user, [U([text(FLAT)]), user[1], user[2]]), false, "a user's message")
  const failed = [U("look"), A([call("a")]), U([{ ...result("a", [text("half"), image()]), is_error: true }]), A([text("done")])]
  assert.equal(sameHistoryUpToImages(failed, [failed[0], failed[1], U([result("a", FLAT)]), failed[3]]), false, "a failed call now passed")
})
