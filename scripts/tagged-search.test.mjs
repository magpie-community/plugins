import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { READ } from "./tagged-kind.mjs"
import { CAP, QUERY, keepUnnamed, searchTagged } from "./tagged-search.mjs"
import { fakeGitHub, manyTagged } from "./tagged-fake.mjs"

const names = (items) => items.map((it) => it.full_name)
const pageOf = (q) => Number(q.split(" page ").pop())

function wholeAndOnce(items, want) {
  const got = names(items)
  expect(new Set(got).size).toBe(got.length)
  expect(got.length).toBe(want.length)
  expect(new Set(got)).toEqual(new Set(names(want)))
  for (let i = 1; i < items.length; i++) expect(items[i - 1].stargazers_count).toBeGreaterThanOrEqual(items[i].stargazers_count)
}

// liuarui on #2727: with 1053 tagged, the 1000 GitHub's search gives one
// query left out a zero-star repository tagged a moment ago. stars:0 alone is
// over the cap here and is cut by date; every repository is in the list,
// once, the most starred first, and no page past the 1000th is asked.
test("the search reaches past GitHub's 1000-result cap (#2737)", async () => {
  const all = manyTagged(250, 1500)
  const g = fakeGitHub(all)
  const { items, partial } = await searchTagged({ fetch: g.fetch, wait: g.wait })
  expect(partial).toBeNull()
  wholeAndOnce(items, all)
  expect(names(items)).toContain("liuarui/magpie-privacy-cn")
  expect(items[0].full_name).toBe("star0/p")
  for (const q of g.queries) expect(pageOf(q)).toBeLessThanOrEqual(CAP / 100)
  expect(g.queries.filter((q) => q.includes("created:")).length).toBeGreaterThan(0)
  expect(g.waits).toEqual([])
})

// 12-19's numbers: 419 starred, 634 not. stars:0 and stars:>0 are each under
// the cap, so a run is the whole query's first page and the slices' pages:
// 1 + 7 + 5 = 13 searches.
test("12-19's 419 starred and 634 zero-star take 13 searches (#2737)", async () => {
  const all = manyTagged(419, 634)
  const g = fakeGitHub(all)
  const { items, partial } = await searchTagged({ fetch: g.fetch, wait: g.wait })
  expect(partial).toBeNull()
  wholeAndOnce(items, all)
  expect(g.queries.length).toBe(13)
  expect(g.queries.filter((q) => q.includes("created:"))).toEqual([])
})

// Under the cap the one query is asked, page by page, as before.
test("under the cap the one query is paged, not sliced", async () => {
  const all = manyTagged(30, 250)
  const g = fakeGitHub(all)
  const { items, partial } = await searchTagged({ fetch: g.fetch, wait: g.wait })
  expect(partial).toBeNull()
  wholeAndOnce(items, all)
  expect(g.queries).toEqual([1, 2, 3].map((n) => `${QUERY} page ${n}`))
})

// A slice that doesn't answer leaves the list in part: what the slices that
// answered hold is there, the search says it is partial, and tagged.mjs keeps
// every repository the last tagged.json had that the search didn't name.
test("a slice that doesn't answer is partial, and the last list's repositories it held are kept", async () => {
  const all = manyTagged(250, 1500)
  const g = fakeGitHub(all, (q) => (q.endsWith("stars:>0") ? new Response("", { status: 503 }) : null))
  const { items, partial } = await searchTagged({ fetch: g.fetch, wait: g.wait })
  expect(partial).not.toBeNull()
  expect(partial.message).toContain("503")
  const got = new Set(names(items))
  expect(got.has("liuarui/magpie-privacy-cn")).toBe(true)
  expect(got.has("zero700/p")).toBe(true)
  // the whole query's first page is kept: the hundred most starred
  expect(got.has("star0/p")).toBe(true)
  expect(got.has("star200/p")).toBe(false)

  const t = (repo, stars) => ({ repo, stars, spec: "github:" + repo })
  const last = [t("star200/p", 50), t("star0/p", 250), t("gone/p", 3)]
  const plugins = [t("star0/p", 251), t("liuarui/magpie-privacy-cn", 0)]
  const kept = keepUnnamed(plugins, last, new Set([...got].map((k) => k.toLowerCase())))
  // star200/p and gone/p weren't named: they may be in the slice that didn't
  // answer, so they stay; star0/p is the search's, not the last list's
  expect(kept.map((x) => x.repo)).toEqual(["star0/p", "star200/p", "gone/p", "liuarui/magpie-privacy-cn"])
  expect(kept[0].stars).toBe(251)
})

// A first page that doesn't answer is no list at all: nothing is written.
test("a first page that doesn't answer throws", async () => {
  const g = fakeGitHub(manyTagged(10, 10), () => new Response("", { status: 503 }))
  await expect(searchTagged({ fetch: g.fetch, wait: g.wait })).rejects.toThrow("503")
})

