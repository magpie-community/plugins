// plugins#2305: a sign-in ends only when agy or Google refuses it, as
// agy-cli's #2304. renewal.mjs is a copy of agy-cli's rule; these are its
// cases, and what this package builds on it.
import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { signInKept } from "./index.mjs"
import { cannotRenew, RENEWAL_STALLED, renewalStalled, stalledRenewal } from "./renewal.mjs"
import { turnLog } from "./seed.mjs"

// TODD257's agy (plugins#2304), as agy prints it and as its log writes it
const REFRESH_502 = `token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway`
const KEYRING = "keyringAuth: timed out after 10s, skipping keyring auth"
const glog = (line) => `W1210 09:14:03.512345   502 auth.go:211] ${line}`
const INVALID_GRANT = `oauth2: "invalid_grant" "Token has been expired or revoked."`

test("renewalStalled: a renewal that names a failure on the way, as written or in a log line, and no refusal of Google's", () => {
  for (const line of [REFRESH_502, KEYRING, glog(REFRESH_502), glog(KEYRING),
    `failed to refresh access token: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host`,
    `token source: context deadline exceeded`]) {
    expect(renewalStalled(`You are not signed in.\n${line}`)).toBe(true)
  }
  // Google's own refusal anywhere ends the sign-in
  expect(renewalStalled(`${REFRESH_502}\n${INVALID_GRANT}`)).toBe(false)
  expect(renewalStalled(`${glog(KEYRING)}\ntoken was revoked`)).toBe(false)
  // a failure on the way that isn't the renewal's, and a renewal with no failure named
  expect(renewalStalled("dial tcp: i/o timeout while fetching experiments")).toBe(false)
  expect(renewalStalled("token refresh succeeded")).toBe(false)
  expect(renewalStalled("")).toBe(false)
  expect(renewalStalled(undefined)).toBe(false)
})

test("the copy's patterns are agy-cli's, line for line (each package is published alone)", () => {
  const theirs = path.join(import.meta.dir, "..", "agy-cli", "signin.mjs")
  if (!fs.existsSync(theirs)) return
  const pattern = /^const (GLOG_PREFIX|RENEWING|IN_TRANSIT|GOOGLE_ENDED) = .*$/gm
  const ours = fs.readFileSync(path.join(import.meta.dir, "renewal.mjs"), "utf8").match(pattern)
  expect(ours).toHaveLength(4)
  expect(ours).toEqual(fs.readFileSync(theirs, "utf8").match(pattern))
  const said = fs.readFileSync(path.join(import.meta.dir, "..", "agy-cli", "usage.mjs"), "utf8")
  expect(said.replace(/"\s*\+\s*\n\s*"/g, "")).toContain(RENEWAL_STALLED)
})

describe("a sign-in with nothing to renew it", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-renewal-"))
  const file = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const stored = (text) => fs.writeFileSync(file, text)

  test("cannotRenew is only a token file read with no refresh token; one unread or not agy's says nothing", () => {
    stored(JSON.stringify({ token: { access_token: "a", refresh_token: "1//r", expiry: "2026-01-01T00:00:00Z" } }))
    expect(cannotRenew(home)).toBe(false)
    stored(JSON.stringify({ token: { access_token: "a", expiry: "2026-01-01T00:00:00Z" } }))
    expect(cannotRenew(home)).toBe(true)
    stored(JSON.stringify({ token: { access_token: "a", refresh_token: "" } }))
    expect(cannotRenew(home)).toBe(true)
    stored("")
    expect(cannotRenew(home)).toBe(false)
    stored("{not json")
    expect(cannotRenew(home)).toBe(false)
    expect(cannotRenew(path.join(home, "missing"))).toBe(false)
  })

  test("stalledRenewal: a stall for a sign-in that can renew; none for one that can't, or with Google's refusal in an earlier run", () => {
    stored("")
    expect(stalledRenewal(REFRESH_502, home)).toBe(true)
    expect(stalledRenewal(REFRESH_502, home, INVALID_GRANT)).toBe(false)
    stored(JSON.stringify({ token: { access_token: "a" } }))
    expect(stalledRenewal(REFRESH_502, home)).toBe(false)
  })

  test("signInKept: a 401 after a stalled renewal is a 503 that keeps the sign-in; any other failure is as it was", () => {
    stored("")
    const auth = Object.assign(new Error("agy-tui: Antigravity authentication failed"), { status: 401, kind: "authentication_error" })
    const kept = signInKept(auth, glog(REFRESH_502), home)
    expect(kept).toMatchObject({ status: 503, kind: "api_error", headers: { "X-Magpie-Sign-In": "kept" } })
    expect(kept.message).toContain(RENEWAL_STALLED)
    expect(signInKept(auth, "", home)).toBe(auth)
    expect(signInKept(auth, `${glog(REFRESH_502)}\n${INVALID_GRANT}`, home)).toBe(auth)
    const quota = Object.assign(new Error("quota"), { status: 429, kind: "rate_limit_error" })
    expect(signInKept(quota, glog(REFRESH_502), home)).toBe(quota)
    stored(JSON.stringify({ token: { access_token: "a" } }))
    expect(signInKept(auth, glog(REFRESH_502), home)).toBe(auth)
    fs.rmSync(home, { recursive: true, force: true })
  })
})

test("turnLog is the log of the agy started in the turn's folder alone, not an earlier one's or one beside it", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-turnlog-"))
  const logs = path.join(home, ".gemini", "antigravity-cli", "log")
  fs.mkdirSync(logs, { recursive: true })
  const ws = path.join(os.tmpdir(), "agy-tui-AbC123")
  const write = (name, text) => fs.writeFileSync(path.join(logs, name), text)
  write("cli-old.log", `I workspaceDirs=[${ws}]\n${REFRESH_502}\n`)
  const before = new Set(fs.readdirSync(logs))
  write("cli-beside.log", `I workspaceDirs=[/tmp/agy-tui-Other9]\n${KEYRING}\n`)
  expect(turnLog(home, ws, before)).toBe("")
  write("cli-own.log", `I workspaceDirs=[${ws}]\nW ${KEYRING}\n`)
  const own = turnLog(home, ws, before)
  expect(own).toContain(KEYRING)
  expect(own).not.toContain("Other9")
  expect(own).not.toContain("Bad Gateway")
  // only its end, for a long log
  write("cli-own.log", `I workspaceDirs=[${ws}]\n${"x".repeat(1000)}\n${KEYRING}\n`)
  expect(turnLog(home, ws, before, 200)).toHaveLength(200)
  expect(turnLog(home, ws, before, 200)).toContain(KEYRING)
  expect(turnLog(path.join(home, "missing"), ws, before)).toBe("")
  fs.rmSync(home, { recursive: true, force: true })
})
