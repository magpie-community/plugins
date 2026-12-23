// plugins#1239: pi declared read, bash, edit and write, and the model saw
// only agy's own manage_task. agy reads a client's tools from the bridge's
// ide-tools MCP server, which it starts by running `nc`; when that never
// runs (agy 1.5 doesn't run the nc.cmd a failed nc.exe build leaves on
// Windows) or never answers, agy lists nothing and the turn went ahead
// without a single client tool. Now such a session fails and says why, a
// live agy that never listed the tools a request declares is replaced, and
// on Windows a failed nc.exe build is tried again.
//
// bun test ./tools-listed.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { IDE_TOOLS_FAILED_LINE, IDE_TOOLS_PRELOAD_LINE, READ_TOOL, baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const FAST_WAIT = { AGY_BRIDGE_TOOL_LIST_WAIT_MS: "200" }
// The platform-neutral cases run as Linux on every OS; Windows has its own below.
const LINUX = { platform: "linux" }

async function withKit(options, fn) {
  const kit = await createBridgeKit({ ...options, env: { ...FAST_WAIT, ...(options.env || {}) } })
  kit.defaultPrompt = async (agent) => {
    await agent.text("ok")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

const prompts = (kit) => kit.acpLog.filter((entry) => entry.method === "session/prompt")

// pi's own tool names (the reporter's request), Anthropic shape
const PI_TOOLS = ["read", "bash", "edit", "write"].map((name) => ({
  name,
  description: `pi's ${name}`,
  input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
}))

test("a session whose agy never lists the request's tools fails and says why, with no turn run", async () => {
  await withKit({ ...LINUX, listTools: false }, async (kit) => {
    const response = await kit.request(baseBody({ tools: PI_TOOLS }))
    const text = await response.text()
    assert.equal(response.status, 502, text)
    const error = JSON.parse(text).error
    assert.match(error.message, /agy never loaded the request's 4 tools/)
    assert.match(error.message, /`nc`/)
    assert.equal(prompts(kit).length, 0, "a turn ran with none of the client's tools")
  })
})

test("a request with no tools still runs when agy lists none", async () => {
  await withKit({ ...LINUX, listTools: false }, async (kit) => {
    const parsed = await readSse(await kit.request(baseBody({ tools: [] })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.equal(parsed.stopReason, "end_turn")
  })
})

test("a live agy that never listed the tools a follow-up declares is replaced by one that does", async () => {
  // agy started for a request with no tools; its MCP server keeps no watch,
  // so a catalog the bridge swaps in is never listed again
  await withKit({ ...LINUX, watchTools: false }, async (kit) => {
    const first = baseBody({ tools: [], messages: [{ role: "user", content: "one" }] })
    assert.equal((await readSse(await kit.request(first))).stopReason, "end_turn")
    const follow = baseBody({
      tools: [READ_TOOL],
      messages: [{ role: "user", content: "one" }, { role: "assistant", content: "ok" }, { role: "user", content: "two" }],
    })
    const parsed = await readSse(await kit.request(follow))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    const last = prompts(kit).at(-1)
    assert.ok(kit.listings.some((listing) => listing.spawn === last.spawn && listing.tools.includes("Read")),
      `the agy that ran the follow-up never listed Read: ${JSON.stringify(kit.listings)}`)
  })
})

test("a live agy that lists the swapped catalog keeps the conversation", async () => {
  await withKit(LINUX, async (kit) => {
    const first = baseBody({ tools: [], messages: [{ role: "user", content: "one" }] })
    assert.equal((await readSse(await kit.request(first))).stopReason, "end_turn")
    const follow = baseBody({
      tools: [READ_TOOL],
      messages: [{ role: "user", content: "one" }, { role: "assistant", content: "ok" }, { role: "user", content: "two" }],
    })
    assert.equal((await readSse(await kit.request(follow))).stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 1)
    assert.ok(kit.listings.some((listing) => listing.tools.includes("Read")))
  })
})

// GoldenLoaf12h on X: one agy account often stood unavailable on "agy
// never loaded the request's 15 tools: the bridge's MCP server … didn't
// answer within 20s (nc shim: ok; MCP server: ok; …)". agy 1.6 starts the
// ide-tools server once, at a process's first session/new, gives it 15s,
// and after "Failed to preload the ide-tools MCP server" never starts it
// again (measured with agy 1.6.1, the server's initialize answer held back
// 60s). The bridge waited out its own 20s and failed the request, with
// nothing tried again; now it stops at agy's line, or at the end of the
// wait, and opens the session in a new agy.
const PI_BODY = () => baseBody({ tools: PI_TOOLS })
// the bridge's wait, longer than any test here should take
const LONG_WAIT = { AGY_BRIDGE_TOOL_LIST_WAIT_MS: "30000" }

test("the fixture lines are agy 1.6.1's", () => {
  assert.match(IDE_TOOLS_PRELOAD_LINE, /launcher\.go:332\] Preloading the ide-tools MCP server on port \d+$/)
  assert.match(IDE_TOOLS_FAILED_LINE, /launcher\.go:337\] Failed to preload the ide-tools MCP server: context deadline exceeded$/)
})

test("agy 1.6 giving up on the ide-tools server: the session opens again in a new agy, without the bridge's whole wait", async () => {
  const ideTools = ({ spawn }) => ({ failMs: spawn === 0 ? 20 : null })
  await withKit({ ...LINUX, ideTools, env: LONG_WAIT }, async (kit) => {
    const started = Date.now()
    const parsed = await readSse(await kit.request(PI_BODY()))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.equal(parsed.stopReason, "end_turn")
    // old code: 502 after the whole 30s wait, in the one agy
    assert.ok(Date.now() - started < 10_000, `waited ${Date.now() - started}ms`)
    assert.equal(kit.acpSpawns.length, 2)
    assert.deepEqual(prompts(kit).map((entry) => entry.spawn), [1])
    assert.ok(kit.listings.some((listing) => listing.spawn === 1 && listing.tools.includes("read")))
  })
})

test("every agy giving up: a 502 that says agy gave up, after the session was tried in three", async () => {
  await withKit({ ...LINUX, ideTools: () => ({ failMs: 10 }), env: LONG_WAIT }, async (kit) => {
    const started = Date.now()
    const response = await kit.request(PI_BODY())
    const text = await response.text()
    assert.equal(response.status, 502, text)
    assert.ok(Date.now() - started < 10_000, `waited ${Date.now() - started}ms`)
    const message = JSON.parse(text).error.message
    assert.match(message, /agy never loaded the request's 4 tools: agy gave up on the bridge's MCP server/)
    assert.match(message, /Failed to preload the ide-tools MCP server/)
    assert.equal(kit.acpSpawns.length, 3)
    assert.equal(prompts(kit).length, 0)
  })
})

test("an agy that never lists the tools in the bridge's wait, once: the session opens again in a new one", async () => {
  // no line from agy (1.5), and the first agy's server never answers
  const tokens = []
  const listTools = (env) => {
    if (!tokens.includes(env.AGY_BRIDGE_TOKEN)) tokens.push(env.AGY_BRIDGE_TOKEN)
    return tokens.indexOf(env.AGY_BRIDGE_TOKEN) > 0
  }
  await withKit({ ...LINUX, listTools }, async (kit) => {
    const parsed = await readSse(await kit.request(PI_BODY()))
    // old code: 502 tools_not_loaded, nothing tried again
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.equal(kit.acpSpawns.length, 2)
    assert.deepEqual(prompts(kit).map((entry) => entry.spawn), [1])
  })
})

test("a quiet agy that gave up on the ide-tools server earlier isn't the one a new conversation with tools opens in", async () => {
  // its first conversation declared no tools, so nothing looked then
  const ideTools = ({ spawn }) => ({ failMs: spawn === 0 ? 0 : null })
  await withKit({ ...LINUX, ideTools, sessionClose: true, env: LONG_WAIT }, async (kit) => {
    const first = baseBody({ tools: [], metadata: { user_id: "a" }, messages: [{ role: "user", content: "task of a" }] })
    assert.equal((await readSse(await kit.request(first))).stopReason, "end_turn")
    kit.clock.advance(60_000)
    const started = Date.now()
    const parsed = await readSse(await kit.request(baseBody({ tools: PI_TOOLS, metadata: { user_id: "b" }, messages: [{ role: "user", content: "task of b" }] })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.ok(Date.now() - started < 10_000, `waited ${Date.now() - started}ms`)
    assert.deepEqual(prompts(kit).map((entry) => entry.spawn), [0, 1])
  })
})

// Windows: agy 1.5 runs nc.exe from PATH and never nc.cmd.
const BUN = "C:\\Users\\Test\\magpie\\magpie-bun.exe"
const ncExeFirst = (env) => fs.existsSync(path.join(String(env.PATH).split(path.delimiter)[0], "nc.exe"))

test("Windows: a failed nc.exe build is named in the error and tried again later", async () => {
  let builds = 0
  const onSpawn = (file, args) => {
    if (args[0] !== "build") return 0
    builds++
    if (builds === 1) return 1
    fs.writeFileSync(args[args.indexOf("--outfile") + 1], "MZ fake nc.exe")
    return 0
  }
  await withKit({ platform: "win32", execPath: BUN, versions: { ...process.versions, bun: "1.4.2" }, onSpawn, listTools: ncExeFirst }, async (kit) => {
    const response = await kit.request(baseBody({ tools: PI_TOOLS, system: "first" }))
    const text = await response.text()
    assert.equal(response.status, 502, text)
    const message = JSON.parse(text).error.message
    assert.match(message, /nc\.exe, the program agy runs to reach them, could not be built \(bun build exited with 1/)
    assert.match(message, /nc\.cmd/)
    assert.equal(prompts(kit).length, 0)

    // Not again at once: a build that fails costs up to two minutes.
    await kit.request(baseBody({ tools: PI_TOOLS, system: "second" })).then((r) => r.text())
    assert.equal(builds, 1)

    kit.clock.advance(5 * 60 * 1000)
    const parsed = await readSse(await kit.request(baseBody({ tools: PI_TOOLS, system: "third" })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.equal(builds, 2)
    assert.ok(kit.listings.some((listing) => listing.tools.includes("read")))
  })
})
