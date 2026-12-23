// Finding and reading agent skills: the Library skills the host gives the
// calling agent (ctx.skills, ctx.readSkill, for a plugin whose package.json
// asks for "skills:read"), skills.sh's search, and SKILL.md files on GitHub.
// Everything here reads; nothing is written to disk.

export const settings = {
  skillsSh: "https://www.skills.sh",
  raw: "https://raw.githubusercontent.com",
  api: "https://api.github.com",
  // a 503 is a server starting cold or busy for a moment: asked once more
  // after this pause
  retryPause: 1000,
}

// skills.sh answers a client it doesn't know with a page of its own
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 tools-skills"
export const MAX_TEXT = 1 << 20
const part = /^[\w.-]+$/
const repoRe = /^[\w.-]+\/[\w.-]+$/

const pause = (ms, signal) =>
  new Promise((ok, fail) => {
    if (signal?.aborted) return fail(signal.reason)
    const t = setTimeout(ok, ms)
    signal?.addEventListener("abort", () => (clearTimeout(t), fail(signal.reason)), { once: true })
  })

// get is one GET: the response, a 503 asked once more. A failure to reach
// the host is an error naming it; the caller judges the status.
async function get(url, accept, signal) {
  const host = new URL(url).host
  const once = async () => {
    try {
      return await fetch(url, { headers: { "User-Agent": UA, Accept: accept }, signal, redirect: "follow" })
    } catch (e) {
      if (signal?.aborted) throw e
      throw new Error(`couldn't reach ${host}: ${e?.message ?? e}`)
    }
  }
  let res = await once()
  if (res.status === 503) {
    await res.body?.cancel?.()
    await pause(settings.retryPause, signal)
    res = await once()
  }
  return res
}

const answered = (url, res) => new Error(`${new URL(url).host} answered ${res.status}${res.statusText ? " " + res.statusText : ""}`)

// text is a response's body, read no further than MAX_TEXT
async function text(url, res) {
  if (!res.body) return ""
  const reader = res.body.getReader()
  const parts = []
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    n += value.byteLength
    if (n > MAX_TEXT) {
      await reader.cancel()
      throw new Error(`${url} is larger than ${MAX_TEXT} bytes`)
    }
    parts.push(value)
  }
  const all = new Uint8Array(n)
  let at = 0
  for (const p of parts) all.set(p, at), (at += p.byteLength)
  return new TextDecoder().decode(all)
}

// ---- the Library ----------------------------------------------------------

// library is the skills the host gives the calling agent: a list, or an
// error saying why there is none. A host that doesn't give skills (another
// app, or one too old) is told apart from a Library with none.
export function library(ctx) {
  if (!ctx || !("skills" in ctx)) return { error: "this host gives the tool no Library skills" }
  if (!Array.isArray(ctx.skills)) return { error: `the Library couldn't be read: ${ctx.skillsError || "unknown error"}` }
  return { skills: ctx.skills }
}

const words = (q) => q.toLowerCase().split(/\s+/).filter(Boolean)

// searchLibrary is the Library skills every word of q is in, by name or
// description: a name that is q first, then names holding a word, then the
// rest. An empty q is every skill.
export function searchLibrary(skills, q) {
  const ws = words(q)
  const hits = []
  for (const s of skills) {
    const name = String(s.name ?? "").toLowerCase()
    const hay = name + " " + String(s.description ?? "").toLowerCase()
    if (!ws.every((w) => hay.includes(w))) continue
    const rank = name === ws.join(" ") || name === ws.join("-") ? 0 : ws.some((w) => name.includes(w)) ? 1 : 2
    hits.push({ rank, s })
  }
  hits.sort((a, b) => a.rank - b.rank || String(a.s.name).localeCompare(String(b.s.name)))
  return hits.map(({ s }) => ({
    id: `library:${s.name}`,
    name: s.name,
    description: s.description ?? "",
    source: "library",
    from: s.source ?? "",
    ...(s.manual ? { manual: true } : {}),
  }))
}

