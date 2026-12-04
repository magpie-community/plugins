// An agy before 1.5.0 has no `agy acp --login`: it takes "acp" for a prompt
// and exits (wangmaoning on X). The sign-in says what to run instead.
import { beforeEach, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { startLogin } from "./login.mjs"
import { MIN_AGY_VERSION } from "./agy-version.mjs"

const unix = process.platform !== "win32"

let root
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-old-"))
})

test.if(unix)("an agy with no acp says what to run, not that it ignored an argument", async () => {
  const agy = path.join(root, "agy")
  fs.writeFileSync(agy, `#!/bin/sh
echo 'Error: unexpected argument "acp".' >&2
echo 'Prompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.' >&2
exit 2
`, { mode: 0o755 })
  const r = await startLogin(agy, process.env, { startMs: 10_000 })
  expect(r.url).toBeUndefined()
  expect(r.error).not.toContain("Prompts are read only from")
  expect(r.error).toContain(`this agy (${agy})`)
  expect(r.error).toContain('"agy update"')
  expect(r.error).toContain(`agy ${MIN_AGY_VERSION} or newer`)
})
