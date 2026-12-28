import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { READ_TOOL, baseBody, continueWithToolResults, createBridgeKit, readJson, readSse } from "./testkit.mjs"

const read = (file) => ({ name: "mcp_ide-tools_Read", args: { path: file, toolSummary: "Read a file" } })
const plan = {
  type: "PLANNER_RESPONSE", status: "DONE", step_index: 1, response_id: "g1",
  tool_calls: [read("/a"), read("/b")],
}
const timedPlan = { ...plan, response_id: undefined, created_at: "2026-01-01T00:00:00Z" }

function append(kit, sessionId, row) {
  const dir = path.join(kit.home, ".gemini", "antigravity-cli", "brain", sessionId, ".system_generated", "logs")
  fs.mkdirSync(dir, { recursive: true })
  fs.appendFileSync(path.join(dir, "transcript_full.jsonl"), JSON.stringify(row) + "\n")
}

function batchOption(enabled) {
  return { magpie: { option: (provider, key) => provider === "agy-cli" && key === "batch_tools" ? enabled() : undefined } }
}

async function withKit(run, pluginInput = batchOption(() => true)) {
  const kit = await createBridgeKit({ agentVersion: "1.6.4", pluginInput })
  try {
    await run(kit)
  } finally {
    await kit.dispose()
  }
}

// agy issues B only after it has received the real result of A.
function serialReads(kit, row = plan) {
  const replies = []
  kit.prompts.push(async (agent) => {
    if (row) append(kit, agent.sessionId, row)
    for (const file of ["/a", "/b"]) {
      const reply = await agent.tool("Read", { path: file })
      replies.push(reply.result.content[0].text)
    }
    await agent.text("done")
  })
  return replies
}

test("batch_tools defaults off and switches between turns in one live ACP session", async () => {
  let enabled = false
  const seen = []
  await withKit(async (kit) => {
    const option = kit.plugin.auth.options.find(o => o.key === "batch_tools")
    assert.equal(option?.default, false)
    assert.ok(option.confirm && option.confirms.zh)
    let body = baseBody()
    for (const [step, batch, next] of [[1, false, true], [5, true, false], [9, false, false]]) {
      const replies = serialReads(kit, { ...plan, step_index: step, response_id: "g" + step })
      const first = await readSse(await kit.request(body))
      assert.deepEqual(first.content.map(c => c.input.path), batch ? ["/a", "/b"] : ["/a"])
      // A switch while results are outstanding applies to the next turn.
      enabled = next
      body = continueWithToolResults(body, first, c => c.input.path)
      if (!batch) {
        const second = await readSse(await kit.request(body))
        assert.deepEqual(second.content.map(c => c.input.path), ["/b"])
        body = continueWithToolResults(body, second, c => c.input.path)
      }
      const final = await readSse(await kit.request(body))
      assert.equal(final.stopReason, "end_turn")
      assert.deepEqual(replies, ["/a", "/b"])
      body.messages.push({ role: "assistant", content: final.content }, { role: "user", content: "continue " + step })
    }
    assert.equal(kit.promptSerial, 3)
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal(kit.sessionSerial, 1)
    assert.deepEqual(seen, [false, true, false])
  }, batchOption(() => {
    seen.push(enabled)
    return enabled
  }))
})

for (const stream of [true, false]) {
  test(`serial reads share one response and match reversed results by id (stream=${stream})`, async () => {
    await withKit(async (kit) => {
      const replies = serialReads(kit)
      const body = baseBody({ stream })
      const parse = stream ? readSse : readJson
      const first = await parse(await kit.request(body))
      assert.equal(first.stopReason, "tool_use")
      assert.deepEqual(first.content.map(c => c.input), [{ path: "/a" }, { path: "/b" }])
      assert.notEqual(first.content[0].id, first.content[1].id)
      const next = continueWithToolResults(body, first, c => "result " + c.input.path)
      next.messages.at(-1).content.reverse()
      const done = await parse(await kit.request(next))
      assert.equal(done.stopReason, "end_turn")
      assert.deepEqual(replies, ["result /a", "result /b"])
      assert.equal(kit.promptSerial, 1)
      assert.equal(kit.turns[0].proc.historyInvalid, false)
    })
  })
}

test("a completed plan without response_id returns grep and three globs in one response", async () => {
  await withKit(async (kit) => {
    const calls = [["grep", "needle"], ["glob", "*.go"], ["glob", "*.ts"], ["glob", "*.js"]]
    const replies = []
    kit.prompts.push(async (agent) => {
      const tool_calls = calls.map(([name, pattern]) => ({ name: "mcp_ide-tools_" + name, args: { pattern } }))
      append(kit, agent.sessionId, { ...timedPlan, tool_calls })
      for (const [name, pattern] of calls) {
        const reply = await agent.tool(name, { pattern })
        replies.push(reply.result.content[0].text)
      }
      await agent.text("done")
    })
    const tools = ["grep", "glob"].map(name => ({ name, input_schema: { type: "object", properties: { pattern: { type: "string" } } } }))
    const body = baseBody({ tools })
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => [c.name, c.input.pattern]), calls)
    const next = continueWithToolResults(body, first, c => "result " + c.input.pattern)
    next.messages.at(-1).content.reverse()
    assert.equal((await readSse(await kit.request(next))).stopReason, "end_turn")
    assert.deepEqual(replies, calls.map(([, pattern]) => "result " + pattern))
    assert.equal(kit.promptSerial, 1)
    assert.equal(kit.turns[0].proc.historyInvalid, false)
  })
})