// A page refused for GitHub's rate limit waits for it to lift, when that is
// within 65s, and is asked once more; with the reset an hour away it doesn't
// wait, and the slice is partial.
test("a rate-limit refusal is waited out once when it lifts within 65s", async () => {
  const all = manyTagged(419, 634)
  let now = Date.UTC(2026, 11, 19, 12)
  const limited = (reset) => {
    let sent = false
    return (q, page) => {
      if (sent || !q.endsWith("stars:>0") || page !== 1) return null
      sent = true
      return new Response(`{"message":"API rate limit exceeded"}`, {
        status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(reset / 1000)) },
      })
    }
  }
  let g = fakeGitHub(all, limited(now + 30_000))
  let r = await searchTagged({ fetch: g.fetch, wait: g.wait, now: () => now })
  expect(r.partial).toBeNull()
  wholeAndOnce(r.items, all)
  expect(g.waits.length).toBe(1)
  expect(g.waits[0]).toBeGreaterThanOrEqual(30_000)
  expect(g.waits[0]).toBeLessThanOrEqual(32_000)
  expect(g.queries.filter((q) => q === `${QUERY} stars:>0 page 1`).length).toBe(2)

  g = fakeGitHub(all, limited(now + 3600_000))
  r = await searchTagged({ fetch: g.fetch, wait: g.wait, now: () => now })
  expect(r.partial).not.toBeNull()
  expect(r.partial.message).toContain("403")
  expect(g.waits).toEqual([])
  expect(names(r.items)).toContain("liuarui/magpie-privacy-cn")
})

