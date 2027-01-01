// plugins#2135: outside Windows the bridge wrote its `nc` shim only into a
// new folder under os.tmpdir(). On a temp folder mounted noexec (hardened
// /tmp, Docker's --tmpfs) agy couldn't run it, so every request with tools
// waited the whole tool-list time for a 502 that magpie asked again, and
// each check made yet another folder there, which retired every agy. The
// shim now goes to the first folder that runs it, and with none a request
// with tools is refused at once.
//
// bun test ./shim-noexec.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { READ_TOOL, baseBody, createBridgeKit, readSse } from "./testkit.mjs"

const PREFIX = "agy-bridge-bin-"

async function withKit(noexec, fn) {
  let kit
  // As agy does: it runs `nc` from PATH, and only the bridge's own shim,
  // there and executable on its filesystem, reaches the MCP server.
  const shimFirst = (env) => {
    const file = path.join(String(env.PATH).split(path.delimiter)[0], "nc")
    try {
      if (!fs.statSync(file).isFile() || !fs.statSync(file).size) return false
      fs.accessSync(file, fs.constants.X_OK)
      return !kit.noexec?.(file)
    } catch {
      return false
    }
  }
  kit = await createBridgeKit({
    platform: "linux", listTools: shimFirst,
    env: { AGY_BRIDGE_TOOL_LIST_WAIT_MS: "200" },
  })
  kit.noexec = noexec(kit)
  kit.shimFirst = shimFirst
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

// a shim dir made right in the temp folder (os.tmpdir() is kit.tmp)
const inTemp = (kit) => (file) => path.dirname(path.dirname(file)) === kit.tmp && path.basename(path.dirname(file)).startsWith(PREFIX)
const anywhere = () => (file) => path.basename(path.dirname(file)).startsWith(PREFIX)

const shimDirOf = (spawn) => String(spawn.env.PATH).split(path.delimiter)[0]
const dataDir = (kit) => path.join(kit.home, ".local", "share", "magpie-agy-cli")
const shimDirsIn = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.startsWith(PREFIX)) : []
const withTools = (name) => baseBody({ tools: [READ_TOOL], system: name, messages: [{ role: "user", content: name }] })
const noTools = (name, more = []) => baseBody({ tools: undefined, system: name, messages: [{ role: "user", content: name }, ...more] })

async function ok(kit, body) {
  const parsed = await readSse(await kit.request(body))
  assert.equal(parsed.error, null, JSON.stringify(parsed.error))
  assert.equal(parsed.stopReason, "end_turn")
  return parsed
}

test("a temp folder mounted noexec gets no shim: it goes to the plugin's own folder, and the tools load", async () => {
  await withKit(inTemp, async (kit) => {
    await ok(kit, withTools("one"))
    const dir = shimDirOf(kit.acpSpawns[0])
    assert.equal(path.dirname(dir), dataDir(kit))
    assert.ok(kit.shimFirst(kit.acpSpawns[0].env))
    // a POSIX mode is no window's: NTFS reports 0o666 for a folder the bridge
    // made 0o700 (plugins#2404, the class of #1584)
    if (process.platform !== "win32") assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
    assert.ok(kit.listings.some((listing) => listing.spawn === 0 && listing.tools.includes("Read")),
      `the agy never listed Read: ${JSON.stringify(kit.listings)}`)
    assert.deepEqual(shimDirsIn(kit.tmp), [], "the folder whose shim couldn't run was left behind")

    await ok(kit, withTools("two"))
    assert.equal(shimDirOf(kit.acpSpawns[1]), dir, "the shim moved between two requests")
  })
})

test("with no folder that runs the shim, a request with tools is refused at once, and one without keeps its agy", async () => {
  await withKit(anywhere, async (kit) => {
    const response = await kit.request(withTools("one"))
    const text = await response.text()
    assert.equal(response.status, 501, text)
    assert.equal(kit.acpSpawns.length, 0, "an agy was started for tools it could never load")
    const error = JSON.parse(text).error
    assert.equal(error.code, "tools_not_loaded")
    assert.match(error.message, /can't load the request's 1 tool: the `nc` shim .* can't be executed in any folder tried/)
    assert.match(error.message, new RegExp(kit.tmp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    assert.match(error.message, /noexec\? Start magpie with TMPDIR set to a folder that allows executables/)
    // one folder kept, not one per folder tried
    assert.equal(shimDirsIn(kit.tmp).length + shimDirsIn(dataDir(kit)).length +
      shimDirsIn(path.join(kit.tmp, "state", "agy-bridge")).length, 1)

    await ok(kit, noTools("two"))
    await ok(kit, noTools("two", [{ role: "assistant", content: "ok" }, { role: "user", content: "again" }]))
    assert.equal(kit.acpSpawns.length, 1, "the follow-up got a new agy: the shim folder moved under it")
    await ok(kit, noTools("three"))
    assert.equal(new Set(kit.acpSpawns.map(shimDirOf)).size, 1, "each check made a new shim folder")
  })
})

test("a shim folder whose filesystem stops running it is removed, and the next is made where one runs", async () => {
  let blocked = false
  await withKit((kit) => (file) => blocked && inTemp(kit)(file), async (kit) => {
    await ok(kit, withTools("one"))
    const first = shimDirOf(kit.acpSpawns[0])
    assert.equal(path.dirname(first), kit.tmp)
    blocked = true

    await ok(kit, withTools("two"))
    const moved = shimDirOf(kit.acpSpawns[1])
    assert.equal(path.dirname(moved), dataDir(kit))
    assert.equal(fs.existsSync(first), false, "the given-up folder was left behind")
    assert.ok(kit.listings.some((listing) => listing.spawn === 1 && listing.tools.includes("Read")))
  })
})

test("a shim folder left in the plugin's own folder by a host that is gone is removed; a live host's stays", async () => {
  await withKit(inTemp, async (kit) => {
    const dir = dataDir(kit)
    fs.mkdirSync(dir, { recursive: true })
    // pids above any pid_max: no such process
    const gone = path.join(dir, `${PREFIX}4194399-abc123`)
    const live = path.join(dir, `${PREFIX}${process.ppid}-def456`)
    for (const leftover of [gone, live]) {
      fs.mkdirSync(leftover, { mode: 0o700 })
      fs.writeFileSync(path.join(leftover, "nc"), "#!/bin/sh\n", { mode: 0o700 })
    }
    await ok(kit, withTools("one"))
    assert.equal(fs.existsSync(gone), false)
    assert.equal(fs.existsSync(live), true)
  })
})
