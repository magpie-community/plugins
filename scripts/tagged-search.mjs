// GitHub's search for the repositories tagged magpie-plugin, asked in slices
// under its cap, as magpie asks it (internal/plugin/github_search.go).
//
// GitHub's search gives one query 1000 results at most, whatever its
// total_count says. With 1053 repositories tagged on 12-19 (634 with no
// stars, 419 with some) and the zero-star ones tied, a repository tagged a
// moment ago (liuarui/magpie-privacy-cn, #2727) sat past the 1000th and never
// reached tagged.json (#2737). So a query GitHub has CAP or more for is asked
// in slices of fewer each: stars:0 and stars:>0, and a slice still that big
// cut by when its repositories were created (created:A..B, both ends
// included, to the second), till each slice is under the cap. The slices are
// merged, each repository once, the most starred first.
//
// What one run costs: a first page of the whole query, and when that says
// CAP or more, every page of each slice, plus a first page for each slice
// that had to be cut again: 1+7+5 = 13 searches for 12-19's numbers, where
// the one query took 10. A page refused for GitHub's rate limit waits for the
// limit to lift, when that is within LIMIT_WAIT, and is asked once more.

export const TOPIC = "magpie-plugin"
// the search every slice narrows
export const QUERY = `topic:${TOPIC} archived:false fork:false`
// the most results GitHub's search gives one query
export const CAP = 1000
export const PER_PAGE = 100
// the longest a search refused for the rate limit waits for it to lift
export const LIMIT_WAIT = 65_000
// the earliest a tagged repository can have been created: GitHub opened in 2008
const EPOCH = Date.UTC(2008, 0, 1)
const SEC = 1000

const sleep = (ms) => new Promise((f) => setTimeout(f, ms))
const floorSec = (ms) => Math.floor(ms / SEC) * SEC
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
const createdOf = (it) => floorSec(Date.parse(it.created_at))

// q narrowed to repositories created from lo to hi, both included
export const createdIn = (q, lo, hi) => `${q} created:${iso(lo)}..${iso(hi)}`

// when a refused answer says GitHub's rate limit lifts, or null when the
// refusal isn't the rate limit's
export function limitedUntil(r, now) {
  if (r.status !== 403 && r.status !== 429) return null
  const after = Number(r.headers.get("retry-after"))
  if (r.headers.get("retry-after") && Number.isFinite(after)) return now + after * SEC
  const reset = Number(r.headers.get("x-ratelimit-reset"))
  if (r.headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset) && reset > 0) return reset * SEC
  return null
}

// A search that answered in part: a slice of it didn't answer, so the
// repositories it holds aren't known.
export class Partial extends Error {}

