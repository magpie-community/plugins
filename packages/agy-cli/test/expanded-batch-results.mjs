// NewMax, a Claude Code harness, expands the batch tool calls it lists
// (newmax_read_files, newmax_write_files, …) into the native calls it runs
// before it records the assistant message: the first keeps the bridge's id
// and the bridge's call becomes that native tool, each later one gets the
// same id with "_<kind>_<n>" appended (toolu_…, toolu_…_read_1, …). The
// bridge made one call, so the appended ids' results matched nothing and the
// turn ended in 409 "some tool results do not belong to the active response".
//
// Run: node --experimental-vm-modules --test test/expanded-batch-results.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const BATCH_TOOL = {
  name: "newmax_read_files",
  description: "Read 2–4 independent text files as native Read calls.",
  input_schema: {
    type: "object",
    properties: {
      reads: {
        type: "array",
        items: {
          type: "object",
          properties: { file_path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } },
          required: ["file_path"],
        },
      },
    },
    required: ["reads"],
  },
}

const READS = [
  { file_path: "/repo/a.txt" },
  { file_path: "/repo/b.txt" },
  { file_path: "/repo/c.txt" },
]

async function withKit(fn) {
  const kit = await createBridgeKit({})
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

function promptText(agent) {
  return (agent.prompt || []).map((part) => (part.type === "text" ? part.text : "")).join("")
}

function script(kit) {
  kit.toolReplies = []
  kit.defaultPrompt = async (agent) => {
    const text = promptText(agent)
    const current = text.includes("<current_turn>") ? text.slice(text.lastIndexOf("<current_turn>")) : text
    if (current.includes("BATCH")) {
      const reply = await agent.tool("newmax_read_files", { reads: READS })
      kit.toolReplies.push(reply)
      await agent.text("after the batch")
      return { stopReason: "end_turn" }
    }
    await agent.text("answer")
    return { stopReason: "end_turn" }
  }
}

// The assistant message and the results as NewMax records them: the batch
// call expanded into the native calls it ran, in order.
function expandedRound(body, id, results) {
  const uses = READS.map((read, index) => ({
    type: "tool_use",
    id: index === 0 ? id : `${id}_read_${index}`,
    name: "Read",
    input: { ...read, limit: 500 },
  }))
  return {
    ...body,
    messages: [
      ...body.messages,
      { role: "assistant", content: uses },
      {
        role: "user",
        content: uses.map((use, index) => ({ type: "tool_result", tool_use_id: use.id, content: results[index] })),
      },
    ],
  }
}

async function firstBatch(kit, metadata) {
  const body = baseBody({
    metadata: { user_id: metadata },
    tools: [BATCH_TOOL],
    messages: [{ role: "user", content: "BATCH start" }],
  })
  const first = await readSse(await kit.request(body))
  assert.equal(first.stopReason, "tool_use")
  const use = first.content.find((block) => block.type === "tool_use")
  assert.equal(use.name, "newmax_read_files")
  return { body, use }
}

async function bodyOf(response) {
  return response.status === 200 ? "" : await response.text()
}

test("an expanded batch round is answered, not 409", async () => {
  await withKit(async (kit) => {
    script(kit)
    const { body, use } = await firstBatch(kit, "expanded-batch")
    const response = await kit.request(expandedRound(body, use.id, ["A", "B", "C"]))
    assert.equal(response.status, 200, await bodyOf(response))
    const parsed = await readSse(response)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(parsed.content.find((block) => block.type === "text")?.text, "after the batch")
    // the one call agy made got one result, its three reads joined in order
    const reply = kit.toolReplies.at(-1)
    const text = JSON.stringify(reply?.result ?? reply)
    for (const part of ["A", "B", "C"]) assert.ok(text.includes(part), `the joined result is missing ${part}: ${text}`)
    // the round was the session's own: no new agy process
    assert.equal(kit.acpSpawns.length, 1, "the expanded round was replayed into a new session")
  })
})

// A window that already hit the 409 keeps the expanded round in its history.
// The bridge has no live call for it any more, so the round is not folded; the
// next message still goes through instead of the old ids failing the request.
test("a window whose expanded round is already in its history goes on", async () => {
  await withKit(async (kit) => {
    script(kit)
    const body = baseBody({
      metadata: { user_id: "expanded-history" },
      tools: [BATCH_TOOL],
      messages: [{ role: "user", content: "an old window" }],
    })
    const old = expandedRound(body, "toolu_0123456789abcdef01234567", ["A", "B", "C"])
    old.messages.push({ role: "user", content: "next question" })
    const response = await kit.request(old)
    assert.equal(response.status, 200, await bodyOf(response))
    const parsed = await readSse(response)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(parsed.content.find((block) => block.type === "text")?.text, "answer")
  })
})

// A round of two independent reads the client itself made (both ids its own)
// is not the bridge's call to fold: it stays as it is and is replayed.
test("a client round of its own is left alone", async () => {
  await withKit(async (kit) => {
    script(kit)
    const body = baseBody({ metadata: { user_id: "own-round" }, tools: [BATCH_TOOL], messages: [{ role: "user", content: "start" }] })
    const round = {
      ...body,
      messages: [
        ...body.messages,
        { role: "assistant", content: [
          { type: "tool_use", id: "toolu_0123456789abcdef01234567", name: "Read", input: { file_path: "/x" } },
          { type: "tool_use", id: "toolu_0123456789abcdef01234567_read_1", name: "Read", input: { file_path: "/y" } },
        ] },
        { role: "user", content: [
          { type: "tool_result", tool_use_id: "toolu_0123456789abcdef01234567", content: "X" },
          { type: "tool_result", tool_use_id: "toolu_0123456789abcdef01234567_read_1", content: "Y" },
        ] },
      ],
    }
    const response = await kit.request(round)
    assert.equal(response.status, 200, await bodyOf(response))
    const parsed = await readSse(response)
    assert.equal(parsed.stopReason, "end_turn")
    assert.equal(parsed.content.find((block) => block.type === "text")?.text, "answer")
    assert.equal(kit.acpSpawns.length, 1)
  })
})
