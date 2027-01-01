import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { AgyTuiPlugin, tierPlan, tokenFile, withTierPlan } from "./index.mjs"
import { readUsage, settled, STILL_READING, USAGE_DIR_RENEW_MS } from "./usage.mjs"
import { agyRefusal } from "./usage-report.mjs"

// these start processes, which take longer than bun's 5 s on a busy machine
setDefaultTimeout(30_000)

// The account's quota, as agy's own `agy usage` tells it, read as the
// agy-cli plugin reads it. A fake agy: no agy is run and nothing reaches
// Google.

// agy-cli's recorded report (packages/agy-cli/test/usage.mjs, from
// `agy -p /usage --output-format json`, agy 1.5.9, 2026-11-15), with the
// rows `agy models` listed for the same account, in agy-tui's kept list.
const REPORT = {
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini 4 Hydrogen, Gemini 3.8 Flash",
          buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: "2026-11-22T11:19:33Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "2026-11-15T16:19:33Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B",
          buckets: [
            { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.3360503911972046, reset_time: "2026-11-20T09:01:10Z" },
            { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "2026-11-15T16:19:33Z" },
          ],
        },
      ],
    },
  },
}
const ROWS = [
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"],
  ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
  ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["gemini-pro-orchestrator-g1-pro", "Orchestrator (Argon)"],
  // CNYellowMaster on X: listed, though no group of the report names it
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
  ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
  ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"],
  ["claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)"],
  ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"],
  ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
].map(([id, name]) => ({ id, name }))

