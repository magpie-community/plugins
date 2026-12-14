import { afterAll, beforeAll, expect, test } from "bun:test"
import { entriesToCheck, latestManifest, onNPM, portClashes, portsMoved, registry, unlisted } from "./listed.mjs"

// Nothing here reaches npm: every lookup is a stub, and a real fetch throws.
const realFetch = globalThis.fetch
beforeAll(() => {
  globalThis.fetch = () => {
    throw new Error("listed.test.mjs reached the network")
  }
})
afterAll(() => {
  globalThis.fetch = realFetch
})

const entry = (pkg, more = {}) => ({ package: pkg, name: pkg, kind: "page", community: true, summary: { en: "A page.", zh: "页面。" }, ...more })
const reg = (...plugins) => JSON.stringify({ version: 1, plugins })
const own = new Set(["@magpie-community/page-usage"])

test("an added or changed entry from outside packages/ is checked; an unchanged one and a package here are not", () => {
  const base = reg(entry("@magpie-community/page-usage"), entry("kept"), entry("renamed-summary"))
  const head = reg(
    entry("@magpie-community/page-usage", { name: "Usage, changed" }),
    entry("kept"),
    entry("renamed-summary", { summary: { en: "Other.", zh: "别的。" } }),
    entry("magpie-digital-pet"),
  )
  expect(entriesToCheck(head, base, own)).toEqual([
    { package: "renamed-summary", version: null },
    { package: "magpie-digital-pet", version: null },
  ])
})

test("with no base, or a base that isn't JSON, every entry from outside packages/ is checked", () => {
  const head = reg(entry("@magpie-community/page-usage"), entry("a"), entry("b", { version: "1.2.3" }))
  const all = [
    { package: "a", version: null },
    { package: "b", version: "1.2.3" },
  ]
  expect(entriesToCheck(head, null, own)).toEqual(all)
  expect(entriesToCheck(head, "{not json", own)).toEqual(all)
})

const answer = (status, body) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })
const published = { "dist-tags": { latest: "0.2.0" }, versions: { "0.1.0": {}, "0.2.0": {} } }

test("npm's answer: published, not found, unpublished, a pinned version", async () => {
  expect(await onNPM("magpie-translate", null, answer(200, published))).toBe(true)
  expect(await onNPM("magpie-translate", "0.1.0", answer(200, published))).toBe(true)
  expect(await onNPM("magpie-translate", "9.9.9", answer(200, published))).toBe(false)
  expect(await onNPM("magpie-digital-pet", null, answer(404, { error: "Not found" }))).toBe(false)
  // every version unpublished: a document with no latest left
  expect(await onNPM("gone", null, answer(200, { time: { unpublished: {} } }))).toBe(false)
  expect(await onNPM("gone", null, answer(200, { "dist-tags": { latest: "constructor" }, versions: {} }))).toBe(false)
})

test("a scoped name is asked for as npm spells it", async () => {
  let asked
  await onNPM("@vshulcz/magpie-deja", null, async (url) => ((asked = url), new Response(JSON.stringify(published))))
  expect(asked).toBe(`${registry}/@vshulcz%2Fmagpie-deja`)
})

