// Devin's SWE-2 names a call "Bash:0#a65b6a5e02194b87bbc796c4428c946d"
// (yetone/magpie#1304, StarMoonCity's capture). Claude Code takes a
// tool_use id only of [A-Za-z0-9_-] and dropped every such call ("The
// model's tool call could not be parsed"). The id goes out safe, and its
// result goes back to Devin under the id Devin gave.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { _internal } from "./index.mjs"

const { PB, frame, fields, build, complete } = _internal
const real = globalThis.fetch
const tmp = mkdtempSync(join(tmpdir(), "devin-tool-ids-"))
// the mapping files go in a data home of this file's own, and the real one
// is put back after each test, so no other test file sees it changed
const realData = process.env.XDG_DATA_HOME
beforeEach(() => {
  process.env.XDG_DATA_HOME = join(tmp, "data")
  _internal.forgetIDs() // each test reads the files, not ids an earlier one kept in memory
})
afterEach(() => {
  globalThis.fetch = real
  realData === undefined ? delete process.env.XDG_DATA_HOME : (process.env.XDG_DATA_HOME = realData)
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
const dataDir = (...p) => join(tmp, "data", "opencode-devin-auth", "call-ids", ...p)

const RAW = "Bash:0#a65b6a5e02194b87bbc796c4428c946d" // the reporter's literal id
const ARGS = '{"command":"date","description":"Print the date"}'
const SAFE = /^[A-Za-z0-9_-]+$/
const enc = new TextEncoder()
const dec = new TextDecoder()

const reply = (raw) => {
  const call = new PB().str(1, raw).str(2, "Bash").str(3, ARGS).done()
  const msg = new PB().bytes(6, call).varint(5, 10).bytes(7, new PB().varint(2, 10).varint(3, 5).done()).done()
  const end = enc.encode("{}")
  const tail = new Uint8Array(5 + end.length)
  tail[0] = 2
  new DataView(tail.buffer).setUint32(1, end.length)
  tail.set(end, 5)
  return new Response(new Blob([frame(msg), tail]))
}

const ask = async (stream, raw) => {
  globalThis.fetch = async () => reply(raw)
  const res = await complete(
    { key: "k", server: "https://devin.test", families: _internal.familiesOf(_internal.SNAPSHOT) },
    { model: "swe-2", stream, messages: [{ role: "user", content: "用 Bash 跑一下 date" }] },
  )
  return res.text()
}

const sentIDs = (chat) => {
  const out = { calls: [], answers: [] }
  for (const f of fields(build(chat, "swe-2-high", "k"))) {
    if (f.num !== 3 || f.wire !== 2) continue
    for (const g of fields(f.data)) {
      if (g.num === 6) out.calls.push(dec.decode(fields(g.data).find((h) => h.num === 1).data))
      if (g.num === 7) out.answers.push(dec.decode(g.data))
    }
  }
  return out
}

const answered = (id) => ({
  messages: [
    { role: "user", content: "用 Bash 跑一下 date" },
    { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "Bash", arguments: ARGS } }] },
    { role: "tool", tool_call_id: id, content: "Thu Oct  8 10:00:00 CST 2026" },
  ],
})

// a call_<16 hex>#<32 hex> id, 54 characters: too long for dv_ in 64
const LONG_CALL = "call_0123456789abcdef#00112233445566778899aabbccddeeff"

for (const raw of [RAW, LONG_CALL])
  for (const stream of [false, true])
    test(`Devin's call id ${raw.slice(0, 7)}… goes out of [A-Za-z0-9_-] only, at most 64, and comes back as Devin gave it (${stream ? "streamed" : "whole"})`, async () => {
      const body = await ask(stream, raw)
      let id
      if (stream) {
        for (const line of body.split("\n"))
          if (line.startsWith("data: {")) id ??= JSON.parse(line.slice(6)).choices?.[0]?.delta?.tool_calls?.[0]?.id
      } else id = JSON.parse(body).choices[0].message.tool_calls[0].id
      expect(id).toMatch(SAFE)
      expect(id.length).toBeLessThanOrEqual(64)
      const sent = sentIDs(answered(id))
      expect(sent.calls).toEqual([raw])
      expect(sent.answers).toEqual([raw])
    })

test("a safe id goes both ways as it came", () => {
  for (const id of ["toolu_01AbC", "call_abc-123"]) {
    expect(_internal.outID(id)).toBe(id)
    expect(sentIDs(answered(id))).toEqual({ calls: [id], answers: [id] })
  }
})

test("an id of the caller's own that begins dv_ goes both ways as it came", () => {
  for (const id of ["dv_", "dv_abc", "dv_QmFzaDowI2E"]) expect(_internal.inID(_internal.outID(id))).toBe(id)
  // not one outID makes: sent to Devin untouched
  for (const id of ["dv_", "dv_abc"]) expect(sentIDs(answered(id))).toEqual({ calls: [id], answers: [id] })
})

