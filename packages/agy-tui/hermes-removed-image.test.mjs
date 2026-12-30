import { expect, test } from "bun:test"
import { keptRows, matchesRows, normalizeCallIds, parkedPrefixMatches } from "./index.mjs"

// What Hermes Agent writes where it took the image out of an older tool
// result (agent/compaction/media.py _strip_images_from_tool_msg, plugins#3108, #3114).
const REMOVED = "[screenshot removed to save context]"
const FLAT = "[screenshot removed] Image attached natively for the main model (87.4 KB). Answer using built-in vision."
const IMG_FOLLOWS = "[The tool returned an image; it follows in the next message.]"
const IMGS_FOLLOW = (n) => `[The tool returned ${n} images; they follow in the next message.]`

const png = (b64 = "AAAA") => ({ type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } })
const text = (t) => ({ type: "text", text: t })
const u = (content) => ({ role: "user", content })
const a = (content) => ({ role: "assistant", content })
const call = (id, name = "read", args = '{"path":"a.png"}') => ({
  role: "assistant",
  content: "",
  tool_calls: [{ id, type: "function", function: { name, arguments: args } }],
})
const result = (id, content) => ({ role: "tool", tool_call_id: id, content })
const imgUser = (id, name = "read", images = [png()]) =>
  u([text(`[From the result of ${name} (tool call ${id}):]`), ...images])

const carries = (before, after, opts) => {
  const normBefore = normalizeCallIds(before)
  const normAfter = normalizeCallIds(after)
  return matchesRows(keptRows(normBefore, ["done"]), normAfter, [], opts)
}

test("an older tool-image pair Hermes swapped for its list text keeps the conversation (#3114)", () => {
  const before = [
    u("look at it"),
    call("c1"),
    result("c1", "The screenshot.\n\n" + IMG_FOLLOWS),
    imgUser("c1"),
    a("the button is misaligned"),
    u("and now?"),
  ]
  const swapped = (content) => [before[0], before[1], result("c1", content), before[4], before[5]]

  expect(carries(before, swapped([text("The screenshot."), text(REMOVED)]))).toBe(true)
  expect(carries(before, swapped("The screenshot.\n\n" + REMOVED))).toBe(true)
  expect(carries(before, swapped("The screenshot.\n" + REMOVED))).toBe(true)

  // image-only tool result (no text before the gateway note)
  const onlyImg = [before[0], before[1], result("c1", IMG_FOLLOWS), imgUser("c1"), before[4], before[5]]
  expect(carries(onlyImg, [before[0], before[1], result("c1", REMOVED), before[4], before[5]])).toBe(true)
  expect(carries(onlyImg, [before[0], before[1], result("c1", [text(REMOVED)]), before[4], before[5]])).toBe(true)

  // image-only user row without the "[From the result of ...:]" header
  const bareImgUser = [before[0], before[1], before[2], u([png()]), before[4], before[5]]
  expect(carries(bareImgUser, swapped([text("The screenshot."), text(REMOVED)]))).toBe(true)

  // two images in one tool result
  const twoBefore = [
    u("look at both"),
    call("c1"),
    result("c1", "saved /tmp/a.png\n\n" + IMGS_FOLLOW(2)),
    imgUser("c1", "read", [png("AAAA"), png("BBBB")]),
    a("both look good"),
    u("next?"),
  ]
  expect(carries(twoBefore, [twoBefore[0], twoBefore[1], result("c1", [text("saved /tmp/a.png"), text(REMOVED), text(REMOVED)]), twoBefore[4], twoBefore[5]])).toBe(true)
  // one image gone with nothing in its place is still another chat
  expect(carries(twoBefore, [twoBefore[0], twoBefore[1], result("c1", [text("saved /tmp/a.png"), text(REMOVED)]), twoBefore[4], twoBefore[5]])).toBe(false)

  // adjacent text changed beside the placeholder is still another chat
  expect(carries(before, swapped([text("Another screenshot."), text(REMOVED)]))).toBe(false)
  expect(carries(before, swapped([text("The screenshot."), text(REMOVED), text("extra")]))).toBe(false)
})

