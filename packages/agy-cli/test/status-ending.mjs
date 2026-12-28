// plugins#1416: when every retry of a model call fails, agy (1.5.22) writes
// its status notice, "⚠ <STATUS> (code N): <Google's words>", as the
// reply's last line and ends the turn on end_turn. Only one exact 429
// wording was known, so any other went to the client as the model's text,
// a 200: no rest, no failover, and the 429's reset reached only the reader.
// The fixtures are the reporters' own lines: solarwind0's region 400 and
// saiswj's 429 with Google's varying words.

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, continueWithToolResults, createBridgeKit, readSse } from "./testkit.mjs"

const TEST_TIMEOUT = 120_000

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

function markerAgent(kit, chunks) {
  kit.defaultPrompt = async (agent) => {
    for (const chunk of chunks) await agent.text(chunk)
    return { stopReason: "end_turn" }
  }
}

function replyText(parsed) {
  return parsed.content.filter((block) => block.type === "text").map((block) => block.text).join("")
}

function sseError(text) {
  const line = text.split("\n").findLast((item) => item.startsWith("data:"))
  return JSON.parse(line.slice(5)).error
}

// saiswj (#1416, agy 1.5.22): Google's words after the colon, not the one
// 429 wording the bridge knew
const EXHAUSTED_LINE = "⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 2h7m3s."
const EXHAUSTED = "\n" + EXHAUSTED_LINE + "\n"
const EXHAUSTED_RESET = 2 * 3600 + 7 * 60 + 3
// solarwind0 (#1416): the region refusal behind a VPN
const REGION_LINE = "⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use."
const REGION = "\n" + REGION_LINE + "\n"

test("#1416: agy's 429 notice with Google's own words fails a streamed turn as a rate limit with its reset", { timeout: TEST_TIMEOUT }, async () => {
  for (const chunks of [
    [EXHAUSTED],
    [EXHAUSTED_LINE],
    // split inside the status, the code, and Google's words
    [EXHAUSTED.slice(0, 9), EXHAUSTED.slice(9, 29), EXHAUSTED.slice(29, 60), EXHAUSTED.slice(60)],
    ["\n⚠", " RESOURCE_EXHAUSTED (code 4", "29): You have exhausted your capacity on this model. Your quota will reset after 2h7m3s.", "\n"],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const response = await kit.request(baseBody({ metadata: { user_id: "status-429" },
        messages: [{ role: "user", content: "hello" }] }))
      const text = await response.text()
      const error = sseError(text)
      assert.equal(error?.type, "rate_limit_error", text)
      assert.match(error.message, /quota or rate limit reached: RESOURCE_EXHAUSTED \(code 429\): You have exhausted your capacity on this model\. Your quota will reset after 2h7m3s\./)
      assert.equal(error.resets_in_seconds, EXHAUSTED_RESET)
      assert.ok(!text.includes("⚠"), "no notice reaches the client")
      assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
    })
  }
})

test("#1416: agy's 429 notice fails a non-stream request as an HTTP 429 with Retry-After", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, [EXHAUSTED])
    const response = await kit.request(baseBody({ metadata: { user_id: "status-429-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 429)
    assert.equal(response.headers.get("retry-after"), String(EXHAUSTED_RESET))
    assert.equal(body.error.type, "rate_limit_error")
    assert.equal(body.error.resets_in_seconds, EXHAUSTED_RESET)
    assert.match(body.error.message, /You have exhausted your capacity on this model\./)
  })
  // a 429 that names no reset is still a 429, with no Retry-After made up
  await withKit({}, async (kit) => {
    markerAgent(kit, ["\n⚠ RESOURCE_EXHAUSTED (code 429): Quota exceeded for aiplatform.googleapis.com/generate_content_requests_per_minute.\n"])
    const response = await kit.request(baseBody({ metadata: { user_id: "status-429-noreset" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 429)
    assert.equal(response.headers.get("retry-after"), null)
    assert.equal(body.error.type, "rate_limit_error")
    assert.equal(body.error.resets_in_seconds, undefined)
  })
})

test("#1416: the 429 notice after a client tool call fails that response, not the one before", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.tool("Read", { path: "/a" })
      await agent.text(EXHAUSTED)
      return { stopReason: "end_turn" }
    }
    const body = baseBody({ metadata: { user_id: "status-429-tool" },
      messages: [{ role: "user", content: "read /a" }] })
    const first = await readSse(await kit.request(body))
    assert.equal(first.stopReason, "tool_use")
    const response = await kit.request({ ...continueWithToolResults(body, first, () => "contents of a"), stream: false })
    const reply = await response.json()
    assert.equal(response.status, 429)
    assert.equal(response.headers.get("retry-after"), String(EXHAUSTED_RESET))
    assert.equal(reply.error.type, "rate_limit_error")
  })
})

