import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const root = fileURLToPath(new URL("../", import.meta.url))
const temp = path.join(root, ".offline-tmp")
fs.mkdirSync(temp, { recursive: true })
const env = {
  ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp,
  MAGPIE_CODEARTS_RECORDS: path.join(temp, "records.json"),
  MAGPIE_CODEARTS_LEDGER: path.join(temp, "ledger.json"),
  MAGPIE_CODEARTS_IDE_STATE: path.join(temp, "missing-ide", "state.vscdb"),
  MAGPIE_CODEARTS_DESKTOP_STATE: path.join(temp, "missing-desktop"),
}
const result = spawnSync(process.execPath, [
  "--import", "./test/offline-guard.mjs", "--test", "--test-reporter=tap",
  "index.test.mjs", "client-profile.test.mjs",
], { cwd: root, env, stdio: "inherit" })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