test("an older tool-image pair Hermes flattened to one string keeps the conversation (#3114)", () => {
  const question = "Image loaded into your context — you can see it natively now.\n\nQuestion: what is on the page?"
  const before = [
    u("look at it"),
    call("c1", "vision_analyze", '{"path":"shot.png"}'),
    result("c1", question + "\n\n" + IMG_FOLLOWS),
    imgUser("c1", "vision_analyze"),
    a("a login form"),
    u("and now?"),
  ]
  const flat = (content) => [before[0], before[1], result("c1", content), before[4], before[5]]

  for (const content of [
    FLAT,
    [text(FLAT)],
    "[screenshot removed] " + REMOVED,
    "[screenshot removed] " + "字".repeat(200),
  ]) {
    expect(carries(before, flat(content))).toBe(true)
  }

  // longer than Hermes' 200-char summary limit, or not Hermes' literal prefix
  expect(carries(before, flat("[screenshot removed] " + "字".repeat(201)))).toBe(false)
  expect(carries(before, flat(FLAT + "x".repeat(200)))).toBe(false)
  expect(carries(before, flat(FLAT.slice(1)))).toBe(false)
  expect(carries(before, flat("[screenshot removed]"))).toBe(false)
  expect(carries(before, flat("[image removed to save context]"))).toBe(false)

  // changed answer or changed call id is still another chat
  expect(carries(before, [before[0], before[1], result("c1", FLAT), a("a settings page"), before[5]])).toBe(false)
  expect(carries(before, [before[0], before[1], result("c9", FLAT), before[4], before[5]])).toBe(false)
})

test("multiple stripped pairs and inserted last-turn messages keep exact row alignment (#3114)", () => {
  // Two older pairs stripped -> incoming rows.length (8) < kept turn (9)
  const before = [
    u("first"),
    call("c1", "vision_analyze"),
    result("c1", "shot 1\n\n" + IMG_FOLLOWS),
    imgUser("c1", "vision_analyze"),
    a("saw 1"),
    call("c2", "read"),
    result("c2", "shot 2\n\n" + IMG_FOLLOWS),
    imgUser("c2", "read"),
    a("saw 2"),
    u("final question"),
  ]
  const after = [
    before[0],
    before[1],
    result("c1", FLAT),
    before[4],
    before[5],
    result("c2", [text("shot 2"), text(REMOVED)]),
    before[8],
    before[9],
  ]
  expect(carries(before, after)).toBe(true)

  // With an inserted user message in the last turn (inserted: true)
  expect(carries(before, [...after, u("also check footer")], { inserted: true })).toBe(true)

  // Inside parkedPrefixMatches (waiting on a tool call after stripped history)
  const pending = [call("c3", "bash", '{"cmd":"ls"}'), result("c3", "ok")]
  expect(parkedPrefixMatches(before, [...after, ...pending])).toBe(true)

  // Tool-image pair inside the last turn itself
  const lastTurnPair = [u("look"), call("c1"), result("c1", "shot\n\n" + IMG_FOLLOWS), imgUser("c1")]
  expect(carries(lastTurnPair, [u("look"), call("c1"), result("c1", FLAT)])).toBe(true)
  expect(carries(lastTurnPair, [u("look"), call("c1"), result("c1", [text("shot"), text(REMOVED)])])).toBe(true)
})

test("inline tool images stripped by Hermes keep the conversation (#3114)", () => {
  const before = [
    u("look"),
    call("c1"),
    result("c1", [text("saved /tmp/a.png"), png("AAAA"), png("BBBB")]),
    a("looks fine"),
    u("next?"),
  ]
  const swapped = (content) => [before[0], before[1], result("c1", content), before[3], before[4]]

  expect(carries(before, swapped([text("saved /tmp/a.png"), text(REMOVED), text(REMOVED)]))).toBe(true)
  expect(carries(before, swapped(FLAT))).toBe(true)
  expect(carries(before, swapped([text("saved /tmp/a.png"), text(REMOVED)]))).toBe(false)
  expect(carries(before, swapped([text("saved /tmp/OTHER.png"), text(REMOVED), text(REMOVED)]))).toBe(false)
})

