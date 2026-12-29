import { spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const isWin = process.platform === "win32"
const result = isWin
  ? spawnSync(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(here, "uninstall-shim.ps1")],
      { stdio: "inherit" },
    )
  : spawnSync("bash", [join(here, "uninstall-shim.sh")], { stdio: "inherit" })

if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
