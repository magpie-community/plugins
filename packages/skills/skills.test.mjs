import { afterEach, beforeEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SkillsTools } from "./index.mjs"
import { settings } from "./skills.mjs"

const { tool } = await SkillsTools({})

// Every request goes to routes; one no route answers fails the test, so
// nothing here reaches the network.
let routes, asked
const real = globalThis.fetch
beforeEach(() => {
  routes = {}
  asked = []
  settings.retryPause = 1
  globalThis.fetch = async (url, init) => {
    url = String(url)
    asked.push({ url, headers: init?.headers ?? {} })
    const r = routes[url]
    if (!r) throw new Error(`test reached the network: ${url}`)
    const a = typeof r === "function" ? r(asked.filter((x) => x.url === url).length) : r
    if (a instanceof Error) throw a
    const [status, body] = a
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status })
  }
})
afterEach(() => {
  globalThis.fetch = real
})

const skills = [
  { name: "pdf", description: "Read and fill PDF forms", source: "https://github.com/anthropics/skills/tree/HEAD/skills/pdf" },
  { name: "release-notes", description: "Write release notes from commits", source: "/Users/me/skills/release-notes", manual: true },
  { name: "docx", description: "Edit Word documents, and PDF export", source: "https://github.com/anthropics/skills" },
]
const read = []
const ctx = (over = {}) => ({
  agent: "claude",
  abort: AbortSignal.timeout(5000),
  skills,
  async readSkill(name) {
    read.push(name)
    if (!skills.some((s) => s.name === name)) throw new Error(`no skill ${name} is given to this agent`)
    return `---\nname: ${name}\n---\n# ${name}\n`
  },
  ...over,
})
const call = (name, args, c = ctx()) => tool[name].execute(args, c)
const search = (q, limit) => `https://www.skills.sh/api/search?q=${encodeURIComponent(q).replace(/%20/g, "+")}&limit=${limit}`
const raw = (p) => `https://raw.githubusercontent.com/${p}`

test("gives two tools whose descriptions name no app or vendor", () => {
  expect(Object.keys(tool).sort()).toEqual(["read_skill", "search_skills"])
  for (const [name, t] of Object.entries(tool)) {
    expect(name).toMatch(/^[A-Za-z0-9_-]{1,48}$/)
    expect(t.args.type).toBe("object")
    expect(typeof t.execute).toBe("function")
    const said = t.description + JSON.stringify(t.args)
    expect(said).not.toMatch(/magpie|claude|codex|openai|anthropic|gemini|cursor|limit of|quota|\brate\b/i)
  }
})

