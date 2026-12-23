// GoldenLoaf12h on X: a long Codex conversation of screenshots failed every
// turn with agy's "Invalid prompt: prompt[21]: total inline media exceeds
// 30MB limit". A turn that starts a new session replays the conversation,
// and every earlier screenshot went in it inline, so once their sum was over
// agy's limit each later request was turned away the same. A prompt now
// carries the newest message's images whole and only the newest few earlier
// ones (as agy-tui does), well within the limit, each older one a note.
//
// The fake agy turns a prompt away as agy 1.6.0 does: by the sum of its
// images' decoded bytes, against 30 MiB, naming the image where it went
// over (checked with the real agy: 30,402,988 decoded bytes went,
// 32,001,208 were turned away).

import { test } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const TEST_TIMEOUT = 120_000
const MiB = 1024 * 1024
const NOTE = "[an earlier image, not attached again]"
// what magpie's gateway asks another account or member after
// (internal/gateway/fallback.go: quotaWords, unservedWords)
const RETRY_WORDS = /quota|insufficient|balance|credit|billing|exceeded|rate.?limit|usage.?limit|limit.?reached|too many requests|overloaded/i

// a PNG-headed image of `bytes` decoded bytes (a multiple of 3: no padding),
// each one different
function png(bytes) {
  const buf = Buffer.alloc(bytes - (bytes % 3))
  crypto.randomFillSync(buf)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf)
  return buf.toString("base64")
}
const decoded = (data) => Buffer.byteLength(data, "base64")
const image = (data) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } })
const text = (value) => ({ type: "text", text: value })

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
const mediaOf = (prompt) => imagesIn(prompt).reduce((sum, data) => sum + decoded(data), 0)

// agy, turning a prompt away by its images' decoded sum over `limitMB` MiB
function agy(kit, { limitMB = 30, reply = "looks fine" } = {}) {
  kit.defaultPrompt = async (agent) => {
    let sum = 0
    for (const [index, part] of agent.prompt.entries()) {
      if (part.type !== "image") continue
      sum += decoded(part.data)
      if (sum > limitMB * MiB) throw new Error(`Invalid prompt: prompt[${index}]: total inline media exceeds ${limitMB}MB limit`)
    }
    if (textOf(agent.prompt).endsWith("[This message continues in the next one.]")) {
      await agent.waitCancel()
      return { stopReason: "cancelled" }
    }
    await agent.text(reply)
    return { stopReason: "end_turn" }
  }
}

function sseError(body) {
  const line = body.split("\n").findLast((item) => item.startsWith("data:"))
  return JSON.parse(line.slice(5)).error
}

// the reporter's shape: a Codex conversation, a screenshot every turn
function conversation(shots, current, { pad = 0 } = {}) {
  const messages = []
  shots.forEach((shot, n) => {
    messages.push({ role: "user", content: [text(`screenshot ${n + 1}` + (n === 1 && pad ? " " + "x".repeat(pad) : "")), image(shot)] })
    messages.push({ role: "assistant", content: [text(`I see screenshot ${n + 1}`)] })
  })
  messages.push({ role: "user", content: [text("and this one?"), ...current.map(image)] })
  return messages
}

test("GoldenLoaf12h: a conversation whose screenshots add up to over 30 MiB replays the newest few, and the turn goes", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit)
    // 9 earlier screenshots of 3.6 MiB (32.4 MiB) and the turn's own
    const shots = Array.from({ length: 9 }, () => png(Math.round(3.6 * MiB)))
    const mine = png(2 * MiB)
    const body = baseBody({ stream: false, metadata: { user_id: "media-limit-replay" }, messages: conversation(shots, [mine]) })
    const response = await kit.request(body)
    const json = await response.json()
    assert.equal(response.status, 200, JSON.stringify(json).slice(0, 2000))
    const sent = promptsSent(kit)
    assert.equal(sent.length, 1)
    const prompt = sent[0]
    // the turn's image, and of the earlier ones only the newest that fit
    // 4 MiB (one 3.6 MiB screenshot)
    assert.deepEqual(imagesIn(prompt), [shots[8], mine])
    assert.ok(mediaOf(prompt) <= 24 * MiB, `${mediaOf(prompt)} bytes of images`)
    assert.equal(textOf(prompt).split(NOTE).length - 1, 8, "a note for each screenshot left out")
    assert.doesNotMatch(textOf(prompt), /magpie/i)
  })
})