// Every repository GitHub's search finds tagged, each once, the most starred
// first: {items, partial}. partial is the error of a slice that didn't answer,
// when items is only part of what is tagged; a first page that doesn't answer
// throws.
//   fetch:   the fetch to ask with (fetch(url, {headers, signal}))
//   headers: sent with every search
//   wait:    waits ms (a rate limit lifting, a 5xx asked again)
//   now:     the clock, in ms
//   atOnce:  how many pages are asked at once
export async function searchTagged({
  fetch: ask = fetch, headers = {}, api = "https://api.github.com", wait = sleep, now = Date.now, atOnce = 3, limitWait = LIMIT_WAIT,
} = {}) {
  // at most atOnce pages in flight
  let running = 0
  const queue = []
  const slot = () => (running < atOnce ? (running++, Promise.resolve()) : new Promise((f) => queue.push(f)))
  const free = () => (queue.length ? queue.shift()() : running--)

  // one page of q, most starred first
  async function page(q, n) {
    await slot()
    try {
      const u = `${api}/search/repositories?${new URLSearchParams({ q, sort: "stars", order: "desc", per_page: String(PER_PAGE), page: String(n) })}`
      let waited = false
      for (let tries = 0; ; tries++) {
        let r
        try {
          r = await ask(u, { headers, signal: AbortSignal.timeout(30000) })
        } catch (e) {
          if (tries < 2) {
            await wait(SEC * (tries + 1))
            continue
          }
          throw e
        }
        if (r.ok) return await r.json()
        const until = limitedUntil(r, now())
        if (until != null && !waited && until - now() <= limitWait) {
          waited = true
          await wait(Math.max(until - now(), 0) + SEC)
          continue
        }
        if (r.status >= 500 && tries < 2) {
          await wait(SEC * (tries + 1))
          continue
        }
        throw new Error(`${q} page ${n}: ${r.status}`)
      }
    } finally {
      free()
    }
  }

  const joined = (errs) => {
    const l = errs.filter(Boolean)
    return l.length ? new Error(l.map((e) => e.message).join("; ")) : null
  }

  // every repository q finds: its pages when GitHub has fewer than CAP for
  // it, else its slices'. dated is whether q is cut by created already, lo to
  // hi. first is q's first page when it was asked already. err is a page or
  // slice that didn't answer, when items is only part of q's.
  async function slice(q, dated, lo, hi, first) {
    const asked = dated ? createdIn(q, lo, hi) : q
    if (!first) {
      try {
        first = await page(asked, 1)
      } catch (e) {
        return { items: [], err: e }
      }
    }
    if (first.total_count >= CAP) return split(q, dated, lo, hi, first.items ?? [])
    // the first page is there however few it holds
    const pages = Math.max(Math.min(Math.ceil(first.total_count / PER_PAGE), CAP / PER_PAGE), 1)
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) => page(asked, i + 2).then((p) => ({ items: p.items ?? [] }), (err) => ({ items: [], err }))),
    )
    return { items: [first.items ?? [], ...rest.map((p) => p.items)].flat(), err: joined(rest.map((p) => p.err)) }
  }

  // q's slices, in an order that keeps their results the most starred first:
  // by stars, and a slice by stars still too big by when its repositories
  // were created. seen is q's own first page, kept after the slices' answers
  // for when one of them doesn't answer.
  async function split(q, dated, lo, hi, seen) {
    if (!dated && !q.includes(" stars:")) {
      const none = await slice(q + " stars:0", false, lo, hi)
      const some = await slice(q + " stars:>0", false, lo, hi)
      return { items: [...some.items, ...none.items, ...seen], err: joined([some.err, none.err]) }
    }
    const spans = []
    if (!dated) {
      // from GitHub's start to tomorrow; but what was created before the
      // first page's earliest is a slice of its own, most often empty, so the
      // rest is cut where the repositories are, not halfway through years
      // with none
      lo = EPOCH
      hi = floorSec(now() + 24 * 3600 * SEC)
      const first = earliest(seen, lo, hi)
      if (first != null && first > lo) {
        spans.push([lo, first - SEC])
        lo = first
      }
    }
    if (hi - lo < 2 * SEC) return { items: seen, err: new Error(`over ${CAP} repositories in one slice of the search: ${createdIn(q, lo, hi)}`) }
    const mid = splitAt(seen, lo, hi)
    spans.push([lo, mid], [mid + SEC, hi])
    const got = await Promise.all(spans.map(([a, b]) => slice(q, true, a, b)))
    return { items: [...got.flatMap((g) => g.items), ...seen], err: joined(got.map((g) => g.err)) }
  }

  const first = await page(QUERY, 1)
  const { items: l, err } = await slice(QUERY, false, 0, 0, first)
  const listed = new Set()
  const items = []
  for (const it of l) {
    // a repository starred between two pages can show on both
    const k = it.full_name.toLowerCase()
    if (!listed.has(k)) {
      listed.add(k)
      items.push(it)
    }
  }
  // slices come back each the most starred first; merged, so are they
  if (first.total_count >= CAP || err) items.sort((a, b) => b.stargazers_count - a.stargazers_count)
  return { items, partial: err ? new Partial(`GitHub's search for ${TOPIC} answered in part: ${err.message}`) : null }
}

// when the first of seen created from lo to hi was
function earliest(seen, lo, hi) {
  let at = null
  for (const it of seen) {
    const c = createdOf(it)
    if (c >= lo && c <= hi && (at == null || c < at)) at = c
  }
  return at
}

// Where a slice created from lo to hi is cut in two, lo to the second it
// gives and the rest: at the median of when the repositories of its first
// page were created, so that the halves hold about as many each. The first
// page is GitHub's pick of the slice, not a fair sample of it, so the cut
// stays within the middle half of the span. Halfway when the page says
// nothing; never hi, so either half is smaller than the slice.
export function splitAt(seen, lo, hi) {
  const at = seen.map(createdOf).filter((c) => c >= lo && c <= hi).sort((a, b) => a - b)
  const q = (hi - lo) / 4
  let mid = at.length ? at[(at.length - 1) >> 1] : lo + 2 * q
  mid = Math.min(Math.max(mid, lo + q), hi - q)
  mid = floorSec(mid)
  if (mid < lo) mid = lo
  if (mid > hi - SEC) mid = hi - SEC
  return mid
}

// The list a partial search leaves: plugins, plus every one the last list had
// that the search didn't name (named: the lowercased full names it did), as
// the last list had it. A repository in a slice that didn't answer isn't
// known to be gone.
export function keepUnnamed(plugins, last, named) {
  const have = new Set(plugins.map((t) => t.repo.toLowerCase()))
  const out = [...plugins]
  for (const t of last) {
    const k = t.repo.toLowerCase()
    if (!named.has(k) && !have.has(k)) {
      have.add(k)
      out.push(t)
    }
  }
  return out.sort((a, b) => b.stars - a.stars || a.repo.localeCompare(b.repo))
}
