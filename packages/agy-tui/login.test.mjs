// The sign-in page shows a code, and the address bar shows the whole
// redirect once Google has approved it. The plugin's field takes either
// (the code is percent-encoded in a URL); agy's stdin wants only the code.
import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { loginCode, startLogin } from "./login.mjs"

const unix = process.platform !== "win32"

describe("a pasted code or address", () => {
  test("the code as the page shows it", () => {
    expect(loginCode("4/0Aen4-test_code")).toBe("4/0Aen4-test_code")
  })

  test("code= in front of it", () => {
    expect(loginCode("code=4/0Aen4-test_code")).toBe("4/0Aen4-test_code")
  })

  test("the whole redirect address, percent-encoded", () => {
    expect(loginCode("https://antigravity.google/oauth-callback?state=abc&code=4%2F0Aen4-test_code&scope=openid")).toBe("4/0Aen4-test_code")
  })

  test("quotes and spaces around it, as a copy can bring", () => {
    expect(loginCode("  \"4/0Aen4-test_code\"\n")).toBe("4/0Aen4-test_code")
  })

  test("nothing, or a line that is not one code", () => {
    expect(loginCode("")).toBe("")
    expect(loginCode("   ")).toBe("")
    expect(loginCode("4/0Aen4\nsecond line")).toBe("")
  })
})

test.if(unix)("agy is handed the code out of the address the page shows", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-login-"))
  const seen = path.join(dir, "seen")
  const agy = path.join(dir, "agy")
  fs.writeFileSync(agy, `#!/bin/sh
echo "Open https://accounts.google.com/o/oauth2/auth?client_id=test to sign in"
IFS= read -r line
printf '%s' "$line" > "$AGY_TEST_SEEN"
exit 0
`, { mode: 0o755 })
  const login = await startLogin(agy, { ...process.env, AGY_TEST_SEEN: seen }, { startMs: 10_000 })
  expect(login.error).toBeUndefined()
  expect(login.url).toBe("https://accounts.google.com/o/oauth2/auth?client_id=test")
  const done = await login.finish("https://antigravity.google/oauth-callback?state=abc&code=4%2F0Aen4-test&scope=openid", { finishMs: 10_000 })
  expect(done).toEqual({ ok: true })
  expect(fs.readFileSync(seen, "utf8")).toBe("4/0Aen4-test")
}, 30_000)

test.if(unix)("a paste with no code in it doesn't reach agy", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-login-"))
  const seen = path.join(dir, "seen")
  const agy = path.join(dir, "agy")
  fs.writeFileSync(agy, `#!/bin/sh
echo "Open https://accounts.google.com/o/oauth2/auth?client_id=test to sign in"
IFS= read -r line
printf '%s' "$line" > "$AGY_TEST_SEEN"
exit 0
`, { mode: 0o755 })
  const login = await startLogin(agy, { ...process.env, AGY_TEST_SEEN: seen }, { startMs: 10_000 })
  const done = await login.finish("   ", { finishMs: 10_000 })
  expect(done.error).toContain("paste the code")
  expect(fs.existsSync(seen)).toBe(false)
}, 30_000)