test("small earlier screenshots: the newest three go again, older ones as a note", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit)
    const shots = Array.from({ length: 6 }, () => png(300 * 1024))
    const mine = [png(100 * 1024), png(100 * 1024)]
    const body = baseBody({ stream: false, metadata: { user_id: "media-limit-few" }, messages: conversation(shots, mine) })
    const response = await kit.request(body)
    assert.equal(response.status, 200, await response.clone().text())
    const prompt = promptsSent(kit)[0]
    assert.deepEqual(imagesIn(prompt), [shots[3], shots[4], shots[5], ...mine])
    assert.equal(textOf(prompt).split(NOTE).length - 1, 3)
    // in their place, in order: the notes come before the screenshots kept
    const at = (data) => prompt.findIndex((part) => part.data === data)
    const noteAt = prompt.findLastIndex((part) => part.type === "text" && part.text.includes(NOTE))
    assert.ok(noteAt < at(shots[3]))
  })
})

test("a replay over several prompts keeps the newest earlier screenshots, every prompt within the limit", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({ agentVersion: "1.5.19" }, async (kit) => {
    agy(kit, { reply: "FINAL ANSWER" })
    const shots = Array.from({ length: 9 }, () => png(Math.round(3.6 * MiB)))
    const mine = png(MiB)
    const body = baseBody({ metadata: { user_id: "media-limit-seeded" }, messages: conversation(shots, [mine], { pad: 200 * 1024 }) })
    const reply = await readSse(await kit.request(body))
    assert.ok(!reply.error, JSON.stringify(reply.error))
    assert.equal(reply.content.map((block) => block.text).join(""), "FINAL ANSWER")
    const sent = promptsSent(kit)
    assert.ok(sent.length >= 2, `a replay over several prompts, not ${sent.length}`)
    assert.deepEqual(imagesIn(sent.flat()), [shots[8], mine])
    assert.ok(mediaOf(sent.flat()) <= 24 * MiB)
  })
})

test("the turn's own images over 30 MiB: refused before anything goes, naming the largest", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit)
    const mine = [png(8 * MiB), png(12 * MiB), png(6 * MiB), png(6 * MiB)]
    const body = baseBody({ stream: false, metadata: { user_id: "media-limit-own" }, messages: conversation([png(MiB)], mine) })
    const response = await kit.request(body)
    const json = await response.json()
    assert.equal(response.status, 400, JSON.stringify(json).slice(0, 2000))
    assert.equal(response.headers.get("x-should-retry"), "false")
    assert.equal(json.error.type, "invalid_request_error")
    assert.match(json.error.message, /image 2 of 4 \(12\.0 MB\)/)
    assert.match(json.error.message, /fewer or smaller images/)
    assert.doesNotMatch(json.error.message, RETRY_WORDS)
    assert.equal(promptsSent(kit).length, 0, "nothing sent to agy")
  })
})

// GoldenLoaf12h again, right after Codex compacted the conversation: the
// request has no answer in it, only the user messages Codex kept (with
// their screenshots), its summary and the new message, all one user
// message as magpie hands them over (internal/gateway mergeTurns). It was
// refused before it went, "this message's images come to 32.0 MB … image
// 1 of 17 (13.8 MB)", and Codex asked again five times.
const SUMMARY = "Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:"

function compacted(kept, current) {
  const content = [text("<environment_context>\n  <cwd>C:\\work</cwd>\n</environment_context>")]
  kept.forEach((shot, n) => content.push(text(`screenshot ${n + 1}`), image(shot)))
  content.push(text(`${SUMMARY}\nWe were fixing the login page; screenshots 1 to ${kept.length} showed it.`))
  content.push(text("and now this one?"), ...current.map(image))
  return [{ role: "user", content }]
}

