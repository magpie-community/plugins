// plugins#2297: a turn's model saw none of the client's ide-tools. kkunkunya
// found what marks it in 4 of 48 agy-acp.log files (agy 1.5.28, a signed-in
// Google AI Ultra account): 3 session/new and 1 session/resume, each with
//   session_handlers.go:681] Preloading 1 MCP servers of the session
// and 5s later
//   session_handlers.go:685] Failed to preload the session's MCP servers: context deadline exceeded
// before the bridge sent the prompt. No log that served an ide-tools call had
// the failure. A session that loads them says nothing. agy-cli 0.1.243 waited
// for "Experiments refreshed after login" instead, which none of the 48 logs
// had, so every open with tools waited its full 10s.
//
// A session with tools now waits for the preload line, then
// AGY_BRIDGE_SESSION_MCP_MS (agy's 5s and room) with no failure. A failed
// session opens again in a new agy, twice at most, and then the request
// fails with a 502 rather than run without the tools.
//
// bun test ./session-mcp.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { READ_TOOL, SESSION_MCP_FAILED_LINE, SESSION_MCP_PRELOAD_LINE, baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const QUIET = 60_000
// agy's 5s, scaled down: the failure comes FAIL_MS after the preload line,
// and the bridge waits WINDOW_MS after it (agy's 5s and a second, for real)
const FAIL_MS = 100
const WINDOW_MS = "400"

function captureStderr() {
  const lines = []
  const original = process.stderr.write
  process.stderr.write = function write(chunk, ...rest) {
    const text = String(chunk)
    if (text.startsWith("[agy-bridge] ")) {
      lines.push(JSON.parse(text.slice("[agy-bridge] ".length)))
      return true
    }
    return original.call(this, chunk, ...rest)
  }
  return { lines, restore: () => { process.stderr.write = original } }
}

async function withKit(options, fn) {
  const stderr = captureStderr()
  const kit = await createBridgeKit({ sessionClose: true, sessionResume: true, ...options, env: { AGY_BRIDGE_SESSION_MCP_MS: WINDOW_MS, ...options.env } })
  kit.defaultPrompt = async (agent) => {
    await agent.text("done")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  try {
    return await fn(kit, stderr.lines)
  } finally {
    await kit.dispose()
    stderr.restore()
  }
}

const opening = (user, tools = [READ_TOOL]) => baseBody({
  metadata: { user_id: user },
  messages: [{ role: "user", content: `task of ${user}` }],
  tools,
})

async function send(kit, body) {
  const reply = await readSse(await kit.request(body))
  assert.equal(reply.error, null, JSON.stringify(reply.error))
  assert.equal(reply.stopReason, "end_turn")
  return reply
}

const rows = (lines) => lines.filter((row) => row.event === "agy_bridge_session" && row.action === "session_new")
const opens = (kit, method) => kit.acpLog.filter((entry) => entry.method === method)

test("the fixture lines are the reporter's", () => {
  assert.match(SESSION_MCP_PRELOAD_LINE, /session_handlers\.go:681\] Preloading 1 MCP servers of the session$/)
  assert.match(SESSION_MCP_FAILED_LINE, /session_handlers\.go:685\] Failed to preload the session's MCP servers: context deadline exceeded$/)
})

// The reporter's timeline: a's session parked (b took its quiet agy), and
// a's follow-up resumed in an agy started for it, whose preload failed.
test("a resumed session whose MCP servers failed to load opens again in a new agy before its prompt", async () => {
  let resumes = 0
  const sessionMcp = ({ method }) => method === "session/resume" && resumes++ === 0
    ? { preloadMs: 30, failMs: FAIL_MS }
    : { preloadMs: 0, failMs: null }
  await withKit({ sessionMcp }, async (kit, lines) => {
    const a = opening("a")
    const reply = await send(kit, a)
    kit.clock.advance(QUIET)
    await send(kit, opening("b"))
    await send(kit, {
      ...a,
      messages: [...a.messages, { role: "assistant", content: reply.content }, { role: "user", content: "go on" }],
    })
    const resumes = opens(kit, "session/resume")
    assert.deepEqual(resumes.map((entry) => [entry.spawn, entry.params.sessionId]), [
      [1, resumes[0].params.sessionId],
      [2, resumes[0].params.sessionId],
    ], "the same session, resumed again in a new agy")
    // old code: the resumed prompt went to spawn 1 after its failure line
    assert.deepEqual(kit.promptSessionMcp, [
      { spawn: 0, failed: false },
      { spawn: 0, failed: false },
      { spawn: 2, failed: false },
    ])
    // the failed agy was stopped before its session was resumed again
    assert.ok(kit.acpSpawns[1].child.closed)
    const resumed = rows(lines).find((row) => row.resumed)
    assert.equal(resumed?.parked, true)
    assert.equal(resumed?.session_mcp, "loaded")
    assert.equal(resumed?.session_mcp_retries, 1)
    // b took a's agy, whose session had them loaded: no wait
    assert.equal(rows(lines).find((row) => row.idle_reuse)?.session_mcp, "earlier")
  })
})

