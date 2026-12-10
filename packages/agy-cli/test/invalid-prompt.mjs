// plugins#2249 (Sor85): agy answers session/prompt with "Invalid prompt: …"
// when it can't take the prompt as sent, here an image its Go decoder can't
// read. That was a plain 502 the client and magpie asked again, and each try
// replayed the conversation, the same image in it, into a new session: 52 in
// 50 minutes. It is a 400 invalid_request_error no retry gets past, and the
// image is left out of later prompts, with a note in its place.
//
// The refusal is the reporter's own words, after the bridge's "agy
// session/prompt failed: " prefix; the image is a JPEG whose head is fine
// (FF D8 FF E1, an Exif APP1), as theirs was.

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const TEST_TIMEOUT = 120_000
const AGY_SAID = (n) => `Invalid prompt: prompt[${n}]: image: invalid image/jpeg payload: invalid or corrupt image/jpeg: invalid JPEG format: missing 0xff00 sequence`
const jpeg = (tail) => Buffer.concat([Buffer.from("ffd8ffe1001845786966000049492a00", "hex"), Buffer.from(tail)]).toString("base64")
const BAD = jpeg("progressive scans agy can't decode")
const GOOD = jpeg("a sticker agy reads")
const image = (data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })
const NOTE = /\[An image \(image\/jpeg\) was here; agy could not decode it, so it was left out\]/
// what magpie's gateway asks another account or member after
// (internal/gateway/fallback.go: quotaWords, unservedWords): none of it is
// in the message, or a 400 would be asked again elsewhere
const RETRY_WORDS = /quota|insufficient|balance|credit|billing|exceeded|rate.?limit|usage.?limit|limit.?reached|too many requests|overloaded|model.{0,80}(not (supported|accessible|available|found|enabled|allowed)|unsupported|does ?n[o']t exist|unknown|invalid)/i

async function withKit(options, fn) {
  const kit = await createBridgeKit({ promptImages: true, ...options })
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

const promptsSent = (kit) => kit.acpLog.filter((entry) => entry.method === "session/prompt").map((entry) => entry.params.prompt || [])
const imagesIn = (prompt) => prompt.filter((part) => part.type === "image").map((part) => part.data)
const textOf = (prompt) => prompt.filter((part) => part.type === "text").map((part) => part.text).join("")

// agy as Sor85's: any prompt carrying the bad image is turned away, naming
// it by its place in the prompt, or always as prompt[3] (the reporter's
// literal index) when `literal`
function agy(kit, { literal = false, said = AGY_SAID, reply = "a cat" } = {}) {
  kit.defaultPrompt = async (agent) => {
    const at = agent.prompt.findIndex((part) => part.type === "image" && part.data === BAD)
    if (at >= 0) throw new Error(said(literal ? 3 : at))
    if (textOf(agent.prompt).endsWith("[This message continues in the next one.]")) {
      await agent.waitCancel()
      return { stopReason: "cancelled" }
    }
    await agent.text(reply)
    return { stopReason: "end_turn" }
  }
}

function sseError(text) {
  const line = text.split("\n").findLast((item) => item.startsWith("data:"))
  return JSON.parse(line.slice(5)).error
}

test("#2249: agy's Invalid prompt for an image fails a streamed turn as a 400 no retry gets past, and the image is left out after", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit)
    const body = baseBody({ metadata: { user_id: "invalid-image-stream" },
      messages: [{ role: "user", content: [{ type: "text", text: "what is this sticker" }, image(BAD)] }] })
    const text = await (await kit.request(body)).text()
    const error = sseError(text)
    assert.equal(error?.type, "invalid_request_error", text)
    assert.equal(error.status, 400)
    assert.equal(error.noRetry, true)
    assert.ok(error.message.includes(`agy session/prompt failed: ${AGY_SAID(promptsSent(kit)[0].findIndex((part) => part.type === "image"))}`), error.message)
    assert.match(error.message, /left out, with a note in its place/)
    assert.doesNotMatch(error.message, RETRY_WORDS)
    assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")

    // sent again, the image is a note: the conversation goes on
    const again = await readSse(await kit.request(body))
    assert.ok(!again.error, JSON.stringify(again.error))
    assert.equal(again.content.map((block) => block.text).join(""), "a cat")
    const last = promptsSent(kit).at(-1)
    assert.deepEqual(imagesIn(last), [])
    assert.match(textOf(last), NOTE)
  })
})