test("batches arbitrary client tool names and routes their results", async () => {
  await withKit(async (kit) => {
    // These are simulated client calls. The fixture only exchanges JSON.
    const calls = [["Read", "/a"], ["Bash", "/b"], ["custom_action", "/c"]]
    const replies = []
    kit.prompts.push(async (agent) => {
      const tool_calls = calls.map(([name, path]) => ({ name: "mcp_ide-tools_" + name, args: { path } }))
      append(kit, agent.sessionId, { ...plan, tool_calls })
      for (const [name, path] of calls) {
        const reply = await agent.tool(name, { path })
        replies.push(reply.result.content[0].text)
      }
      await agent.text("done")
    })
    const body = baseBody({ tools: calls.map(([name]) => ({ ...READ_TOOL, name })) })
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => [c.name, c.input.path]), calls)
    const next = continueWithToolResults(body, first, c => "result " + c.name)
    next.messages.at(-1).content.reverse()
    assert.equal((await readSse(await kit.request(next))).stopReason, "end_turn")
    assert.deepEqual(replies, calls.map(([name]) => "result " + name))
  })
})

const boardTool = {
  name: "read_board",
  input_schema: {
    type: "object", required: ["board", "toolSummary"],
    properties: { board: { type: "string" }, toolSummary: { type: "string" }, filter: { type: "object" } },
  },
}
const boardCall = (board, toolSummary, extra) => ({ name: "mcp_ide-tools_read_board", args: { board, toolSummary, ...extra } })

test("agy strips the declared toolSummary from both the first and later MCP calls", async () => {
  await withKit(async (kit) => {
    const calls = ["alpha", "beta", "gamma", "delta"].map(board => boardCall(board, "Read " + board))
    const replies = []
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, { ...timedPlan, tool_calls: calls })
      for (const { args } of calls) {
        const reply = await agent.tool("read_board", { board: args.board })
        replies.push(reply.result.content[0].text)
      }
      await agent.text("done")
    })
    const body = baseBody({ tools: [boardTool] })
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => c.input.board), calls.map(c => c.args.board))
    assert.deepEqual(first.content.slice(1).map(c => c.input), calls.slice(1).map(c => c.args))
    const next = continueWithToolResults(body, first, c => "result " + c.input.board)
    next.messages.at(-1).content.reverse()
    assert.equal((await readSse(await kit.request(next))).stopReason, "end_turn")
    assert.deepEqual(replies, calls.map(c => "result " + c.args.board))
    assert.equal(kit.promptSerial, 1)
    assert.equal(kit.turns[0].proc.historyInvalid, false)
  })
})

for (const [why, first, second, actual] of [
  ["only the summary distinguishes two calls", boardCall("a", "First"), boardCall("a", "Again"), { board: "a", toolSummary: "First" }],
  ["an explicit MCP summary conflicts", boardCall("a", "First"), boardCall("b", "Second"), { board: "a", toolSummary: "Changed" }],
  ["a nested summary differs", boardCall("a", "First", { filter: { toolSummary: "Original" } }),
    boardCall("b", "Second"), { board: "a", filter: { toolSummary: "Changed" } }],
]) {
  test(`a declared toolSummary keeps the plan separate when ${why}`, async () => {
    await withKit(async (kit) => {
      kit.prompts.push(async (agent) => {
        append(kit, agent.sessionId, { ...timedPlan, tool_calls: [first, second] })
        await agent.tool("read_board", actual)
        await agent.text("done")
      })
      const body = baseBody({ tools: [boardTool] })
      const reply = await readSse(await kit.request(body))
      assert.equal(reply.content.length, 1)
      assert.equal((await readSse(await kit.request(continueWithToolResults(body, reply)))).stopReason, "end_turn")
    })
  })
}

test("planned tools use original names and their arguments match real MCP conversions", async () => {
  const name = "mcp__plugin_cc-docs_claude-code-docs__query_docs_filesystem_claude_code_docs"
  const alias = "tcde11bac___query_docs_filesystem_claude_code_docs"
  const args = { ServerName: "test", ToolName: "lookup", Arguments: '{"key":"alpha"}' }
  const calls = [[alias, { query: "example" }], ["call_mcp_tool", args], ["run_command", { toolSummary: "Preview" }]]
  await withKit(async (kit) => {
    const replies = []
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, { ...plan, tool_calls: calls.map(([key, args]) => ({ name: "mcp_ide-tools_" + key, args })) })
      for (const [key, args] of calls) {
        const reply = await agent.tool(key, args)
        replies.push(reply.result.content[0].text)
      }
      await agent.text("done")
    })
    const body = baseBody({ tools: [
      { name, input_schema: { type: "object", properties: { query: { type: "string" } } } },
      { name: "call_mcp_tool", input_schema: { type: "object" } },
      { name: "run_command", input_schema: { type: "object", properties: { toolSummary: { type: "string" } } } },
    ] })
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => c.name), [name, "call_mcp_tool", "run_command"])
    assert.deepEqual(first.content[1].input.Arguments, { key: "alpha" })
    assert.equal(first.content[2].input.toolSummary, "Preview")
    const next = continueWithToolResults(body, first, c => c.name)
    assert.equal((await readSse(await kit.request(next))).stopReason, "end_turn")
    assert.deepEqual(replies, [name, "call_mcp_tool", "run_command"])
  })
})