test("after a Codex compaction the kept screenshots are earlier ones, and the turn goes", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit)
    // the reporter's 17 images: 13.8 MiB first, 32 MiB in all
    const kept = [png(Math.round(13.8 * MiB)), ...Array.from({ length: 15 }, () => png(Math.round(1.1 * MiB)))]
    const mine = png(Math.round(1.7 * MiB))
    const body = baseBody({ stream: false, metadata: { user_id: "media-limit-compacted" }, messages: compacted(kept, [mine]) })
    const response = await kit.request(body)
    const json = await response.json()
    assert.equal(response.status, 200, JSON.stringify(json).slice(0, 2000))
    const prompt = promptsSent(kit)[0]
    // the new message's image, and the newest kept ones within 4 MiB
    assert.deepEqual(imagesIn(prompt), [kept[13], kept[14], kept[15], mine])
    assert.equal(textOf(prompt).split(NOTE).length - 1, 13, "a note for each screenshot left out")
    assert.ok(textOf(prompt).includes("We were fixing the login page"), "the summary goes")
    assert.ok(mediaOf(prompt) <= 24 * MiB, `${mediaOf(prompt)} bytes of images`)
  })
})

test("after a Codex compaction the new message's own images over 30 MiB are still refused before anything goes", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit)
    const mine = [png(12 * MiB), png(12 * MiB), png(8 * MiB)]
    const body = baseBody({ stream: false, metadata: { user_id: "media-limit-compacted-own" }, messages: compacted([png(MiB)], mine) })
    const response = await kit.request(body)
    const json = await response.json()
    assert.equal(response.status, 400, JSON.stringify(json).slice(0, 2000))
    assert.match(json.error.message, /image 1 of 3 \(12\.0 MB\)/)
    assert.equal(promptsSent(kit).length, 0, "nothing sent to agy")
  })
})

// The two below lower the limit the bridge keeps for this process: they
// come last.

test("agy naming a lower limit: the refusal says to send again, and the next request leaves out more", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit, { limitMB: 5 })
    const shots = Array.from({ length: 3 }, () => png(1200 * 1024))
    const mine = png(2 * MiB)
    const body = baseBody({ stream: false, metadata: { user_id: "media-limit-lower" }, messages: conversation(shots, [mine]) })
    const first = await kit.request(body)
    const json = await first.json()
    assert.equal(first.status, 400, JSON.stringify(json).slice(0, 2000))
    assert.equal(first.headers.get("x-should-retry"), "false")
    assert.match(json.error.message, /total inline media exceeds 5MB limit/)
    assert.match(json.error.message, /Send the request again to go on/)
    assert.doesNotMatch(json.error.message, /new conversation/)
    assert.doesNotMatch(json.error.message, RETRY_WORDS)

    const again = await kit.request(body)
    assert.equal(again.status, 200, await again.clone().text())
    const last = promptsSent(kit).at(-1)
    assert.ok(imagesIn(last).includes(mine))
    assert.ok(mediaOf(last) <= 4 * MiB, `${mediaOf(last)} bytes of images`)
    assert.ok(textOf(last).includes(NOTE))
  })
})

test("refused with only the turn's own images: start a new conversation is said, and then the request is refused before it goes", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    agy(kit, { limitMB: 3 })
    const mine = [png(2 * MiB), png(1.5 * MiB)]
    const body = baseBody({ stream: false, metadata: { user_id: "media-limit-only-own" }, messages: [{ role: "user", content: [text("these"), ...mine.map(image)] }] })
    const first = await kit.request(body)
    const json = await first.json()
    assert.equal(first.status, 400, JSON.stringify(json).slice(0, 2000))
    assert.match(json.error.message, /fewer or smaller images, or start a new conversation/)
    assert.equal(promptsSent(kit).length, 1)
    const again = await kit.request(body)
    const second = await again.json()
    assert.equal(again.status, 400)
    assert.match(second.error.message, /image 1 of 2 \(2\.0 MB\)/)
    assert.equal(promptsSent(kit).length, 1, "not sent again")
  })
})