describe.skipIf(process.platform === "win32")("the account's quota, as `agy usage` tells it", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-usage-")))
  const state = path.join(tmp, "state with spaces")
  const id = "abcdef0123456789"
  const other = "0123456789abcdef"
  const homeOf = (i) => path.join(state, "agy-tui", "accounts", i)
  const log = path.join(tmp, "runs")
  const out = path.join(tmp, "out")
  const err = path.join(tmp, "err")
  const saved = {}
  const set = (k, v) => { saved[k] = process.env[k]; process.env[k] = v }
  // a fake agy: --version says version; any other command is logged
  // (its arguments, HOME and folder) and prints out and err
  const fakeAgy = (name, version) => {
    const file = path.join(tmp, name)
    fs.writeFileSync(file, [
      "#!/bin/sh",
      `if [ "$1" = --version ]; then echo ${version}; exit 0; fi`,
      // Join argv on tabs so --gemini_dir stays one argument even with spaces.
      `IFS='\t'`,
      `printf '%s | %s | %s\\n' "$*" "$HOME" "$PWD" >> '${log}'`,
      `if [ "$1" = --gemini_dir ] && [ -f '${tmp}/ownfails' ]; then echo 'Error: unknown flag: --gemini_dir' >&2; exit 1; fi`,
      `[ -f '${tmp}/slow' ] && sleep 1`,
      // an account whose read is held: agy waits for the test's go, then
      // says it finished (Blues' second account, slower than magpie waits)
      `if [ -f "$HOME/hold" ]; then while [ ! -f "$HOME/go" ]; do sleep 0.05; done; echo "done | $HOME" >> '${log}'; fi`,
      `cat '${out}'; cat '${err}' >&2`,
      `exit $(cat '${tmp}/code' 2>/dev/null || echo 0)`,
    ].join("\n") + "\n", { mode: 0o755 })
    return file
  }
  const current = fakeAgy("agy-1.5.22", "1.5.22")
  const old = fakeAgy("agy-1.5.21", "1.5.21")
  const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [])
  const said = ({ stdout = "", stderr = "", code = 0 } = {}) => {
    fs.writeFileSync(out, stdout)
    fs.writeFileSync(err, stderr)
    fs.writeFileSync(path.join(tmp, "code"), String(code))
    fs.rmSync(log, { force: true })
  }
  const usage = async (i = id, opts) => (await AgyTuiPlugin()).auth.usage(async () => ({ type: "oauth", key: `agy-tui:${i}`, metadata: { agyHome: i } }), {}, opts)
  // an account of its own, signed in, for a test that keeps a reading
  const account = (i) => {
    fs.mkdirSync(path.dirname(tokenFile(homeOf(i))), { recursive: true })
    fs.writeFileSync(tokenFile(homeOf(i)), "")
    return homeOf(i)
  }
  // waits for what the test is about, never a fixed time: ask() until it
  // says ok, or fail after limitMs
  const until = async (ask, ok, limitMs = 3000) => {
    const began = Date.now()
    for (;;) {
      const got = await ask()
      if (ok(got)) return got
      if (Date.now() - began > limitMs) return got
      await Bun.sleep(20)
    }
  }
  const held = () => runs().filter((r) => r.startsWith("usage\t"))
  const usageArgs = ["usage", "--output-format", "json"]
  const recordedArgs = () => runs().map((r) => r.split(" | ")[0].split("\t"))
  // REPORT with its windows resetting days from now: a reading kept past a
  // window's reset says too much, and isn't kept
  const ahead = () => {
    const r = structuredClone(REPORT)
    for (const g of r.command.data.groups) for (const b of g.buckets) b.reset_time = new Date(Date.now() + 3 * 86400_000).toISOString()
    return JSON.stringify(r)
  }

  beforeAll(() => {
    for (const i of [id, other]) {
      fs.mkdirSync(path.dirname(tokenFile(homeOf(i))), { recursive: true })
      fs.writeFileSync(tokenFile(homeOf(i)), "")
    }
    fs.writeFileSync(path.join(homeOf(id), "magpie-models.json"), JSON.stringify({ version: 1, fetchedAt: 1, list: ROWS }))
    set("XDG_STATE_HOME", state)
    set("AGY_PATH", current)
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test("agy's own `agy usage`, in the account's home: each pool's windows, and each model of agy-tui's list reading its pool", async () => {
    said({ stdout: JSON.stringify(REPORT) })
    const u = await usage()
    const [run] = runs()
    expect(runs()).toHaveLength(1)
    const [args, home, cwd] = run.split(" | ")
    expect(args.split("\t")).toEqual(usageArgs)
    expect(home).toBe(homeOf(id))
    expect(cwd).not.toBe(homeOf(id))
    expect(fs.existsSync(cwd)).toBe(false) // its folder is gone after
    expect(u.error).toBeUndefined()
    expect(u.signIn).toBe("renewed")
    const pools = u.windows.filter((w) => !w.model)
    expect(pools.map((w) => [w.pool, w.name, w.used])).toEqual([
      ["Gemini", "7 days", 0], ["Gemini", "5 hours", 0], ["Claude & GPT", "7 days", 66.394961], ["Claude & GPT", "5 hours", 0],
    ])
    expect(pools.every((w) => w.aside)).toBe(true)
    // a model agy-tui lists once (efforts.mjs) is the window's model, its
    // levels' ids beside it, as the ids magpie keeps as its former ones
    const opus = u.windows.find((w) => w.model === "claude-opus-5-5")
    expect(opus).toMatchObject({ name: "Claude Opus 5.5", family: "Claude", pool: "Claude & GPT", used: 66.394961, resetsAt: "2026-11-20T09:01:10.000Z", span: 7 * 24 * 60 * 60 })
    expect(opus.models).toEqual(["claude-opus-5-5", "claude-opus-5-5-high", "claude-opus-5-5-low", "claude-opus-5-5-medium"])
    expect(u.windows.find((w) => w.model === "gemini-3.8-flash").models).toEqual(["gemini-3.8-flash", "gemini-3.8-flash-high", "gemini-3.8-flash-low"])
    // Orchestrator, which agy-tui doesn't serve, gets no window
    expect(u.windows.some((w) => /orchestrator/.test(w.model ?? ""))).toBe(false)
    // CNYellowMaster on X: "Gemini Models" names Hydrogen and Flash, not
    // Neon. Neon is in the one listed pool of Gemini models, at its most
    // used bucket, so routing weighs each account's Gemini share for it
    // instead of reading it as not known on every account.
    const neon = u.windows.find((w) => w.model === "gemini-4-neon")
    expect(neon).toMatchObject({ name: "Gemini 4 Neon", family: "Gemini", pool: "Gemini", used: 0, span: 7 * 24 * 60 * 60 })
    expect(neon.aside).toBeUndefined()
    expect(neon.models).toEqual(["gemini-4-neon", "gemini-4-neon-high", "gemini-4-neon-low"])
    expect(pools.filter((w) => w.pool === "Gemini").every((w) => w.models.includes("gemini-4-neon-high"))).toBe(true)
    expect(pools.filter((w) => w.pool !== "Gemini").some((w) => w.models.includes("gemini-4-neon"))).toBe(false)
  })

  test("an account with no list kept still reads its pools; one account's list never names another's windows", async () => {
    said({ stdout: JSON.stringify(REPORT) })
    const [a, b] = await Promise.all([usage(id), usage(other)])
    expect(runs().map((r) => r.split(" | ")[1]).sort()).toEqual([homeOf(other), homeOf(id)].sort())
    expect(a.windows.some((w) => w.model === "claude-opus-5-5")).toBe(true)
    expect(b.windows.some((w) => w.model)).toBe(false)
    expect(b.windows.filter((w) => !w.model)).toHaveLength(4)
  })

  test("two reads of one account at once run one agy", async () => {
    said({ stdout: JSON.stringify(REPORT) })
    fs.writeFileSync(path.join(tmp, "slow"), "")
    try {
      const [a, b] = await Promise.all([usage(), usage()])
      expect(runs()).toHaveLength(1)
      expect(a).toEqual(b)
    } finally {
      fs.rmSync(path.join(tmp, "slow"), { force: true })
    }
  })

  // Blues on Discord: with two accounts signed in, the second's quota was
  // often missing. magpie reads both at once and stops a usage call after
  // 20 seconds (its signal); the slower account's agy (one nothing chats
  // through renews its sign-in first) was killed with it, every refresh.
  // Now the call stops waiting and agy reads on, and its reading is that
  // account's on the next refresh, which runs no second agy.
  test("two accounts read at once: the one past magpie's wait still reads on, and shows on the next refresh", async () => {
    const fast = account("aaaa1111bbbb2222")
    const slow = account("cccc3333dddd4444")
    fs.writeFileSync(path.join(slow, "hold"), "")
    said({ stdout: ahead() })
    const stop = new AbortController()
    const both = Promise.all([usage("aaaa1111bbbb2222", { signal: new AbortController().signal }), usage("cccc3333dddd4444", { signal: stop.signal })])
    // the slow account's agy has started; magpie's wait for it ends
    await until(() => held(), (r) => r.some((x) => x.includes(slow)))
    stop.abort()
    const [a, b] = await both
    expect(a.error).toBeUndefined()
    expect(a.windows.filter((w) => !w.model)).toHaveLength(4)
    expect(b).toMatchObject({ windows: [], signIn: "kept", error: STILL_READING })
    // agy goes on to its end rather than being killed
    fs.writeFileSync(path.join(slow, "go"), "")
    await until(() => runs(), (r) => r.includes(`done | ${slow}`))
    await settled(slow)
    // the next refresh, even one magpie stops at once,
    // has the reading
    const gone = new AbortController()
    gone.abort()
    const next = await usage("cccc3333dddd4444", { signal: gone.signal })
    expect(next.error).toBeUndefined()
    expect(next.signIn).toBe("kept")
    expect(next.windows.filter((w) => !w.model)).toHaveLength(4)
    expect(held().filter((r) => r.includes(fast))).toHaveLength(1)
    expect(held().filter((r) => r.includes(slow))).toHaveLength(1)
  })

  test("a read past waitMs says agy is still reading; a reading kept from before answers when agy is slow again", async () => {
    const home = account("eeee5555ffff6666")
    const env = { HOME: home, PATH: process.env.PATH }
    fs.writeFileSync(path.join(home, "hold"), "")
    said({ stdout: ahead() })
    expect(await readUsage(current, home, { env, waitMs: 50 })).toMatchObject({ windows: [], signIn: "kept", error: STILL_READING })
    fs.writeFileSync(path.join(home, "go"), "")
    await settled(home)
    const kept = await readUsage(current, home, { env, waitMs: 0 })
    expect(kept.windows.filter((w) => !w.model)).toHaveLength(4)
    expect(held()).toHaveLength(1)
    // taken once: the next read runs agy again
    fs.rmSync(path.join(home, "go"))
    expect(await readUsage(current, home, { env, waitMs: 50 })).toMatchObject({ error: STILL_READING })
    expect(await until(() => held(), (r) => r.length >= 2)).toHaveLength(2)
    fs.writeFileSync(path.join(home, "go"), "")
    await settled(home)
    // minutes later (past LATE_FRESH_MS) agy is read again, and while it
    // is slow the reading kept answers
    fs.rmSync(path.join(home, "go"))
    const later = () => Date.now() + 4 * 60 * 1000
    const slowAgain = await readUsage(current, home, { env, waitMs: 50, now: later })
    expect(slowAgain.error).toBeUndefined()
    expect(slowAgain.windows.filter((w) => !w.model)).toHaveLength(4)
    expect(await until(() => held(), (r) => r.length >= 3)).toHaveLength(3)
    fs.writeFileSync(path.join(home, "go"), "")
    await settled(home)
  })

  test("agy before 1.5.22 has no `agy usage`: it is not read, never through print mode, and the user is told to update", async () => {
    set("AGY_PATH", old)
    try {
      said({ stdout: JSON.stringify(REPORT) })
      const u = await usage()
      expect(runs()).toEqual([])
      expect(u).toMatchObject({ windows: [], signIn: "kept" })
      expect(u.error).toMatch(/agy 1\.5\.21 has no `agy usage`, which came in agy 1\.5\.22.*agy update/)
    } finally {
      set("AGY_PATH", current)
    }
  })

  test("a signed-out account is told to sign in again, and agy isn't run", async () => {
    const gone = "fedcba9876543210"
    fs.mkdirSync(homeOf(gone), { recursive: true })
    said({ stdout: JSON.stringify(REPORT) })
    const u = await usage(gone)
    expect(runs()).toEqual([])
    expect(u).toMatchObject({ windows: [], signIn: "expired" })
    expect(u.error).toMatch(/sign in again/)
  })

  test("agy saying the sign-in is gone marks it expired; another failure is said and keeps it", async () => {
    said({ stderr: "Error: not logged in. Please log in.", code: 1 })
    expect(await usage()).toMatchObject({ windows: [], signIn: "expired", error: expect.stringMatching(/sign in to it again/) })
    // agy 1.5.22 prints a failed request to stderr alone, exiting 0
    said({ stderr: "Error: connection reset" })
    expect(await usage()).toMatchObject({ windows: [], signIn: "kept", error: expect.stringMatching(/network/) })
    said({ stdout: JSON.stringify({ status: "ERROR", error: "Eligibility check failed: not eligible" }) })
    expect(await usage()).toMatchObject({ windows: [], signIn: "kept", error: expect.stringMatching(/not eligible/) })
    // a report with nothing measured is no reading of 0% or 100%
    said({ stdout: JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [{ id: "g", window: "weekly" }] }] } } }) })
    expect(await usage()).toMatchObject({ windows: [], signIn: "kept", error: expect.stringMatching(/Limits not available/) })
  })

  test("char1es_lu: Google wanting the account verified is said on the card with the whole link, not as an account that isn't eligible", async () => {
    // real agy 1.5.29's `agy usage` stderr, sandboxed against a fake Cloud
    // Code answering VALIDATION_REQUIRED
    const real = fs.readFileSync(path.join(import.meta.dir, "test", "agy-1.5.29-eligibility-usage.txt"), "utf8")
    const link = /https:\/\/accounts\.google\.com\/\S+/.exec(real)[0]
    said({ stderr: real, code: 1 })
    const u = await usage()
    expect(u).toMatchObject({ windows: [], signIn: "kept" })
    expect(u.error).toContain(`this Google account needs to be verified: open ${link} in a browser`)
    expect(u.error).not.toContain("not eligible")
  })

  // TODD257, plugins#2304 (agy-cli's test/usage.mjs lines, as agy writes
  // them): agy's renewal of an ended access token never reached Google
  const BAD_GATEWAY = [
    "keyringAuth: loaded token, expiry=... expired=true",
    'token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway',
    'keyringAuth: saved token invalid: Post "https://oauth2.googleapis.com/token": Bad Gateway',
  ]
  const KEYRING_STALL = ["keyringAuth: loaded token, expiry=... expired=true", "keyringAuth: timed out after 10s, skipping keyring auth"]
  const glog = (lines) => lines.map((l) => `W1209 10:41:00.123456     502 auth.go:90] ${l}`).join("\n")

  test("plugins#2305: agy asking for a sign-in after a renewal that never reached Google keeps it, as agy-cli's #2304", async () => {
    for (const lines of [BAD_GATEWAY.join("\n"), glog(BAD_GATEWAY), KEYRING_STALL.join("\n"), glog(KEYRING_STALL)]) {
      said({ stderr: `${lines}\nError: Authentication required. Please log in.`, code: 1 })
      const u = await usage()
      expect(u).toMatchObject({ windows: [], signIn: "kept" })
      expect(u.error).toMatch(/the renewal didn't reach Google/)
      expect(u.error).not.toMatch(/oauth2|Bad Gateway|expiry/)
    }
  })

  // CNYellowMaster on X (agy-tui 0.1.95): agy's renewal once failed on
  // the network (EOF), agy then renewed by itself, and `agy usage` and
  // magpie's quota read were fine, but the account stayed signed out in
  // magpie: a clean read said "kept", which leaves magpie's mark as it
  // is. A clean read is agy using the sign-in now, so it says "renewed"
  // and the mark goes (agy-cli's plugins#2309). A reading kept from
  // before, read while nobody waited, still says "kept".
  test("CNYellowMaster: after a renewal that failed on the network, the next clean read says renewed, so magpie's mark goes", async () => {
    // the EOF line is agy-cli's #2304 form with EOF, not the reporter's bytes
    said({ stderr: `${glog(["keyringAuth: loaded token, expiry=... expired=true", 'token refresh failed: Post "https://oauth2.googleapis.com/token": EOF'])}\nError: Authentication required. Please log in.`, code: 1 })
    expect(await usage()).toMatchObject({ windows: [], signIn: "kept", error: expect.stringMatching(/the renewal didn't reach Google/) })
    said({ stdout: JSON.stringify(REPORT) })
    const u = await usage()
    expect(u.error).toBeUndefined()
    expect(u.windows.length).toBeGreaterThan(0)
    expect(u.signIn).toBe("renewed")
    // a failure after it still keeps or ends it as before
    said({ stderr: "Error: connection reset" })
    expect(await usage()).toMatchObject({ windows: [], signIn: "kept" })
  })

  test("plugins#2305: Google's refusal beside a stalled renewal, or a sign-in with nothing to renew it, still ends it", async () => {
    said({ stderr: `${glog([...KEYRING_STALL, 'token refresh failed: oauth2: "invalid_grant" "Token has been expired or revoked."'])}\nError: Authentication required. Please log in.`, code: 1 })
    expect(await usage()).toMatchObject({ windows: [], signIn: "expired", error: expect.stringMatching(/sign in to it again/) })
    const acct = "5555666677778888"
    fs.mkdirSync(path.dirname(tokenFile(homeOf(acct))), { recursive: true })
    fs.writeFileSync(tokenFile(homeOf(acct)), JSON.stringify({ token: { access_token: "a", expiry: "2026-01-01T00:00:00Z" } }))
    said({ stderr: `${glog(BAD_GATEWAY)}\nError: Authentication required. Please log in.`, code: 1 })
    expect(await usage(acct)).toMatchObject({ windows: [], signIn: "expired", error: expect.stringMatching(/sign in to it again/) })
  })

  // PeratX, plugins#2252: a turn's 404 came after a quota refresh, which
  // ran `agy usage` in the account's own folder beside its live agy. The
  // quota is read on a folder of its own (usageOnlyDir, as agy-cli reads
  // it): the account's sign-in, settings and installation linked, none of
  // its conversations. Anything but a quota from there, and a sign-in due
  // to be renewed, is read in the account's folder as before.
  test("the quota is read on a folder of its own, not the folder the account's agy works in", async () => {
    const acct = "1111222233334444"
    const home = homeOf(acct)
    const ag = path.dirname(tokenFile(home))
    const token = (inMs) => fs.writeFileSync(tokenFile(home), JSON.stringify({ token: { access_token: "a", refresh_token: "r", expiry: new Date(Date.now() + inMs).toISOString() } }))
    fs.mkdirSync(path.join(ag, "conversations"), { recursive: true })
    fs.writeFileSync(path.join(ag, "conversations", "c.pb"), "x")
    fs.writeFileSync(path.join(ag, "settings.json"), "{}")
    fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true })
    token(60 * 60 * 1000)
    said({ stdout: JSON.stringify(REPORT) })
    const u = await usage(acct)
    expect(u.error).toBeUndefined()
    expect(u.windows.filter((w) => !w.model)).toHaveLength(4)
    expect(runs()).toHaveLength(1)
    const [args, ranHome] = runs()[0].split(" | ")
    const [flag, own, ...rest] = args.split("\t")
    expect(flag).toBe("--gemini_dir")
    expect(rest).toEqual(usageArgs)
    expect(ranHome).toBe(home)
    expect(own.startsWith(home)).toBe(false)
    expect(fs.realpathSync(path.join(own, "antigravity-cli", "antigravity-oauth-token"))).toBe(fs.realpathSync(tokenFile(home)))
    expect(fs.realpathSync(path.join(own, "antigravity-cli", "settings.json"))).toBe(fs.realpathSync(path.join(ag, "settings.json")))
    expect(fs.realpathSync(path.join(own, "config"))).toBe(fs.realpathSync(path.join(home, ".gemini", "config")))
    expect(fs.existsSync(path.join(own, "antigravity-cli", "conversations"))).toBe(false)

    // an agy that can't read it there: read again in the account's folder
    fs.writeFileSync(path.join(tmp, "ownfails"), "")
    try {
      said({ stdout: JSON.stringify(REPORT) })
      const again = await usage(acct)
      expect(again.error).toBeUndefined()
      expect(recordedArgs()).toEqual([["--gemini_dir", own, ...usageArgs], usageArgs])
    } finally {
      fs.rmSync(path.join(tmp, "ownfails"), { force: true })
    }

    // a sign-in due to be renewed is read where agy keeps it
    token(USAGE_DIR_RENEW_MS - 60 * 1000)
    said({ stdout: JSON.stringify(REPORT) })
    await usage(acct)
    expect(recordedArgs()).toEqual([usageArgs])
  })
})

