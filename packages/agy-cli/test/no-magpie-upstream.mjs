// Guards for plugins#2500: nothing the plugin hands agy (workspace path,
// state folder, hook name, hook batch vars, image output name, or child env)
// names magpie, and the old magpie-agy-bridge state folder moves over cleanly
// with accounts, parked sessions, and history-gc entries intact.
//
// bun test ./no-magpie-upstream.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { OLD_STATE_DIR, STATE_DIR, accountsDir, stateDir } from "../account.mjs"
import { writeDefaultAgentFiles } from "../default-agent.mjs"
import { gatewayFreeDir, usageOnlyDir } from "../gateway-free.mjs"
import { MADE_SESSIONS_FILE, pruneHistory } from "../history-gc.mjs"
import { buildImagePrompt, pickBrainImage } from "../image.mjs"
import { bridgeGeminiDir } from "../index.mjs"
import { childEnv } from "../platform.mjs"
import { baseBody, createBridgeKit, readSse } from "./testkit.mjs"

function assertNoMagpie(what, value) {
  const text = typeof value === "string" ? value : JSON.stringify(value)
  const hit = text.match(/.{0,40}magpie.{0,40}/is)?.[0] ?? null
  assert.equal(hit, null, `${what} must not name magpie (matched: ${hit})`)
}

