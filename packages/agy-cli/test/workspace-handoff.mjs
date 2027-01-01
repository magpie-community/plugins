// agy runs a session's PreToolUse hook (.agents/hooks.json, the tool gate)
// in the folder that holds hooks.json, the session's workspace. With that
// folder gone, agy can't start the hook at all: every tool call then fails
// with "jsonhook__tool-gate_PreToolUse_0_0: fork/exec /bin/sh: no
// such file or directory" (Go's error for a missing working directory) and
// the session can't use a tool again (aodlaodl261224 on X).
//
// It went from under a live agy when two plugin hosts overlap: magpie keeps
// a host it replaced (a plugin update, a recycle) answering its calls for up
// to ten minutes, the new host resumes a parked session in the same folder,
// and the old host removed that folder when its own agy for the session
// stopped.
//
// bun test ./workspace-handoff.mjs

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { baseBody, continueWithToolResults, createBridgeKit, readSse } from "./testkit.mjs"

globalThis.fetch = () => { throw new Error("offline fixture") }

const calls = (kit, method) => kit.acpLog.filter((entry) => entry.method === method)
const hooksFile = (workspace) => path.join(workspace, ".agents", "hooks.json")
const stateEntries = (file) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).entries : []

// Two hosts sharing the state file and the temp folder, as magpie's do.
async function twoHosts(fn) {
  const shared = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "agy-handoff-"))
  const env = { AGY_BRIDGE_STATE_FILE: path.join(shared, "sessions.json") }
  const old = await createBridgeKit({ agentVersion: "1.5.19", sessionResume: true, tmpdir: shared, env })
  const fresh = await createBridgeKit({ agentVersion: "1.5.19", sessionResume: true, tmpdir: shared, env })
  for (const kit of [old, fresh]) {
    kit.defaultPrompt = async (agent) => {
      await agent.text("OK")
      return { stopReason: "end_turn" }
    }
  }
  try {
    return await fn({ old, fresh, file: env.AGY_BRIDGE_STATE_FILE })
  } finally {
    await old.dispose()
    await fresh.dispose()
    fs.rmSync(shared, { recursive: true, force: true })
  }
}

// The old host's agy stops, as the host goes (its exit) or retires it.
async function oldHostStops(old, how) {
  if (how === "exit") {
    old.module.__agyTestReapOnExit()
    return
  }
  for (const proc of [...old.module.__agyTestAllProcs]) await proc.stop().catch(() => {})
}

function holdStateLock(file) {
  const lock = file + ".lock"
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: "wx" })
  return () => fs.rmSync(lock, { force: true })
}

for (const how of ["stop", "exit"]) {
  test(`a session resumed by the next host keeps its folder when the old host's agy goes (${how})`, async () => {
    await twoHosts(async ({ old, fresh, file }) => {
      // the old host: a tool loop, parked at its step (parkStep)
      old.prompts.push(async (agent) => {
        await agent.tool("Read", { path: "/a" })
        await agent.text("never reached")
        return { stopReason: "end_turn" }
      })
      let body = baseBody()
      const parsed = await readSse(await old.request(body))
      assert.equal(parsed.stopReason, "tool_use")
      const entry = stateEntries(file).find((item) => item.midTurn)
      assert.ok(entry?.workspace, "the step is parked with its folder")
      const original = fs.readFileSync(hooksFile(entry.workspace), "utf8")

      // the step's results reach the new host, which resumes there
      let hookSeen = null
      fresh.prompts.push(async (agent) => {
        hookSeen = fs.existsSync(hooksFile(agent.cwd))
        await agent.tool("Read", { path: "/b" })
        hookSeen = hookSeen && fs.existsSync(hooksFile(agent.cwd))
        await agent.text("done")
        return { stopReason: "end_turn" }
      })
      body = continueWithToolResults(body, parsed)
      const second = await readSse(await fresh.request(body))
      assert.equal(second.stopReason, "tool_use")
      assert.equal(calls(fresh, "session/resume").length, 1)
      assert.equal(fresh.acpSpawns[0].cwd, entry.workspace, "resumed in the same folder")

      // the old host's agy for the session stops now
      await oldHostStops(old, how)
      assert.ok(fs.existsSync(hooksFile(entry.workspace)), "the old host removed the folder the new host's agy runs in")
      assert.equal(fs.readFileSync(hooksFile(entry.workspace), "utf8"), original)

      body = continueWithToolResults(body, second)
      assert.equal((await readSse(await fresh.request(body))).stopReason, "end_turn")
      assert.equal(hookSeen, true)
    })
  })
}

// /tmp is cleaned and shared with the computer's other users on Linux: a
// parked session's folder can be gone and made again by one of them, who
// could then change the hooks agy runs there.
test("a session isn't resumed in a folder others can write", { skip: process.platform === "win32" }, async () => {
  await twoHosts(async ({ old, fresh, file }) => {
    old.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/a" })
      await agent.text("never reached")
      return { stopReason: "end_turn" }
    })
    let body = baseBody()
    const parsed = await readSse(await old.request(body))
    assert.equal(parsed.stopReason, "tool_use")
    const entry = stateEntries(file).find((item) => item.midTurn)
    fs.rmSync(entry.workspace, { recursive: true, force: true })
    fs.mkdirSync(entry.workspace)
    fs.chmodSync(entry.workspace, 0o777)

    body = continueWithToolResults(body, parsed)
    assert.equal((await readSse(await fresh.request(body))).stopReason, "end_turn")
    assert.notEqual(fresh.acpSpawns[0].cwd, entry.workspace, "agy ran in another user's folder")
    assert.deepEqual(fs.readdirSync(entry.workspace), [])
  })
})