test("an outage, a timeout or a reply that isn't JSON is unknown, never published", async () => {
  await expect(onNPM("x", null, answer(503, "down"))).rejects.toThrow("npm answered 503")
  await expect(onNPM("x", null, answer(200, "<html>"))).rejects.toThrow("not JSON")
  await expect(
    onNPM("x", null, async () => {
      throw new TypeError("fetch failed")
    }),
  ).rejects.toThrow("couldn't be reached")
  const hang = (_, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  await expect(onNPM("x", null, hang, 20)).rejects.toThrow("no answer from npm")
})

test("one failed try is asked again", async () => {
  let tries = 0
  const flaky = async () => (++tries === 1 ? new Response("busy", { status: 503 }) : new Response(JSON.stringify(published)))
  expect(await onNPM("x", null, flaky)).toBe(true)
  expect(tries).toBe(2)
})

test("a package npm doesn't have, or can't say about, fails the check (plugins#1720)", async () => {
  const lookup = async (name) => {
    if (name === "down") throw new Error("npm answered 503")
    return name === "magpie-translate"
  }
  const problems = await unlisted(
    [
      { package: "magpie-translate", version: null },
      { package: "magpie-digital-pet", version: null },
      { package: "magpie-translate", version: "9.9.9" },
      { package: "down", version: null },
    ],
    async (name, version) => (version === "9.9.9" ? false : lookup(name)),
  )
  expect(problems).toHaveLength(3)
  expect(problems[0]).toStartWith("magpie-digital-pet is not on npm")
  expect(problems[1]).toStartWith("magpie-translate@9.9.9 is not on npm")
  expect(problems[2]).toStartWith("whether down is on npm is unknown (npm answered 503)")
})

const page = (name, port) => ({ name, magpie: { page: { file: "p.html", service: { port, option: "port" } }, options: { port } } })

test("a listed package from elsewhere on a port one here declares fails, as npm's latest has it (plugins#1931)", async () => {
  const own = [page("@magpie-community/gateway-aelios", 3485), page("@magpie-community/page-amp-usage", 3497)]
  const npm = { "magpie-translate": page("magpie-translate", 3481), "magpie-council-plugin": page("magpie-council-plugin", 3497), "magpie-squeeze": { name: "magpie-squeeze" } }
  const lookup = async (name) => {
    if (name === "down") throw new Error("npm answered 503")
    return npm[name] ?? null
  }
  expect(await portClashes(own, ["magpie-translate", "magpie-squeeze", "not-published"], lookup)).toEqual([])
  const [clash] = await portClashes(own, ["magpie-translate", "magpie-council-plugin"], lookup)
  expect(clash).toStartWith("@magpie-community/page-amp-usage and magpie-council-plugin both declare port 3497")
  // two from elsewhere clash with each other too
  expect(await portClashes([], ["one", "two"], async (n) => page(n, 3481))).toHaveLength(1)
  const unknown = await portClashes(own, ["down"], lookup)
  expect(unknown).toHaveLength(1)
  expect(unknown[0]).toStartWith("the ports down declares are unknown (npm answered 503)")
})

test("a package's latest package.json is asked for as npm spells it, and npm's failures are unknown", async () => {
  let asked
  const doc = page("@vshulcz/magpie-deja", 4000)
  expect(await latestManifest("@vshulcz/magpie-deja", async (url) => ((asked = url), new Response(JSON.stringify(doc))))).toEqual(doc)
  expect(asked).toBe(`${registry}/@vshulcz%2Fmagpie-deja/latest`)
  expect(await latestManifest("magpie-digital-pet", answer(404, { error: "Not found" }))).toBeNull()
  await expect(latestManifest("x", answer(503, "down"))).rejects.toThrow("npm answered 503")
  await expect(latestManifest("x", answer(200, "<html>"))).rejects.toThrow("not JSON")
  await expect(latestManifest("x", answer(200, "[]"))).rejects.toThrow("not a package.json")
})

test("a package here whose declared ports changed since the base is named; one unchanged or without a port isn't", () => {
  const pkgs = [
    { dir: "aelios", pkg: page("@magpie-community/gateway-aelios", 3485) },
    { dir: "page-harnessweight", pkg: page("@magpie-community/page-harnessweight", 3496) },
    { dir: "new-page", pkg: page("@magpie-community/page-new", 3500) },
    { dir: "provider", pkg: { name: "@magpie-community/opencode-x-auth" } },
    { dir: "broken-base", pkg: page("@magpie-community/page-broken", 3501) },
  ]
  const base = {
    aelios: JSON.stringify(page("@magpie-community/gateway-aelios", 3481)),
    "page-harnessweight": JSON.stringify(page("@magpie-community/page-harnessweight", 3496)),
    "broken-base": "{not json",
  }
  expect(portsMoved(pkgs, (dir) => base[dir] ?? null)).toEqual([
    "@magpie-community/gateway-aelios",
    "@magpie-community/page-new",
    "@magpie-community/page-broken",
  ])
})