// a Devin id of the lengths Devin gives (call_<16 hex>#<32 hex> is 54
// characters) went out as 75 characters of dv_ base64url, and OpenAI's
// Responses API turns a switched session's history away with HTTP 400
// string_above_max_length on input[N].call_id (its cap is 64). Nothing now
// goes out over 64. Devin's shapes pack their hex as bytes (dx_) and carry
// the whole id; only a shape that still doesn't fit goes out as a hash
// (dh_), the id kept in a file the hash names.
const LONG_READ = "read:12#00112233445566778899aabbccddeeff"
const LONG_TEXT = "Bash:" + "q".repeat(60) // no hex to pack: 65 bytes
const HASHED = /^dh_[A-Za-z0-9_-]{24}$/
const PACKED = /^dx_[A-Za-z0-9_-]+$/
const files = () => (existsSync(dataDir()) ? readdirSync(dataDir()) : [])

test("no encoded id exceeds 64 characters, and every shape comes back as it went", () => {
  expect(LONG_CALL.length).toBe(54) // call_ + 16 hex + # + 32 hex
  for (const id of [RAW, LONG_CALL, LONG_READ, LONG_TEXT, "toolu_01AbC", "x".repeat(200), "读取:" + "é".repeat(30), "call_" + "AB".repeat(30)]) {
    const enc = _internal.outID(id)
    expect(enc.length).toBeLessThanOrEqual(64)
    expect(enc).toMatch(SAFE)
    expect(_internal.inID(enc)).toBe(id)
  }
})

test("Devin's call_…#… goes out as dx_, its hex packed, with no file written", () => {
  const before = files()
  const enc = _internal.outID(LONG_CALL)
  expect(enc).toMatch(PACKED)
  expect(enc.length).toBe(49)
  expect(_internal.inID(enc)).toBe(LONG_CALL)
  expect(files()).toEqual(before)
  // the short shapes keep dv_, as before
  for (const id of [RAW, LONG_READ]) expect(_internal.outID(id)).toMatch(/^dv_/)
})

test("dx_ round trips with the data home read-only: no file is needed", () => {
  const ro = join(tmp, "readonly")
  mkdirSync(ro)
  chmodSync(ro, 0o500)
  process.env.XDG_DATA_HOME = ro
  try {
    for (const id of [LONG_CALL, "call_fedcba9876543210#" + "0f".repeat(16), "Bash:3#" + "ab".repeat(24)]) {
      const enc = _internal.outID(id)
      expect(enc).toMatch(PACKED)
      expect(enc.length).toBeLessThanOrEqual(64)
      expect(_internal.inID(enc)).toBe(id)
      expect(sentIDs(answered(enc))).toEqual({ calls: [id], answers: [id] })
    }
    expect(readdirSync(ro)).toEqual([])
  } finally {
    chmodSync(ro, 0o700)
  }
})

test("hex packs only lowercase, even runs of 8 or more: the id comes back letter for letter", () => {
  for (const id of ["a:" + "AbCd".repeat(20), "x#" + "abc".repeat(25), "q:" + "0123456".repeat(9), "z:" + "abcdef0".repeat(9) + "#" + "9".repeat(31)]) {
    const enc = _internal.outID(id)
    expect(enc.length).toBeLessThanOrEqual(64)
    expect(_internal.inID(enc)).toBe(id)
  }
  // a hex run past 127 bytes takes more than one segment
  const big = "r:" + "ab".repeat(130)
  expect(_internal.inID(_internal.dxOf(big))).toBe(big)
})

test("a dx_ id dxOf never makes comes back unchanged", () => {
  for (const id of ["dx_", "dx_abc", "dx_AA", "dx_" + Buffer.from([0x85, 1, 2]).toString("base64url"), "dx_" + Buffer.from([0x02, 0x61, 0x62, 0x00]).toString("base64url")])
    expect(_internal.inID(id)).toBe(id)
  // a caller's own id beginning dx_ goes out encoded and comes back as it was
  for (const id of ["dx_", "dx_abc"]) {
    expect(_internal.outID(id)).not.toBe(id)
    expect(_internal.inID(_internal.outID(id))).toBe(id)
  }
})

test("a shape that doesn't pack goes out as dh_ and its sha256, the id kept in the file the hash names", async () => {
  const enc = _internal.outID(LONG_TEXT)
  expect(enc).toMatch(HASHED)
  expect(enc.length).toBe(27)
  await _internal.idsWritten() // written in the background, off the request's path
  expect(readFileSync(dataDir(enc), "utf8")).toBe(LONG_TEXT)
  expect(_internal.outID(LONG_TEXT)).toBe(enc)
  expect(_internal.inID(enc)).toBe(LONG_TEXT)
})

test("a dh_ id with no file behind it comes back unchanged, never an error", () => {
  expect(_internal.inID("dh_" + "a".repeat(24))).toBe("dh_" + "a".repeat(24))
})