const edit = { name: "mcp_ide-tools_Edit", args: { path: "/b" } }
async function unverifiableCallback(base, change) {
  await withKit(async (kit) => {
    let second
    kit.prompts.push(async (agent) => {
      const original = { ...base, tool_calls: [read("/a"), edit] }
      append(kit, agent.sessionId, original)
      await agent.tool("Read", { path: "/a" })
      append(kit, agent.sessionId, { ...original, ...change })
      second = await agent.tool("Edit", edit.args)
      await agent.text("done")
    })
    const body = baseBody({ tools: [READ_TOOL, { ...READ_TOOL, name: "Edit" }] })
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => c.name), ["Read", "Edit"])
    const saved = continueWithToolResults(body, first, c => "saved " + c.input.path)
    const done = await readSse(await kit.request(saved))
    assert.equal(done.stopReason, "end_turn")
    assert.equal(second.error, undefined)
    assert.equal(second.result.content[0].text, "saved /b")
    assert.deepEqual(done.content.map(c => c.text), ["done"])
    assert.equal(kit.turns[0].proc.historyInvalid, true)
    assert.equal(kit.turns[0].proc.canPark(), false)
  })
}

test("an unfinished transcript cannot reissue a saved edit or fail its callback", () =>
  unverifiableCallback(plan, { status: "RUNNING" }))
test("a changed timestamp at the same step keeps the saved edit but prevents resume", () =>
  unverifiableCallback(timedPlan, { created_at: "2026-01-01T00:00:01Z" }))
test("a changed response_id at the same step keeps the saved edit but prevents resume", () =>
  unverifiableCallback({ ...timedPlan, response_id: "g1" }, { response_id: "g2" }))
test("a changed tool list at the same step keeps the saved edit but prevents resume", () =>
  unverifiableCallback(timedPlan, { tool_calls: [read("/different"), edit] }))

test("an unexpected real call goes to the client without reissuing a pending edit", async () => {
  await withKit(async (kit) => {
    const replies = []
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, { ...plan, tool_calls: [read("/a"), edit] })
      for (const [name, path] of [["Read", "/a"], ["Edit", "/other"], ["Edit", "/b"]]) {
        const reply = await agent.tool(name, { path })
        replies.push(reply.result?.content[0].text)
      }
      await agent.text("done")
    })
    const body = baseBody({ tools: [READ_TOOL, { ...READ_TOOL, name: "Edit" }] })
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => c.input.path), ["/a", "/b"])
    const saved = continueWithToolResults(body, first, c => "saved " + c.input.path)
    const next = await readSse(await kit.request(saved))
    assert.deepEqual(next.content.map(c => [c.name, c.input.path]), [["Edit", "/other"]])
    assert.notEqual(next.content[0].id, first.content[1].id)
    const done = await readSse(await kit.request(continueWithToolResults(saved, next, () => "other result")))
    assert.equal(done.stopReason, "end_turn")
    assert.deepEqual(replies, ["saved /a", "other result", "saved /b"])
    assert.equal(kit.promptSerial, 1)
  })
})

test("batching leaves hosted web fetches with the bridge", async () => {
  const magpie = { askedOnlySearches: true, option: (_, key) => ["native_web_fetch", "batch_tools"].includes(key) ? true : undefined }
  await withKit(async (kit) => {
    const hosted = { name: "mcp_ide-tools_web_fetch", args: { urls: ["https://example.invalid"] } }
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, { ...plan, tool_calls: [read("/a"), hosted] })
      await agent.tool("Read", { path: "/a" })
      await agent.text("done")
    })
    const body = baseBody({ tools: [READ_TOOL, { type: "web_fetch_20250910", name: "web_fetch" }] })
    const first = await readSse(await kit.request(body))
    assert.ok(kit.turns[0].proc.hostedTools.has("web_fetch"))
    assert.deepEqual(first.content.map(c => c.name), ["Read"])
    assert.equal((await readSse(await kit.request(continueWithToolResults(body, first)))).stopReason, "end_turn")
  }, { magpie })
})

for (const missing of [0, 1]) {
  test(`a partial reply waits for just the real MCP call without a result (missing=${missing})`, async () => {
    await withKit(async (kit) => {
      const replies = serialReads(kit)
      const body = baseBody()
      const first = await readSse(await kit.request(body))
      assert.equal(first.content.length, 2)
      const partial = continueWithToolResults(body, first, c => c.input.path)
      partial.messages.at(-1).content.splice(missing, 1)
      const next = await readSse(await kit.request(partial, { signal: AbortSignal.timeout(5000) }))
      assert.deepEqual(next.content.map(c => c.id), [first.content[missing].id])
      const final = continueWithToolResults(partial, next, c => c.input.path)
      assert.equal((await readSse(await kit.request(final))).stopReason, "end_turn")
      assert.deepEqual(replies, ["/a", "/b"])
      assert.equal(kit.promptSerial, 1)
    })
  })
}

for (const renamed of [false, true]) {
  test(`reordered planned calls keep the client's history for the next prompt (renamed=${renamed})`, async () => {
    await withKit(async (kit) => {
      const second = renamed ? "Lookup" : "Read"
      const replies = []
      kit.prompts.push(async (agent) => {
        append(kit, agent.sessionId, { ...plan, tool_calls: [read("/a"), { ...read("/b"), name: "mcp_ide-tools_" + second }] })
        for (const [name, path] of [["Read", "/a"], [second, "/b"]]) {
          const reply = await agent.tool(name, { path })
          replies.push(reply.result.content[0].text)
        }
        await agent.text("done")
      }, agent => agent.text("next"))
      const body = baseBody({ tools: renamed ? [READ_TOOL, { ...READ_TOOL, name: second }] : [READ_TOOL] })
      const first = await readSse(await kit.request(body))
      assert.equal(first.content.length, 2)
      if (renamed) first.content.forEach((c, i) => { c.id = "call_g_" + (2 - i) })
      const next = continueWithToolResults(body, first, c => c.input.path)
      // Reverse only the calls. The result IDs must still identify the right files.
      next.messages.at(-2).content.reverse()
      const done = await readSse(await kit.request(next))
      assert.deepEqual(replies, ["/a", "/b"])
      next.messages.push({ role: "assistant", content: done.content }, { role: "user", content: "continue" })
      assert.equal((await readSse(await kit.request(next))).content[0].text, "next")
      assert.equal(kit.sessionSerial, 1)
      assert.equal(kit.promptSerial, 2)
    })
  })
}

