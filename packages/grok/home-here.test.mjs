// The saved sign-in names its folder by the path of the computer it was made
// on, and magpie's sync carries it to the others: there the plugin finds the
// same account's folder, and never takes another account's (target_current_
// on X: macOS → Linux answered "not signed in for this account any more").
import { noRealGrok } from "./nocli.mjs"
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GrokAuthPlugin } from "./index.mjs"
import { fakeGrok } from "./fakecli.mjs"

noRealGrok()
const real = globalThis.fetch
const env = { ...process.env }
const root = mkdtempSync(join(tmpdir(), "grok-here-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const bin = join(root, "bin")
const later = new Date(Date.now() + 24 * 3600_000).toISOString()
mkdirSync(bin)
fakeGrok(bin, root, later, `count()\n`)

const MAC = "/Users/someone/.grok"
const MAC_OWN = "/Users/someone/.config/opencode-grok-auth/k3v9a1b2c3d4"
const WIN_OWN = "C:\\Users\\someone\\.config\\opencode-grok-auth\\k3v9a1b2c3d4"
let cli, own
beforeEach(() => {
  const here = mkdtempSync(join(root, "pc-"))
  cli = join(here, "cli-home")
  own = join(here, "config", "opencode-grok-auth")
  process.env.GROK_BIN_DIR = bin
  process.env.PATH = ""
  process.env.GROK_HOME = cli
  process.env.XDG_CONFIG_HOME = join(here, "config")
})
afterEach(() => {
  globalThis.fetch = real
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]
  Object.assign(process.env, env)
})

function holds(home, key, who = { email: "g@x.ai" }, scope = "a") {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, "auth.json"), JSON.stringify({ [scope]: { key, expires_at: later, ...who } }))
}
// synced is the account as another computer saved it
const synced = (refresh, accountId = "g@x.ai") => ({ type: "oauth", refresh, access: "tok-there", expires: Date.parse(later), accountId })

function serve() {
  const sent = []
  globalThis.fetch = async (url, init) => {
    sent.push(new Headers(init?.headers).get("Authorization"))
    if (String(url).includes("/models")) return Response.json({ data: [{ id: "grok-4.7", name: "Grok 4.7", api_backend: "responses", context_window: 256000 }] })
    if (String(url).includes("/responses")) return Response.json({ ok: true })
    return Response.json({ config: { creditUsagePercent: 10 } })
  }
  return sent
}
async function plugin() {
  const saved = []
  const hooks = await GrokAuthPlugin({ client: { auth: { set: async (x) => saved.push(x) } } })
  return { hooks, saved }
}
async function chat(auth) {
  const { hooks, saved } = await plugin()
  const opts = await hooks.auth.loader(async () => auth)
  const res = await opts.fetch("https://cli-chat-proxy.grok.com/v1/responses", { method: "POST", body: JSON.stringify({ model: "grok-4.7", input: "hi" }) })
  return { res, saved }
}
const thrown = async (p) => {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error("nothing was thrown")
}

for (const [name, path] of [["Grok Build's own", MAC], ["the plugin's", MAC_OWN], ["a Windows one", WIN_OWN]]) {
  test(`a sign-in saved on another computer (${name}) is served by the same account signed in to Grok Build here`, async () => {
    holds(cli, "tok-here", { email: "G@x.ai" })
    const sent = serve()
    const { res, saved } = await chat(synced(path))
    expect(res.status).toBe(200)
    expect(sent).toEqual(["Bearer tok-here"])
    // the path of the computer it was made on stays, for that computer
    expect(saved.at(-1).body).toMatchObject({ refresh: path, access: "tok-here" })
  })
}