// tagged.mjs itself, run against the fake GitHub (tagged-fake.mjs, preloaded
// in place of fetch): what it writes to tagged.json.
function runTagged(fake, last, read = READ) {
  const dir = mkdtempSync(join(tmpdir(), "tagged-"))
  try {
    if (last) writeFileSync(join(dir, "tagged.json"), JSON.stringify({ version: 1, read, generated: "2026-12-18T23:31:00Z", plugins: last }))
    const here = dirname(fileURLToPath(import.meta.url))
    const r = Bun.spawnSync([process.execPath, "--preload", join(here, "tagged-fake.mjs"), join(here, "tagged.mjs"), dir], {
      env: { ...process.env, TAGGED_FAKE: JSON.stringify(fake), GITHUB_TOKEN: "" },
    })
    const err = r.stderr.toString()
    if (r.exitCode !== 0) throw new Error(`tagged.mjs: ${r.exitCode}: ${err}`)
    const entries = JSON.parse(readFileSync(join(dir, "tagged.json"), "utf8")).plugins
    return { entries, repos: entries.map((t) => t.repo), err }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("tagged.mjs takes the display name from the installed copy without changing what it installs", () => {
  const names = { "star0/p": "开发版", "star1/p": "本地工具", "star2/p": "  用量速览Pro\n", "star3/p": "插件" }
  const npm = {
    "star0-p": { version: "1.2.0", main: "index.js", repository: "github:star0/p", magpie: { name: "正式版" } },
    "star1-p": { version: "1.2.0", main: "index.js", repository: "github:other/p", magpie: { name: "Other" } },
    "star3-p": { version: "1.2.0", main: "index.js", repository: "github:star3/p", magpie: { name: "bad\u202ename" } },
  }
  const { entries } = runTagged({ starred: 4, zero: 1, plugins: Object.keys(names), names, npm })
  expect(entries.map((t) => [t.name, t.spec, t.package])).toEqual([
    ["正式版", "star0-p", "star0-p"],
    ["本地工具", "github:star1/p", "star1-p"],
    ["用量速览Pro", "github:star2/p", "star2-p"],
    ["插件", "star3-p", "star3-p"],
  ])
})

test("tagged.mjs omits invalid names and counts UTF-8 bytes after trimming", () => {
  const limit = "字".repeat(26) + "ab"
  const values = [" \u0085" + limit + " ", limit + "a", "two\nlines", "zero\u200bwidth", "\ufeffhidden", "\ud800", " ", 42, null, undefined]
  const names = Object.fromEntries(values.map((name, i) => [`star${i}/p`, name]))
  const { entries } = runTagged({ starred: values.length, zero: 1, plugins: Object.keys(names), names })
  expect(entries).toHaveLength(values.length)
  expect(entries[0].name).toBe(limit)
  for (const t of entries.slice(1)) expect(t).not.toHaveProperty("name")
})

test("a read-4 entry gets its name without another push", () => {
  const repo = "star0/p"
  const last = [{ repo, spec: "github:" + repo, package: "star0-p", pushed: manyTagged(1, 1)[0].pushed_at }]
  const { entries } = runTagged({ starred: 1, zero: 1, plugins: [repo], names: { [repo]: "工具" } }, last, 4)
  expect(entries[0].name).toBe("工具")
})

const lastHad = [["star200/p", 50], ["gone/p", 3]].map(([repo, stars]) => ({
  spec: "github:" + repo, repo, url: "https://github.com/" + repo, owner: repo.split("/")[0], ownerAvatar: "", description: "",
  stars, pushed: "2026-12-01T00:00:00Z", package: repo.replace("/", "-"), version: "1.0.0", kind: "middleware",
}))
const plugins = ["star0/p", "star200/p", "zero700/p", "liuarui/magpie-privacy-cn"]

test("tagged.mjs lists a zero-star plugin past the 1000th, and drops one no longer tagged (#2737)", () => {
  const { repos, err } = runTagged({ starred: 250, zero: 1500, plugins }, lastHad)
  expect(repos).toEqual(["star0/p", "star200/p", "liuarui/magpie-privacy-cn", "zero700/p"])
  expect(err).not.toContain("answered in part")
})

test("tagged.mjs keeps the last file's plugins a slice that didn't answer may hold (#2737)", () => {
  const { repos, err } = runTagged({ starred: 250, zero: 1500, plugins, down: ["stars:>0"] }, lastHad)
  // star0/p is on the whole query's first page; star200/p and gone/p were in
  // the last file and the search didn't name them
  expect(repos).toEqual(["star0/p", "star200/p", "gone/p", "liuarui/magpie-privacy-cn", "zero700/p"])
  expect(err).toContain("answered in part")
})

// A repository that keeps its plugin in a folder names it in
// magpie-plugin.json, and the package.json there is the plugin's (#2727).
test("tagged.mjs reads a plugin from the folder magpie-plugin.json names, from npm only", () => {
  const pj = (name) => JSON.stringify({ name, version: "0.3.0", main: "index.js" })
  const files = {
    // the root's package.json is another package's, and stays unread
    "star0/p": { "magpie-plugin.json": `{"path":"extensions/magpie"}`, "package.json": pj("dsh-deja"), "extensions/magpie/package.json": pj("magpie-deja"), "extensions/magpie/README.md": "# deja for magpie", "README.md": "# deja" },
    "star1/p": { "magpie-plugin.json": `{"path":"./examples/memory/package.json"}`, "examples/memory/package.json": pj("viking-memory") },
    // not on npm: Bun can't install a folder of a repository
    "star2/p": { "magpie-plugin.json": `{"path":"magpie"}`, "magpie/package.json": pj("star2-only-here"), "magpie/index.js": "export default {}" },
    // a file that names no folder inside the repository is no plugin
    "star3/p": { "magpie-plugin.json": `{"path":"../x"}` },
    "star4/p": { "magpie-plugin.json": `{"path":` },
    // "." is the root, as with no file at all
    "star5/p": { "magpie-plugin.json": `{"path":"."}` },
  }
  const npm = {
    "magpie-deja": { version: "0.3.1", main: "index.js", repository: { type: "git", url: "git+https://github.com/star0/p.git", directory: "extensions/magpie" } },
    "viking-memory": { version: "1.0.2", main: "index.js", repository: "github:star1/p" },
  }
  const dir = mkdtempSync(join(tmpdir(), "tagged-"))
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const fake = { starred: 6, zero: 1, plugins: ["star3/p", "star4/p", "star5/p"], files, npm }
    const r = Bun.spawnSync([process.execPath, "--preload", join(here, "tagged-fake.mjs"), join(here, "tagged.mjs"), dir], {
      env: { ...process.env, TAGGED_FAKE: JSON.stringify(fake), GITHUB_TOKEN: "" },
    })
    if (r.exitCode !== 0) throw new Error(`tagged.mjs: ${r.exitCode}: ${r.stderr}`)
    const entries = JSON.parse(readFileSync(join(dir, "tagged.json"), "utf8")).plugins
    expect(entries.map((t) => [t.repo, t.spec, t.package, t.version, t.dir, t.url])).toEqual([
      ["star0/p", "magpie-deja", "magpie-deja", "0.3.1", "extensions/magpie", "https://github.com/star0/p/tree/main/extensions/magpie"],
      ["star1/p", "viking-memory", "viking-memory", "1.0.2", "examples/memory", "https://github.com/star1/p/tree/main/examples/memory"],
      ["star5/p", "github:star5/p", "star5-p", "1.0.0", undefined, "https://github.com/star5/p"],
    ])
    // the folder's README, not the repository's
    expect(readFileSync(join(dir, "readmes", "magpie-deja.md"), "utf8")).toBe("# deja for magpie")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a tool entry and summary are carried without an unknown kind for older clients", () => {
  const repo = "star0/p"
  const last = [{ repo, spec: "github:" + repo, package: "star0-p", pushed: manyTagged(1, 1)[0].pushed_at }]
  const files = { [repo]: { "package.json": JSON.stringify({ name: "star0-p", main: "index.js", keywords: ["magpie-tools"], magpie: { summary: { en: "Dev version" } } }) } }
  const npm = { "star0-p": { version: "1.2.0", main: "index.js", repository: "github:star0/p", magpie: { summary: { en: " Release version ", zh: "混合搜索", bad: "two\nlines", hidden: "\ufeffhidden", long: "字".repeat(101) } } } }
  const { entries } = runTagged({ starred: 1, zero: 1, files, npm }, last, 5)
  expect(entries[0].toolKind).toBe(true)
  expect(entries[0]).not.toHaveProperty("kind")
  expect(entries[0].summary).toEqual({ en: "Release version", zh: "混合搜索" })
})