for (const [why, change] of [
  ["trimmed calls with replacement IDs", (calls, results) => {
    calls.pop()
    results.pop()
    calls[0].id = results[0].tool_use_id = "call_g_1"
  }],
  ["conflicting duplicate result IDs", (_, results) => { results[1].tool_use_id = results[0].tool_use_id }],
  ["duplicate call IDs", calls => { calls[1].id = calls[0].id }],
  ["ambiguous same-name calls with replacement IDs", (calls, results) => {
    calls.reverse()
    calls.forEach((c, i) => { c.id = results[i].tool_use_id = "call_g_" + (i + 1) })
  }],
  ["a missing result filled in by Magpie", (_, results) => {
    results[1].is_error = true
    results[1].content = "[The result of this tool call is unavailable: the turn was interrupted.]"
  }],
]) {
  test(`planned calls use ordinary handling for ${why}`, async () => {
    const responses = []
    for (const enabled of [false, true]) {
      await withKit(async (kit) => {
        // Give the native 30 ms window and the early batch the same client-visible pair.
        if (enabled) serialReads(kit)
        else kit.prompts.push(async agent => {
          await agent.tools([["Read", { path: "/a" }], ["Read", { path: "/b" }]])
          await agent.text("done")
        })
        kit.defaultPrompt = async agent => agent.text("replayed")
        const body = baseBody()
        const first = await readSse(await kit.request(body))
        assert.equal(first.content.length, 2)
        const next = continueWithToolResults(body, first, c => c.input.path)
        change(next.messages.at(-2).content, next.messages.at(-1).content)
        const reply = await kit.request(next, { signal: AbortSignal.timeout(5000) })
        if (reply.ok) {
          const parsed = await readSse(reply)
          responses.push([reply.status, parsed.stopReason, parsed.content.map(c => c.text)])
        } else {
          const { error } = await reply.json()
          responses.push([reply.status, error.message.replace(/toolu_[a-f0-9]+/g, "ID")])
        }
      }, batchOption(() => enabled))
    }
    assert.deepEqual(responses[1], responses[0])
  })
}

for (const problem of ["missing result", "changed arguments"]) {
  test(`a default added to a past call keeps normal handling for ${problem}`, async () => {
    await withKit(async (kit) => {
      const replies = []
      kit.prompts.push(async (agent) => {
        await agent.tool("Read", { path: "/before" })
        append(kit, agent.sessionId, plan)
        for (const path of ["/a", "/b"]) replies.push((await agent.tool("Read", { path })).result.content[0].text)
        await agent.text("done")
      })
      const body = baseBody()
      const first = await readSse(await kit.request(body))
      const next = continueWithToolResults(body, first)
      const batch = await readSse(await kit.request(next))
      assert.equal(batch.content.length, 2)
      const saved = continueWithToolResults(next, batch, c => c.input.path)
      // The client persisted an explicit default on the already answered call.
      saved.messages[1].content[0].input.offset = 0
      const bad = structuredClone(saved)
      if (problem === "missing result") {
        const missing = bad.messages.at(-1).content[1]
        missing.is_error = true
        missing.content = [{ type: "text", text: "[The result of this tool call is unavailable: the turn was interrupted.]" }]
      } else bad.messages.at(-2).content[1].input.path = "/other"
      assert.equal((await readSse(await kit.request(bad))).stopReason, "end_turn")
      assert.equal(replies[0], "/a")
      if (problem === "missing result") assert.match(replies[1], /turn was interrupted/)
      else assert.equal(replies[1], "/b")
      assert.equal(kit.turns[0].proc.historyInvalid, false)
      assert.equal(kit.sessionSerial, 1)
      assert.equal(kit.promptSerial, 1)
    })
  })
}

test("a real callback after the HTTP response but before results joins its existing call", async () => {
  await withKit(async (kit) => {
    let callB, replyB
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, plan)
      callB = () => agent.tool("Read", { path: "/b" })
      await agent.tool("Read", { path: "/a" })
      await agent.text((await replyB).result.content[0].text)
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.length, 2)
    replyB = callB()
    const next = continueWithToolResults(body, first, c => "received " + c.input.path)
    const done = await readSse(await kit.request(next))
    assert.equal(done.stopReason, "end_turn")
    assert.equal(done.content[0].text, "received /b")
  })
})

