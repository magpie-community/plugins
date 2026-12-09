// Imports Mira accounts into both stores: the plugin's account directory and
// Magpie's plugin-auth.json, so the accounts show up in the app and the proxy
// can route to them.
//
//   node tools/import.mjs <token.json> <dataDir> [<token.json> <dataDir> ...]
//
// The token file carries a fresh access/refresh pair; the data directory
// carries the device key, which is what /v1/device/session signs with. Both are
// merged into one account record.
import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { internals } from "../provider.mjs"
import { stopSidecar } from "../egress.mjs"

const AUTH_FILE = process.env.MAGPIE_PLUGIN_AUTH || join(homedir(), ".config", "magpie", "plugin-auth.json")
const args = process.argv.slice(2)
if (args.length < 2 || args.length % 2) {
  console.error("usage: node tools/import.mjs <token.json> <dataDir> [...]")
  process.exit(1)
}

function readAuth() {
  try {
    return JSON.parse(readFileSync(AUTH_FILE, "utf8"))
  } catch {
    return {}
  }
}

function writeAuth(auth) {
  writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2), "utf8")
}

const auth = readAuth()
const summary = []

for (let i = 0; i < args.length; i += 2) {
  const tokenFile = args[i]
  const home = args[i + 1]
  const fromToken = internals.importMany(tokenFile)[0]
  if (!fromToken) {
    console.error(`${tokenFile}: no access token found`)
    continue
  }
  const fromHome = internals.importMany(home)[0] ?? {}
  let account = internals.saveAccount({
    ...fromHome,
    ...fromToken,
    userId: fromToken.userId ?? fromHome.userId,
    source: home,
    home,
  })

  try {
    const renewed = await internals.refresh(account, true)
    if (renewed?.access) account = renewed
  } catch (e) {
    console.error(`  refresh failed: ${e?.message ?? e}`)
  }

  let limits = null
  try {
    limits = await internals.limitsFor(account)
  } catch (e) {
    console.error(`  limits failed: ${e?.message ?? e}`)
  }
  const win = limits?.windows?.[0]
  const label = account.name ?? account.userId
  console.log(
    `${account.userId}  ${label}  plan=${account.plan ?? "?"}` +
      `  exp=${account.exp ? new Date(account.exp * 1000).toISOString() : "-"}` +
      (win ? `  budget=${win.budget} used=${Number(win.used).toFixed(4)}` : "  limits=unavailable"),
  )

  // Magpie keys extra accounts as provider#suffix; an account it already knows
  // is updated in place so it does not show up twice.
  const known = Object.entries(auth).find(
    ([k, v]) =>
      (k === "mira" || k.startsWith("mira#")) && (v?.metadata?.userId === account.userId || v?.accountId === account.userId),
  )
  const key = known?.[0] ?? `mira#${String(account.userId).slice(-6)}`
  auth[key] = {
    type: "api",
    key: account.access,
    accountId: account.userId,
    metadata: {
      userId: account.userId,
      name: account.name ?? account.userId,
      exp: account.exp ?? 0,
      source: home,
    },
  }
  summary.push({ key, userId: account.userId, name: label, budget: win?.budget ?? null, used: win?.used ?? null })
}

writeAuth(auth)
console.log("\nplugin-auth.json:")
for (const s of summary) console.log(`  ${s.key.padEnd(16)} ${s.userId}  ${s.name}  budget=${s.budget} used=${s.used}`)
console.log(`\naccounts in store: ${internals.listAccounts().length}`)

stopSidecar()
setTimeout(() => process.exit(0), 150)