test("#2249: the reporter's literal prompt[3] fails a non-stream request with 400 and x-should-retry false", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit, { literal: true })
    const body = baseBody({ stream: false, metadata: { user_id: "invalid-image-json" },
      messages: [{ role: "user", content: [{ type: "text", text: "what is this sticker" }, image(BAD)] }] })
    const response = await kit.request(body)
    const json = await response.json()
    assert.equal(response.status, 400, JSON.stringify(json))
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal(json.error.type, "invalid_request_error")
    assert.ok(json.error.message.includes(`agy session/prompt failed: ${AGY_SAID(3)}`), json.error.message)
    assert.doesNotMatch(json.error.message, RETRY_WORDS)
    // one prompt, no try of its own after it
    assert.equal(promptsSent(kit).length, 1)
  })
})

test("#2249: a conversation carrying the image in its history replays it as a note, and another image still goes", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit)
    const opening = { role: "user", content: [{ type: "text", text: "a sticker from the group" }, image(BAD)] }
    const first = await kit.request(baseBody({ stream: false, metadata: { user_id: "invalid-image-history" }, messages: [opening] }))
    assert.equal(first.status, 400, await first.text())
    // later messages of the same group chat, each in a new session (the
    // client's own history), the bad sticker still in it, and a good one
    const body = baseBody({ metadata: { user_id: "invalid-image-history-2" }, messages: [
      opening,
      { role: "assistant", content: [{ type: "text", text: "(no answer)" }] },
      { role: "user", content: [{ type: "text", text: "and this one" }, image(GOOD)] },
    ] })
    const reply = await readSse(await kit.request(body))
    assert.ok(!reply.error, JSON.stringify(reply.error))
    const sent = promptsSent(kit).slice(1).flat()
    assert.deepEqual(imagesIn(sent), [GOOD])
    assert.match(textOf(sent), NOTE)
  })
})

test("#2249: an image in a replay sent over several prompts is turned away the same, and left out after", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ agentVersion: "1.5.19" }, async (kit) => {
    agy(kit, { reply: "FINAL ANSWER" })
    const body = baseBody({ metadata: { user_id: "invalid-image-seeded" }, messages: [
      { role: "user", content: [{ type: "text", text: "a sticker" }, image(BAD)] },
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
      { role: "user", content: "a long paste " + "x".repeat(200 * 1024) },
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
      { role: "user", content: "what was the sticker" },
    ] })
    const text = await (await kit.request(body)).text()
    const error = sseError(text)
    assert.equal(error?.type, "invalid_request_error", text)
    assert.equal(error.status, 400)
    assert.ok(promptsSent(kit).length >= 1)
    const before = promptsSent(kit).length
    const again = await readSse(await kit.request(body))
    assert.ok(!again.error, JSON.stringify(again.error))
    assert.equal(again.content.map((block) => block.text).join(""), "FINAL ANSWER")
    const replay = promptsSent(kit).slice(before)
    assert.ok(replay.length >= 2, `a replay over several prompts, not ${replay.length}`)
    assert.deepEqual(imagesIn(replay.flat()), [])
    assert.match(textOf(replay.flat()), NOTE)
  })
})

test("#2249: an Invalid prompt that names no image is a 400 too, and nothing is left out", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    let refuse = true
    kit.defaultPrompt = async (agent) => {
      if (refuse) throw new Error("Invalid prompt: prompt[0]: resource file:///missing.txt: not found")
      await agent.text("fine")
      return { stopReason: "end_turn" }
    }
    const body = baseBody({ stream: false, metadata: { user_id: "invalid-prompt-other" },
      messages: [{ role: "user", content: [{ type: "text", text: "look" }, image(GOOD)] }] })
    const response = await kit.request(body)
    const json = await response.json()
    assert.equal(response.status, 400, JSON.stringify(json))
    assert.equal(json.error.type, "invalid_request_error")
    assert.match(json.error.message, /Sent again unchanged it is turned away again/)
    refuse = false
    const again = await kit.request(body)
    assert.equal(again.status, 200, await again.clone().text())
    assert.deepEqual(imagesIn(promptsSent(kit).at(-1)), [GOOD])
  })
})
