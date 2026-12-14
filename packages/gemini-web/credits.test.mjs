import { test, expect } from "bun:test"
import plugin from "./opencode.mjs"

test("visitors and accounts without a local profile never start a credit check", async () => {
  const { auth } = await plugin({ magpie: { checkinActionRequired: true } })
  expect((await auth.checkin(async () => ({ access: "anonymous" }))).outcome).toBe("inactive")
  const access = JSON.stringify({ cookies: { "__Secure-1PSID": "local-only" } })
  for (const account of [{ access }, { access, metadata: { browserContextId: "unavailable" }, refresh: "/unused" }]) {
    expect((await auth.checkin(async () => account)).outcome).toBe("inactive")
  }
  expect((await plugin()).auth.checkin).toBeUndefined()
})
