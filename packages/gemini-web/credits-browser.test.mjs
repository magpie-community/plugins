import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { browserCandidates, openBrowser } from "./browser-runtime.mjs"
import plugin from "./opencode.mjs"
import { createPlugin } from "./index.mjs"

const enabled = process.env.BROWSER_TEST
const browser = enabled === "1" ? browserCandidates()[0] : enabled
const args = process.platform === "darwin" ? ["--use-mock-keychain"] : []

test.skipIf(!browser)("check-in reopens the signed-in profile, checks the current account and leaves manual rechecks to Magpie", async () => {
  const profile = mkdtempSync(join(tmpdir(), "gemini-credit-check-"))
  const account = { accountId: "subscriber@example.invalid", refresh: profile, metadata: { browser },
    access: JSON.stringify({ cookies: { "__Secure-1PSID": "local-only" } }) }
  const getAuth = async () => account
  let button = '<button>Claim monthly credits</button>'
  let email = account.accountId
  let destination = "/billing/?hl=en&project=123#credits"
  const requests = []
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    const path = new URL(req.url).pathname
    if (path === "/favicon.ico") return new Response(null, { status: 204 })
    if (path === "/billing" && !new URL(req.url).search) return Response.redirect(new URL(destination, req.url))
    requests.push(path)
    return new Response(`<button aria-label="Google Account: Test (${email})"></button>
      <form action="/pressed">${button}</form>`, { headers: { "content-type": "text/html" } })
  } })
  try {
    const credits = { url: new URL("/billing", site.url).href, timeout: 1000, args }
    const current = createPlugin({ magpie: { checkinActionRequired: true }, credits })
    const older = createPlugin({ magpie: {}, credits })
    const owner = await openBrowser({ browser, profile, headless: true, args })
    try {
      await owner.send("Storage.setCookies", { cookies: [{ name: "__Secure-1PSID", value: "local-only", domain: ".google.com", secure: true, httpOnly: true, path: "/", expires: Date.now() / 1000 + 600 }] })
      const installed = await plugin({ magpie: { checkinActionRequired: true } })
      expect((await installed.auth.checkin(getAuth)).message).toContain("占用")
    } finally { await owner.close() }
    const waiting = await current.auth.checkin(getAuth)
    expect(waiting.outcome).toBe("action_required")
    destination = "/billing?project=456#credits"
    expect(await older.auth.checkin(getAuth)).toEqual({ ...waiting, outcome: "inactive" })
    const replaced = { ...account, access: JSON.stringify({ cookies: { "__Secure-1PSID": "different" } }) }
    expect((await current.auth.checkin(async () => replaced)).outcome).toBe("failed")
    email = "other@example.invalid"
    expect((await current.auth.checkin(getAuth)).outcome).toBe("failed")
    email = account.accountId
    button = '<button hidden>Claim monthly credits</button><div aria-disabled="true"><button>Claim monthly credits</button></div><button>Redeem</button>Credit balance: $40'
    const unknown = await current.auth.checkin(getAuth)
    expect(unknown.outcome).toBe("failed")
    expect(unknown.message).toContain("无法确认")
    button = '<section>Google Developer Program credits<button>Redeem</button></section>'
    expect((await current.auth.checkin(getAuth)).outcome).toBe("action_required")
    destination = "/billing-history?hl=en"
    expect((await current.auth.checkin(getAuth)).outcome).toBe("failed")
    expect(requests).toEqual(["/billing/", ...Array(5).fill("/billing"), "/billing-history"])
  } finally {
    site.stop(true)
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60000)
