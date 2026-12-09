// A routing that spends a pool's allowance before it renews, and keeps the
// seats that answered slowly lately out of a request's way. magpie offers it
// as latency-aware/pace in every routing picker while the plugin is on.
//
// A strategy gets the pool's name, its seats and this plugin's options, and
// returns the order to try the seats in, as indexes. Each seat has key,
// account, known, learns, used, soon, pace, weight, resting and tokens. It
// runs in magpie's gateway on moejs: one file, no imports, 20 ms.
//
// Speed. onUsage is given each request's provider, its account or key and its
// ttftMs; both hooks share this module's state, so the strategy reads what
// onUsage measured. A seat's speed is the median of its own fresh samples,
// and it is slow when that median is past slowMs on its own, or past factor
// times the fastest seat's — the cutoff is whichever is higher, minMs or
// factor times the fastest, so a pool answering in 300 ms isn't taken apart
// over the next 200.
//
// The order. A seat measured fast enough goes by pace: allowance that would
// be lost at its reset is spent first. Then a seat with no measurement at
// all, in the pool's own listed order. Then a seat measured slow, by pace.
// Then a seat resting after a failure.
//
// Why an unmeasured seat keeps the pool's order instead of its pace. Pace is
// what a seat has left per hour until it renews, so the seat nothing has been
// able to use — the slow one — is the one with the most of it left. Pace and
// speed run against each other exactly where speed isn't known yet. Measured
// on a nine-seat DeepSeek group: the slowest seat, 21.9 s of median ttft
// against 0.9–4.8 s for the rest, carried 13.6 of pace against 0.33–0.60.
// Sorted by pace it went first, so the first request of every new
// conversation went to it, and every request of that conversation after it:
// magpie's affinity keeps a conversation on the seat that answered it, and
// the routing decides only the first (internal/gateway/affinity.go). The
// samples that would have demoted it were in this module's memory and gone at
// the next reload. Keeping the pool's order until a seat is measured costs a
// request or two on a seat the user listed on purpose, and never hands a
// request to the one seat the pool can't use.
//
// The old default factor of 3 had the same shape in relative terms: against a
// 2.9 s best it let 8.7 s count as fast, so a 7.1 s seat kept the second
// place pace gave it and answered anyway. The cutoff here is minMs or twice
// the best, whichever is higher, and slowMs alone catches a seat past 15 s
// however fast the rest are.
//
// Seat keys. A seat's key is not the provider id: magpie builds it as
// provider, provider#<KeyID> for one of several API keys, or
// provider@<account> for a signed-in account (internal/gateway/fallback.go,
// accountCandidate and keyCandidate). A usage row names the same three parts
// in separate fields (provider, providerKeyId, providerAccount), so onUsage
// rebuilds the seat key from them. Matching only on row.provider against
// seat.key silently matched nothing for any account or multi-key provider, so
// the routing never demoted anyone. A row is kept under its own key and under
// the bare provider: a seat of one account reads its own key, a provider with
// one seat for the whole of it reads the bare one, which is every account's
// and key's rows of it. Seeds are given by provider id (what a person reads
// and writes), so a seat looks its seed up by the provider part of its key.
//
// Persistence. The samples in `seen` live in this module's memory only. The
// gateway's moejs runtime binds no fs, no storage and no timer (the only host
// global is console), and gives neither hook a way to read history, so a
// gateway restart or a reload of this file wipes `seen` and the routing falls
// back to the pool's order until enough requests come back to relearn who is
// slow. The one value that survives a restart is this plugin's own options:
// magpie keeps them in plugins.json and hands them to both hooks.
// options.seeds (provider -> ms) is that baseline: when a provider has no
// fresh live sample, its median falls back to its seed. It is an accelerator,
// not a requirement: without it the pool's order decides until a seat is
// measured. To seed it, copy the "latency-aware seeds: {...}" line this plugin
// logs (at most every exportMs, 15 min by default) into its options.

// KEEP is how many samples a seat keeps: at a couple of requests a minute, 24 is about half an
// hour, short enough to notice a vendor going slow today and long enough that one bad answer
// doesn't move the median. TTL is when a sample stops speaking for now at all.
const KEEP = 24 // latest samples kept per seat
const TTL = 60 * 60 * 1000 // a sample older than this says nothing

