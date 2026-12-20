// A fake GitHub for tagged.mjs's tests: its search, as GitHub answers it, over
// a topic past the 1000-result cap, and the raw files and npm answers a run
// reads. No network: every request is a call to the fake's fetch, and one to
// any other host throws.
//
// Preloaded with TAGGED_FAKE set ({starred, zero, plugins, down}), it stands
// in for globalThis.fetch, so tagged.mjs itself runs against it:
//   TAGGED_FAKE='{"starred":250,"zero":1500}' bun --preload ./scripts/tagged-fake.mjs scripts/tagged.mjs <dir>
import { CAP, QUERY } from "./tagged-search.mjs"

// GitHub's search over items, as GitHub answers it: those the query's
// qualifiers keep (stars:0, stars:>0, created:A..B, both ends included), in
// the order given, a page of them; 1000 results at most, and a page past them
// is GitHub's 422. No network: every search is a call to this fetch.
export function fakeGitHub(items, answer) {
  const g = { queries: [], waits: [] }
  g.fetch = async (url) => {
    const u = new URL(url)
    if (u.pathname !== "/search/repositories") return new Response("", { status: 404 })
    const q = u.searchParams.get("q")
    const page = Number(u.searchParams.get("page"))
    const per = Number(u.searchParams.get("per_page"))
    g.queries.push(`${q} page ${page}`)
    const own = answer?.(q, page)
    if (own) return own
    if (!q.startsWith(QUERY)) return new Response(`{"message":"searched ${q}"}`, { status: 422 })
    let keep = () => true
    for (const f of q.slice(QUERY.length).trim().split(/\s+/).filter(Boolean)) {
      const was = keep
      if (f === "stars:0") keep = (it) => was(it) && it.stargazers_count === 0
      else if (f === "stars:>0") keep = (it) => was(it) && it.stargazers_count > 0
      else if (f.startsWith("created:")) {
        const [lo, hi] = f.slice(8).split("..")
        const a = Date.parse(lo), b = Date.parse(hi)
        if (!/Z$/.test(lo) || !/Z$/.test(hi) || Number.isNaN(a) || Number.isNaN(b)) return new Response(`{"message":"created ${f}"}`, { status: 422 })
        keep = (it) => was(it) && Date.parse(it.created_at) >= a && Date.parse(it.created_at) <= b
      } else return new Response(`{"message":"searched with ${f}"}`, { status: 422 })
    }
    if (!(per > 0) || !(page > 0)) return new Response("", { status: 422 })
    if ((page - 1) * per >= CAP) return new Response(`{"message":"Only the first 1000 search results are available"}`, { status: 422 })
    const hits = items.filter(keep)
    const from = Math.min((page - 1) * per, hits.length), to = Math.min(page * per, hits.length, CAP)
    return Response.json({ total_count: hits.length, incomplete_results: false, items: hits.slice(from, to) })
  }
  g.wait = async (ms) => void g.waits.push(ms)
  return g
}

// A topic as 12-19's was, over GitHub's cap: starred repositories most
// starred first, then zero-star ones, one created an hour, with
// liuarui/magpie-privacy-cn (#2727) last, past the 1000th of the one query
// (and created before the rest, so the slice before the first page's
// earliest is what holds it).
export function manyTagged(starred, zero) {
  const at = Date.UTC(2026, 8, 1)
  const repo = (full, stars, created) => ({
    full_name: full, html_url: "https://github.com/" + full, stargazers_count: stars, default_branch: "main",
    created_at: new Date(created).toISOString().replace(/\.\d{3}Z$/, "Z"), pushed_at: "2026-12-18T10:00:00Z",
    owner: { login: full.split("/")[0], avatar_url: "" },
  })
  const l = []
  for (let i = 0; i < starred; i++) l.push(repo(`star${i}/p`, starred - i, at + i * 3600_000))
  for (let i = 0; i < zero - 1; i++) l.push(repo(`zero${i}/p`, 0, at + i * 3600_000 + 60_000))
  l.push(repo("liuarui/magpie-privacy-cn", 0, at - 24 * 3600_000))
  return l
}

// with TAGGED_FAKE set, fetch is the fake's: the search over manyTagged's
// topic, a middleware package.json (and its file) for each of plugins, a
// search named in down refused with a 422, and no READMEs. names supplies
// magpie.name by repository, npm the latest manifest by package name, files
// a repository's other files by path ({"owner/repo": {"path": "body"}}).
if (process.env.TAGGED_FAKE) {
  const c = JSON.parse(process.env.TAGGED_FAKE)
  const plugins = new Set(c.plugins ?? [])
  const g = fakeGitHub(manyTagged(c.starred, c.zero), (q) => ((c.down ?? []).some((d) => q.endsWith(d)) ? new Response(`{"message":"down"}`, { status: 422 }) : null))
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    if (u.host === "api.github.com") return g.fetch(String(url), init)
    if (u.host === "raw.githubusercontent.com") {
      const [, owner, repo, , ...file] = u.pathname.split("/")
      const full = `${owner}/${repo}`
      const own = c.files?.[full]?.[file.join("/")]
      if (own !== undefined) return new Response(own)
      if (plugins.has(full) && file.join("/") === "package.json") {
        return Response.json({ name: `${owner}-${repo}`, version: "1.0.0", magpie: { middleware: "mw.js", name: c.names?.[full] } })
      }
      if (plugins.has(full) && file.join("/") === "mw.js") return new Response("export default {}")
      return new Response("", { status: 404 })
    }
    if (u.host === "registry.npmjs.org") {
      const latest = c.npm?.[decodeURIComponent(u.pathname.split("/")[1])]
      return latest ? Response.json(latest) : new Response("", { status: 404 })
    }
    throw new Error(`the fake GitHub has no ${u.host}`)
  }
}