test("Hermes' text where there was no tool image or where the user row wasn't image-only is another chat (#3114)", () => {
  // Plain text tool result (both short and long, where CLEARED_SHARE would otherwise allow a [...] note)
  const sys = { role: "system", content: "Be brief. " + "A rule to keep. ".repeat(300) }
  const shortPlain = [sys, u("read"), call("c1"), result("c1", "saved /tmp/a.png"), a("done"), u("next")]
  const longPlain = [sys, u("read"), call("c1"), result("c1", "one line of the file, ".repeat(20)), a("done"), u("next")]
  for (const plain of [shortPlain, longPlain]) {
    for (const replacement of [REMOVED, FLAT, [text(REMOVED)], [text(FLAT)]]) {
      expect(carries(plain, [...plain.slice(0, 3), result("c1", replacement), ...plain.slice(4)])).toBe(false)
    }
  }

  // User message with an image replaced by Hermes' text
  const userImg = [u([text("look at it"), png()]), a("a cat"), u("and now?")]
  expect(carries(userImg, [u(FLAT), userImg[1], userImg[2]])).toBe(false)
  expect(carries(userImg, [u([text("look at it"), text(REMOVED)]), userImg[1], userImg[2]])).toBe(false)

  // User row after tool row also has user prose or a system reminder -> NOT image-only
  const withProse = [
    u("look"),
    call("c1"),
    result("c1", "The screenshot.\n\n" + IMG_FOLLOWS),
    u([text("[From the result of read (tool call c1):]"), png(), text("what is this?")]),
    a("a form"),
    u("next"),
  ]
  expect(carries(withProse, [withProse[0], withProse[1], result("c1", FLAT), withProse[4], withProse[5]])).toBe(false)
  expect(carries(withProse, [withProse[0], withProse[1], result("c1", [text("The screenshot."), text(REMOVED)]), withProse[4], withProse[5]])).toBe(false)

  // User row after tool row names a different tool_call_id
  const wrongCall = [
    u("look"),
    call("c1"),
    result("c1", "The screenshot.\n\n" + IMG_FOLLOWS),
    imgUser("c9"),
    a("a form"),
    u("next"),
  ]
  expect(carries(wrongCall, [wrongCall[0], wrongCall[1], result("c1", FLAT), wrongCall[4], wrongCall[5]])).toBe(false)

  // Plain text tool row (no gateway image note) followed by a user's own screenshot
  const noNote = [
    u("read"),
    call("c1"),
    result("c1", "ok"),
    u([png()]),
    a("saw your screenshot"),
    u("next"),
  ]
  expect(carries(noNote, [noNote[0], noNote[1], result("c1", FLAT), noNote[4], noNote[5]])).toBe(false)

  // Tool result with a PDF attachment instead of an image
  const pdfPart = { type: "file", file: { filename: "doc.pdf", file_data: "data:application/pdf;base64,AAAA" } }
  const withPdf = [
    u("read pdf"),
    call("c1"),
    result("c1", "The pdf.\n\n" + IMG_FOLLOWS),
    u([text("[From the result of read (tool call c1):]"), pdfPart]),
    a("read it"),
    u("next"),
  ]
  expect(carries(withPdf, [withPdf[0], withPdf[1], result("c1", FLAT), withPdf[4], withPdf[5]])).toBe(false)
})

test("a step of several calls keeps the conversation, all its images taken out or only some (#3114)", () => {
  const calls = { role: "assistant", content: "", tool_calls: ["c1", "c2", "c3"].map((id) => ({ id, type: "function", function: { name: "read", arguments: JSON.stringify({ path: `${id}.png` }) } })) }
  const head = (id) => text(`[From the result of read (tool call ${id}):]`)
  const one = png("AAAA")
  const two = [png("BBBB"), png("CCCC")]
  // the gateway's order: every result, then one message of their images
  const before = [
    u("look at them"),
    calls,
    result("c1", "first\n\n" + IMG_FOLLOWS),
    result("c2", "no picture here"),
    result("c3", "third\n\n" + IMGS_FOLLOW(2)),
    u([head("c1"), one, head("c3"), ...two]),
    a("they match"),
    u("and now?"),
  ]
  const after = (c1, c3, images, c2 = before[3].content) => [before[0], calls, result("c1", c1), result("c2", c2), result("c3", c3), ...(images ? [u(images)] : []), before[6], before[7]]
  const gone1 = [text("first"), text(REMOVED)]
  const gone3 = [text("third"), text(REMOVED), text(REMOVED)]
  const was1 = before[2].content
  const was3 = before[4].content

  expect(carries(before, after(gone1, gone3, null))).toBe(true)
  expect(carries(before, after(FLAT, gone3, null))).toBe(true)
  expect(carries(before, after(gone1, was3, [head("c3"), ...two]))).toBe(true)
  expect(carries(before, after(was1, gone3, [head("c1"), one]))).toBe(true)

  // an image gone with nothing said of it, one still there that was said to
  // be gone, another image in its place, or another result's words changed
  expect(carries(before, after(gone1, was3, null))).toBe(false)
  expect(carries(before, after(gone1, was3, [head("c1"), one, head("c3"), ...two]))).toBe(false)
  expect(carries(before, after(gone1, was3, [head("c3"), png("BBBB"), png("DDDD")]))).toBe(false)
  expect(carries(before, after(gone1, gone3, null, "another text"))).toBe(false)
  expect(carries(before, after(gone1, gone3, [head("c1"), one]))).toBe(false)
})