// #2171: Google goes by where the request arrives from, so outside a served
// region the way through is a proxy in one, not only turning a VPN off.
test("agyRefusal: a region refusal names a proxy in a served region as the way through", () => {
  const said = agyRefusal("Error: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.")
  expect(said).toContain("not currently available in your location")
  expect(said).toMatch(/where the request reaches it from: send agy through a VPN or proxy in a region Google serves, or turn off one that puts you in a region it doesn't/)
})

test("tierPlan and withTierPlan map agy acp tiers to plan names and note served-ineligible readings", () => {
  expect(tierPlan("g1-ultra-tier", "Google AI Ultra")).toBe("Google AI Ultra")
  expect(tierPlan("g1-ultra-lite-tier", "Google AI Ultra")).toBe("Google AI Ultra")
  expect(tierPlan("g1-pro-tier", "Gemini Code Assist in Google One AI Pro")).toBe("Google AI Pro")
  expect(tierPlan("g1-pro-tier", "Google AI Pro · Trial")).toBe("Google AI Pro · Trial")
  expect(tierPlan("g1-pro-tier", "Google AI Professional")).toBe("Google AI Pro")
  expect(tierPlan("free-tier", "Google AI Free")).toBe("Google AI Free")
  expect(tierPlan("future-tier", "  Custom\nPlan  ")).toBe("Custom Plan")
  expect(tierPlan("unknown-tier", "")).toBeUndefined()
  expect(tierPlan(null, "Google AI Pro")).toBeUndefined()

  expect(withTierPlan({ windows: [{ name: "5 hours", used: 10 }], signIn: "kept" }, { tier: "g1-ultra-tier", tierName: "Google AI Ultra" })).toEqual({
    windows: [{ name: "5 hours", used: 10 }],
    signIn: "kept",
    plan: "Google AI Ultra",
  })
  // falls back to auth metadata.plan when magpie-models.json has no tier
  expect(withTierPlan({ windows: [], signIn: "kept" }, null, "Google AI Pro").plan).toBe("Google AI Pro")
  // expired readings never attach a stale plan
  expect(withTierPlan({ windows: [], error: "signed out", signIn: "expired" }, { tier: "g1-pro-tier" }).plan).toBeUndefined()
  // eligibility refusal on an account agy acp named a tier for gets servedIneligible + plan
  const ineligible = withTierPlan({ windows: [], error: "agy reports that this account is not eligible for Antigravity.", signIn: "kept" }, { tier: "g1-ultra-lite-tier", tierName: "Google AI Ultra" })
  expect(ineligible.plan).toBe("Google AI Ultra")
  expect(ineligible.error).toContain("Google AI Ultra")
  expect(ineligible.error).toContain("plugins#1824")
})

describe.skipIf(process.platform === "win32")("usage reports subscription plan from kept tier and backfills once on asked refresh", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-plan-usage-")))
  const state = path.join(tmp, "state")
  const agy = path.join(tmp, "agy")
  const acpLog = path.join(tmp, "acp-runs")
  const saved = {}
  const set = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v }

  beforeAll(() => {
    fs.writeFileSync(agy, [
      `#!${process.execPath}`,
      `import fs from "node:fs"`,
      `import readline from "node:readline"`,
      `const args = process.argv.slice(2)`,
      `if (args[0] === "--version") { console.log("1.5.30"); process.exit(0) }`,
      `if (args[0] === "--help") { console.log("Usage: agy [flags]"); process.exit(0) }`,
      `const usageIdx = args.indexOf("usage")`,
      `if (usageIdx !== -1) {`,
      `  if (process.env.FAKE_USAGE_ERR) { console.log(JSON.stringify({ status: "ERROR", error: process.env.FAKE_USAGE_ERR })); process.exit(1) }`,
      `  console.log(${JSON.stringify(JSON.stringify(REPORT))})`,
      `  process.exit(0)`,
      `}`,
      `if (args[0] === "models") { console.log("gemini-3.8-flash  Gemini 3.8 Flash"); process.exit(0) }`,
      `if (args[0] === "acp") {`,
      `  fs.appendFileSync(${JSON.stringify(acpLog)}, process.env.HOME + "\\n")`,
      `  const rl = readline.createInterface({ input: process.stdin })`,
      `  rl.on("line", (line) => {`,
      `    const msg = JSON.parse(line)`,
      `    if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { agentCapabilities: { sessionCapabilities: { close: true } } } }))`,
      `    else if (msg.method === "session/new") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1", _meta: { antigravity: { tier: { id: process.env.FAKE_TIER_ID || "g1-ultra-tier", name: process.env.FAKE_TIER_NAME || "Google AI Ultra" } } }, models: { availableModels: [{ modelId: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }] } } }))`,
      `    else if (msg.method === "session/close") { console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })); process.exit(0) }`,
      `  })`,
      `  process.stdin.resume()`,
      `}`,
    ].join("\n") + "\n", { mode: 0o755 })
    set("XDG_STATE_HOME", state)
    set("AGY_PATH", agy)
  })
  afterAll(() => {
    delete process.env.FAKE_USAGE_ERR
    delete process.env.FAKE_TIER_ID
    delete process.env.FAKE_TIER_NAME
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test("asked refresh backfills tier once for legacy accounts, caches it, and never probes acp on eligibility refusal", async () => {
    const legacyId = "abcd1111ef223344"
    const ineligId = "dead1111be223344"
    for (const i of [legacyId, ineligId]) {
      const h = path.join(state, "agy-tui", "accounts", i)
      fs.mkdirSync(path.dirname(tokenFile(h)), { recursive: true })
      fs.writeFileSync(tokenFile(h), JSON.stringify({ token: { access_token: "a" }, id_token_email: `${i}@example.com` }))
      fs.writeFileSync(path.join(h, "magpie-models.json"), JSON.stringify({ version: 1, fetchedAt: 1, list: ROWS }))
    }
    const writes = []
    const mod = await import("./index.mjs?plan-usage-backfill")
    const hooks = await mod.AgyTuiPlugin({ client: { auth: { set: async (arg) => { writes.push(arg) } } } })
    const legacyAuth = { type: "api", key: `agy-tui:${legacyId}`, metadata: { agyHome: legacyId, email: `${legacyId}@example.com` } }

    // 1. Legacy account on asked refresh probes acp once, returns plan, persists tier & metadata.plan
    process.env.FAKE_TIER_ID = "g1-ultra-tier"
    process.env.FAKE_TIER_NAME = "Google AI Ultra"
    const u1 = await hooks.auth.usage(async () => legacyAuth, {}, { asked: true })
    expect(u1.error).toBeUndefined()
    expect(u1.plan).toBe("Google AI Ultra")
    expect(fs.readFileSync(acpLog, "utf8").trim().split("\n")).toHaveLength(1)
    expect(writes.at(-1)?.body?.metadata?.plan).toBe("Google AI Ultra")
    const kept = JSON.parse(fs.readFileSync(path.join(state, "agy-tui", "accounts", legacyId, "magpie-models.json"), "utf8"))
    expect(kept.tier).toBe("g1-ultra-tier")
    expect(kept.tierName).toBe("Google AI Ultra")

    // 2. Subsequent asked refresh uses kept tier without spawning acp again
    const u2 = await hooks.auth.usage(async () => ({ ...legacyAuth, metadata: { ...legacyAuth.metadata, plan: "Google AI Ultra" } }), {}, { asked: true })
    expect(u2.plan).toBe("Google AI Ultra")
    expect(fs.readFileSync(acpLog, "utf8").trim().split("\n")).toHaveLength(1)

    // 3. Eligibility refusal never probes agy acp (plugins#1824)
    process.env.FAKE_USAGE_ERR = "Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location."
    const u3 = await hooks.auth.usage(async () => ({ type: "api", key: `agy-tui:${ineligId}`, metadata: { agyHome: ineligId, email: `${ineligId}@example.com` } }), {}, { asked: true })
    expect(u3.error).toContain("not eligible")
    expect(u3.plan).toBeUndefined()
    expect(fs.readFileSync(acpLog, "utf8").trim().split("\n")).toHaveLength(1)

    // 4. Manual model refresh picks up a tier change (Pro -> Ultra) and updates metadata.plan
    delete process.env.FAKE_USAGE_ERR
    process.env.FAKE_TIER_ID = "g1-pro-tier"
    process.env.FAKE_TIER_NAME = "Google AI Pro · Trial"
    writes.length = 0
    await hooks.provider.models(undefined, { auth: { ...legacyAuth, metadata: { ...legacyAuth.metadata, plan: "Google AI Ultra" } }, refresh: true })
    expect(writes.at(-1)?.body?.metadata?.plan).toBe("Google AI Pro · Trial")
    const refreshed = JSON.parse(fs.readFileSync(path.join(state, "agy-tui", "accounts", legacyId, "magpie-models.json"), "utf8"))
    expect(refreshed.tier).toBe("g1-pro-tier")
    expect(refreshed.tierName).toBe("Google AI Pro · Trial")
  })
})