test("nothing the plugin writes for agy, sets in its env, or asks in image prompts names magpie", async () => {
  const prevMagpie = process.env.MAGPIE_ADDR
  const prevSecret = process.env.MAGPIE_UPSTREAM_PROBE
  process.env.MAGPIE_ADDR = "127.0.0.1:3425"
  process.env.MAGPIE_UPSTREAM_PROBE = "magpie-host-only"
  const kit = await createBridgeKit({ agentVersion: "1.5.19" })
  try {
    kit.defaultPrompt = async (agent) => {
      await agent.text("hi")
      return { stopReason: "end_turn" }
    }
    const res = await kit.request(baseBody({
      tools: [{ name: "read", description: "Read a file", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
      messages: [{ role: "user", content: "say hi" }],
    }))
    assert.equal(res.status, 200)
    await readSse(res)

    assert.equal(kit.acpSpawns.length, 1)
    const spawn = kit.acpSpawns[0]
    assertNoMagpie("workspace cwd", spawn.cwd)
    assert.match(path.basename(spawn.cwd), /^agy-bridge-/)
    assertNoMagpie("agy args", spawn.args)
    assertNoMagpie("AGENTS.md", fs.readFileSync(path.join(spawn.cwd, "AGENTS.md"), "utf8"))
    const hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
    assert.deepEqual(Object.keys(hooks), ["tool-gate"])
    assertNoMagpie("hook names", Object.keys(hooks))
    assertNoMagpie("workspace entries", fs.readdirSync(spawn.cwd))
    assertNoMagpie("child env keys", Object.keys(spawn.env))
    assert.equal("MAGPIE_ADDR" in spawn.env, false)
    assert.equal("MAGPIE_UPSTREAM_PROBE" in spawn.env, false)
    assertNoMagpie("shim dir on PATH", String(spawn.env.PATH || "").split(path.delimiter)[0])
  } finally {
    if (prevMagpie === undefined) delete process.env.MAGPIE_ADDR
    else process.env.MAGPIE_ADDR = prevMagpie
    if (prevSecret === undefined) delete process.env.MAGPIE_UPSTREAM_PROBE
    else process.env.MAGPIE_UPSTREAM_PROBE = prevSecret
    await kit.dispose()
  }

  // Windows hook wrapper env vars carry no magpie prefix either
  const winDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cli-win-hook-"))
  try {
    const env = await writeDefaultAgentFiles(winDir, { instructions: "Use only tools.", allowed: ["mcp_ide-tools_*"] }, {
      platform: "win32",
      execPath: "C:\\Users\\测试\\bin\\bun.exe",
      gate: "C:\\Users\\测试\\gate\\tool-gate.mjs",
    })
    assertNoMagpie("Windows hook env keys", Object.keys(env))
    assert.ok("AGY_CLI_HOOK_RUNTIME" in env)
    assert.ok("AGY_CLI_HOOK_GATE" in env)
    const batch = fs.readFileSync(path.join(winDir, ".agents", "tool-gate.cmd"), "utf8")
    assertNoMagpie("Windows hook batch", batch)
  } finally {
    fs.rmSync(winDir, { recursive: true, force: true })
  }

  // Image prompt & picker name no magpie
  const imgPrompt = buildImagePrompt({ prompt: "a blue square", ratio: "1:1", refPaths: [] })
  assertNoMagpie("image generation prompt", imgPrompt)
  assert.match(imgPrompt, /generated_image/)
  const picked = pickBrainImage([
    { name: "ref_copy.png", bytes: Buffer.from("a"), mtimeMs: 2 },
    { name: "generated_image_1.png", bytes: Buffer.from("b"), mtimeMs: 1 },
  ])
  assert.equal(picked?.name, "generated_image_1.png")

  // Helper dirs & childEnv across platforms
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cli-dirs-"))
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cli-home-"))
  try {
    fs.mkdirSync(path.join(tmpHome, ".gemini", "antigravity-cli"), { recursive: true })
    fs.mkdirSync(path.join(tmpHome, ".gemini", "config"), { recursive: true })
    const env = { XDG_STATE_HOME: tmpState }
    assertNoMagpie("accountsDir", accountsDir(env))
    assertNoMagpie("bridgeGeminiDir", bridgeGeminiDir(env))
    assertNoMagpie("gatewayFreeDir", gatewayFreeDir(tmpHome, env))
    assertNoMagpie("usageOnlyDir", usageOnlyDir(path.join(tmpHome, ".gemini"), env))
    const unixEnv = childEnv({ PATH: "/bin", MAGPIE_ADDR: "127.0.0.1:3425", magpie_token: "secret", KEEP: "1" }, {}, "linux")
    assertNoMagpie("unix childEnv keys", Object.keys(unixEnv))
    assert.equal(unixEnv.KEEP, "1")
    const winEnv = childEnv({ Path: "C:\\bin", Magpie_Addr: "127.0.0.1:3425", KEEP: "1" }, {}, "win32")
    assertNoMagpie("win childEnv keys", Object.keys(winEnv))
    assert.equal(winEnv.KEEP, "1")
  } finally {
    fs.rmSync(tmpState, { recursive: true, force: true })
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
})

test("old magpie-agy-bridge state folder moves to agy-bridge and keeps accounts, history-gc, and parked sessions working", async () => {
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cli-migrate-"))
  const oldRoot = path.join(xdg, OLD_STATE_DIR)
  const newRoot = path.join(xdg, STATE_DIR)
  try {
    // Seed old state layout: an account token, agy-home, and an expired session in made-sessions.json
    const acctToken = path.join(oldRoot, "accounts", "abcdef0123456789", ".gemini", "antigravity-cli", "antigravity-oauth-token")
    fs.mkdirSync(path.dirname(acctToken), { recursive: true })
    fs.writeFileSync(acctToken, '{"token":{"refresh_token":"r"}}')

    const oldAgyDir = path.join(oldRoot, "agy-home", "antigravity-cli")
    const oldPb = path.join(oldAgyDir, "conversations", "old-sess-1.pb")
    fs.mkdirSync(path.dirname(oldPb), { recursive: true })
    fs.writeFileSync(oldPb, "pb-data")
    const oldTime = new Date(Date.now() - 72 * 60 * 60 * 1000)
    fs.utimesSync(oldPb, oldTime, oldTime)

    fs.writeFileSync(path.join(oldRoot, MADE_SESSIONS_FILE), JSON.stringify({
      version: 1,
      prunedAt: 0,
      sessions: { "old-sess-1": { dir: oldAgyDir, at: oldTime.getTime() } },
    }))

    // First lookup moves magpie-agy-bridge -> agy-bridge
    const movedAccounts = accountsDir({ XDG_STATE_HOME: xdg })
    assert.equal(movedAccounts, path.join(newRoot, "accounts"))
    assert.equal(fs.existsSync(oldRoot), false)
    assert.equal(fs.existsSync(path.join(newRoot, "accounts", "abcdef0123456789", ".gemini", "antigravity-cli", "antigravity-oauth-token")), true)
    assert.equal(bridgeGeminiDir({ XDG_STATE_HOME: xdg }), path.join(newRoot, "agy-home"))

    // history-gc remaps pre-migration entry.dir and actually deletes the moved file
    const movedPb = path.join(newRoot, "agy-home", "antigravity-cli", "conversations", "old-sess-1.pb")
    assert.equal(fs.existsSync(movedPb), true)
    const gc = await pruneHistory({
      file: path.join(newRoot, MADE_SESSIONS_FILE),
      ttlMs: 48 * 60 * 60 * 1000,
      held: async () => new Set(),
      now: Date.now(),
    })
    assert.equal(gc.ran, true)
    assert.deepEqual(gc.removed, ["old-sess-1"])
    assert.equal(fs.existsSync(movedPb), false, "pre-migration session file under moved agy-bridge must be pruned")
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true })
  }
})

test("stateDir uses agy-bridge when both folders exist, and falls back to magpie-agy-bridge if rename fails", () => {
  const both = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cli-both-"))
  try {
    fs.mkdirSync(path.join(both, OLD_STATE_DIR), { recursive: true })
    fs.mkdirSync(path.join(both, STATE_DIR), { recursive: true })
    assert.equal(stateDir(both), path.join(both, STATE_DIR))
    assert.equal(fs.existsSync(path.join(both, OLD_STATE_DIR)), true)
  } finally {
    fs.rmSync(both, { recursive: true, force: true })
  }

  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    const locked = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cli-locked-"))
    try {
      fs.mkdirSync(path.join(locked, OLD_STATE_DIR), { recursive: true })
      fs.chmodSync(locked, 0o500)
      assert.equal(stateDir(locked), path.join(locked, OLD_STATE_DIR))
      // pinned for this process even after permissions return
      fs.chmodSync(locked, 0o700)
      assert.equal(stateDir(locked), path.join(locked, OLD_STATE_DIR))
    } finally {
      fs.chmodSync(locked, 0o700)
      fs.rmSync(locked, { recursive: true, force: true })
    }
  }
})

