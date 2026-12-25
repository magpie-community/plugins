import "./network.mjs"
import { restoreFetchAfterEach } from "./restore-fetch.mjs"
import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "./serial.mjs"
import { fetchCredits } from "../lib/credits.mjs"

restoreFetchAfterEach()

const BILLING = "AAAAAA-BBBBBB-CCCCCC"
const tables = [{
  headers: ["Credit name", "Status", "Remaining value", "Original value", "Credit ID", "End date"],
  rows: [["Trial", "Available", "$12.00", "$20.00", "fixture-credit", "January 2, 2099"]],
}]
const good = { ok: true, billingAccount: BILLING, consoleAccount: "person@example.com", tables }

// A stand-in bridge: it logs each request, then answers as the test says.
const script = `
const { appendFileSync, readFileSync } = require("node:fs")
const { join } = require("node:path")
appendFileSync(join(__dirname, "requests.log"), readFileSync(0, "utf8") + "\\n")
const answer = JSON.parse(readFileSync(join(__dirname, "answer.json"), "utf8"))
if (answer.hang) setInterval(() => {}, 1000)
else {
  process.stdout.write(answer.stdout)
  process.exitCode = answer.exit
}
`

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "vertex credits bridge "))
  const env = {
    XDG_CACHE_HOME: root, VERTEX_CHROME_PATH: join(root, "missing-chrome"),
    GCP_AI_CREDITS_BRIDGE_CMD: undefined, VERTEX_GCLOUD_ACCOUNT: undefined, VERTEX_BILLING_ACCOUNT: undefined,
    VERTEX_CHROME_PROFILE_DIRECTORY: undefined, VERTEX_CREDITS_CACHE_TTL: undefined,
    VERTEX_CREDITS_FAILURE_TTL: undefined, VERTEX_CREDITS_TRANSIENT_TTL: undefined,
  }
  const saved = Object.keys(env).map((key) => [key, process.env[key]])
  const setEnv = (key, value) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const [key, value] of Object.entries(env)) setEnv(key, value)
  t.after(async () => {
    for (const [key, value] of saved) setEnv(key, value)
    await rm(root, { recursive: true, force: true })
  })
  const bridge = join(root, "bridge.cjs")
  await writeFile(bridge, script)
  process.env.GCP_AI_CREDITS_BRIDGE_CMD = JSON.stringify([process.execPath, bridge])
  const answer = (reply, extra) => writeFile(join(root, "answer.json"), JSON.stringify({ stdout: typeof reply === "string" ? reply : JSON.stringify(reply), exit: 0, ...extra }))
  await answer(good)
  return {
    root, answer,
    requests: async () => (await readFile(join(root, "requests.log"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    read: (extra) => fetchCredits({ profile: join(root, "profile"), project: "example-project", billingAccount: BILLING, account: "person@example.com", ...extra }),
  }
}

test("the bridge is left alone when GCP_AI_CREDITS_BRIDGE_CMD is unset or blank", async (t) => {
  const f = await fixture(t)
  for (const value of [undefined, "  "]) {
    if (value === undefined) delete process.env.GCP_AI_CREDITS_BRIDGE_CMD
    else process.env.GCP_AI_CREDITS_BRIDGE_CMD = value
    // The local Chrome read is taken, and there is no Chrome to start.
    await assert.rejects(f.read({ force: true }), (error) => !/bridge/i.test(error.message))
  }
  assert.deepEqual(await f.requests(), [])
})

test("a bridge's tables are read as the Console's own", async (t) => {
  const f = await fixture(t)
  const credits = await f.read()
  assert.equal(credits.remaining, 12)
  assert.equal(credits.original, 20)
  assert.equal(credits.runsOut, 12)
  assert.equal(credits.runsOutAt, "2099-01-02T00:00:00.000Z")
  assert.equal(credits.billingAccount, BILLING)
  assert.equal(credits.source, `https://console.cloud.google.com/billing/${BILLING}/credits/all?hl=en`)
  assert.deepEqual(await f.requests(), [{ account: "person@example.com", consoleAccount: "person@example.com", project: "example-project", billingAccount: BILLING, currency: "USD" }])
})

test("a bridge names the billing account when none is configured, and its currency applies", async (t) => {
  const f = await fixture(t)
  const yen = [{ ...tables[0], rows: [["Trial", "Available", "¥1200", "¥2000", "fixture-credit", ""]] }]
  await f.answer({ ...good, tables: yen })
  const credits = await f.read({ billingAccount: undefined, billingCurrencies: { [BILLING]: "JPY" } })
  assert.equal(credits.billingAccount, BILLING)
  assert.equal(credits.currency, "JPY")
  assert.equal(credits.remaining, 1200)
  assert.equal((await f.requests())[0].billingAccount, undefined)
})

test("a balance saved before the free trial's credit was left out is counted again (#2916)", async (t) => {
  const f = await fixture(t)
  await f.read({ ttl: 86400 })
  const folder = join(f.root, "magpie", "gcp-ai")
  const [name] = (await readdir(folder)).filter((file) => /^credits-[0-9a-f]+\.json$/.test(file))
  const saved = JSON.parse(await readFile(join(folder, name), "utf8"))
  const credit = (id, remaining, start, end) => ({ id, name: id, status: "Available", remaining, original: remaining, start, end, scope: "", eligible: true })
  await writeFile(join(folder, name), JSON.stringify({
    ...saved, remaining: 400, original: 400, used: 0, usedPercent: 0, runsOutAt: "2098-02-20T00:00:00.000Z", runsOut: 300,
    credits: [credit("FreeTrial:0123", 300, "2026-11-22T00:00:00.000Z", "2098-02-20T00:00:00.000Z"), credit("developer", 100, "2026-12-01T00:00:00.000Z", "2099-12-01T00:00:00.000Z")],
  }))
  const credits = await f.read({ ttl: 86400 })
  assert.equal(credits.cached, true)
  assert.equal((await f.requests()).length, 1)
  assert.deepEqual([credits.remaining, credits.original, credits.runsOut, credits.runsOutAt, credits.trialUnusable], [100, 100, 100, "2099-12-01T00:00:00.000Z", 300])
})

// A balance written by an older rule may have left an upgraded trial's money
// out: read again, it is judged by the rule as it stands, and a stored
// trialUnusable goes with it (plugins#2960).
test("a saved balance holding an upgraded trial is judged again and its trialUnusable cleared (#2960)", async (t) => {
  const f = await fixture(t)
  await f.read({ ttl: 86400 })
  const folder = join(f.root, "magpie", "gcp-ai")
  const [name] = (await readdir(folder)).filter((file) => /^credits-[0-9a-f]+\.json$/.test(file))
  const saved = JSON.parse(await readFile(join(folder, name), "utf8"))
  const credit = (id, status, remaining, start, end, extra = {}) => ({ id, name: id, status, remaining, original: remaining, start, end, scope: "", ...extra })
  await writeFile(join(folder, name), JSON.stringify({
    ...saved, remaining: 0, original: 0, used: 0, usedPercent: 100, trialUnusable: 213.07,
    credits: [
      credit("FreeTrialUpgrade:CreditId-FreeTrial:Credit-<billing>", "Available", 213.07, "2026-11-16T00:00:00.000Z", "2099-02-15T00:00:00.000Z", { eligible: false, trialUnusable: true }),
      credit("FreeTrial:Credit-<billing>", "Expired", 300, "2026-11-15T00:00:00.000Z", "2026-11-16T00:00:00.000Z", { eligible: false }),
    ],
  }))
  const credits = await f.read({ ttl: 86400 })
  assert.equal(credits.cached, true)
  assert.equal(credits.remaining, 213.07)
  assert.equal(credits.trialUnusable, undefined)
  assert.equal(credits.credits.find((credit) => /^FreeTrialUpgrade:/.test(credit.id)).trialUnusable, undefined)
  assert.equal((await f.requests()).length, 1)
})

test("bridge failures and malformed replies are reported, never a balance", async (t) => {
  const f = await fixture(t)
  const cases = [
    [{ ok: false, error: "browser is not running" }, /Credits bridge error: browser is not running/],
    [{ ok: false, error: "no such tab" }, /Credits bridge error: no such tab/, 2],
    ["", /exited with code 3/, 3],
    ["log line\n" + JSON.stringify(good), /did not print a JSON object/],
    [{ tables }, /did not print a JSON object/],
    [{ ...good, billingAccount: undefined }, /did not say which billing account/],
    [{ ...good, billingAccount: "DDDDDD-EEEEEE-FFFFFF" }, /read billing account DDDDDD-EEEEEE-FFFFFF, not/],
    [{ ...good, consoleAccount: "other@example.com" }, /did not confirm/],
    [{ ...good, tables: [{ headers: tables[0].headers }] }, /malformed tables/],
    [{ ...good, tables: [] }, /table was not found or is empty/],
  ]
  for (const [reply, message, exit = 0] of cases) {
    await f.answer(reply, { exit })
    await assert.rejects(f.read({ force: true }), message)
  }
})

test("a bridge sign-in failure is remembered until retried", async (t) => {
  const f = await fixture(t)
  await f.answer({ ok: false, code: "CONSOLE_SIGN_IN_REQUIRED", error: "2-step verification is needed" })
  await assert.rejects(f.read(), { code: "CONSOLE_SIGN_IN_REQUIRED" })
  await f.answer(good)
  await assert.rejects(f.read(), { code: "CONSOLE_SIGN_IN_REQUIRED" })
  assert.equal((await f.requests()).length, 1)
  assert.equal((await f.read({ force: true })).remaining, 12)
})

test("a bridge that hangs is stopped and retried as a transient failure", async (t) => {
  const f = await fixture(t)
  await f.answer(good, { hang: true })
  await assert.rejects(f.read({ bridgeTimeout: 1500 }), /timed out after 1500ms/)
  await f.answer(good)
  // Remembered for the transient delay, not run again at once.
  await assert.rejects(f.read(), /timed out after 1500ms/)
  assert.equal((await f.read({ transientTtl: 0 })).remaining, 12)
})

test("a command that can't be parsed or started says so", async (t) => {
  const f = await fixture(t)
  process.env.GCP_AI_CREDITS_BRIDGE_CMD = "[not json"
  await assert.rejects(f.read(), /must be an executable path or a JSON array/)
  process.env.GCP_AI_CREDITS_BRIDGE_CMD = join(f.root, "missing bridge")
  await assert.rejects(f.read(), /failed \(ENOENT\)/)
})
