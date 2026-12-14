// magpie asks the plugin which two sign-ins are one account (auth.same):
// WorkBuddy names an account by its nickname, else its phone, so a sign-in
// again after the nickname was set was added beside its own row, named
// "31", while the row by phone still said to sign in again (Yanzhongixuy
// on X). One account is one uid and one enterprise, whatever it is named.
import { expect, test } from "bun:test"
import { WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin, _internal } from "./index.mjs"

const same = _internal.sameAccount
const byPhone = { type: "oauth", refresh: "r1", access: "a1", expires: 0, accountId: "17100571056", uid: "u1", domain: "" }
const byNick = { type: "oauth", refresh: "r2", access: "a2", expires: 0, accountId: "31", uid: "u1", domain: "" }

test("one uid renamed is one account", () => {
  expect(same(byNick, byPhone)).toBe(true)
})

test("two uids are two accounts, of one name too", () => {
  expect(same(byNick, { ...byPhone, uid: "u2" })).toBe(false)
  expect(same(byNick, { ...byNick, uid: "u2" })).toBe(false)
})

test("a person's team account is not their personal one", () => {
  const team = { ...byNick, accountId: "31 · Acme", enterpriseId: "ent-1" }
  expect(same(team, { ...team, accountId: "17100571056 · Acme" })).toBe(true)
  expect(same(team, { ...team, enterpriseId: "ent-2" })).toBe(false)
  // saved before teams were told apart: magpie's own rules decide
  expect(same(team, byPhone)).toBeUndefined()
})

test("desktop, key and uid-less sign-ins are left to magpie", () => {
  expect(same(byNick, { type: "oauth", refresh: "", access: "", expires: 0, source: "desktop", accountId: "31", uid: "u1" })).toBeUndefined()
  expect(same(byNick, { type: "api", key: "k", source: "key", uid: "anonymous_12345678" })).toBeUndefined()
  expect(same(byNick, { ...byPhone, uid: "" })).toBeUndefined()
  expect(same(byNick, undefined)).toBeUndefined()
})

test("both sites' auth hooks say it", async () => {
  for (const plugin of [WorkBuddyAuthPlugin, WorkBuddyAIAuthPlugin]) {
    const hooks = await plugin({ client: {} })
    expect(hooks.auth.same(byNick, byPhone)).toBe(true)
  }
})
