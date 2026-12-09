// wire-check.mjs — what actually leaves this machine.
//
//   node tools/wire-check.mjs           # header order + leak check against a local echo
//   node tools/wire-check.mjs --peet    # TLS/h2 fingerprint of the egress backend (tls.peet.ws)
//
// The echo run needs no network and no valid token: it builds the exact header set
// the relay would receive and prints it back in wire order.

import http from "node:http"
import { configure, send as egressSend, readAll, stopSidecar } from "../egress.mjs"
import { internals } from "../provider.mjs"

const RELAY = "https://relay.mirasim.ai"
configure({ relay: RELAY })

// Headers the official client never sends from a plugin host. Any of these
// reaching the relay is a fingerprint the stock client does not have.
const LEAKS = [
  "x-mira-account",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-real-ip",
  "via",
  "forwarded",
  "origin",
  "referer",
  "cookie",
  "accept-language",
  "priority",
  "upgrade-insecure-requests",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
]

async function echoRun() {
  const account = internals.pickAccount()
  if (!account) {
    console.log("no account under ~/.mirasim/mira-accounts — nothing to profile")
    process.exit(1)
  }
  const seen = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      seen.push({ raw: req.rawHeaders, bodyLen: Buffer.concat(chunks).length })
      res.writeHead(200, { "content-type": "application/json" })
      res.end('{"ok":true}')
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const port = server.address().port

  const body = Buffer.from(JSON.stringify({ model: "deepseek-flash", max_tokens: 8, messages: [{ role: "user", content: "hi" }] }))
  const headers = internals.wireHeaders(account, { method: "POST", path: "/v1/messages", body, auth: "ticket-placeholder" })

  for (let i = 0; i < 2; i += 1) {
    const res = await egressSend(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers,
      body,
      accountId: account.userId,
    })
    await readAll(res.body)
  }
  server.close()

  const { raw, bodyLen } = seen[0]
  const pairs = []
  for (let i = 0; i < raw.length; i += 2) pairs.push([raw[i].toLowerCase(), raw[i + 1]])

  console.log(`account   ${account.userId}  (${account.name || "?"})`)
  console.log(`requests  ${seen.length}, bodies ${seen.map((s) => s.bodyLen).join("/")} bytes`)
  console.log("\nwire order")
  for (const [k, v] of pairs) {
    const shown = /^(authorization|x-mirasim-sig|x-mirasim-enc)$/.test(k) ? `${String(v).slice(0, 18)}…` : v
    console.log(`  ${k}: ${shown}`)
  }

  const leaked = pairs.map(([k]) => k).filter((k) => LEAKS.includes(k))
  console.log(`\nleaked: ${leaked.length ? leaked.join(", ") : "none"}`)
  console.log(`count:  ${pairs.length} headers`)
  process.exit(leaked.length ? 2 : 0)
}

async function peetRun() {
  const account = internals.pickAccount()
  const res = await egressSend("https://tls.peet.ws/api/all", {
    method: "GET",
    headers: { accept: "application/json", "user-agent": "claude-cli/2.0.1 (external, cli)" },
    body: null,
    accountId: account?.userId,
  })
  const text = await readAll(res.body)
  if (res.status !== 200) {
    console.log(`tls.peet.ws answered ${res.status}: ${text.slice(0, 200)}`)
    process.exit(1)
  }
  const j = JSON.parse(text)
  console.log(`http_version ${j.http_version}`)
  console.log(`ja3          ${j.tls?.ja3_hash}`)
  console.log(`ja4          ${j.tls?.ja4}`)
  console.log(`h2 settings  ${JSON.stringify(j.http2?.sent_frames?.[0]?.settings ?? {})}`)
  console.log(`h2 order     ${(j.http2?.sent_frames?.[0]?.settings ?? []).map?.((s) => s.identifier)?.join(",") ?? "n/a"}`)
}

try {
  if (process.argv.includes("--peet")) await peetRun()
  else await echoRun()
} finally {
  stopSidecar()
  setTimeout(() => process.exit(0), 150)
}
