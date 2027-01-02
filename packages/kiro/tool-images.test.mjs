// A tool's images reach the model (yetone/magpie#1861). Codex's view_image
// answers with a function_call_output whose output is
//   [{"type":"input_image","image_url":"data:image/png;base64,…","detail":"high"}]
// (codex-rs 0.162 protocol/src/models.rs, FunctionCallOutputContentItem),
// which magpie hands the plugin as an Anthropic tool_result holding an image
// block. Kiro's tool results carry text alone, so the image goes with the
// message that answers the call, as magpie's built-in sends it (#369).
import { expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { buildKiro } = _internal

// a 1x1 PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const JPG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k="

// the body magpie's gateway writes for a Codex turn whose view_image call
// came back with an image and nothing else (its tool_result has no text block)
const viewImage = (content) => ({
  model: "claude-sonnet-4.5",
  system: [{ type: "text", text: "You are Codex." }],
  messages: [
    { role: "user", content: [{ type: "text", text: "使用computer use截图当前屏幕看下" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "call_view1", name: "view_image", input: { path: "/tmp/magpie_icon.png" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_view1", content, cache_control: { type: "ephemeral" } }] },
  ],
  tools: [{ name: "view_image", description: "View a local image", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
})

const sent = (r) => JSON.parse(buildKiro(r, "claude-sonnet-4.5", "", 0)).conversationState

test("a tool's image goes with the message that answers its call", () => {
  const s = sent(viewImage([{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }]))
  const u = s.currentMessage.userInputMessage
  expect(u.images).toEqual([{ format: "png", source: { bytes: PNG } }])
  expect(u.userInputMessageContext.toolResults).toEqual([{ toolUseId: "call_view1", status: "success", content: [{ text: "(this tool returned an image, attached to this message)" }] }])
})

test("a tool's text and images both go, every image in order", () => {
  const s = sent(
    viewImage([
      { type: "text", text: "Screenshot of Finder" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: JPG } },
    ]),
  )
  const u = s.currentMessage.userInputMessage
  expect(u.userInputMessageContext.toolResults[0].content).toEqual([{ text: "Screenshot of Finder\n\n(this tool returned 2 images, attached to this message)" }])
  expect(u.images.map((i) => i.format)).toEqual(["png", "jpeg"])
})

test("an image named only by a URL has no bytes to send and is left out", () => {
  const s = sent(viewImage([{ type: "image", source: { type: "url", url: "https://example.invalid/a.png" } }]))
  expect(s.currentMessage.userInputMessage.images).toBeUndefined()
  // nothing reached Kiro, so the result isn't said to have an image
  expect(s.currentMessage.userInputMessage.userInputMessageContext.toolResults[0].content).toEqual([{ text: "(no output)" }])
})

test("only the latest tool image is sent again, as Kiro's own agent sends only the latest", () => {
  const r = viewImage([{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }])
  r.messages.push(
    { role: "assistant", content: [{ type: "tool_use", id: "call_view2", name: "view_image", input: { path: "/tmp/b.jpg" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_view2", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: JPG } }] }] },
  )
  const s = sent(r)
  expect(s.currentMessage.userInputMessage.images).toEqual([{ format: "jpeg", source: { bytes: JPG } }])
  for (const e of s.history) expect(e.userInputMessage?.images).toBeUndefined()
  // the call whose image isn't sent again says so, not that it is attached
  const old = s.history.find((e) => e.userInputMessage?.userInputMessageContext?.toolResults?.[0]?.toolUseId === "call_view1").userInputMessage
  expect(old.userInputMessageContext.toolResults[0].content).toEqual([{ text: "(this tool returned an image, no longer attached: only the latest images are sent. What you wrote about it still holds; don't guess at what you didn't note. To compare images, open all of them in the same step.)" }])
  expect(s.currentMessage.userInputMessage.userInputMessageContext.toolResults[0].content).toEqual([{ text: "(this tool returned an image, attached to this message)" }])
})

// Claude Code's Read on a PNG, as Claude Code 2.1.334 sends it to magpie's
// /v1/messages (#1976): the tool_result's content is the image block alone.
// Kiro's tool results carry text alone, so the image goes on the message;
// the result went as "(no output)", and the model took the read for a
// failure and left the image unread.
const claudeCodeRead = (...calls) => ({
  model: "claude-opus-5.5",
  max_tokens: 32000,
  messages: [
    { role: "user", content: [{ type: "text", text: "Read a.png then b.png" }] },
    ...calls.flatMap(([id, content, extra]) => [
      { role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: { file_path: `/Users/me/proj/${id}.png` } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...extra }] },
    ]),
  ],
  tools: [{ name: "Read", description: "Reads a file from the local filesystem.", input_schema: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } }],
})
const png = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }
const jpg = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: JPG } }
const resultOf = (s, id) =>
  [...s.history, { userInputMessage: s.currentMessage.userInputMessage }]
    .flatMap((e) => e.userInputMessage?.userInputMessageContext?.toolResults ?? [])
    .find((r) => r.toolUseId === id)

test("Claude Code's Read of an image goes with the message, and its result says the image is attached", () => {
  const s = sent(claudeCodeRead(["toolu_01Read", [png]]))
  const u = s.currentMessage.userInputMessage
  expect(u.images).toEqual([{ format: "png", source: { bytes: PNG } }])
  expect(u.userInputMessageContext.toolResults).toEqual([
    { toolUseId: "toolu_01Read", status: "success", content: [{ text: "(this tool returned an image, attached to this message)" }] },
  ])
})

test("two Reads: the latest says attached, the earlier says it can be read again", () => {
  const s = sent(claudeCodeRead(["toolu_a", [png]], ["toolu_b", [jpg]]))
  expect(resultOf(s, "toolu_a").content).toEqual([{ text: "(this tool returned an image, no longer attached: only the latest images are sent. What you wrote about it still holds; don't guess at what you didn't note. To compare images, open all of them in the same step.)" }])
  expect(resultOf(s, "toolu_b").content).toEqual([{ text: "(this tool returned an image, attached to this message)" }])
  expect(s.currentMessage.userInputMessage.images).toEqual([{ format: "jpeg", source: { bytes: JPG } }])
})

test("a result of several images counts them; an error keeps its status; an empty result is still no output", () => {
  expect(resultOf(sent(claudeCodeRead(["toolu_a", [png, jpg]])), "toolu_a").content).toEqual([{ text: "(this tool returned 2 images, attached to this message)" }])
  expect(resultOf(sent(claudeCodeRead(["toolu_a", [png], { is_error: true }])), "toolu_a")).toEqual({
    toolUseId: "toolu_a", status: "error", content: [{ text: "(this tool returned an image, attached to this message)" }],
  })
  expect(resultOf(sent(claudeCodeRead(["toolu_a", []])), "toolu_a").content).toEqual([{ text: "(no output)" }])
  expect(resultOf(sent(claudeCodeRead(["toolu_a", ""])), "toolu_a").content).toEqual([{ text: "(no output)" }])
})

test("a result with text keeps it, and says when its image is no longer sent", () => {
  const s = sent(claudeCodeRead(["toolu_a", [{ type: "text", text: "a.png" }, png]], ["toolu_b", [jpg]]))
  expect(resultOf(s, "toolu_a").content).toEqual([{ text: "a.png\n\n(this tool returned an image, no longer attached: only the latest images are sent. What you wrote about it still holds; don't guess at what you didn't note. To compare images, open all of them in the same step.)" }])
})

test("a user's own image later on: the Read's image isn't sent again, and its result says so", () => {
  const r = claudeCodeRead(["toolu_a", [png]])
  r.messages.push({ role: "assistant", content: [{ type: "text", text: "A red dot." }] }, { role: "user", content: [{ type: "text", text: "and this?" }, jpg] })
  const s = sent(r)
  expect(resultOf(s, "toolu_a").content).toEqual([{ text: "(this tool returned an image, no longer attached: only the latest images are sent. What you wrote about it still holds; don't guess at what you didn't note. To compare images, open all of them in the same step.)" }])
})

// OpenCode's AI SDK puts a tool's image beside its result, not inside it
// (#3010): the image is on the message, so no result stub exists to say it
// was dropped, and the empty "Attached media" line looked like a failed read.
test("OpenCode's image beside a result: the earlier message says it was shown and is now omitted", () => {
  const r = {
    model: "claude-sonnet-5.6",
    system: [{ type: "text", text: "You are OpenCode." }],
    messages: [
      { role: "user", content: [
        { type: "tool_result", tool_use_id: "call_a", content: "Image read successfully: img_a.png [image/png]" },
        { type: "text", text: "Attached media from tool result:" },
        png,
      ] },
      { role: "assistant", content: [{ type: "tool_use", id: "call_b", name: "read", input: { path: "img_b.png" } }] },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: "call_b", content: "Image read successfully: img_b.png [image/png]" },
        { type: "text", text: "Attached media from tool result:" },
        jpg,
      ] },
    ],
  }
  const s = sent(r)
  const old = [...s.history, { userInputMessage: s.currentMessage.userInputMessage }]
    .map((e) => e.userInputMessage)
    .find((u) => u?.content?.includes("Attached media from tool result:"))
  expect(old.images).toBeUndefined()
  expect(old.content).toContain("Attached media from tool result:")
  expect(old.content).toContain("(an image was here, no longer attached: only the latest images are sent. What you wrote about it still holds; don't guess at what you didn't note. To compare images, open all of them in the same step.)")
  expect(s.currentMessage.userInputMessage.images).toEqual([{ format: "jpeg", source: { bytes: JPG } }])
})

test("a plain user image on an earlier message is named when it is no longer sent", () => {
  const s = sent({ model: "claude-sonnet-5.6", messages: [
    { role: "user", content: [{ type: "text", text: "first" }, png] },
    { role: "assistant", content: [{ type: "text", text: "seen" }] },
    { role: "user", content: [{ type: "text", text: "second" }, jpg] },
  ] })
  expect(s.history[0].userInputMessage.content).toContain("first")
  expect(s.history[0].userInputMessage.content).toContain("(an image was here, no longer attached: only the latest images are sent. What you wrote about it still holds; don't guess at what you didn't note. To compare images, open all of them in the same step.)")
  expect(s.currentMessage.userInputMessage.images).toEqual([{ format: "jpeg", source: { bytes: JPG } }])
})

// OpenCode's AI SDK puts a tool's image after the result, as its own block:
// tool_result, "Attached media from tool result:", image (#3010). Without the
// image counted on the result, an older step dropped it silently.
const openCodeRead = (...calls) => ({
  model: "claude-sonnet-5.6",
  messages: [
    { role: "user", content: [{ type: "text", text: "Read a.png then b.png" }] },
    ...calls.flatMap(([id, data]) => [
      { role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: { file_path: `/${id}.png` } }] },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: id, content: `Image read successfully: ${id}.png [image/png]` },
        { type: "text", text: "Attached media from tool result:" },
        { type: "image", source: { type: "base64", media_type: "image/png", data } },
      ] },
    ]),
  ],
  tools: [{ name: "Read", description: "Reads a file.", input_schema: { type: "object", properties: { file_path: { type: "string" } } } }],
})