test("a dv_ id of an old session decodes as before, however long it is", () => {
  // sessions written before the cap carry dv_ ids over 64; the history
  // that stays on devin/* still decodes them to the id Devin gave
  for (const id of [RAW, LONG_CALL, LONG_READ]) {
    const legacy = "dv_" + Buffer.from(id).toString("base64url")
    expect(_internal.inID(legacy)).toBe(id)
    expect(sentIDs(answered(legacy))).toEqual({ calls: [id], answers: [id] })
  }
  const legacy75 = "dv_" + Buffer.from(LONG_CALL).toString("base64url")
  expect(legacy75.length).toBe(75) // the length that broke OpenAI
})

test("a long safe id, and an id beginning dh_, are encoded too", () => {
  for (const safeLong of ["z".repeat(71), "c" + "a".repeat(70)]) {
    const enc = _internal.outID(safeLong)
    expect(enc).not.toBe(safeLong)
    expect(enc.length).toBeLessThanOrEqual(64)
    expect(_internal.inID(enc)).toBe(safeLong)
  }
  for (const id of ["dh_x", "dh_" + "z".repeat(24)]) {
    const own = _internal.outID(id)
    expect(own).not.toBe(id) // an id the decode would read as encoded never goes out bare
    expect(_internal.inID(own)).toBe(id)
  }
})

test("a dh_ id read once is kept in memory; with its file and memory gone it comes back unchanged", async () => {
  const enc = _internal.outID(LONG_TEXT)
  await _internal.idsWritten()
  _internal.forgetIDs()
  expect(_internal.inID(enc)).toBe(LONG_TEXT) // read from the file
  rmSync(dataDir(enc))
  expect(_internal.inID(enc)).toBe(LONG_TEXT) // from memory, no file read
  _internal.forgetIDs()
  expect(_internal.inID(enc)).toBe(enc)
})

test("dv_ up to 45 bytes, then dx_ or dh_: the cutover sits exactly at 64", () => {
  const at45 = "a:" + "x".repeat(43)
  const at46 = "a:" + "x".repeat(44) // nothing to pack: dx_ would be 66
  expect(_internal.outID(at45)).toMatch(/^dv_/)
  expect(_internal.outID(at45).length).toBe(63)
  expect(_internal.outID(at46)).toMatch(HASHED)
  for (const id of [at45, at46]) expect(_internal.inID(_internal.outID(id))).toBe(id)
})

test("a mapping that can't be written still sends a dh_ id, decodes it in this run, and says so once", async () => {
  // the data home is a file: no folder can be made under it
  const blocked = join(tmp, "blocked")
  writeFileSync(blocked, "")
  process.env.XDG_DATA_HOME = blocked
  const said = []
  const realError = console.error
  console.error = (...a) => said.push(a.join(" "))
  try {
    for (const id of [LONG_TEXT, LONG_TEXT + "q"]) {
      const enc = _internal.outID(id)
      expect(enc).toMatch(HASHED)
      expect(_internal.inID(enc)).toBe(id) // kept in memory
    }
    await _internal.idsWritten()
  } finally {
    console.error = realError
  }
  expect(said.length).toBe(1)
  expect(said[0]).toContain("couldn't keep a long tool call id")
})

test("a file holding another id is never taken for this one, and is rewritten", async () => {
  const enc = _internal.outID(LONG_TEXT)
  await _internal.idsWritten()
  _internal.forgetIDs()
  writeFileSync(dataDir(enc), "something else")
  expect(_internal.inID(enc)).toBe(enc) // its hash doesn't match: not decoded
  expect(_internal.outID(LONG_TEXT)).toBe(enc)
  await _internal.idsWritten()
  _internal.forgetIDs()
  expect(_internal.inID(enc)).toBe(LONG_TEXT) // from the rewritten file
})

test("two writes of one id at once both land, with no warning", async () => {
  const said = []
  const realError = console.error
  console.error = (...a) => said.push(a.join(" "))
  try {
    const enc = _internal.outID(LONG_TEXT)
    _internal.forgetIDs()
    _internal.outID(LONG_TEXT) // a second write before the first is done
    await _internal.idsWritten()
    expect(readFileSync(dataDir(enc), "utf8")).toBe(LONG_TEXT)
    expect(files().filter((f) => f.startsWith("."))).toEqual([])
  } finally {
    console.error = realError
  }
  expect(said).toEqual([])
})

test("files older than 30 days are pruned, newer ones kept", async () => {
  const enc = _internal.outID(LONG_TEXT)
  const old = _internal.outID(LONG_TEXT + "old")
  await _internal.idsWritten()
  const past = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
  utimesSync(dataDir(old), past, past)
  await _internal.pruneIDs()
  expect(existsSync(dataDir(enc))).toBe(true)
  expect(existsSync(dataDir(old))).toBe(false)
})

