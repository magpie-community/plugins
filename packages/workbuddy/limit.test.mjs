// plugins#2668: a 429 whose vendor-named reset is seconds away must rest
// the account until that exact time, not to the minute, and a second
// refusal inside that window must push the rest out (a backoff) instead of
// leaving it where the first one left it.
//
// WorkBuddy names the reset to the second ("your usage will reset at
// 2026-12-17 16:23:19 UTC+8"), and magpie holds that model on that account
// until the reset it is told. The plugin reads that instant itself and
// hands it over as resets_at, so the rest is held to the second: a reset
// less than a minute away frees the account up to 59 seconds early
// otherwise, and every request in that window is refused the same way.
//
// The clock is read as it is passed in, and the vendor's body is the one
// here, so nothing waits in real time and no request goes out.
import { beforeAll, expect, test } from "bun:test"
import { realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { _internal } from "./index.mjs"

const { explained } = _internal

beforeAll(() => {
  // as usage.test.mjs: run with HOME=$(mktemp -d) bun test
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
})

const at = (s) => Date.parse(s)

// the seconds since the epoch of the reset WorkBuddy names
const RESET = at("2026-12-17T16:23:19+08:00")
// the same instant to the minute: what a rest read to the minute ends at
const MINUTE = at("2026-12-17T16:23:00+08:00")

// WorkBuddy AI's refusal: its own envelope, its words naming the reset
const ai = (reset = "2026-12-17 16:23:19") =>
  new Response(
    JSON.stringify({
      code: 0,
      msg: `usage exceeds frequency limit, but don't worry, your usage will reset at ${reset} UTC+8, alternatively, you can switch to the other models to continue using it.`,
      requestId: "r1",
    }),
    { status: 429, headers: { "content-type": "application/json" } },
  )

// the China build's refusal: the same limit in its own words, and the code
// that has the plugin answer in its own shape
const cn = (reset = "2026-12-17 16:23:19") =>
  new Response(
    JSON.stringify({
      code: 14018,
      msg: `WorkBuddy: 您的使用量已超出频率限制，将在 ${reset} UTC+8 重置，您也可以切换其他模型继续使用。`,
      requestId: "r2",
    }),
    { status: 429, headers: { "content-type": "application/json" } },
  )

// a refusal that names no reset: nothing to hold the account for
const plain = () => new Response(JSON.stringify({ code: 0, msg: "too many requests" }), { status: 429, headers: { "content-type": "application/json" } })

test("a 429 whose reset is seconds away rests the account until that second", async () => {
  const now = at("2026-12-17T16:22:53+08:00")
  const res = await explained(ai(), "", { key: "ai|one", now })
  expect(res.status).toBe(429)
  const body = await res.json()
  expect(body.resets_at).toBe(Math.floor(RESET / 1000))
  // not the minute the reset falls in
  expect(body.resets_at).not.toBe(Math.floor(MINUTE / 1000))
  // the vendor's own words are still there
  expect(body.msg).toContain("your usage will reset at 2026-12-17 16:23:19 UTC+8")
  // and the seconds until it, for an agent that reads the header
  expect(res.headers.get("retry-after")).toBe(String(Math.floor(RESET / 1000) - Math.floor(now / 1000)))
})

test("the China build's refusal names its reset the same way", async () => {
  const now = at("2026-12-17T16:22:53+08:00")
  const res = await explained(cn(), "", { key: "cn|one", now })
  expect(res.status).toBe(429)
  const { error } = await res.json()
  expect(error.resets_at).toBe(Math.floor(RESET / 1000))
  expect(error.resets_at).not.toBe(Math.floor(MINUTE / 1000))
  expect(error.message).toContain("将在 2026-12-17 16:23:19 UTC+8 重置")
})

test("a second refusal inside the window pushes the rest out", async () => {
  const key = "backoff|one"
  const first = await explained(ai(), "", { key, now: at("2026-12-17T16:23:05+08:00") })
  const again = await explained(ai(), "", { key, now: at("2026-12-17T16:23:10+08:00") })
  const one = (await first.json()).resets_at
  const two = (await again.json()).resets_at
  expect(one).toBe(Math.floor(RESET / 1000))
  // the window is still spent, so the rest is longer than the first one
  expect(two).toBeGreaterThan(one)
})

test("a refusal that names no reset holds the account for nothing", async () => {
  const res = await explained(plain(), "", { key: "plain|one", now: at("2026-12-17T16:22:53+08:00") })
  const body = await res.json()
  expect(body.resets_at).toBeUndefined()
  expect(res.headers.get("retry-after")).toBe(null)
})

test("another model's rest is its own", async () => {
  const now = at("2026-12-17T16:22:53+08:00")
  const one = await explained(ai(), "", { key: "model|a", now })
  const other = await explained(ai(), "", { key: "model|b", now })
  expect((await one.json()).resets_at).toBe(Math.floor(RESET / 1000))
  expect((await other.json()).resets_at).toBe(Math.floor(RESET / 1000))
})
