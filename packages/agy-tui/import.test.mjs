import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { AgyTuiPlugin, accountsDir, homeOfAuth, tokenFile } from "./index.mjs"

test.skipIf(process.platform === "win32")("Magpie imports refresh tokens into their own agy homes and keeps only verified accounts", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-import-"))
  const agy = path.join(tmp, "agy")
  const runner = path.join(tmp, "agy.mjs")
  const runs = path.join(tmp, "models-runs")
  const savedEnv = { AGY_PATH: process.env.AGY_PATH, XDG_STATE_HOME: process.env.XDG_STATE_HOME }
  const clientId = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com"
  const json = (refresh_token, client_id = clientId) => JSON.stringify({
    refresh_token, client_id, client_secret: "ignored", token: "ignored", expiry: "2099-01-01T00:00:00.000Z",
    token_uri: "https://example.invalid/token", email: "wrong@example.com",
  })
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"

  try {
    process.env.AGY_PATH = agy
    process.env.XDG_STATE_HOME = tmp
    fs.writeFileSync(agy, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(runner)} "$@"\n`, { mode: 0o755 })
    fs.writeFileSync(runner, `
      import assert from "node:assert/strict"
      import fs from "node:fs"
      import path from "node:path"
      const args = process.argv.slice(2)
      if (args[0] === "--version") console.log("1.5.22")
      else if (args[0] === "--help") console.log("--settings")
      else {
        assert.deepEqual(args, ["--settings", '{"modelProvider":""}', "models"])
        assert.ok(process.env.SSH_CONNECTION)
        const file = path.join(process.env.HOME, ".gemini/antigravity-cli/antigravity-oauth-token")
        const record = JSON.parse(fs.readFileSync(file, "utf8"))
        const refresh = record.token.refresh_token
        assert.deepEqual(record, { auth_method: "consumer", token: {
          access_token: "", token_type: "Bearer", refresh_token: refresh, expiry: "1970-01-01T00:00:00.000Z",
        } })
        fs.appendFileSync(${JSON.stringify(runs)}, refresh + "\\n")
        if (refresh === "1//rejected") {
          console.error("refused " + refresh)
          process.exit(1)
        }
        const name = refresh.slice(3)
        record.id_token_email = name + "@example.com"
        record.token.access_token = "renewed"
        fs.writeFileSync(file, JSON.stringify(record))
        console.log("gemini-4-hydrogen  Gemini 4 Hydrogen")
      }
    `)

    const plugin = await AgyTuiPlugin()
    const results = await plugin.auth.import([
      "  1//first\n", json("1//rejected"), json("1//second"), json("1//first"), json("1//other", "different-client"),
    ])
    expect(results.map((r) => r.type)).toEqual(["success", "failed", "success", "failed"])
    expect(results[1].error).toMatch(/could not renew/)
    expect(results[3].error).toMatch(/different OAuth client/)
    expect(JSON.stringify(results)).not.toContain("1//")

    const imported = results.filter((r) => r.type === "success")
    expect(imported.map((r) => r.metadata.email)).toEqual(["first@example.com", "second@example.com"])
    expect(fs.readdirSync(accountsDir()).sort()).toEqual(imported.map((r) => r.metadata.agyHome).sort())
    for (const result of imported) {
      expect(fs.statSync(tokenFile(homeOfAuth(result))).mode & 0o777).toBe(0o600)
      expect(Object.keys(await plugin.provider.models(undefined, { auth: result }))).toEqual(["gemini-4-hydrogen"])
    }
    expect(fs.readFileSync(runs, "utf8").trim().split("\n")).toEqual(["1//first", "1//rejected", "1//second"])
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