for (const [why, overrides, row, pluginInput] of [
  ["no Magpie options", {}, plan, {}],
  ["option not set", {}, plan, batchOption(() => undefined)],
  ["option switched off", {}, plan, batchOption(() => false)],
  ["parallel calls disabled", { tool_choice: { type: "auto", disable_parallel_tool_use: true } }, plan],
  ["OpenAI parallel calls disabled", { parallel_tool_calls: false }, plan],
  ["missing transcript", {}, null],
  ["unfinished planner response", {}, { ...plan, status: "RUNNING" }],
  ["neither response_id nor created_at", {}, { ...plan, response_id: undefined }],
  ["malformed timestamp without response_id", {}, { ...timedPlan, created_at: "not a timestamp" }],
  ["malformed response_id with timestamp", {}, { ...timedPlan, response_id: 42 }],
  ["missing step index", {}, { ...timedPlan, step_index: undefined }],
  ["invalid step index", {}, { ...timedPlan, step_index: "1" }],
  ["outside the bounded tail", {}, { ...plan, content: "x".repeat(262144) }],
  ["ordered reads", {}, { ...plan, tool_calls: [read("/a"), { ...read("/b"), waitForPreviousTools: true }] }],
  ["undeclared tool", {}, { ...plan, tool_calls: [read("/a"), { name: "mcp_ide-tools_Glob", args: { pattern: "*" } }] }],
  ["native tool", {}, { ...plan, tool_calls: [read("/a"), { name: "read_file", args: { path: "/b" } }] }],
  ["first arguments differ", {}, { ...plan, tool_calls: [read("/wrong"), read("/b")] }],
  ["duplicate arguments", {}, { ...plan, tool_calls: [read("/a"), read("/a")] }],
]) {
  test(`serial reads stay separate: ${why}`, async () => {
    await withKit(async (kit) => {
      const replies = serialReads(kit, row)
      let body = baseBody(overrides)
      for (const file of ["/a", "/b"]) {
        const step = await readSse(await kit.request(body))
        assert.deepEqual(step.content.map(c => c.input), [{ path: file }])
        body = continueWithToolResults(body, step, () => file)
      }
      assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
      assert.deepEqual(replies, ["/a", "/b"])
    }, pluginInput)
  })
}

for (const existing of [plan, timedPlan]) {
  test(`a plan on disk before the prompt cannot supply a second call (id=${!!existing.response_id})`, async () => {
    await withKit(async (kit) => {
      append(kit, "fake-session-1", existing)
      serialReads(kit, null)
      const first = await readSse(await kit.request(baseBody()))
      assert.equal(kit.turns[0].proc.sessionId, "fake-session-1")
      assert.deepEqual(first.content.map(c => c.input), [{ path: "/a" }])
    })
  })
}

// A Gemini round trip can replace every tool ID, including earlier rounds.
function withGeminiIDs(body) {
  const wire = structuredClone(body)
  const ids = new Map()
  for (const message of wire.messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block.type === "tool_use") {
        ids.set(block.id, "call_g_" + (ids.size + 1))
        block.id = ids.get(block.id)
      } else if (block.type === "tool_result") block.tool_use_id = ids.get(block.tool_use_id)
    }
  }
  return wire
}

async function successivePlans(makePlan, wire = body => body) {
  await withKit(async (kit) => {
    const replies = []
    kit.prompts.push(async (agent) => {
      for (const step of [1, 4]) {
        append(kit, agent.sessionId, makePlan(step))
        for (const file of ["/a", "/b"]) {
          replies.push((await agent.tool("Read", { path: file })).result.content[0].text)
          append(kit, agent.sessionId, { type: "GENERIC", status: "DONE", step_index: step + (file === "/a" ? 1 : 2) })
        }
      }
      await agent.text("done")
    })
    const ids = new Set()
    let body = baseBody()
    for (const prefix of ["first", "second"]) {
      const step = await readSse(await kit.request(wire(body)))
      assert.equal(step.content.length, 2)
      for (const call of step.content) ids.add(call.id)
      body = continueWithToolResults(body, step, c => prefix + c.input.path)
    }
    assert.equal((await readSse(await kit.request(wire(body)))).stopReason, "end_turn")
    assert.equal(ids.size, 4)
    assert.deepEqual(replies, ["first/a", "first/b", "second/a", "second/b"])
    assert.equal(kit.promptSerial, 1)
    assert.equal(kit.sessionSerial, 1)
  })
}

test("successive plans reuse neither the previous results nor the previous ids", () =>
  successivePlans(step => ({ ...plan, step_index: step, response_id: "g" + step })))

test("successive plans without response_id get fresh results even within the same second", () =>
  successivePlans(step => ({ ...timedPlan, step_index: step })))

test("consecutive same-name batches accept Gemini replacement IDs without extra requests", () =>
  successivePlans(step => ({ ...timedPlan, step_index: step }), withGeminiIDs))

async function laterGeneration(firstPlan, nextPlan) {
  await withKit(async (kit) => {
    let second
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, firstPlan)
      await agent.tool("Read", { path: "/a" })
      append(kit, agent.sessionId, { ...nextPlan, step_index: 4, tool_calls: [read("/b")] })
      second = await agent.tool("Read", { path: "/b" })
      await agent.text("done")
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.length, 2)
    const next = continueWithToolResults(body, first, () => "old")
    const fresh = await readSse(await kit.request(next))
    assert.equal(fresh.stopReason, "tool_use")
    assert.notEqual(fresh.content[0].id, first.content[1].id)
    const done = await readSse(await kit.request(continueWithToolResults(next, fresh, () => "new")))
    assert.equal(done.stopReason, "end_turn")
    assert.equal(second.result.content[0].text, "new")
  })
}

test("the same arguments in a later generation need a fresh result", () =>
  laterGeneration(plan, { ...plan, response_id: "g2" }))

test("a new generation still being written cannot take an earlier result", () =>
  laterGeneration(plan, { ...plan, response_id: "g2", status: "RUNNING" }))

test("a newer step without response_id cannot take the previous step's held result", () =>
  laterGeneration(timedPlan, timedPlan))

test("a planned read agy never requested invalidates the live history", async () => {
  await withKit(async (kit) => {
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, plan)
      await agent.tool("Read", { path: "/a" })
      await agent.text("done")
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.length, 2)
    const done = await readSse(await kit.request(continueWithToolResults(body, first)))
    assert.equal(done.stopReason, "end_turn")
    assert.equal(kit.turns[0].proc.historyInvalid, true)
  })
})