test("the usage, the models, the renewal and speech to text find it too", async () => {
  holds(cli, "tok-here")
  const auth = synced(MAC_OWN)
  const { hooks } = await plugin()
  const sent = serve()
  expect(await hooks.auth.usage(async () => auth)).toEqual({ signIn: "renewed", windows: [{ name: "Allowance", used: 10 }] })
  expect(Object.keys(await hooks.provider.models({ models: {} }, { auth }))).toContain("grok-4.7")
  expect(await hooks.auth.refresh(auth)).toMatchObject({ access: "tok-here" })
  const opts = await hooks.auth.loader(async () => auth)
  const form = new FormData()
  form.set("file", new File(["x"], "a.wav", { type: "audio/wav" }))
  form.set("model", "grok-4.7")
  const made = new Request("https://cli-chat-proxy.grok.com/v1/audio/transcriptions", { method: "POST", body: form })
  globalThis.fetch = async (url, init) => {
    sent.push(new Headers(init?.headers).get("Authorization"))
    return Response.json({ text: "hello" })
  }
  const res = await opts.fetch(made.url, { method: "POST", headers: made.headers, body: Buffer.from(await made.arrayBuffer()) })
  expect(res.status).toBe(200)
  expect(new Set(sent)).toEqual(new Set(["Bearer tok-here"]))
})

test("the plugin's folder of the same name is taken before any other", async () => {
  holds(cli, "tok-cli")
  holds(join(own, "k3v9a1b2c3d4"), "tok-same-name")
  const sent = serve()
  await chat(synced(MAC_OWN))
  await chat(synced(WIN_OWN))
  expect(sent).toEqual(["Bearer tok-same-name", "Bearer tok-same-name"])
})

test("the account is found in a folder of the plugin's when Grok Build is signed in to another", async () => {
  holds(cli, "tok-cli", { email: "other@x.ai" })
  holds(join(own, "aaaa"), "tok-third", { email: "third@x.ai" })
  holds(join(own, "bbbb"), "tok-here")
  const sent = serve()
  await chat(synced(MAC))
  expect(sent).toEqual(["Bearer tok-here"])
})

test("an account with no email is found by its xAI user id", async () => {
  holds(cli, "tok-here", { user_id: "u-1" })
  const sent = serve()
  await chat(synced(MAC, "u-1"))
  expect(sent).toEqual(["Bearer tok-here"])
})

for (const [name, accountId] of [["another account", "g@x.ai"], ["an account that isn't named", undefined]]) {
  test(`${name}'s request is never sent with the sign-in here: the error says what to do`, async () => {
    holds(cli, "tok-cli", { email: "other@x.ai" })
    const sent = serve()
    const e = await thrown(chat(synced(MAC_OWN, accountId)))
    expect(sent).toEqual([])
    expect(e.message).toContain("sign-in folder isn't on this computer")
    expect(e.message).toContain("to the same account with `grok login`")
    expect(e.message).toContain("add the account in magpie again on this computer")
    expect(e.message).not.toMatch(/someone|x\.ai|Cursor/)
    expect(e.signIn).toBe("expired")
  })
}

test("a Grok Build here with only a Cursor sign-in is named", async () => {
  holds(cli, "tok-cursor", {}, "cursor::session")
  serve()
  const e = await thrown(chat(synced(MAC)))
  expect(e.message).toContain("Grok Build here has only a Cursor sign-in")
})

test("usage says why and leaves the account's mark; the renewal says it once", async () => {
  serve()
  const { hooks } = await plugin()
  const auth = synced("/Users/someone/.config/opencode-grok-auth/once00000000")
  const u = await hooks.auth.usage(async () => auth)
  expect(u).toMatchObject({ signIn: "kept", windows: [] })
  expect(u.error).toContain("isn't on this computer")
  expect(await hooks.auth.refresh(auth)).toBeUndefined()
  // signed in here since: served at once
  holds(cli, "tok-here")
  expect(await hooks.auth.refresh(auth)).toMatchObject({ access: "tok-here" })
})

test("a sign-in here caught mid-write is unknown, not signed out", async () => {
  mkdirSync(cli, { recursive: true })
  writeFileSync(join(cli, "auth.json"), "{")
  serve()
  const e = await thrown(chat(synced(MAC)))
  expect(e.message).toContain("may be mid-write")
  expect(e.signIn).toBeUndefined()
})

test("a folder that is on this computer is used as saved, signed out or not", async () => {
  const home = join(own, "cccc")
  mkdirSync(home, { recursive: true })
  holds(cli, "tok-cli")
  const sent = serve()
  const e = await thrown(chat(synced(home)))
  expect(e.message).toContain("Grok is not signed in for this account any more")
  expect(sent).toEqual([])
  holds(home, "tok-own")
  await chat(synced(home))
  expect(sent).toEqual(["Bearer tok-own"])
})
