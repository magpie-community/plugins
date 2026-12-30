// A model list that couldn't be read is handed back marked as fallen back
// (Symbol.for("magpie.fellBack")), so magpie keeps the list it had. Unmarked,
// magpie's host took the list handed back for the account's own whenever the
// read's last fetch had answered: a 200 holding no models dropped
// claude-opus-5.5, claude-sonnet-5.5 and claude-haiku-4.5 from magpie, and
// Claude Code's dashed ids for them (kiro/claude-opus-5-5) reached Kiro as
// they were, 404 INVALID_MODEL_ID, until the next list was read.
import { test, expect, afterAll, beforeAll, afterEach } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let plugin
beforeAll(async () => {
  // run as HOME=$(mktemp -d) bun test, so no real sign-in is ever read
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  ;({ KiroAuthPlugin: plugin } = await import("./index.mjs"))
})
const offline = async () => { throw new Error("no network in tests") }
const real = globalThis.fetch
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => (globalThis.fetch = offline))

const FELL_BACK = Symbol.for("magpie.fellBack")
const WHY = Symbol.for("magpie.fellBackWhy")
const US = "arn:aws:codewhisperer:us-east-1:333333333333:profile/US"
let n = 0
const auth = () => ({ type: "oauth", access: "t" + ++n, refresh: "r", expires: Date.now() + 60 * 60_000, method: "social", loginProvider: "Github",
  region: "us-east-1", profileArn: US, accountId: `me${n}@example.com (GitHub)` })
const given = () => ({ models: { auto: { id: "auto", name: "Auto" } } })

// kiro answers List-Available-Models with listing(); the social renewal with a new token
function kiro(listing) {
  const seen = { lists: 0, renewed: 0 }
  globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    if (url.pathname === "/List-Available-Models") {
      seen.lists++
      return listing(seen.lists)
    }
    if (url.pathname === "/refreshToken") {
      seen.renewed++
      return Response.json({ accessToken: "renewed" + seen.renewed, refreshToken: "r", expiresIn: 3600 })
    }
    throw new Error("unexpected " + url)
  }
  return seen
}
const list = async (a = auth()) => (await plugin({ client: { auth: { set: async () => {} } } })).provider.models(given(), { auth: a })
const MODELS = { models: [{ modelId: "claude-opus-5.5", modelName: "Claude Opus 5.5" }, { modelId: "claude-sonnet-5.5" }], defaultModel: { modelId: "claude-opus-5.5" } }

test("a 200 that holds no models is handed back as fallen back, not as the account's list", async () => {
  kiro(() => Response.json({}))
  const out = await list()
  expect(Object.keys(out)).toEqual(["auto"])
  expect(out[FELL_BACK]).toBe(true)
  expect(out[WHY]).toContain("Kiro listed no models")
})

test("a 200 that isn't JSON (a proxy's page) is handed back as fallen back", async () => {
  kiro(() => new Response("<html>sign in to the network</html>", { status: 200, headers: { "Content-Type": "text/html" } }))
  const out = await list()
  expect(Object.keys(out)).toEqual(["auto"])
  expect(out[FELL_BACK]).toBe(true)
  expect(out[WHY]).toStartWith("Kiro's model list couldn't be read: ")
})

test("a list that couldn't be fetched, or that Kiro refused after a renewal, is handed back as fallen back", async () => {
  globalThis.fetch = async () => { throw new Error("getaddrinfo ENOTFOUND management.us-east-1.kiro.dev") }
  const down = await list()
  expect(down[FELL_BACK]).toBe(true)
  expect(down[WHY]).toContain("ENOTFOUND")
  // the renewal answers, and the list after it is refused: the last fetch
  // magpie's host saw answered, yet the list is no list
  const seen = kiro(() => Response.json({ message: "The bearer token included in the request is invalid." }, { status: 403 }))
  const refused = await list()
  expect(seen.renewed).toBe(1)
  expect(refused[FELL_BACK]).toBe(true)
  expect(refused[WHY]).toContain("(403)")
})

test("the account's own list is handed back unmarked, the default first", async () => {
  kiro(() => Response.json(MODELS))
  const out = await list()
  expect(Object.keys(out)).toEqual(["claude-opus-5.5", "claude-sonnet-5.5"])
  expect(out[FELL_BACK]).toBeUndefined()
  // a 403 a renewal clears is the account's list too
  const seen = kiro((i) => (i === 1 ? Response.json({ message: "expired" }, { status: 403 }) : Response.json(MODELS)))
  const again = await list()
  expect(seen.renewed).toBe(1)
  expect(Object.keys(again)).toEqual(["claude-opus-5.5", "claude-sonnet-5.5"])
  expect(again[FELL_BACK]).toBeUndefined()
})

test("with no sign-in the list given is handed back as it was, unmarked", async () => {
  const g = given()
  const out = await (await plugin({ client: { auth: { set: async () => {} } } })).provider.models(g, { auth: null })
  expect(out).toBe(g.models)
  expect(out[FELL_BACK]).toBeUndefined()
})

// A read that didn't finish is no list of the account's: the models on the
// pages left out are the ones the account still has, and handing back what
// came before them would leave them out of magpie's list, and the picks on
// them with it, for a read that never read them (plugins#2924).
test("a list whose later page isn't a page of models is handed back as fallen back", async () => {
  const seen = kiro((i) => (i === 1 ? Response.json({ ...MODELS, nextToken: "p2" }) : Response.json({ message: "no models here" })))
  const out = await list()
  expect(seen.lists).toBe(2)
  expect(Object.keys(out)).toEqual(["auto"])
  expect(out[FELL_BACK]).toBe(true)
  expect(out[WHY]).toContain("Kiro's model list couldn't be read: ")
})

test("a list that pages in a circle is handed back as fallen back", async () => {
  const seen = kiro(() => Response.json({ ...MODELS, nextToken: "p2" }))
  const out = await list()
  expect(seen.lists).toBe(2)
  expect(Object.keys(out)).toEqual(["auto"])
  expect(out[FELL_BACK]).toBe(true)
})

// What magpie's "left its plugin's list" is about: the catalog came back
// without the model, so this is the account's own list and magpie drops the
// picks on the models it lacks.
test("a catalog that really lacks a model is handed back as the account's own list", async () => {
  kiro(() => Response.json({ models: [{ modelId: "claude-sonnet-5.5" }], defaultModel: { modelId: "claude-sonnet-5.5" } }))
  const out = await list()
  expect(Object.keys(out)).toEqual(["claude-sonnet-5.5"])
  expect(out[FELL_BACK]).toBeUndefined()
})