test("real callbacks can cover part of a plan without disabling the next generation", async () => {
  await withKit(async (kit) => {
    const received = []
    kit.prompts.push(async (agent) => {
      for (const [step, files] of [[1, ["/a", "/b", "/c"]], [5, ["/d", "/e"]]]) {
        append(kit, agent.sessionId, { ...timedPlan, step_index: step, tool_calls: files.map(read) })
        const initial = step === 1 ? 2 : 1
        const replies = await agent.tools(files.slice(0, initial).map(path => ["Read", { path }]))
        for (const path of files.slice(initial)) replies.push(await agent.tool("Read", { path }))
        received.push(...replies.map(r => r.result.content[0].text))
      }
      await agent.text("done")
    })
    let body = baseBody()
    for (const expected of [["/a", "/b", "/c"], ["/d", "/e"]]) {
      const result = await readSse(await kit.request(body))
      assert.deepEqual(result.content.map(c => c.input.path), expected)
      body = continueWithToolResults(body, result, c => c.input.path)
    }
    assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
    assert.deepEqual(received, ["/a", "/b", "/c", "/d", "/e"])
    assert.equal(kit.promptSerial, 1)
  })
})

test("a mismatch in the second real callback keeps the rest of the plan private", async () => {
  await withKit(async (kit) => {
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, { ...plan, tool_calls: [read("/a"), read("/b"), read("/c")] })
      await agent.tools([["Read", { path: "/a" }], ["Read", { path: "/other" }]])
      await agent.text("done")
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => c.input.path), ["/a", "/other"])
    assert.equal((await readSse(await kit.request(continueWithToolResults(body, first)))).stopReason, "end_turn")
  })
})

test("the next generation cannot reuse a parallel batch whose callbacks already arrived", async () => {
  await withKit(async (kit) => {
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, plan)
      await agent.tools([["Read", { path: "/a" }], ["Read", { path: "/b" }]])
      // The new planner row isn't on disk yet.
      await agent.tool("Read", { path: "/a" })
      await agent.text("done")
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.length, 2)
    const next = continueWithToolResults(body, first)
    const second = await readSse(await kit.request(next))
    assert.deepEqual(second.content.map(c => c.input), [{ path: "/a" }])
    assert.equal((await readSse(await kit.request(continueWithToolResults(next, second)))).stopReason, "end_turn")
  })
})

test("a steer replays both results without committing a partial batch to agy", async () => {
  await withKit(async (kit) => {
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, plan)
      await agent.tool("Read", { path: "/a" })
    })
    kit.prompts.push(async (agent) => {
      const prompt = JSON.stringify(agent.prompt)
      assert.match(prompt, /result-a/)
      assert.match(prompt, /result-b/)
      await agent.text("steered")
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.equal(first.content.length, 2)
    const follow = continueWithToolResults(body, first, c => "result-" + c.input.path.slice(1))
    follow.messages.at(-1).content.push({ type: "text", text: "Change direction now" })
    const final = await readSse(await kit.request(follow))
    assert.equal(final.content[0]?.text, "steered")
    assert.equal(kit.acpSpawns.length, 2)
  })
})

for (const mode of ["original", "renamed", "partial"]) {
  test(`a timed-out batch accepts late results and the next two plans batch (${mode})`, async () => {
    await withKit(async (kit) => {
      kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "250"
      const replies = []
      const pairs = [["/a", "/b"], ["/c", "/d"], ["/e", "/f"]]
      let queued
      const nextPlan = new Promise(resolve => { queued = resolve })
      kit.prompts.push(async (agent) => {
        for (const [index, files] of pairs.entries()) {
          if (index === 1) kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "600000"
          append(kit, agent.sessionId, { ...timedPlan, step_index: 1 + index * 4, tool_calls: files.map(read) })
          for (const file of files) {
            const reply = agent.tool("Read", { path: file })
            if (file === "/c") queued()
            replies.push((await reply).result.content[0].text)
          }
        }
        await agent.text("done")
      })
      let body = baseBody()
      const first = await readSse(await kit.request(body))
      assert.deepEqual(first.content.map(c => c.input.path), pairs[0])
      body = continueWithToolResults(body, first, c => "saved " + c.input.path)
      // Wait for the actual C callback, after agy received both timeout replies.
      let timer
      try {
        await Promise.race([nextPlan, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("missing next plan")), 5000)
        })])
      } finally { clearTimeout(timer) }
      assert.equal(replies.length, 2)
      for (const reply of replies) assert.match(reply, /still running/)
      if (mode === "partial") {
        // C is already queued. Finish B under its original ID before exposing C/D.
        body.messages.at(-1).content.pop()
        const missing = await readSse(await kit.request(body, { signal: AbortSignal.timeout(5000) }))
        assert.deepEqual(missing.content.map(c => [c.input.path, c.id]), [["/b", first.content[1].id]])
        body = continueWithToolResults(body, missing, () => "saved /b")
      }
      const request = () => kit.request(mode === "renamed" ? withGeminiIDs(body) : body)
      for (const files of pairs.slice(1)) {
        const step = await readSse(await request())
        assert.deepEqual(step.content.map(c => c.input.path), files)
        body = continueWithToolResults(body, step, c => "fresh " + c.input.path)
      }
      assert.equal((await readSse(await request())).stopReason, "end_turn")
      assert.deepEqual(replies.slice(2), ["fresh /c", "fresh /d", "fresh /e", "fresh /f"])
      assert.equal(kit.promptSerial, 1)
      assert.equal(kit.sessionSerial, 1)
    })
  })
}

