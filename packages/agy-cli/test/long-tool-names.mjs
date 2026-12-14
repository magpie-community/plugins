// plugins#2303 (seapawn1): agy names a client tool mcp_ide-tools_<name> to
// the model, and a function name holds 64 characters at most. agy left a
// tool whose name was longer than 50 out of the model's functions without a
// word: Claude Code's plugin MCP tools, mcp__plugin_<plugin>_<server>__<tool>,
// were missing. Such a tool is now listed under a name of 50 characters (a
// hash of the whole name, then its end), and every call, permission ask and
// tool_use goes back to the client under the client's own name.
//
// bun test ./long-tool-names.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

// the reporter's table: Claude Code with the public Claude Code Docs MCP
const QUERY_DOCS = "mcp__plugin_cc-docs_claude-code-docs__query_docs_filesystem_claude_code_docs"
const SEARCH_DOCS = "mcp__plugin_cc-docs_claude-code-docs__search_claude_code_docs"
const SET_MODE = "mcp__ccd_session_mgmt__set_session_permission_mode"
const SEARCH_TRANSCRIPTS = "mcp__ccd_session_mgmt__search_session_transcripts"
const PREFIX = "mcp_ide-tools_"
// what the two long ones are listed as: fixed, so a session started before
// an update and one after call a tool by the same name
const QUERY_DOCS_AGY = "tcde11bac___query_docs_filesystem_claude_code_docs"
const SEARCH_DOCS_AGY = "td9b954ff_laude-code-docs__search_claude_code_docs"

const tool = (name) => ({
  name,
  description: `${name}'s description`,
  input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
})
const TOOLS = [QUERY_DOCS, SEARCH_DOCS, SET_MODE, SEARCH_TRANSCRIPTS].map(tool)
const USAGE = { inputTokens: 10, outputTokens: 1 }

async function withKit(fn) {
  const kit = await createBridgeKit()
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

test("the reporter's names are their lengths", () => {
  assert.deepEqual([QUERY_DOCS, SEARCH_DOCS, SET_MODE, SEARCH_TRANSCRIPTS].map((name) => name.length), [76, 61, 50, 49])
})

test("every client tool is listed under a name agy can give the model, and only a long one is renamed", async () => {
  await withKit(async (kit) => {
    kit.prompts.push(async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: USAGE }
    })
    const parsed = await readSse(await kit.request(baseBody({ tools: TOOLS })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    const listed = kit.listings.at(-1).tools
    assert.deepEqual(listed, [QUERY_DOCS_AGY, SEARCH_DOCS_AGY, SET_MODE, SEARCH_TRANSCRIPTS])
    for (const name of listed) assert.ok((PREFIX + name).length <= 64, `${PREFIX}${name} is ${(PREFIX + name).length} characters`)
  })
})

test("a long-named tool the model calls is allowed and reaches the client under the client's name", async () => {
  await withKit(async (kit) => {
    let permission
    let reply
    kit.prompts.push(async (agent) => {
      // agy's own words for the call: the function name with its prefix
      permission = await agent.requestPermission({ toolCallId: "c1", title: PREFIX + QUERY_DOCS_AGY })
      reply = await agent.tool(QUERY_DOCS_AGY, { query: "hooks" })
      await agent.text("done")
      return { stopReason: "end_turn", usage: USAGE }
    })
    const body = baseBody({ tools: TOOLS })
    const first = await readSse(await kit.request(body))
    assert.equal(first.error, null, JSON.stringify(first.error))
    assert.equal(permission?.result?.outcome?.optionId, "allow")
    assert.equal(first.stopReason, "tool_use")
    const call = first.content.find((item) => item.type === "tool_use")
    assert.equal(call.name, QUERY_DOCS)
    assert.deepEqual(call.input, { query: "hooks" })

    const second = await readSse(await kit.request({
      ...body,
      messages: [
        ...body.messages,
        { role: "assistant", content: [call] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "Hooks run at…" }] },
      ],
    }))
    assert.equal(second.error, null, JSON.stringify(second.error))
    assert.equal(second.stopReason, "end_turn")
    assert.equal(reply?.result?.content?.[0]?.text, "Hooks run at…")
  })
})

test("a permission ask for a long name the client didn't declare is still denied", async () => {
  await withKit(async (kit) => {
    let permission
    kit.prompts.push(async (agent) => {
      permission = await agent.requestPermission({ toolCallId: "c1", title: PREFIX + QUERY_DOCS_AGY })
      await agent.text("ok")
      return { stopReason: "end_turn", usage: USAGE }
    })
    const parsed = await readSse(await kit.request(baseBody({ tools: [tool(SEARCH_DOCS)] })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.equal(permission?.result?.outcome?.optionId, "deny")
  })
})

test("an earlier call in the history is shown to the model under the name it calls", async () => {
  await withKit(async (kit) => {
    kit.prompts.push(async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: USAGE }
    })
    const body = baseBody({ tools: TOOLS })
    const parsed = await readSse(await kit.request({
      ...body,
      messages: [
        ...body.messages,
        { role: "assistant", content: [{ type: "tool_use", id: "toolu_01earlier", name: SEARCH_DOCS, input: { query: "mcp" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_01earlier", content: "MCP servers…" }, { type: "text", text: "and hooks?" }] },
      ],
    }))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    const sent = JSON.stringify(kit.acpLog.filter((entry) => entry.method === "session/prompt").map((entry) => entry.params.prompt))
    assert.match(sent, new RegExp(`tool call ${SEARCH_DOCS_AGY} `))
    assert.ok(!sent.includes(SEARCH_DOCS), "the model was shown a name it has no function for")
  })
})