// ---- skills.sh ------------------------------------------------------------

// searchOnline is what skills.sh's search finds for q, at most limit, as
// hits whose id read_skill takes (owner/repo/skill).
export async function searchOnline(q, limit, signal) {
  const url = `${settings.skillsSh}/api/search?${new URLSearchParams({ q, limit: String(limit) })}`
  const res = await get(url, "application/json", signal)
  if (res.status !== 200) throw answered(url, res)
  let body
  try {
    body = JSON.parse(await text(url, res))
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`${new URL(url).host} answered something other than JSON`)
    throw e
  }
  const list = Array.isArray(body?.skills) ? body.skills : []
  return list
    .filter((e) => typeof e?.source === "string" && repoRe.test(e.source) && typeof e.skillId === "string" && part.test(e.skillId))
    .slice(0, limit)
    .map((e) => ({
      id: `${e.source}/${e.skillId}`,
      name: e.name || e.skillId,
      source: "online",
      repo: e.source,
      url: `https://skills.sh/${e.source}/${e.skillId}`,
      ...(Number.isFinite(e.installs) ? { installs: e.installs } : {}),
      ...(e.isOfficial ? { official: true } : {}),
    }))
}

// inLibrary is the Library skill an online hit is, by its repository and
// name, if the agent has it already.
export function inLibrary(skills, hit) {
  const [owner, repo, id] = hit.id.split("/")
  const at = `github.com/${owner}/${repo}`.toLowerCase()
  return skills.find((s) => {
    const src = String(s.source ?? "").toLowerCase()
    const i = src.indexOf(at)
    if (i < 0 || !/^($|[/#?]|\.git)/.test(src.slice(i + at.length))) return false
    return s.name === id || s.name === hit.name
  })
}

// ---- GitHub ---------------------------------------------------------------

// ref is what read_skill is asked for: {library: name}, or {repo, skill}
// to find in a repository, or {raw: [urls]} to read from GitHub as given.
export function parseRef(id, skills) {
  if (typeof id !== "string" || !id.trim()) throw new Error("id is a skill's id from search_skills")
  id = id.trim()
  if (id.startsWith("library:")) return { library: id.slice("library:".length) }
  if (/^https?:\/\//i.test(id)) return parseLink(id)
  const ps = id.replace(/\/+$/, "").split("/")
  if (ps.length === 1) {
    if (skills?.some((s) => s.name === id)) return { library: id }
    throw new Error(`no skill ${id} in the Library given to this agent; an online skill's id is owner/repo/skill`)
  }
  if (ps.length === 3 && ps.every((p) => part.test(p))) return { repo: `${ps[0]}/${ps[1]}`, skill: ps[2] }
  if (ps.length === 2 && ps.every((p) => part.test(p))) return { repo: id, skill: "" }
  throw new Error(`${id} is not a skill id: library:<name>, owner/repo/skill, or a GitHub link`)
}

function parseLink(id) {
  let u
  try {
    u = new URL(id)
  } catch {
    throw new Error(`${id} is not a link`)
  }
  const ps = u.pathname.split("/").filter(Boolean).map(decodeURIComponent)
  const host = u.hostname.toLowerCase()
  if (host === "skills.sh" || host === "www.skills.sh") {
    if (ps.length === 3 && ps.every((p) => part.test(p))) return { repo: `${ps[0]}/${ps[1]}`, skill: ps[2] }
    throw new Error(`${id} is not a skill's page on skills.sh`)
  }
  if (host === "raw.githubusercontent.com") {
    if (ps.length < 3) throw new Error(`${id} is not a file on GitHub`)
    return { raw: [rawURL(ps[0], ps[1], ps[2], ps.slice(3).join("/"), true)] }
  }
  if (host === "github.com" || host === "www.github.com") {
    if (ps.length === 2) return { repo: `${ps[0]}/${ps[1].replace(/\.git$/, "")}`, skill: "" }
    // tree/<ref>/<folder> or blob/<ref>/<file>; a ref with a slash in it
    // can't be told from the path, so the first part is the ref
    if (ps.length >= 4 && (ps[2] === "tree" || ps[2] === "blob")) return { raw: [rawURL(ps[0], ps[1], ps[3], ps.slice(4).join("/"), ps[2] === "blob")] }
    throw new Error(`${id} is not a repository, folder or file on GitHub`)
  }
  throw new Error(`${id}: only skills.sh and GitHub links are read`)
}

function rawURL(owner, repo, ref, path, isFile) {
  path = path.replace(/^\/+|\/+$/g, "")
  if (!isFile || !/\.md$/i.test(path)) path = path ? `${path}/SKILL.md` : "SKILL.md"
  const enc = (s) => s.split("/").map(encodeURIComponent).join("/")
  return `${settings.raw}/${enc(owner)}/${enc(repo)}/${enc(ref)}/${enc(path)}`
}

// where a repository keeps a skill, most often first
const places = (s) => [`skills/${s}/SKILL.md`, `${s}/SKILL.md`, `.claude/skills/${s}/SKILL.md`, `skill/${s}/SKILL.md`, "SKILL.md"]

// readRaw is a file on GitHub: its text, or null when it isn't there.
async function readRaw(url, signal) {
  const res = await get(url, "text/plain", signal)
  if (res.status === 404) {
    await res.body?.cancel?.()
    return null
  }
  if (res.status !== 200) throw answered(url, res)
  return text(url, res)
}

const blobURL = (raw) => raw.replace(settings.raw, "https://github.com").replace(/^(https:\/\/github\.com\/[^/]+\/[^/]+)\//, "$1/blob/")

// nameOf is the name a SKILL.md's front matter gives, if any.
export function nameOf(md) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)
  const n = m && /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(m[1])
  return n ? n[1].trim() : ""
}

// readOnline finds and reads a skill's SKILL.md on GitHub: the places a
// repository keeps one first, then the repository's file list for a folder
// of that name. A root SKILL.md is taken for a named skill only when it
// names itself so.
export async function readOnline(ref, signal) {
  if (ref.raw) {
    for (const url of ref.raw) {
      const t = await readRaw(url, signal)
      if (t !== null) return { url: blobURL(url), text: t }
    }
    throw new Error(`${blobURL(ref.raw[0])} isn't there`)
  }
  const [owner, repo] = ref.repo.split("/")
  const tried = ref.skill ? places(ref.skill) : ["SKILL.md"]
  for (const p of tried) {
    const url = rawURL(owner, repo, "HEAD", p, true)
    const t = await readRaw(url, signal)
    if (t === null) continue
    if (p === "SKILL.md" && ref.skill && nameOf(t) !== ref.skill && repo !== ref.skill) continue
    return { url: blobURL(url), text: t }
  }
  // the repository's own list of files, for a skill kept somewhere else
  const url = `${settings.api}/repos/${owner}/${repo}/git/trees/HEAD?recursive=1`
  const res = await get(url, "application/vnd.github+json", signal)
  if (res.status === 404) throw new Error(`github.com/${ref.repo} isn't there, or isn't public`)
  if (res.status !== 200) throw answered(url, res)
  let tree
  try {
    tree = JSON.parse(await text(url, res)).tree
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`${new URL(url).host} answered something other than JSON`)
    throw e
  }
  const found = (Array.isArray(tree) ? tree : [])
    .map((f) => f?.path)
    .filter((p) => typeof p === "string" && /(^|\/)SKILL\.md$/.test(p))
    .filter((p) => !ref.skill || p.split("/").at(-2) === ref.skill)
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
  if (!found.length) throw new Error(ref.skill ? `github.com/${ref.repo} has no skill ${ref.skill}` : `github.com/${ref.repo} has no SKILL.md`)
  const raw = rawURL(owner, repo, "HEAD", found[0], true)
  const t = await readRaw(raw, signal)
  if (t === null) throw new Error(`${blobURL(raw)} isn't there`)
  return { url: blobURL(raw), text: t }
}