test("a skipped planned call leaves the history unresumable but later calls still batch", async () => {
  await withKit(async (kit) => {
    const replies = []
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, timedPlan)
      replies.push((await agent.tool("Read", { path: "/a" })).result.content[0].text)
      // agy skipped /b. A later plan is independent of its held result.
      append(kit, agent.sessionId, { ...timedPlan, step_index: 4, tool_calls: [read("/c"), read("/d")] })
      for (const path of ["/c", "/d"]) replies.push((await agent.tool("Read", { path })).result.content[0].text)
      await agent.text("done")
    })
    let body = baseBody()
    for (const files of [["/a", "/b"], ["/c", "/d"]]) {
      const step = await readSse(await kit.request(body))
      assert.deepEqual(step.content.map(c => c.input.path), files)
      body = continueWithToolResults(body, step, c => "result " + c.input.path)
    }
    assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
    assert.deepEqual(replies, ["result /a", "result /c", "result /d"])
    assert.equal(kit.turns[0].proc.historyInvalid, true)
    assert.equal(kit.turns[0].proc.canPark(), false)
  })
})

for (const followUp of [false, true]) {
  test(followUp ? "a late-results prompt skips a prior plan and batches its own" : "a planned poll takes its late result once and leaves later batches enabled", async () => {
    await withKit(async (kit) => {
      kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "250"
      const replies = []
      let ready = false
      const readNext = async (agent) => {
        const c = agent.tool("Read", { path: "/c" })
        ready = true
        replies.push((await c).result.content[0].text)
        if (!followUp) replies.push((await agent.tool("Read", { path: "/b" })).result.content[0].text)
        append(kit, agent.sessionId, { ...timedPlan, step_index: 9, tool_calls: [read("/e"), read("/f")] })
        for (const path of ["/e", "/f"]) replies.push((await agent.tool("Read", { path })).result.content[0].text)
        await agent.text("done")
      }
      kit.prompts.push(async (agent) => {
        append(kit, agent.sessionId, timedPlan)
        for (const path of ["/a", "/b"]) {
          const reply = await agent.tool("Read", { path })
          assert.match(reply.result.content[0].text, /still running/)
        }
        kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "600000"
        // /c starts either a plan containing a poll or a new prompt whose first
        // call happens to match a plan already on disk before that prompt.
        const sibling = read(followUp ? "/stale" : "/b")
        if (!followUp) sibling.args.toolSummary = "Check on the read of /b"
        append(kit, agent.sessionId, { ...timedPlan, step_index: 5, tool_calls: [read("/c"), sibling] })
        if (!followUp) return readNext(agent)
        ready = true
      })
      if (followUp) kit.prompts.push(readNext)

      let body = baseBody()
      if (!followUp) body.tools = [{ ...READ_TOOL, input_schema: {
        ...READ_TOOL.input_schema, properties: { ...READ_TOOL.input_schema.properties, toolSummary: { type: "string" } },
      } }]
      const first = await readSse(await kit.request(body))
      assert.deepEqual(first.content.map(c => c.input.path), ["/a", "/b"])
      // MCP omits the summary. Only the early /b has the planner's own description.
      if (!followUp) assert.deepEqual(first.content.map(c => c.input.toolSummary), ["Read", "Read a file"])
      const end = Date.now() + 5000
      while (!ready && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5))
      assert.ok(ready, "agy did not finish waiting for both tools")
      body = continueWithToolResults(body, first, c => "saved " + c.input.path)
      for (const files of [["/c"], ["/e", "/f"]]) {
        const step = await readSse(await kit.request(body))
        assert.deepEqual(step.content.map(c => c.input.path), files)
        body = continueWithToolResults(body, step, c => "fresh " + c.input.path)
      }
      assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
      assert.deepEqual(replies, ["fresh /c", ...(followUp ? [] : ["saved /b"]), "fresh /e", "fresh /f"])
      assert.equal(kit.promptSerial, followUp ? 2 : 1)
      assert.equal(kit.sessionSerial, 1)
    })
  })
}

test("a request disabling parallel tools skips only its own plan", async () => {
  await withKit(async (kit) => {
    const replies = []
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, plan)
      // Another real /a arrives while the old /a, /b plan is still on disk.
      // That matching prefix must not cause a speculative /b.
      for (const path of ["/a", "/a", "/b"]) replies.push((await agent.tool("Read", { path })).result.content[0].text)
      append(kit, agent.sessionId, { ...plan, step_index: 5, response_id: "g2", tool_calls: [read("/a"), read("/c")] })
      for (const path of ["/a", "/c"]) replies.push((await agent.tool("Read", { path })).result.content[0].text)
      await agent.text("done")
    })
    let body = baseBody({ parallel_tool_calls: false })
    for (const [i, files] of [["/a"], ["/a"], ["/b"], ["/a", "/c"]].entries()) {
      const step = await readSse(await kit.request(body))
      assert.deepEqual(step.content.map(c => c.input.path), files)
      body = continueWithToolResults(body, step, c => i + c.input.path)
      delete body.parallel_tool_calls
    }
    assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
    assert.deepEqual(replies, ["0/a", "1/a", "2/b", "3/a", "3/c"])
    assert.equal(kit.promptSerial, 1)
  })
})