const seen = new Map() // seat key -> [{ at, ms }]

// restKeysOf is the seat key a usage row belongs to, in the shape magpie
// builds Seat.Key: provider@<account> for an account, provider#<KeyID> for
// one of several keys, provider alone otherwise (internal/gateway/
// fallback.go, accountCandidate and keyCandidate). Both sides read the same
// account field (Account.User, accountOf) and the same key fingerprint, so
// no case folding: the account is kept exactly as magpie spells the seat.
//
// A row is kept under two keys: its own (provider@account / provider#key),
// and the bare provider. A provider whose accounts or keys each get a seat of
// their own reads its own key; a provider with one seat for the whole of it
// (its own signed-in account, a single key) reads the bare one, which is the
// sum of every account's and key's rows of it — what that one seat answered.
// Storing both is what keeps a bare seat's measurement whole without letting
// one account's rows stand in for another account's seat.
function restKeysOf(row) {
  if (row.providerAccount) return [row.provider + "@" + row.providerAccount, row.provider]
  if (row.providerKeyId) return [row.provider + "#" + row.providerKeyId, row.provider]
  return [row.provider]
}

// providerOf is the provider id of a seat key: what is before "#" or "@".
// indexOf twice rather than a regex, so the gateway's moejs engine needs no
// regex support here.
function providerOf(key) {
  const at = key.indexOf("@")
  const hash = key.indexOf("#")
  let cut = -1
  if (at >= 0 && hash >= 0) cut = at < hash ? at : hash
  else cut = at >= 0 ? at : hash
  return cut < 0 ? key : key.slice(0, cut)
}

export function onUsage(row) {
  if (!row || !(row.ttftMs > 0) || (row.status && row.status >= 400)) return
  if (!row.provider) return
  const at = row.time || Date.now()
  for (const key of restKeysOf(row)) {
    let list = seen.get(key)
    if (!list) seen.set(key, (list = []))
    list.push({ at, ms: row.ttftMs })
    if (list.length > KEEP) list.shift()
  }
}

// samplesFor is the fresh TTFTs a seat has, under its own key: its own
// account's or key's rows for a per-account seat, every account's and key's
// for a bare provider seat (onUsage stored those under the bare key too).
function samplesFor(seatKey, now, ttl) {
  const out = []
  for (const x of seen.get(seatKey) || []) if (now - x.at <= ttl) out.push(x.ms)
  return out
}

// seedsFrom reads options.seeds into provider -> ms, the medians the last
// process observed. Shaped as {provider: ms} or ["provider=ms", …]; anything
// malformed is skipped, never an error, so a typo can't break the routing.
function seedsFrom(raw) {
  const out = {}
  const add = (p, v) => {
    const ms = Number(v)
    if (typeof p === "string" && p && Number.isFinite(ms) && ms > 0) out[p] = ms
  }
  if (raw && typeof raw === "object") {
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const [p, ms] = String(item).split("=")
        add(p, ms)
      }
    } else {
      for (const [p, ms] of Object.entries(raw)) add(p, ms)
    }
  }
  return out
}

// median is the seat's middle time to first token lately, else its seed, else
// null when it has neither — the seat is then unmeasured and keeps the pool's
// order. A live sample always wins over a seed, and a seed still answers once
// the live samples have aged out, so a provider never drops back to unmeasured
// while a baseline exists. A seed is keyed by provider id, so a seat of
// provider@account or provider#key still finds it.
function median(seatKey, now, ttl, seeds) {
  const ms = samplesFor(seatKey, now, ttl).sort((a, b) => a - b)
  if (ms.length) return ms[ms.length >> 1]
  const seed = seeds.get(seatKey)
  if (seed !== undefined) return seed
  const byProvider = seeds.get(providerOf(seatKey))
  return byProvider === undefined ? null : byProvider
}

// maybeExport logs the current medians as the options.seeds that would rebuild
// them, self-paced by options.exportMs (0 turns it off, default 15 min).
// Medians are per provider, the form options.seeds is written in, and only a
// provider with at least 3 fresh samples is listed, so the line is a real
// measurement, not an echo of the seeds it would replace. It runs after the
// routing has its answer and never throws.
let lastExport = 0