for (const how of ["stop", "exit"]) {
  test("the old host still removes a folder no other host took (" + how + ")", async () => {
    await twoHosts(async ({ old }) => {
      assert.equal((await readSse(await old.request(baseBody()))).stopReason, "end_turn")
      const workspace = old.acpSpawns[0].cwd
      assert.ok(fs.existsSync(workspace))
      await oldHostStops(old, how)
      assert.equal(fs.existsSync(workspace), false)
    })
  })
}

test("a stop retries cleanup after another process releases the state lock", async () => {
  await twoHosts(async ({ old, file }) => {
    assert.equal((await readSse(await old.request(baseBody()))).stopReason, "end_turn")
    const { cwd } = old.acpSpawns[0]
    const unlock = holdStateLock(file)
    const timer = setTimeout(unlock, 250)
    try {
      await oldHostStops(old, "stop")
      assert.equal(fs.existsSync(cwd), false)
    } finally {
      clearTimeout(timer)
      unlock()
    }
  })
})

test("a resume under a persistently busy lock uses a separate workspace", async () => {
  await twoHosts(async ({ old, fresh, file }) => {
    old.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/a" })
      return { stopReason: "end_turn" }
    })
    const body = baseBody()
    const step = await readSse(await old.request(body))
    assert.equal(step.stopReason, "tool_use")
    const entry = stateEntries(file).find((item) => item.midTurn)
    const ownerFile = path.join(entry.workspace, ".agy-bridge-owner")
    const owner = fs.readFileSync(ownerFile, "utf8")
    const unlock = holdStateLock(file)
    try {
      const response = await readSse(await fresh.request(continueWithToolResults(body, step)))
      assert.equal(response.stopReason, "end_turn")
      const [resume] = calls(fresh, "session/resume")
      assert.equal(resume.params.sessionId, entry.sessionId)
      assert.notEqual(resume.params.cwd, entry.workspace)
      assert.ok(fs.existsSync(hooksFile(resume.params.cwd)))
      assert.equal(fs.readFileSync(ownerFile, "utf8"), owner)
    } finally {
      unlock()
    }
  })
})

test("the workspace ownership marker contains no control credential", async () => {
  await twoHosts(async ({ old }) => {
    assert.equal((await readSse(await old.request(baseBody()))).stopReason, "end_turn")
    const { cwd, env } = old.acpSpawns[0]
    assert.ok(env.AGY_BRIDGE_TOKEN)
    const owner = fs.readFileSync(path.join(cwd, ".agy-bridge-owner"), "utf8")
    assert.ok(owner.trim())
    assert.equal(owner.includes(env.AGY_BRIDGE_TOKEN), false)
  })
})

async function withKit(fn) {
  const kit = await createBridgeKit({ agentVersion: "1.5.19", sessionResume: true })
  try { return await fn(kit) } finally { await kit.dispose() }
}

test("a folder removed from under a live agy is made again before its next prompt", async () => {
  await withKit(async (kit) => {
    kit.prompts.push(async (agent) => {
      await agent.text("first")
      return { stopReason: "end_turn" }
    })
    let body = baseBody()
    assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
    const workspace = kit.acpSpawns[0].cwd
    const original = fs.readFileSync(hooksFile(workspace), "utf8")
    // anything else removing it: another host on an older plugin, a temp cleaner
    fs.rmSync(workspace, { recursive: true, force: true })

    let seen = null
    kit.prompts.push(async (agent) => {
      seen = fs.existsSync(hooksFile(agent.cwd)) && fs.readFileSync(hooksFile(agent.cwd), "utf8")
      await agent.text("second")
      return { stopReason: "end_turn" }
    })
    body = { ...body, messages: [...body.messages, { role: "assistant", content: [{ type: "text", text: "first" }] },
      { role: "user", content: "and the next thing" }] }
    assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
    assert.equal(kit.acpSpawns.length, 1, "the same agy")
    assert.equal(seen, original, "the hook's folder is back before the prompt")
    assert.ok(fs.existsSync(path.join(workspace, "AGENTS.md")))
  })
})

test("a folder removed in the middle of a tool loop is made again before the results go back", async () => {
  await withKit(async (kit) => {
    let seen = null
    kit.prompts.push(async (agent) => {
      await agent.tool("Read", { path: "/a" })
      seen = fs.existsSync(hooksFile(agent.cwd))
      await agent.text("done")
      return { stopReason: "end_turn" }
    })
    let body = baseBody()
    const parsed = await readSse(await kit.request(body))
    assert.equal(parsed.stopReason, "tool_use")
    fs.rmSync(kit.acpSpawns[0].cwd, { recursive: true, force: true })
    body = continueWithToolResults(body, parsed)
    assert.equal((await readSse(await kit.request(body))).stopReason, "end_turn")
    assert.equal(seen, true, "the model's next call finds the hook's folder")
  })
})
