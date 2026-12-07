// Zero-dependency self-check: the shapes the host reads, without a network.
// `node ./test.mjs`
import assert from "node:assert/strict"
import { test } from "node:test"
import { join } from "node:path"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { SureThingAuthPlugin, _internal } from "./index.mjs"

test("plugin shape, prompt folding and cookie parsing", async () => {
  const { promptOf, answerOf, textOf, pieces, historyKey, SESSION_COOKIE, SESSION_DATA_COOKIE, cookieOf, isSureThing, onSite, statePath, credentialOf, turnOf, hasImage, readLiveCookies } = _internal

  // the plugin shape the host loads
  const plugin = await SureThingAuthPlugin()
  assert.equal(typeof plugin.config, "function")
  assert.equal(plugin.auth.provider, "surething")
  assert.ok(plugin.auth.methods.length >= 1)
  for (const m of plugin.auth.methods) {
    assert.ok(["oauth", "api"].includes(m.type), `method type ${m.type}`)
    assert.equal(typeof m.label, "string")
    if (m.type === "oauth") assert.equal(typeof m.authorize, "function")
  }
  for (const hook of ["usage", "loader"]) assert.equal(typeof plugin.auth[hook], "function")
  // the live tier list is read where the host reads it: provider.models
  assert.equal(plugin.provider.id, "surething")
  assert.equal(typeof plugin.provider.models, "function")
  assert.equal(plugin.auth.models, undefined)
  // every method can chat: the device flow's token cannot, so it is gone
  assert.ok(plugin.auth.methods.every((m) => m.type === "oauth"))

  // config registers the provider and its tiers, and keeps what was there
  const config = { provider: { surething: { models: { mine: { name: "mine" } } } } }
  await plugin.config(config)
  const p = config.provider.surething
  assert.equal(p.npm, "@ai-sdk/openai-compatible")
  assert.ok(p.api.startsWith("https://surething.io/"))
  for (const tier of ["ultra", "smart", "balanced", "lite"]) assert.ok(p.models[tier], tier)
  assert.ok(p.models.mine, "an existing model survives")

  // the history folds into one text: systems first, then a transcript
  const prompt = promptOf([
    { role: "system", content: "Be terse." },
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello" },
    { role: "user", content: [{ type: "text", text: "Bye" }] },
  ])
  assert.ok(prompt.startsWith("Be terse."))
  assert.ok(prompt.includes("User: Hi"))
  assert.ok(prompt.includes("Assistant: Hello"))
  assert.ok(prompt.endsWith("User: Bye"))
  assert.equal(promptOf([]), "")
  assert.equal(promptOf([{ role: "user", content: "only" }]), "User: only")

  // tool traffic says so inline rather than vanishing
  assert.ok(promptOf([{ role: "tool", content: "42" }]).includes("Tool result: 42"))
  assert.ok(textOf([{ type: "tool-call", toolName: "add", args: { a: 1 } }]).includes("add"))

  // the reply loses the render protocol's wrappers
  assert.equal(answerOf({ parts: [{ type: "text", text: "<bubble>hi</bubble>" }] }), "hi")
  assert.equal(answerOf({ parts: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }), "ab")
  assert.equal(answerOf({}), "")

  // chunks cover the text whole
  const text = "x".repeat(200)
  assert.equal(pieces(text).join(""), text)
  assert.deepEqual(pieces(""), [""])

  // the history key separates accounts and histories
  assert.notEqual(historyKey("a", "p"), historyKey("b", "p"))
  assert.equal(historyKey("a", "p"), historyKey("a", "p"))

  assert.ok(SESSION_COOKIE.includes("session_token"))


  // cookies are kept per account: two accounts on one machine are two
  // cookies, and one is never served for the other
  const dir = mkdtempSync(join(tmpdir(), "surething-test-"))
  const file = join(dir, "state.json")
  const saved = process.env.SURETHING_PLUGIN_STATE
  process.env.SURETHING_PLUGIN_STATE = file
  writeFileSync(
    file,
    JSON.stringify({
      conversations: {},
      cookie: "",
      cookies: { "user-a": `${SESSION_COOKIE}=a`, "user-b": `${SESSION_COOKIE}=b` },
    }),
  )
  assert.equal((await credentialOf({ userId: "user-a" })).cookie, `${SESSION_COOKIE}=a`)
  assert.equal((await credentialOf({ userId: "user-b" })).cookie, `${SESSION_COOKIE}=b`)
  // an account with no cookie of its own is not signed in, rather than
  // borrowing the other one's
  assert.equal(await credentialOf({ userId: "user-c" }), null)
  // the `cookie:` marker is a record, never a bearer token
  assert.equal(await credentialOf({ userId: "user-c", access: "cookie:user-c" }), null)
  // a real CLI token still goes as one
  assert.equal((await credentialOf({ userId: "user-c", access: "sk-x" })).access, "sk-x")
  if (saved === undefined) delete process.env.SURETHING_PLUGIN_STATE
  else process.env.SURETHING_PLUGIN_STATE = saved
  rmSync(dir, { recursive: true, force: true })

  // a conversation is named by its opening, and only the new turn is sent
  const turn1 = [
    { role: "system", content: "Be terse." },
    { role: "user", content: "First question" },
  ]
  const turn2 = [
    { role: "system", content: "Be terse." },
    { role: "user", content: "First question" },
    { role: "assistant", content: "First answer" },
    { role: "user", content: "Second question" },
  ]
  const a = turnOf(turn1)
  const b = turnOf(turn2)
  // the same exchange keeps its name across turns, so no new project per turn
  assert.equal(a.opening, b.opening)
  // and only the new turn goes into a kept conversation
  assert.equal(promptOf(b.turn), "User: Second question")
  assert.equal(promptOf(a.turn), "Be terse.\n\n---\n\nUser: First question")
  // a different opening is a different conversation
  const other = turnOf([{ role: "system", content: "Be terse." }, { role: "user", content: "Other" }])
  assert.notEqual(a.opening, other.opening)

  // images without words are refused rather than answered empty
  assert.equal(hasImage([{ role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] }]), true)
  assert.equal(hasImage([{ role: "user", content: "words" }]), false)
  assert.equal(promptOf([{ role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] }]), "")

  // a DevTools endpoint that never answers returns instead of hanging
  const began = Date.now()
  const hung = await readLiveCookies.call(null)
  assert.ok(Date.now() - began < 30000, "readLiveCookies must not hang")
  assert.equal(typeof hung, "string")

  // the CDP endpoint is identified before it is used: 9222 is Chrome's too
  assert.equal(isSureThing("Chrome/144.0.7559.60"), false)
  assert.equal(isSureThing("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) SureThing/1.0.6 Chrome/144.0.7559.60 Electron/40.0.0 Safari/537.36"), true)
  assert.equal(isSureThing(""), false)
  // and the target must be one of SureThing's own pages
  assert.equal(onSite("https://surething.io/p/abc"), true)
  assert.equal(onSite("https://app.surething.io/"), true)
  assert.equal(onSite("https://example.com/"), false)
  assert.equal(onSite("http://surething.io/"), false)
  assert.equal(onSite("not a url"), false)

  // the state file is the plugin's own, not magpie's, and is 0600
  const before = { ...process.env }
  process.env.SURETHING_PLUGIN_STATE = ""
  process.env.XDG_CONFIG_HOME = "/xdg"
  assert.equal(statePath(), join("/xdg", "magpie-surething-plugin", "state.json"))
  delete process.env.XDG_CONFIG_HOME
  assert.ok(!statePath().includes(join("magpie", "surething-plugin.json")))
  process.env.SURETHING_PLUGIN_STATE = "/tmp/x/state.json"
  assert.equal(statePath(), "/tmp/x/state.json")
  process.env = before

  // cookieOf takes both cookies, in either shape, and refuses half a pair
  assert.equal(cookieOf(`${SESSION_COOKIE}=a\n${SESSION_DATA_COOKIE}=b`), `${SESSION_COOKIE}=a; ${SESSION_DATA_COOKIE}=b`)
  assert.equal(cookieOf(`${SESSION_COOKIE}=a; ${SESSION_DATA_COOKIE}=b`), `${SESSION_COOKIE}=a; ${SESSION_DATA_COOKIE}=b`)
  assert.equal(cookieOf(`${SESSION_COOKIE}=a`), `${SESSION_COOKIE}=a`)
  assert.equal(cookieOf(""), "")
})