test("a late-results prompt cannot take a saved result for a call the prior prompt skipped", async () => {
  await withKit(async (kit) => {
    kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "250"
    let firstDone = false, received
    kit.prompts.push(async (agent) => {
      append(kit, agent.sessionId, timedPlan)
      const a = await agent.tool("Read", { path: "/a" })
      assert.match(a.result.content[0].text, /still running/)
      kit.env.AGY_BRIDGE_IDE_CALL_DEADLINE_MS = "600000"
      firstDone = true
    }, async (agent) => {
      // Only the previous prompt's /a, /b plan is visible on disk.
      received = (await agent.tool("Read", { path: "/b" })).result.content[0].text
      await agent.text("done")
    })
    const body = baseBody()
    const first = await readSse(await kit.request(body))
    assert.deepEqual(first.content.map(c => c.input.path), ["/a", "/b"])
    const end = Date.now() + 5000
    while (!firstDone && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5))
    assert.ok(firstDone)
    const saved = continueWithToolResults(body, first, c => "saved " + c.input.path)
    const next = await readSse(await kit.request(saved))
    assert.deepEqual(next.content.map(c => c.input?.path), ["/b"])
    assert.notEqual(next.content[0].id, first.content[1].id)
    const done = await readSse(await kit.request(continueWithToolResults(saved, next, () => "fresh /b")))
    assert.equal(done.stopReason, "end_turn")
    assert.equal(received, "fresh /b")
    assert.equal(kit.promptSerial, 2)
    assert.equal(kit.sessionSerial, 1)
    assert.equal(kit.turns[0].proc.historyInvalid, true)
  })
})

// Each group lists the plan positions returned in one HTTP reply. A local
// output appears only when agy makes the real read, never during planning.
for (const [layout, groups] of [
  [["run", "run", "run", "local", "run"], [[0, 1, 2], [4]]],
  [["run", "run", "local", "run", "run"], [[0, 1], [3, 4]]],
  [["local", "local", "run", "run", "local"], [[2, 3]]],
  [["run", "cat", "run", "run", "local", "run", "run"], [[0], [2, 3], [5, 6]]],
  [["run", "run", "missing", "run", "run"], [[0, 1], [2, 3, 4]]],
  [["run", "grep", "project", "run"], [[0, 1, 2, 3]]],
]) {
  test(`batching around saved output: ${layout.join(", ")}`, async () => {
    await withKit(async (kit) => {
      const replies = []
      let calls
      kit.prompts.push(async (agent) => {
        const [proc] = kit.module.__agyTestAllProcs
        const output = i => path.join(proc.agyDir, "brain", agent.sessionId, ".system_generated", "steps", String(i), "output.txt")
        calls = layout.map((kind, i) => {
          if (kind === "run" || kind === "grep") {
            const command = kind === "grep" ? "grep '.system_generated' src/file" : "echo " + i
            return { name: "run_command", args: { command } }
          }
          if (kind === "cat") return { name: "run_command", args: { command: `cat "${output(i)}"` } }
          const file = kind === "project" ? path.join(kit.home, "project", ".system_generated", "config.json") : output(i)
          return { name: "read_file", args: { path: file } }
        })
        const tool_calls = calls.map(({ name, args }) => ({ name: "mcp_ide-tools_" + name, args }))
        append(kit, agent.sessionId, { ...timedPlan, tool_calls })
        for (const [i, { name, args }] of calls.entries()) {
          if (layout[i] === "local" || layout[i] === "cat") {
            fs.mkdirSync(path.dirname(output(i)), { recursive: true })
            fs.writeFileSync(output(i), "local " + i)
          }
          const { result } = await agent.tool(name, args)
          replies.push(result.content[0].text)
        }
        await agent.text("done")
      })
      const tools = [
        { ...READ_TOOL, name: "read_file" },
        { name: "run_command", input_schema: { type: "object", properties: { command: { type: "string" } } } },
      ]
      let body = baseBody({ tools })
      for (const group of groups) {
        const step = await readSse(await kit.request(body))
        assert.deepEqual(step.content.map(c => ({ name: c.name, args: c.input })), group.map(i => calls[i]))
        body = continueWithToolResults(body, step, (_, i) => "client " + group[i])
        body.messages.at(-1).content.reverse()
      }
      assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
      assert.deepEqual(replies, layout.map((kind, i) =>
        kind === "local" ? "     1\tlocal " + i : kind === "cat" ? "local " + i : "client " + i))
      assert.equal(kit.promptSerial, 1)
      assert.equal(kit.sessionSerial, 1)
    })
  })
}

for (const [why, change] of [
  ["skipped saved read", null],
  ["changed plan timestamp", row => ({ ...row, created_at: "2026-01-01T00:00:01Z" })],
  ["rewritten prefix at the same step and timestamp", row => ({ ...row, tool_calls: [read("/other"), ...row.tool_calls.slice(1)] })],
]) {
  test(`no early suffix after a ${why}`, async () => {
    await withKit(async kit => {
      kit.prompts.push(async agent => {
        const [proc] = kit.module.__agyTestAllProcs
        const file = path.join(proc.agyDir, "brain", agent.sessionId, ".system_generated", "steps", "1", "output.txt")
        const row = { ...timedPlan, tool_calls: ["/a", "/b", file, "/c", "/d"].map(read) }
        append(kit, agent.sessionId, row)
        for (const path of ["/a", "/b"]) await agent.tool("Read", { path })
        if (change) {
          append(kit, agent.sessionId, change(row))
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, "local")
          await agent.tool("Read", { path: file })
        }
        await agent.tool("Read", { path: "/c" })
        await agent.text("done")
      })
      let body = baseBody()
      for (const files of [["/a", "/b"], ["/c"]]) {
        const step = await readSse(await kit.request(body))
        assert.deepEqual(step.content.map(c => c.input.path), files)
        body = continueWithToolResults(body, step, c => c.input.path)
      }
      assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
    })
  })
}
