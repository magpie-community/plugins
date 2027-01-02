// An account is offered the models its plan serves (#2741). Devin's
// GetCliModelConfigs lists every model for every account and marks the
// ones the plan doesn't serve disabled (ClientModelConfig's 4, with
// disabled_reason 33: "Upgrade to Pro to access this model"). A free
// account was offered SWE-2 Flash at medium, high and max, and SWE-2.1 at
// every effort, while Devin serves it swe-2-flash-medium and swe-1-6-slow
// alone (333 of 335 disabled, Augustcode1). model-configs-1219.bin is
// twenty configs cut from a real 2026-12-19 reply for an account without
// Pro (348 of 350 disabled, the same two served): SWE-2, SWE-2 Flash, SWE-1.6 and
// SWE-1.6 Slow, bytes as Devin sent them.
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { join } from "node:path"
import { homedir, tmpdir } from "node:os"
import { DevinAuthPlugin, _internal } from "./index.mjs"

const { PB, parseConfigFamilies, usable, configsFor, familiesFor, listed, variantFor, freeIDs } = _internal
const reply = () => new Uint8Array(readFileSync(join(import.meta.dir, "testdata", "model-configs-1219.bin")))

const real = globalThis.fetch
const path = process.env.PATH
afterEach(() => {
  globalThis.fetch = real
  if (process.env.PATH !== path) rmSync(process.env.PATH, { recursive: true, force: true })
  process.env.PATH = path
  _internal.forgetSaid()
})

const withoutCli = () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  process.env.PATH = mkdtempSync(join(tmpdir(), "no-devin-"))
  for (const p of ["/usr/local/bin/devin", "/opt/homebrew/bin/devin"]) if (existsSync(p)) throw new Error(p + " is the devin CLI: these tests need a machine without it there")
}

const SERVER = "https://server.codeium.com"

test("the real reply's disabled configs are read as off", () => {
  const all = parseConfigFamilies(reply())
  const ms = all.flatMap((f) => f.models)
  expect(ms.length).toBe(20)
  expect(ms.filter((m) => !m.off).map((m) => m.id)).toEqual(["swe-2-flash-medium", "swe-1-6-slow"])
})

test("a family is offered at the efforts its served variants are at, and a family with none isn't offered", async () => {
  globalThis.fetch = async () => new Response(reply())
  const c = await configsFor("free-key", SERVER)
  expect(c.families.map((f) => [f.uid, f.models.map((m) => m.id)])).toEqual([
    ["swe-2-flash", ["swe-2-flash-medium"]],
    ["swe-1.6-slow", ["swe-1-6-slow"]],
  ])
  const out = Object.fromEntries(listed(c.families).map((m) => [m.id, m]))
  expect(Object.keys(out)).toEqual(["swe-2-flash", "swe-1.6-slow"])
  expect(out["swe-2-flash"].efforts).toEqual(["medium"])
  // and an effort the family isn't served at goes as the one it is
  for (const e of ["", "low", "medium", "high", "max"]) expect([e, variantFor(c.families, "swe-2-flash", e)]).toEqual([e, "swe-2-flash-medium"])
  expect(variantFor(c.families, "swe-1.6-slow", "")).toBe("swe-1-6-slow")
})

test("the account's list leaves out what its plan doesn't serve, a model the user picked too", async () => {
  withoutCli()
  globalThis.fetch = async () => new Response(reply())
  const hooks = await DevinAuthPlugin()
  const config = {}
  await hooks.config(config)
  const given = Object.fromEntries(Object.keys(config.provider.devin.models).map((id) => [id, { id }]))
  // picked by the user: one the plan serves, one it doesn't
  given["swe-2-flash-medium"] = { id: "swe-2-flash-medium" }
  given["swe-2-high"] = { id: "swe-2-high" }
  const got = await hooks.provider.models({ models: given }, { auth: { type: "api", key: "free-key" } })
  expect(got[Symbol.for("magpie.fellBack")]).toBeUndefined()
  for (const id of ["swe-2", "swe-2-high", "swe-2-flash-high", "swe-2-flash-max", "swe-1.6", "swe-2-flash-priority"]) expect([id, id in got]).toEqual([id, false])
  expect(got["swe-2-flash"].variants).toEqual({ medium: { reasoningEffort: "medium" } })
  expect("swe-1.6-slow" in got).toBe(true)
  expect("swe-2-flash-medium" in got).toBe(true)
})

test("a reply that serves the account nothing is a list of none, not one unread", async () => {
  withoutCli()
  const off = new PB()
  for (const id of ["swe-2-high", "swe-2-flash-medium"])
    off.bytes(1, new PB().str(1, id).varint(4, 1).str(22, id).bytes(23, new PB().str(23, id.replace(/-(high|medium)$/, "")).done()).done())
  globalThis.fetch = async () => new Response(off.done())
  const c = await configsFor("nothing-key", SERVER)
  expect(c.families).toEqual([])
  expect(await familiesFor("nothing-key", SERVER)).toEqual([])
  expect(await freeIDs("nothing-key", SERVER)).toEqual([])
})

test("a reply that couldn't be read is unknown: the list falls back as before, nothing taken as disabled", async () => {
  withoutCli()
  globalThis.fetch = async () => new Response("no", { status: 500 })
  const c = await configsFor("down-key", SERVER)
  expect(c.families).toBe(null)
  expect(c.off.size).toBe(0)
  const fams = await familiesFor("down-key", SERVER)
  expect(fams.find((f) => f.uid === "swe-2").models.map((m) => m.id)).toContain("swe-2-high")
})

test("a config without disabled is served, as every config in the older replies is", () => {
  for (const f of ["model-configs.bin", "model-configs-1015.bin"]) {
    const all = parseConfigFamilies(new Uint8Array(readFileSync(join(import.meta.dir, "testdata", f))))
    expect([f, usable(all)]).toEqual([f, all])
  }
})