test("OpenCode's sibling tool image is counted on its result, and says when it is no longer sent", () => {
  const s = sent(openCodeRead(["toolu_a", PNG], ["toolu_b", JPG]))
  expect(resultOf(s, "toolu_a").content).toEqual([{ text: "Image read successfully: toolu_a.png [image/png]\n\n(this tool returned an image, no longer attached: only the latest images are sent. What you wrote about it still holds; don't guess at what you didn't note. To compare images, open all of them in the same step.)" }])
  expect(resultOf(s, "toolu_b").content).toEqual([{ text: "Image read successfully: toolu_b.png [image/png]\n\n(this tool returned an image, attached to this message)" }])
})

const imageOf = (name) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("image " + name).toString("base64") } })

// #3138: two screenshots compared, each dropped once the other was read.
test("no dropped image asks for its tool again, and two opened in one step are both sent", () => {
  const one = sent(openCodeRead(["toolu_a", PNG], ["toolu_b", JPG], ["toolu_a2", PNG]))
  expect(JSON.stringify(one)).not.toMatch(/call the tool again|see it again/)
  const read = (id) => ({ type: "tool_use", id, name: "Read", input: { file_path: `/${id}.png` } })
  const got = (id) => ({ type: "tool_result", tool_use_id: id, content: `${id} read` })
  const beside = { role: "user", content: [got("toolu_a"), got("toolu_b"), { type: "text", text: "Attached media from tool result:" }, png, jpg] }
  const r = { model: "claude-sonnet-5.6", tools: openCodeRead().tools, messages: [
    { role: "user", content: [{ type: "text", text: "compare" }] },
    { role: "assistant", content: [read("toolu_a"), read("toolu_b")] },
    beside,
  ] }
  const both = sent(r)
  expect(both.currentMessage.userInputMessage.images.map((i) => i.format)).toEqual(["png", "jpeg"])
  // whose image is whose isn't said, so neither result claims them
  expect(resultOf(both, "toolu_b").content).toEqual([{ text: "toolu_b read" }])
  // dropped later, the message says so once, for both
  r.messages.push({ role: "assistant", content: [read("toolu_c")] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_c", content: [imageOf("c")] }] })
  const later = sent(r)
  expect(resultOf(later, "toolu_a").content).toEqual([{ text: "toolu_a read" }])
  expect(JSON.stringify(later).split("2 images were here").length).toBe(2)
})

// #3138 on 0.1.65: a and b opened in one step, then c, d and e in another,
// then a and b again, c, d and e again, until it was stopped. The steps are
// the reporter's, the images aren't.
const steps = (...batches) => ({
  model: "claude-sonnet-5.6",
  tools: openCodeRead().tools,
  messages: [
    { role: "user", content: [{ type: "text", text: "review the sheets" }] },
    ...batches.flatMap((names, n) => [
      { role: "assistant", content: names.map((x) => ({ type: "tool_use", id: `toolu_${n}_${x}`, name: "Read", input: { file_path: `/${x}.png` } })) },
      { role: "user", content: names.map((x) => ({ type: "tool_result", tool_use_id: `toolu_${n}_${x}`, content: x === "-" ? "done" : [imageOf(x)] })) },
    ]),
  ],
})
const shown = (s) => (s.currentMessage.userInputMessage.images ?? []).map((i) => Buffer.from(i.source.bytes, "base64").toString().slice(6)).join("")

test("an image opened again comes with those opened since, so no batch has to be opened a third time (#3138)", () => {
  // nothing opened twice: only the latest, as before
  expect(shown(sent(steps(["a", "b"], ["c", "d", "e"])))).toBe("cde")
  const s = sent(steps(["a", "b"], ["c", "d", "e"], ["a", "b"]))
  expect(shown(s)).toBe("abcde")
  const u = s.currentMessage.userInputMessage
  expect(u.content).toContain('3 earlier ones are attached again, in this order, so that all can be looked at together:\n- Read {"file_path":"/c.png"}\n- Read {"file_path":"/d.png"}\n- Read {"file_path":"/e.png"}')
  expect(resultOf(s, "toolu_0_a").content).toEqual([{ text: "(an image of this message is attached to a later message.)" }])
  expect(resultOf(s, "toolu_1_d").content).toEqual([{ text: "(an image of this message is attached to a later message.)" }])
  expect(JSON.stringify(s)).not.toContain("no longer attached")
  // and whichever it opens next
  expect(shown(sent(steps(["a", "b"], ["c", "d", "e"], ["a", "b"], ["c", "d", "e"])))).toBe("cdeab")
})

test("they go on coming with images never seen before, a cut-out after another (#3138)", () => {
  const so = [["a", "b"], ["c", "d", "e"], ["a", "b"]]
  const s = sent(steps(...so, ["f"]))
  expect(shown(s)).toBe("fcdeab")
  expect(s.currentMessage.userInputMessage.content).toContain("5 earlier ones are attached again")
  expect(JSON.stringify(s)).not.toContain("no longer attached")
  expect(shown(sent(steps(...so, ["f"], ["g"])))).toBe("gcdeabf")
  // a cut-out looked at beside one sheet alone, too
  expect(shown(sent(steps(["a"], ["b"], ["a"], ["c"])))).toBe("cba")
  expect(shown(sent(steps(["a", "b"], ["a"], ["c"])))).toBe("cba")
})

test("when there are too many, the ones opened more than once stay (#3138)", () => {
  const cuts = "cdefghijklmn".split("").map((x) => [x])
  expect(shown(sent(steps(["a"], ["b"], ["a"], ...cuts)))).toBe("nafghijklm")
})

test("a comparison is over once twenty other images were opened since (#3138)", () => {
  const cuts = "cdefghijklmnopqrstuvwxyz".split("").map((x) => [x])
  expect(shown(sent(steps(["a"], ["b"], ["a"], ...cuts.slice(0, 19))))).toBe("uamnopqrst")
  expect(shown(sent(steps(["a"], ["b"], ["a"], ...cuts.slice(0, 20))))).toBe("v")
})

test("the same image twice running, as of a screen that hasn't changed, brings nothing back", () => {
  expect(shown(sent(steps(["a"], ["b"], ["b"], ["c"])))).toBe("c")
  expect(shown(sent(steps(["a", "b"], ["a", "b"], ["c"])))).toBe("c")
})

test("they stay on that message through the steps after it that open none (#3138)", () => {
  const s = sent(steps(["a", "b"], ["c"], ["a"], ["-"]))
  const held = s.history.map((e) => e.userInputMessage?.images?.length ?? 0).filter(Boolean)
  expect(held).toEqual([3])
  expect(shown(s)).toBe("")
})

test("only the images since the one opened again come back, ten together, the newest kept", () => {
  expect(shown(sent(steps(["x"], ["a"], ["b"], ["a"])))).toBe("ab")
  const many = "bcdefghijklmn".split("")
  expect(shown(sent(steps(["a"], many, ["a"])))).toBe("afghijklmn")
  // those opened in one step are all sent, however many
  expect(shown(sent(steps(many, many)))).toBe(many.join(""))
})

test("the user's own image comes back with one opened again", () => {
  const r = steps(["a"], ["b"], ["a"])
  r.messages[2].content.push(imageOf("u"))
  const s = sent(r)
  expect(shown(s)).toBe("aub")
  expect(s.currentMessage.userInputMessage.content).toContain("- an earlier message\n")
})

test("what a dropped image leaves is said in full once (#3138)", () => {
  const s = JSON.stringify(sent(steps(["a"], ["b"], ["c"], ["d"], ["e"])))
  expect(s.split("open all of them in the same step").length).toBe(2)
  expect(s.split("no longer attached").length).toBe(5)
})

// #3179: Kiro shows a turn's calls and results sorted by id and leaves the
// images in the order they were sent, so call_f, call_c, call_a had each image
// taken for another file's.
const parallelReads = (...turns) => ({
  model: "claude-sonnet-5.6",
  tools: openCodeRead().tools,
  messages: [
    { role: "user", content: [{ type: "text", text: "read" }] },
    ...turns.flatMap(({ calls, results = calls, image = true }) => [
      { role: "assistant", content: calls.map((id) => ({ type: "tool_use", id, name: "Read", input: { file_path: `/${id}.png` } })) },
      { role: "user", content: results.map((id) => ({ type: "tool_result", tool_use_id: id, content: image ? [imageOf(id)] : `text of ${id}` })) },
    ]),
  ],
})
// turnsOf is each turn as Kiro shows it: the files its calls name and its
// results' ids, both sorted by id, and whose images follow, in their order
const turnsOf = (s) => {
  const all = [...s.history, s.currentMessage]
  const byId = (a, b) => (a.toolUseId < b.toolUseId ? -1 : 1)
  return all.flatMap((e, i) => {
    const uses = e.assistantResponseMessage?.toolUses
    if (!uses) return []
    const u = all[i + 1].userInputMessage
    const results = u.userInputMessageContext.toolResults
    expect(results.map((r) => r.toolUseId).toSorted()).toEqual(uses.map((c) => c.toolUseId).toSorted())
    return [{
      ids: uses.map((c) => c.toolUseId),
      files: uses.toSorted(byId).map((c) => c.input.file_path.slice(1, -4)),
      images: (u.images ?? []).map((i) => Buffer.from(i.source.bytes, "base64").toString().slice(6)),
    }]
  })
}

test("images of parallel calls follow the calls as Kiro sorts them (#3179)", () => {
  const [t] = turnsOf(sent(parallelReads({ calls: ["call_f", "call_c", "call_a"] })))
  expect(t.files).toEqual(["call_f", "call_c", "call_a"])
  expect(t.images).toEqual(t.files)
})

test("images follow the calls when the results came back in another order", () => {
  const [t] = turnsOf(sent(parallelReads({ calls: ["call_a", "call_b", "call_c"], results: ["call_c", "call_a", "call_b"] })))
  expect(t.ids).toEqual(["call_a", "call_b", "call_c"]) // they sort as issued: not renamed
  expect(t.files).toEqual(["call_a", "call_b", "call_c"])
  expect(t.images).toEqual(t.files)
})

test("the images' order holds however Kiro sorts capitals", () => {
  const [t] = turnsOf(sent(parallelReads({ calls: ["call_B", "call_a", "call_C"] })))
  expect(t.ids.toSorted()).toEqual(t.ids)
  expect(t.ids.toSorted((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))).toEqual(t.ids)
})

test("a turn's ids stay in it: another turn with the same ids keeps its own results", () => {
  const ids = ["call_2", "call_1"]
  const ts = turnsOf(sent(parallelReads({ calls: ids, image: false }, { calls: ids }, { calls: ids, image: false })))
  expect(ts[0].ids).toEqual(ids) // no image: sent as it was
  expect(ts[1].images).toEqual(ids)
  expect(ts[2].ids).toEqual(ids)
})

test("a turn's ids are the same once earlier turns are dropped", () => {
  const older = { calls: ["call_z", "call_y"] }
  const turn = { calls: ["call_f", "call_c"] }
  expect(turnsOf(sent(parallelReads(older, turn))).at(-1).ids).toEqual(turnsOf(sent(parallelReads(turn)))[0].ids)
})

test("a renamed id is still one Kiro takes, and an image no result holds stays where it was", () => {
  const long = ["b", "a"].map((c) => "x".repeat(63) + c)
  const r = parallelReads({ calls: long })
  r.messages.at(-1).content.splice(1, 0, imageOf("mine"))
  const [t] = turnsOf(sent(r))
  for (const id of t.ids) expect(id).toMatch(/^[a-zA-Z0-9_.:-]{1,64}$/)
  expect(t.images).toEqual([long[0], "mine", long[1]])
})