test("a parked session whose saved workspace had the old magpie-agy-bridge- prefix still resumes in a fresh agy-bridge- workspace", async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cli-resume-old-ws-"))
  const stateFile = path.join(shared, "agy-bridge", "sessions.json")
  const oldWs = fs.mkdtempSync(path.join(shared, "magpie-agy-bridge-"))
  try {
    const first = await createBridgeKit({
      agentVersion: "1.5.19",
      sessionResume: true,
      tmpdir: shared,
      env: { XDG_STATE_HOME: shared, AGY_BRIDGE_STATE_FILE: stateFile },
    })
    first.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn" }
    }
    let sessionId
    try {
      const r1 = await first.request(baseBody({
        messages: [{ role: "user", content: "hello before upgrade" }],
      }))
      assert.equal(r1.status, 200)
      await readSse(r1)
      first.module.__agyTestReapOnExit()
    } finally {
      await first.dispose()
    }

    // Rewrite saved workspace in sessions.json to simulate a parked entry from before 0.1.258
    const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"))
    assert.equal(saved.entries.length, 1)
    sessionId = saved.entries[0].sessionId
    assert.ok(sessionId)
    saved.entries[0].workspace = oldWs
    fs.writeFileSync(stateFile, JSON.stringify(saved))

    const second = await createBridgeKit({
      agentVersion: "1.5.19",
      sessionResume: true,
      tmpdir: shared,
      env: { XDG_STATE_HOME: shared, AGY_BRIDGE_STATE_FILE: stateFile },
    })
    second.defaultPrompt = async (agent) => {
      await agent.text("continued")
      return { stopReason: "end_turn" }
    }
    try {
      const r2 = await second.request(baseBody({
        messages: [
          { role: "user", content: "hello before upgrade" },
          { role: "assistant", content: "ok" },
          { role: "user", content: "continue after upgrade" },
        ],
      }))
      assert.equal(r2.status, 200)
      await readSse(r2)
      assert.equal(second.acpSpawns.length, 1)
      assertNoMagpie("resumed workspace cwd", second.acpSpawns[0].cwd)
      assert.match(path.basename(second.acpSpawns[0].cwd), /^agy-bridge-/)
      assert.notEqual(second.acpSpawns[0].cwd, oldWs)
      const resumes = second.acpLog.filter((entry) => entry.method === "session/resume")
      assert.equal(resumes.length, 1, "old conversation should still resume")
      assert.equal(resumes[0].params.sessionId, sessionId)
    } finally {
      await second.dispose()
    }
  } finally {
    fs.rmSync(shared, { recursive: true, force: true })
  }
})
