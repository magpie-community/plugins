// An agy before 1.5.0 has no `agy acp --login`: it takes "acp" for a prompt
// and exits (wangmaoning on X). The sign-in says what to run instead.
import { beforeEach, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { startLogin } from "./login.mjs"
import { agyHelp, agyVersion } from "./index.mjs"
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

// agy's updater moves the running agy aside (agy.<n>.old) and writes the
// new one where it was. What the plugin read of the old one, its version
// and its --help, is read again of the new one, without a restart
// (AnderLu29 on X: agy updated, magpie still went by the old one).
test.if(unix)("an agy updated in place is asked its version and --help again", async () => {
  const agy = path.join(root, "bin", "agy")
  const write = (version, flags) => {
    fs.mkdirSync(path.dirname(agy), { recursive: true })
    fs.writeFileSync(agy, `#!/bin/sh
if [ "$1" = "--version" ]; then echo ${version}; exit 0; fi
echo 'Usage: agy [options]'
echo '${flags}'
`, { mode: 0o755 })
  }
  write("1.5.21", "  -p, --print")
  expect(await agyVersion(agy)).toBe("1.5.21")
  expect(await agyHelp(agy)).not.toContain("--settings")
  fs.renameSync(agy, `${agy}.1796463603101379000.old`)
  write("1.5.24", "  -p, --print  --settings <json>  --conversation <id>")
  expect(await agyVersion(agy)).toBe("1.5.24")
  expect(await agyHelp(agy)).toContain("--settings")
})