test("the package asks the host for the calling agent's skills, and touches no file", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "package.json"), "utf8"))
  expect(pkg.magpie.permissions).toEqual(["skills:read"])
  for (const f of ["index.mjs", "skills.mjs"]) {
    const src = readFileSync(join(import.meta.dir, f), "utf8")
    const imports = [...src.matchAll(/^\s*import\b[^"']*["']([^"']+)["']/gm)].map((m) => m[1])
    expect(imports.every((i) => i === "./skills.mjs")).toBe(true)
    expect(src).not.toMatch(/\brequire\(|import\(|process\.|Bun\.(write|file)/)
  }
})

test("library search looks only at the agent's skills, best name first, and asks nobody", async () => {
  expect(await call("search_skills", { query: "pdf", source: "library" })).toEqual({
    results: [
      { id: "library:pdf", name: "pdf", description: "Read and fill PDF forms", source: "library", from: skills[0].source },
      { id: "library:docx", name: "docx", description: "Edit Word documents, and PDF export", source: "library", from: skills[2].source },
    ],
  })
  expect((await call("search_skills", { query: "release notes", source: "library" })).results).toEqual([
    { id: "library:release-notes", name: "release-notes", description: "Write release notes from commits", source: "library", from: "/Users/me/skills/release-notes", manual: true },
  ])
  // every word, not any one
  expect((await call("search_skills", { query: "pdf commits", source: "library" })).results).toEqual([])
  // an empty query lists them, up to limit
  expect((await call("search_skills", { source: "library", limit: 2 })).results.map((r) => r.id)).toEqual(["library:docx", "library:pdf"])
  expect(asked).toEqual([])
})

test("a Library the host couldn't read, or doesn't give, is said, never no skills", async () => {
  await expect(call("search_skills", { query: "pdf", source: "library" }, ctx({ skills: null, skillsError: "library.json: unexpected end" }))).rejects.toThrow(
    "the Library couldn't be read: library.json: unexpected end",
  )
  await expect(call("search_skills", { query: "pdf", source: "library" }, { agent: "x", abort: AbortSignal.timeout(5000) })).rejects.toThrow("no Library skills")
  await expect(call("read_skill", { id: "library:pdf" }, ctx({ skills: null, skillsError: "denied" }))).rejects.toThrow("couldn't be read: denied")
  // all still gives what skills.sh finds, and says why the library is missing
  routes[search("pdf", 10)] = [200, { skills: [{ source: "anthropics/skills", skillId: "pdf", name: "pdf", installs: 5 }] }]
  const out = await call("search_skills", { query: "pdf" }, ctx({ skills: null, skillsError: "denied" }))
  expect(out.library_error).toBe("the Library couldn't be read: denied")
  expect(out.results.map((r) => r.id)).toEqual(["anthropics/skills/pdf"])
})

test("online search asks skills.sh as a browser asks it, and keeps only skills it can read", async () => {
  routes[search("react testing", 3)] = [
    200,
    {
      skills: [
        { source: "vercel-labs/agent-skills", skillId: "react-testing", name: "react-testing", installs: 120, isOfficial: true },
        { source: "not a repo", skillId: "x", name: "x" },
        { source: "a/b", skillId: "", name: "empty" },
        { source: "a/b", skillId: "../etc", name: "climbs" },
        { source: "someone/skills", skillId: "rtl", name: "React Testing Library" },
      ],
    },
  ]
  expect(await call("search_skills", { query: "react testing", source: "online", limit: 3 })).toEqual({
    results: [
      { id: "vercel-labs/agent-skills/react-testing", name: "react-testing", source: "online", repo: "vercel-labs/agent-skills", url: "https://skills.sh/vercel-labs/agent-skills/react-testing", installs: 120, official: true },
      { id: "someone/skills/rtl", name: "React Testing Library", source: "online", repo: "someone/skills", url: "https://skills.sh/someone/skills/rtl" },
    ],
  })
  expect(asked[0].headers.Accept).toBe("application/json")
  expect(asked[0].headers["User-Agent"]).toMatch(/^Mozilla\/5\.0 .*Chrome\//)
  await expect(call("search_skills", { query: "r", source: "online" })).rejects.toThrow("2 characters")
  await expect(call("search_skills", { query: "pdf", source: "web" })).rejects.toThrow("source is one of library, online, all")
  await expect(call("search_skills", { query: "pdf", limit: 0 })).rejects.toThrow("limit is a number")
})

test("a 503 is asked once more; every other failure is the tool's error, with who answered", async () => {
  routes[search("pdf", 10)] = (n) => (n === 1 ? [503, "busy"] : [200, { skills: [{ source: "anthropics/skills", skillId: "pdf", name: "pdf" }] }])
  expect((await call("search_skills", { query: "pdf", source: "online" })).results.map((r) => r.id)).toEqual(["anthropics/skills/pdf"])
  expect(asked.length).toBe(2)

  routes[search("pdf", 10)] = [503, "busy"]
  await expect(call("search_skills", { query: "pdf", source: "online" })).rejects.toThrow("www.skills.sh answered 503")
  routes[search("pdf", 10)] = [500, "oops"]
  await expect(call("search_skills", { query: "pdf", source: "online" })).rejects.toThrow("www.skills.sh answered 500")
  routes[search("pdf", 10)] = [200, "<html>a page of its own</html>"]
  await expect(call("search_skills", { query: "pdf", source: "online" })).rejects.toThrow("other than JSON")
  routes[search("pdf", 10)] = new TypeError("getaddrinfo ENOTFOUND www.skills.sh")
  await expect(call("search_skills", { query: "pdf", source: "online" })).rejects.toThrow("couldn't reach www.skills.sh: getaddrinfo ENOTFOUND")
})

test("all gives the library's skills first, marks online ones the library has, and stops at limit", async () => {
  routes[search("pdf", 2)] = [
    200,
    {
      skills: [
        { source: "anthropics/skills", skillId: "pdf", name: "pdf", installs: 9 },
        { source: "other/repo", skillId: "pdf-tools", name: "pdf-tools", installs: 3 },
      ],
    },
  ]
  const out = await call("search_skills", { query: "pdf", limit: 4 })
  expect(out.results.map((r) => [r.id, r.source, r.library_id])).toEqual([
    ["library:pdf", "library", undefined],
    ["library:docx", "library", undefined],
    ["anthropics/skills/pdf", "online", "library:pdf"],
    ["other/repo/pdf-tools", "online", undefined],
  ])
  // the library fills it: skills.sh isn't asked
  asked = []
  expect((await call("search_skills", { query: "pdf", limit: 2 })).results.map((r) => r.id)).toEqual(["library:pdf", "library:docx"])
  expect(asked).toEqual([])
  // skills.sh failing keeps the library's, with why
  routes[search("pdf", 2)] = [502, "bad gateway"]
  expect(await call("search_skills", { query: "pdf", limit: 4 })).toMatchObject({
    results: [{ id: "library:pdf" }, { id: "library:docx" }],
    online_error: "www.skills.sh answered 502",
  })
})

test("read_skill reads a Library skill through the host, only one given to the agent", async () => {
  read.length = 0
  expect(await call("read_skill", { id: "library:pdf" })).toEqual({ id: "library:pdf", name: "pdf", source: "library", from: skills[0].source, text: "---\nname: pdf\n---\n# pdf\n" })
  expect((await call("read_skill", { id: "docx" })).id).toBe("library:docx")
  await expect(call("read_skill", { id: "library:secret" })).rejects.toThrow("no skill secret in the Library")
  await expect(call("read_skill", { id: "library:../../etc/passwd" })).rejects.toThrow("no skill")
  await expect(call("read_skill", { id: "secret" })).rejects.toThrow("no skill secret in the Library")
  expect(read).toEqual(["pdf", "docx"])
  expect(asked).toEqual([])
})

test("read_skill finds an online skill's SKILL.md where repositories keep it", async () => {
  routes[raw("anthropics/skills/HEAD/skills/pdf/SKILL.md")] = [200, "---\nname: pdf\n---\nPDFs"]
  expect(await call("read_skill", { id: "anthropics/skills/pdf" })).toEqual({
    id: "anthropics/skills/pdf",
    source: "online",
    url: "https://github.com/anthropics/skills/blob/HEAD/skills/pdf/SKILL.md",
    text: "---\nname: pdf\n---\nPDFs",
    library_id: "library:pdf",
  })
  expect(asked.map((a) => a.url)).toEqual([raw("anthropics/skills/HEAD/skills/pdf/SKILL.md")])

  // nowhere usual: the repository's file list, the shallowest folder of that name
  asked = []
  for (const p of ["skills/lint", "lint", ".claude/skills/lint", "skill/lint"]) routes[raw(`o/r/HEAD/${p}/SKILL.md`)] = [404, "404: Not Found"]
  routes[raw("o/r/HEAD/SKILL.md")] = [200, "---\nname: something-else\n---\n"]
  routes["https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1"] = [
    200,
    { tree: [{ path: "deep/down/plugins/lint/SKILL.md" }, { path: "plugins/lint/SKILL.md" }, { path: "plugins/lint/ref.md" }, { path: "plugins/lintx/SKILL.md" }] },
  ]
  routes[raw("o/r/HEAD/plugins/lint/SKILL.md")] = [200, "# lint"]
  expect(await call("read_skill", { id: "o/r/lint" })).toMatchObject({ id: "o/r/lint", url: "https://github.com/o/r/blob/HEAD/plugins/lint/SKILL.md", text: "# lint" })
  expect(asked.map((a) => a.url).at(-1)).toBe(raw("o/r/HEAD/plugins/lint/SKILL.md"))

  // a root SKILL.md that names itself so is the skill
  routes[raw("o/r/HEAD/SKILL.md")] = [200, "---\nname: lint\n---\nroot"]
  expect((await call("read_skill", { id: "o/r/lint" })).text).toBe("---\nname: lint\n---\nroot")

  // none at all
  routes[raw("o/r/HEAD/SKILL.md")] = [404, ""]
  routes["https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1"] = [200, { tree: [{ path: "README.md" }] }]
  await expect(call("read_skill", { id: "o/r/lint" })).rejects.toThrow("github.com/o/r has no skill lint")
  routes["https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1"] = [403, "rate limited"]
  await expect(call("read_skill", { id: "o/r/lint" })).rejects.toThrow("api.github.com answered 403")
  routes["https://api.github.com/repos/o/r/git/trees/HEAD?recursive=1"] = [404, ""]
  await expect(call("read_skill", { id: "o/r/lint" })).rejects.toThrow("github.com/o/r isn't there, or isn't public")
  // a failure that isn't "not there" stops the search at once
  routes[raw("o/r/HEAD/skills/lint/SKILL.md")] = [500, ""]
  await expect(call("read_skill", { id: "o/r/lint" })).rejects.toThrow("raw.githubusercontent.com answered 500")
})

test("read_skill takes GitHub and skills.sh links, and no other site", async () => {
  routes[raw("o/r/main/tools/x/SKILL.md")] = [200, "folder"]
  expect((await call("read_skill", { id: "https://github.com/o/r/tree/main/tools/x" })).text).toBe("folder")
  routes[raw("o/r/v2/x/SKILL.md")] = [200, "file"]
  expect(await call("read_skill", { id: "https://github.com/o/r/blob/v2/x/SKILL.md" })).toMatchObject({ url: "https://github.com/o/r/blob/v2/x/SKILL.md", text: "file" })
  routes[raw("o/r/main/a/b/SKILL.md")] = [200, "raw"]
  expect((await call("read_skill", { id: "https://raw.githubusercontent.com/o/r/main/a/b/SKILL.md" })).text).toBe("raw")
  routes[raw("anthropics/skills/HEAD/skills/docx/SKILL.md")] = [200, "docx"]
  expect(await call("read_skill", { id: "https://skills.sh/anthropics/skills/docx" })).toMatchObject({ id: "anthropics/skills/docx", text: "docx" })
  routes[raw("o/r/main/gone/SKILL.md")] = [404, ""]
  await expect(call("read_skill", { id: "https://github.com/o/r/tree/main/gone" })).rejects.toThrow("https://github.com/o/r/blob/main/gone/SKILL.md isn't there")

  asked = []
  await expect(call("read_skill", { id: "https://example.com/SKILL.md" })).rejects.toThrow("only skills.sh and GitHub links")
  await expect(call("read_skill", { id: "http://169.254.169.254/latest" })).rejects.toThrow("only skills.sh and GitHub links")
  await expect(call("read_skill", { id: "a/b/c/d" })).rejects.toThrow("is not a skill id")
  await expect(call("read_skill", { id: "" })).rejects.toThrow("id is a skill's id")
  expect(asked).toEqual([])
})

test("a SKILL.md over 1 MiB is refused, not read whole", async () => {
  routes[raw("o/r/HEAD/skills/big/SKILL.md")] = [200, "x".repeat((1 << 20) + 1)]
  await expect(call("read_skill", { id: "o/r/big" })).rejects.toThrow("larger than 1048576 bytes")
})