test("#1416: agy's region notice fails the turn as Google's 400, streamed and not", { timeout: TEST_TIMEOUT }, async () => {
  for (const chunks of [[REGION], [REGION.slice(0, 15), REGION.slice(15)], [REGION_LINE]]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const text = await (await kit.request(baseBody({ metadata: { user_id: "status-400" },
        messages: [{ role: "user", content: "hello" }] }))).text()
      const error = sseError(text)
      assert.equal(error?.type, "invalid_request_error", text)
      assert.equal(error.status, 400)
      assert.match(error.message, /FAILED_PRECONDITION \(code 400\): User location is not supported for the API use\./)
      assert.match(error.message, /a VPN or proxy in a region Google serves, or turn off one that puts you in a region it doesn't/)
      assert.ok(!text.includes("⚠"), "no notice reaches the client")
      assert.ok(!text.includes("text_delta"), "nothing of it went as the reply")
    })
  }
  await withKit({}, async (kit) => {
    markerAgent(kit, [REGION])
    const response = await kit.request(baseBody({ metadata: { user_id: "status-400-json" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 400)
    assert.equal(body.error.type, "invalid_request_error")
    assert.match(body.error.message, /User location is not supported for the API use\./)
  })
})

test("#1416: other status notices fail as the status their code names", { timeout: TEST_TIMEOUT }, async () => {
  for (const [line, status, type] of [
    ["⚠ INTERNAL (code 500): Internal error encountered.", 500, "api_error"],
    ["⚠ UNAVAILABLE (code 503): The service is currently unavailable.", 503, "overloaded_error"],
    ["⚠ NOT_FOUND (code 404): Requested entity was not found.", 404, "not_found_error"],
    ["⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.", 400, "invalid_request_error"],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, ["\n" + line + "\n"])
      const response = await kit.request(baseBody({ metadata: { user_id: "status-other" },
        messages: [{ role: "user", content: "hello" }], stream: false }))
      const body = await response.json()
      assert.equal(response.status, status, line)
      assert.equal(body.error.type, type, line)
      assert.ok(body.error.message.includes(line.slice(2)), body.error.message)
    })
  }
})

test("#1416: words the model wrote before agy's notice stay, and the turn still fails", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, ["Let me look", EXHAUSTED.slice(0, 30), EXHAUSTED.slice(30)])
    const text = await (await kit.request(baseBody({ metadata: { user_id: "status-after-text" },
      messages: [{ role: "user", content: "hello" }] }))).text()
    assert.equal(replyText(await readSse(new Response(text))), "Let me look")
    assert.equal(sseError(text).type, "rate_limit_error")
  })
})

test("#1416: the model quoting a status notice, mid-line or with more after it, keeps its reply", { timeout: TEST_TIMEOUT }, async () => {
  for (const chunks of [
    // mid-line
    ["agy prints `⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.` behind a VPN."],
    // a line of its own, with the model's text after it
    ["agy ended with\n⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted", " your capacity on this model.\nThat line is agy's, not mine."],
    ["The log said:\n\n", REGION_LINE, "\n\nso the region is the cause."],
    // not a status: no code, or a code that isn't three digits
    ["\n⚠ NOTE: RESOURCE_EXHAUSTED is a gRPC status.\n"],
    ["\n⚠ RESOURCE_EXHAUSTED (code 4290): not a status line\n"],
  ]) {
    await withKit({}, async (kit) => {
      markerAgent(kit, chunks)
      const parsed = await readSse(await kit.request(baseBody({ metadata: { user_id: "status-quoted" },
        messages: [{ role: "user", content: "what did agy print?" }] })))
      assert.equal(parsed.error, null, JSON.stringify(chunks))
      assert.equal(parsed.stopReason, "end_turn")
      assert.equal(replyText(parsed), chunks.join(""))
    })
  }
})

test("#1416: agy's Individual quota reached ending passes its reset on as Retry-After too", { timeout: TEST_TIMEOUT }, async () => {
  await withKit({}, async (kit) => {
    markerAgent(kit, ["\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s.\n"])
    const response = await kit.request(baseBody({ metadata: { user_id: "quota-reset" },
      messages: [{ role: "user", content: "hello" }], stream: false }))
    const body = await response.json()
    assert.equal(response.status, 429)
    assert.equal(response.headers.get("retry-after"), String(3600 + 18 * 60 + 40))
    assert.equal(body.error.resets_in_seconds, 3600 + 18 * 60 + 40)
  })
})
