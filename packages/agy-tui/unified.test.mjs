// plugins#2578: an account's agy 1.5.30 and later keeps its sign-in in
// antigravity-oauth-token-unified, read while
// antigravity-oauth-token-unified-session is there. Such an account is
// signed in, not "signed out; sign in again". Temporary homes only.
import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { readTokenText, signedIn } from "./account.mjs"
import { storedEmail, tokenFile } from "./index.mjs"
import { cannotRenew } from "./renewal.mjs"
import { usageOnlyDir } from "./usage.mjs"

// the reporter's gemini:antigravity-unified entry (plugins#2578), redacted
const REPORTED = `{
  "auth_method": "consumer",
  "id_token_email": "<user@example.com>",
  "token": {
    "access_token": "<redacted>",
    "expiry": "<RFC3339>",
    "refresh_token": "<redacted>",
    "token_type": "Bearer"
  },
  "unified": true
}`
const unified = (email, refresh = "ru") => REPORTED
  .replace("<user@example.com>", email)
  .replace(`"access_token": "<redacted>"`, `"access_token": "au"`)
  .replace(`"refresh_token": "<redacted>"`, `"refresh_token": "${refresh}"`)
  .replace("<RFC3339>", "2026-11-12T00:00:00Z")

function homeWithUnified() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-unified-"))
  const file = tokenFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file + "-unified", unified("u@example.com"), { mode: 0o600 })
  fs.writeFileSync(file + "-unified-session", "", { mode: 0o600 })
  return home
}

test("an account home holding agy 1.5.30's unified sign-in is signed in, and names its account", () => {
  const home = homeWithUnified()
  try {
    expect(signedIn(home)).toBe(true)
    expect(storedEmail(home)).toBe("u@example.com")
    expect(readTokenText(home)).toBe(unified("u@example.com"))
    // it has a refresh token: a stalled renewal isn't an ended sign-in
    expect(cannotRenew(home)).toBe(false)
    fs.writeFileSync(tokenFile(home) + "-unified", unified("u@example.com", ""))
    expect(cannotRenew(home)).toBe(true)
    // a stale old file beside it isn't what agy reads while the flag is there
    fs.writeFileSync(tokenFile(home), JSON.stringify({ token: { access_token: "a", refresh_token: "r" }, id_token_email: "old@example.com" }))
    expect(storedEmail(home)).toBe("u@example.com")
    fs.rmSync(tokenFile(home) + "-unified-session")
    expect(storedEmail(home)).toBe("old@example.com")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("usage's folder links the unified sign-in and its flag", () => {
  if (process.platform === "win32") return
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-unified-"))
  try {
    const home = path.join(root, "accounts", "abcdef0123456789")
    const file = tokenFile(home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file + "-unified", unified("u@example.com"), { mode: 0o600 })
    fs.writeFileSync(file + "-unified-session", "", { mode: 0o600 })
    const dir = usageOnlyDir(home)
    expect(dir).toBeTruthy()
    for (const name of ["antigravity-oauth-token-unified", "antigravity-oauth-token-unified-session"]) {
      expect(fs.realpathSync(path.join(dir, "antigravity-cli", name))).toBe(fs.realpathSync(file + name.slice("antigravity-oauth-token".length)))
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