function maybeExport(options, now) {
  const every = Number(options.exportMs)
  if (every === 0) return
  const period = Number.isFinite(every) && every > 0 ? every : 900000
  if (now - lastExport < period) return
  const per = new Map() // provider -> [ms]
  for (const [key, list] of seen) {
    const p = providerOf(key)
    let into = per.get(p)
    if (!into) per.set(p, (into = []))
    for (const x of list) if (now - x.at <= TTL) into.push(x.ms)
  }
  const profile = {}
  for (const [provider, ms] of per) {
    if (ms.length < 3) continue
    ms.sort((a, b) => a - b)
    profile[provider] = ms[ms.length >> 1]
  }
  if (Object.keys(profile).length >= 2) {
    lastExport = now
    console.log(`latency-aware seeds: ${JSON.stringify(profile)}`)
  }
}

// trace logs the answer and how each seat got there, for a pool that answers
// slowly and a user asking why. Off unless options.debug is set, and at most
// one line a second, since it runs on the request's path.
let lastTrace = 0

function trace(options, now, pool, seats, med, tier, order) {
  if (!options.debug || now - lastTrace < 1000) return
  lastTrace = now
  console.log("latency-aware " + pool + " " + JSON.stringify({
    order: order.map((i) => seats[i].key),
    seats: seats.map((s, i) => ({ key: s.key, pace: s.pace || 0, median: med[i], tier: tier[i] })),
  }))
}

// report writes the decision in one readable line, at most every exportMs,
// so the order can be seen in the markdown-free log without turning `debug`
// on for every request. The page cannot read a routing's state: a page's
// sandbox may only ask for usage:summary, usage:day and providers:list, and
// this module has no storage to publish into.
let lastReport = 0

function report(options, now, seats, med, tier, order, live, preferFast) {
  if (!live) return
  const every = Number(options.exportMs)
  if (every === 0) return
  const period = Number.isFinite(every) && every > 0 ? every : 900000
  if (now - lastReport < period) return
  lastReport = now
  const parts = order.map((i) => {
    const ms = med[i]
    const how = tier[i] === 3 ? "resting" : ms === null ? "untried" : (ms / 1000).toFixed(1) + "s" + (tier[i] === 2 ? " slow" : "")
    return seats[i].key + " " + how
  })
  console.log("latency-aware order" + (preferFast ? "" : " (pace)") + ": " + parts.join(" > "))
}

function option(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export const strategies = {
  // Order a pool by measured speed, then by quota pace within each class of
  // it: fast enough, unmeasured, slow, resting.
  "pace"(pool, seats, options) {
    const o = options || {}
    // prefer "pace" turns the speed side off: the pool is ordered by allowance
    // alone, as magpie's own pace would order it, and nothing is demoted for
    // having been slow.
    const preferFast = o.prefer !== "pace"
    const factor = option(o.factor, 2) // this many times the fastest is slow
    const minMs = option(o.minMs, 5000) // below this nothing is slow
    const slowMs = option(o.slowMs, 15000) // this slow alone is slow
    const ttl = option(o.ttlMs, TTL)
    const now = Date.now()

    const seeds = new Map(Object.entries(seedsFrom(o.seeds)))
    maybeExport(o, now)

    const live = seats.some((s) => samplesFor(s.key, now, ttl).length > 0)
    const med = seats.map((s) => median(s.key, now, ttl, seeds))
    let best = Infinity
    for (const v of med) if (v !== null && v < best) best = v
    const limit = best === Infinity ? Infinity : Math.max(minMs, best * factor)

    const tier = seats.map((s, i) =>
      s.resting ? 3 : !preferFast ? 0 : med[i] === null ? 1 : med[i] > slowMs || med[i] > limit ? 2 : 0)

    // Within a class, the pool's own order for an unmeasured seat (its pace
    // is not evidence of anything but that nobody could use it), and pace
    // descending for the others. The listed order breaks every tie.
    const order = seats.map((_, i) => i)
    order.sort(
      (a, b) =>
        tier[a] - tier[b] ||
        (tier[a] === 1 ? 0 : (seats[b].pace || 0) - (seats[a].pace || 0)) ||
        a - b,
    )

    report(o, now, seats, med, tier, order, live, preferFast)
    trace(o, now, pool, seats, med, tier, order)
    return order
  },
}