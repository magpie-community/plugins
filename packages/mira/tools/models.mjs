// Prints the menu the plugin will hand Magpie, next to what the relay itself
// advertises, so a mismatch is obvious without opening the app.
//
//   node tools/models.mjs            # cached catalog + /v1/models
//   node tools/models.mjs --refresh  # force a relay round trip first
import { internals } from "../provider.mjs"
import { readAll, send, stopSidecar } from "../egress.mjs"

const refresh = process.argv.includes("--refresh")
const account = internals.pickAccount()
if (!account) {
  console.error("no Mira account imported")
  process.exit(1)
}

if (refresh) await internals.refreshCatalog(account)

const entries = await internals.catalog()
const table = internals.modelTable(entries)

let advertised = []
try {
  const device = internals.deviceFor(account)
  const ticket = device ? await internals.ticketFor(device, account) : account.access
  const headers = internals.wireHeaders(account, {
    method: "GET",
    path: "/v1/models",
    body: Buffer.alloc(0),
    auth: ticket,
  })
  const res = await send("https://relay.mirasim.ai/v1/models", {
    method: "GET",
    headers,
    accountId: account.userId,
  })
  const body = JSON.parse(await readAll(res.body))
  advertised = (body.data ?? []).map((m) => m.id)
} catch (e) {
  console.error(`could not read /v1/models: ${e?.message ?? e}`)
}

console.log(`${entries.length} models`)
for (const e of entries) {
  const mark = advertised.length && !advertised.includes(e.id) ? " +" : "  "
  console.log(
    `${mark} ${e.id.padEnd(26)} ${String(e.agent).padEnd(8)} ctx=${String(e.context).padEnd(8)} out=${String(e.output).padEnd(7)} ${e.name}`,
  )
}
const missing = advertised.filter((id) => !table[id])
if (advertised.length) {
  console.log(`\nadvertised by the relay: ${advertised.length}`)
  if (missing.length) console.log(`served but not in the menu: ${missing.join(", ")}`)
}
const dead = entries.filter((e) => !advertised.includes(e.id)).map((e) => e.id)
if (dead.length) console.log(`kept from the roster but not advertised (probed once): ${dead.join(", ")}`)

stopSidecar()
setTimeout(() => process.exit(0), 150)
