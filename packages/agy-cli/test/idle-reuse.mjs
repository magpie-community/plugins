// tmr11235 on X (12-04): four requests at a time to Gemini through agy-cli
// on a 4-core server, and seven agy processes of ~750MB each. The bridge
// kept an agy per conversation for ten minutes, and every new conversation
// (an agent's title or side request among them) started one, whose backend
// boots on its first session. Measured with real agy 1.5.23 against a fake
// Gemini endpoint: 3 rounds of 4 conversations left 13 agy running. A new
// conversation now opens its session in the agy of one gone quiet, and no
// more than maxIdle() quiet ones are kept.
//
// bun test ./idle-reuse.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const QUIET = 60_000

async function withKit(options, fn) {
  const kit = await createBridgeKit({ sessionClose: true, sessionResume: true, ...options })
  kit.defaultPrompt = async (agent) => {
    await agent.text("done")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

// an agent's conversation: streamed, with tools, its own opening
const opening = (user, tools) => baseBody({
  metadata: { user_id: user },
  messages: [{ role: "user", content: `task of ${user}` }],
  ...(tools ? { tools } : {}),
})

async function send(kit, body) {
  const reply = await readSse(await kit.request(body))
  assert.equal(reply.stopReason, "end_turn")
  return reply
}

const sessionSpawns = (kit) => kit.acpLog.filter((entry) => entry.method === "session/new").map((entry) => entry.spawn)
const live = (kit) => kit.acpSpawns.filter((spawn) => kit.children.has(spawn.child)).length

test("a new conversation opens its session in the agy of one gone quiet", async () => {
  await withKit({}, async (kit) => {
    await send(kit, opening("a"))
    kit.clock.advance(QUIET)
    await send(kit, opening("b"))
    // old code: [0, 1], an agy started for each conversation
    assert.deepEqual(sessionSpawns(kit), [0, 0])
    assert.equal(kit.acpSpawns.length, 1)
    const closed = kit.acpLog.filter((entry) => entry.method === "session/close").map((entry) => entry.params.sessionId)
    assert.deepEqual(closed, ["fake-session-1"])
  })
})

test("one not quiet long enough, or still answering, is not taken", async () => {
  await withKit({}, async (kit) => {
    await send(kit, opening("a"))
    kit.clock.advance(QUIET - 1000)
    await send(kit, opening("b"))
    assert.deepEqual(sessionSpawns(kit), [0, 1])
    // c answers for longer than a conversation needs to be quiet
    let release
    const held = new Promise((resolve) => { release = resolve })
    kit.prompts[2] = async (agent) => {
      await held
      await agent.text("done")
      return { stopReason: "end_turn" }
    }
    const c = send(kit, opening("c"))
    while (kit.promptSerial < 3) await new Promise((resolve) => setTimeout(resolve, 5))
    kit.clock.advance(QUIET)
    // a and b are quiet: d takes the longer quiet one (a's), never c's
    await send(kit, opening("d"))
    release()
    await c
    assert.deepEqual(sessionSpawns(kit), [0, 1, 2, 0])
  })
})

test("the quiet conversation's follow-up resumes its own session, in a folder of its own", async () => {
  await withKit({}, async (kit) => {
    const a = opening("a")
    const reply = await send(kit, a)
    kit.clock.advance(QUIET)
    await send(kit, opening("b"))
    const followUp = await send(kit, {
      ...a,
      messages: [...a.messages, { role: "assistant", content: reply.content }, { role: "user", content: "go on" }],
    })
    assert.equal(followUp.content.find((block) => block.type === "text")?.text, "done")
    const resumed = kit.acpLog.filter((entry) => entry.method === "session/resume")
    assert.equal(resumed.length, 1)
    assert.equal(resumed[0].params.sessionId, "fake-session-1")
    // b's agy keeps its folder; a goes on in another
    assert.equal(resumed[0].spawn, 1)
    assert.notEqual(resumed[0].params.cwd, kit.acpSpawns[0].cwd)
    // its history was not sent again: only the new message
    const prompts = kit.acpLog.filter((entry) => entry.method === "session/prompt")
    const last = JSON.stringify(prompts.at(-1).params.prompt)
    assert.match(last, /go on/)
    assert.doesNotMatch(last, /task of a/)
  })
})

// an agy that lists the tools once, when it starts, and again only on the
// bridge's tools_changed, so the new conversation's tools reach it only
// when the bridge announces them
const listOnce = () => {
  const seen = new Set()
  return (env) => !seen.has(env.AGY_BRIDGE_TOKEN) && !!seen.add(env.AGY_BRIDGE_TOKEN)
}

test("another conversation's tools are listed to agy again", async () => {
  await withKit({ listTools: listOnce() }, async (kit) => {
    await send(kit, opening("a"))
    kit.clock.advance(QUIET)
    const tools = [{ name: "Grep", description: "search files", input_schema: { type: "object", properties: { pattern: { type: "string" } } } }]
    await send(kit, opening("b", tools))
    assert.equal(kit.acpSpawns.length, 1)
    // listed again after a's, with b's tools
    const listed = kit.listings.at(-1).tools
    assert.ok(listed.some((name) => /Grep/.test(name)), listed.join(","))
    assert.ok(!listed.some((name) => /Read/.test(name)), listed.join(","))
  })
})

test("no more than AGY_BRIDGE_MAX_IDLE quiet agy are kept", async () => {
  await withKit({ env: { AGY_BRIDGE_MAX_IDLE: "1" } }, async (kit) => {
    // four conversations at once: four agy
    await Promise.all(["a", "b", "c", "d"].map((user) => send(kit, opening(user))))
    assert.equal(live(kit), 4)
    kit.clock.advance(QUIET)
    // the next new one: three quiet agy go (their sessions parked), one is taken
    await send(kit, opening("e"))
    assert.equal(kit.acpSpawns.length, 4)
    assert.equal(live(kit), 1)
  })
})

test("AGY_BRIDGE_IDLE_REUSE=0 starts an agy for each new conversation", async () => {
  await withKit({ env: { AGY_BRIDGE_IDLE_REUSE: "0" } }, async (kit) => {
    await send(kit, opening("a"))
    kit.clock.advance(QUIET)
    await send(kit, opening("b"))
    assert.deepEqual(sessionSpawns(kit), [0, 1])
  })
})