test("a new session whose MCP servers fail to load in every agy fails with a 502 and runs no turn", async () => {
  await withKit({ sessionMcp: { preloadMs: 0, failMs: FAIL_MS } }, async (kit) => {
    const response = await kit.request(opening("a"))
    const text = await response.text()
    assert.equal(response.status, 502, text)
    assert.match(JSON.parse(text).error.message, /Failed to preload the session's MCP servers/)
    assert.equal(opens(kit, "session/new").length, 3, "the first agy and two more")
    assert.equal(kit.promptSessionMcp.length, 0, "a turn ran without the client's tools")
    assert.ok(kit.acpSpawns.every((spawn) => spawn.child.closed))
  })
})

test("a session waits out agy's deadline after the preload line before its prompt", async () => {
  // the failure comes just inside the window: a prompt sent on the line, or
  // before the window ends, would go without the tools
  const late = Number(WINDOW_MS) - 150
  const sessionMcp = ({ spawn }) => spawn === 0 ? { preloadMs: 0, failMs: late } : { preloadMs: 0, failMs: null }
  await withKit({ sessionMcp }, async (kit, lines) => {
    await send(kit, opening("a"))
    assert.deepEqual(kit.promptSessionMcp, [{ spawn: 1, failed: false }])
    assert.equal(rows(lines)[0]?.session_mcp_retries, 1)
  })
})

test("an agy that never logs the preload goes on after AGY_BRIDGE_SESSION_MCP_MS, and isn't waited for again", async () => {
  await withKit({ sessionMcp: null }, async (kit, lines) => {
    await send(kit, opening("a"))
    kit.clock.advance(QUIET)
    await send(kit, opening("b"))
    assert.equal(kit.acpSpawns.length, 1)
    assert.deepEqual(rows(lines).map((row) => row.session_mcp), ["unseen", "earlier"])
  })
})

test("a session with no tools doesn't wait", async () => {
  await withKit({ env: { AGY_BRIDGE_SESSION_MCP_MS: "600000" }, sessionMcp: null }, async (kit, lines) => {
    await send(kit, opening("a", []))
    assert.equal(kit.promptSessionMcp.length, 1)
    assert.equal(rows(lines)[0]?.session_mcp, undefined)
  })
})

test("only what agy logs after the session opened counts", async () => {
  // a failure agy logged before this session opened is not this session's
  await withKit({}, async (kit, lines) => {
    const push = kit.acpLog.push.bind(kit.acpLog)
    kit.acpLog.push = (entry) => {
      if (entry.method === "initialize") {
        const args = kit.acpSpawns[entry.spawn].args
        fs.appendFileSync(args[args.indexOf("--log-file") + 1], `${SESSION_MCP_FAILED_LINE}\n`)
      }
      return push(entry)
    }
    await send(kit, opening("a"))
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal(rows(lines)[0]?.session_mcp, "loaded")
  })
})

// GoldenLoaf12h on X (agy-cli 0.1.295, agy 1.6.1 on Windows): the client's
// tools were gone from a new or resumed session now and then, with
// session_mcp "loaded" and no failure in agy's log. agy lists the tools
// before the account is signed in, begins a new MCP session once it is, and
// leaves ide-tools out of that one when it can't fetch the admin controls.
const PROBE = { AGY_BRIDGE_TOOL_PROBE_MS: "300" }

test("a new session whose agy dropped the tools without a word opens again in another agy", async () => {
  await withKit({ env: PROBE, dropsTools: ({ spawn }) => spawn === 0 }, async (kit, lines) => {
    await send(kit, opening("a"))
    assert.deepEqual(opens(kit, "session/new").map((entry) => entry.spawn), [0, 1])
    // old code: the prompt went to spawn 0, whose model had no tool
    assert.deepEqual(kit.promptSessionMcp.map((prompt) => prompt.spawn), [1])
    assert.ok(kit.acpSpawns[0].child.closed, "the agy without the tools was stopped")
    const [row] = rows(lines)
    assert.equal(row?.session_mcp_retries, 1)
    assert.equal(row?.tools_lost, 1)
  })
})

test("so does one whose server is still connected but no longer listed", async () => {
  await withKit({ env: PROBE, dropsTools: ({ spawn }) => spawn === 0 && "deaf" }, async (kit, lines) => {
    await send(kit, opening("a"))
    assert.deepEqual(kit.promptSessionMcp.map((prompt) => prompt.spawn), [1])
    assert.equal(rows(lines)[0]?.tools_lost, 1)
  })
})

test("a resumed session whose agy dropped the tools is resumed again in another agy", async () => {
  await withKit({ env: PROBE, dropsTools: ({ spawn, method }) => spawn === 1 && method === "session/resume" }, async (kit, lines) => {
    await send(kit, opening("a"))
    kit.clock.advance(QUIET)
    await send(kit, opening("b"))
    await send(kit, {
      ...opening("a"),
      messages: [
        { role: "user", content: "task of a" },
        { role: "assistant", content: [{ type: "text", text: "done" }] },
        { role: "user", content: "go on" },
      ],
    })
    assert.deepEqual(opens(kit, "session/resume").map((entry) => entry.spawn), [1, 2])
    assert.deepEqual(kit.promptSessionMcp.map((prompt) => prompt.spawn), [0, 0, 2])
    const resumed = rows(lines).find((row) => row.resumed)
    assert.equal(resumed?.tools_lost, 1)
  })
})

test("tools dropped in every agy fail the request with a 502 that says so, and run no turn", async () => {
  await withKit({ env: PROBE, dropsTools: () => true }, async (kit) => {
    const response = await kit.request(opening("a"))
    const text = await response.text()
    assert.equal(response.status, 502, text)
    const { message } = JSON.parse(text).error
    assert.match(message, /dropped the bridge's MCP server and didn't list its tools again within 0\.3s/)
    assert.doesNotMatch(message, /Failed to preload/)
    assert.equal(opens(kit, "session/new").length, 3, "the first agy and two more")
    assert.equal(kit.promptSessionMcp.length, 0, "a turn ran without the client's tools")
    assert.ok(kit.acpSpawns.every((spawn) => spawn.child.closed))
  })
})

test("an agy that has the tools is asked once and keeps its session", async () => {
  // a probe that ran out would show as tools_lost and a second agy
  await withKit({ env: PROBE }, async (kit, lines) => {
    await send(kit, opening("a"))
    assert.equal(kit.acpSpawns.length, 1)
    const [row] = rows(lines)
    assert.equal(row?.session_mcp_retries, undefined)
    assert.equal(row?.tools_lost, undefined)
    assert.ok(row?.tools_probe_ms < 300, JSON.stringify(row))
  })
})

test("a server that keeps no watch can't be asked, and its session goes on", async () => {
  await withKit({ env: { AGY_BRIDGE_TOOL_PROBE_MS: "600000" }, watchTools: false }, async (kit, lines) => {
    await send(kit, opening("a"))
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal(rows(lines)[0]?.tools_lost, undefined)
  })
})

test("a session with no tools isn't asked for them", async () => {
  await withKit({ env: { AGY_BRIDGE_TOOL_PROBE_MS: "600000" }, dropsTools: () => true }, async (kit, lines) => {
    await send(kit, opening("a", []))
    assert.equal(kit.acpSpawns.length, 1)
    assert.equal(rows(lines)[0]?.tools_probe_ms, undefined)
  })
})

test("a live agy that lost the tools between two turns isn't sent the next one", async () => {
  await withKit({ env: PROBE }, async (kit) => {
    await send(kit, opening("a"))
    kit.agents[0].dropTools()
    await new Promise((resolve) => setTimeout(resolve, 50))
    await send(kit, {
      ...opening("a"),
      messages: [
        { role: "user", content: "task of a" },
        { role: "assistant", content: [{ type: "text", text: "done" }] },
        { role: "user", content: "go on" },
      ],
    })
    assert.deepEqual(kit.promptSessionMcp.map((prompt) => prompt.spawn), [0, 1])
  })
})

test("a server started anew that listed just before it was asked is asked once its watch opens", async () => {
  await withKit({ env: { AGY_BRIDGE_TOOL_PROBE_MS: "20000" }, dropsTools: ({ spawn }) => spawn === 0 && "restarts" }, async (kit, lines) => {
    await send(kit, opening("a"))
    assert.equal(kit.acpSpawns.length, 1, "the agy that has the tools was given up")
    const [row] = rows(lines)
    assert.equal(row?.tools_lost, undefined)
    // the watch of the server started anew, opened a second later
    assert.ok(kit.agents[0].watchSocket?.written.includes("tools_changed"), "the session went on without asking: " + JSON.stringify(row))
  })
})

test("an agy that exits while it is asked isn't waited for", async () => {
  await withKit({ env: { AGY_BRIDGE_TOOL_PROBE_MS: "20000" }, dropsTools: ({ spawn }) => spawn === 0 && "deaf" }, async (kit) => {
    const began = Date.now()
    const reply = send(kit, opening("a"))
    reply.catch(() => {})
    const asked = () => kit.agents[0]?.watchSocket?.written.includes("tools_changed")
    while (!asked() && Date.now() - began < 15_000) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(asked(), "agy was never asked")
    kit.agents[0].child.finish(1)
    await assert.rejects(reply, /agy exited/)
    assert.equal(kit.promptSessionMcp.length, 0)
    assert.ok(Date.now() - began < 15_000, "the exit was waited out")
  })
})
