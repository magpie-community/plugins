// Monk (https://monk.party) for magpie and OpenCode.
//
// Monk fuses several upstream models behind one gateway and sells them as
// monthly combos; its API is OpenAI's Chat Completions at
// https://monk.party/v1 (it also serves Anthropic's /v1/messages and OpenAI's
// /v1/responses, which this plugin does not use: one protocol keeps one
// request path in magpie and in OpenCode).
//
// The plugin signs in with the account's own key. The four monthly combos
// (monk, monk-fast, monk-coding, monk-free) come with a subscription; the
// three pay-as-you-go ones (monk-opus, monk-astra, monk-neon) bill per token
// from the Monk Pro wallet and appear in the account's model list only when
// that wallet exists. A key only ever accepts these ids: gpt-4o, claude-* and
// the upstream names are refused with model_not_found, so the picker offers
// nothing else.
//
// magpie's own hooks read GET /v1/me, which Monk keeps answering for an
// expired or limited key: the quota card shows the requests Monk counts per
// hour and per six hours, the prompt tokens per day, the daily cost and, with
// a Pro wallet, what is left in it. Monk keeps usage, budgets and loop pauses
// per agent, so each request carries magpie's caller as X-Monk-Agent.
//
// A 401 is left to magpie's default: an expired key must look expired, or
// routing would keep choosing it as the account with the most left.

const ID = "monk"
const BASE = "https://monk.party/v1"
const SITE = "https://monk.party"
const CLIENT = "magpie-monk/0.1.0"

// Model ids Monk accepts. Context and output sizes are deliberately
// conservative: Monk fuses several Flash-class upstreams behind each combo and
// publishes no per-combo window, and every hop that fits is tried, so the
// smallest window is the one that always works.
const SPECS = {
  monk: { name: "Monk", context: 131072, output: 32768 },
  "monk-fast": { name: "Monk Fast", context: 131072, output: 32768 },
  "monk-coding": { name: "Monk Coding", context: 131072, output: 32768 },
  "monk-free": { name: "Monk Free", context: 131072, output: 32768 },
  "monk-opus": { name: "Monk Opus", context: 204800, output: 32768, pro: true },
  "monk-astra": { name: "Monk Astra", context: 204800, output: 32768, pro: true },
  "monk-neon": { name: "Monk Neon", context: 204800, output: 32768, pro: true },
}
const ORDER = Object.keys(SPECS)

// Two shapes for the same model: config's models are magpie's short form
// (reasoning / tool_call / modalities), the provider.models hook hands back
// OpenCode's Model (capabilities). Feeding one shape to the other is silent:
// magpie then reads no image support and the picker greys out attachments.
const MODALITIES = { input: ["text", "image"] }
const CAPS = { reasoning: false, toolcall: true, attachment: true, input: { text: true, image: true } }

const num = (v) => {
  const n = typeof v === "string" ? Number(v.replace(/[^0-9.-]/g, "")) : Number(v)
  return Number.isFinite(n) ? n : null
}
const first = (...values) => values.find((v) => v !== undefined && v !== null)
const firstNum = (...values) => {
  for (const v of values) {
    const n = num(v)
    if (n !== null) return n
  }
  return null
}
const fmtNum = (v) => {
  const n = num(v)
  return n === null ? "" : n.toLocaleString("en-US")
}
const money = (v) => {
  const n = num(v)
  return n === null ? "" : `¥${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
const tokens = (v) => {
  const n = num(v)
  if (n === null) return ""
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`
  return String(n)
}

// Monk's X-Monk-Agent takes 1-64 of A-Z a-z 0-9 . _ : -; anything else is
// dropped, which would put every agent's usage in one bucket.
const agentTag = (value) => {
  const tag = String(value ?? "").trim().slice(0, 64)
  return /^[A-Za-z0-9._:-]{1,64}$/.test(tag) ? tag : "magpie"
}

// A model as config declares it (magpie's short form).
function configModels() {
  const out = {}
  for (const id of ORDER) {
    const spec = SPECS[id]
    out[id] = {
      name: spec.name,
      limit: { context: spec.context, output: spec.output },
      reasoning: false,
      tool_call: true,
      modalities: MODALITIES,
      // magpie reads tag, OpenCode ignores it: "Pro" is the one thing worth
      // saying in the picker, those bill per token from the wallet.
      ...(spec.pro ? { tag: "Pro" } : {}),
    }
  }
  return out
}

// A model as the provider.models hook returns it (OpenCode's Model), given
// what the account's own catalog says about it.
function modelOf(id, extra = {}) {
  const spec = SPECS[id] ?? {}
  const context = firstNum(extra.context_window, extra.context, extra.max_input_tokens) ?? spec.context
  const output = firstNum(extra.max_output_tokens, extra.max_output) ?? spec.output
  const name = first(extra.display_name, extra.name, spec.name) ?? id
  const model = {
    id,
    name: String(name),
    limit: { context: context ?? 131072, output: output ?? 32768 },
    capabilities: CAPS,
  }
  if (spec.pro) model.tag = "Pro"
  if (extra.free === true || extra.pricing?.free === true) model.free = true
  return model
}

// One quota window from a {used, limit, resets_at} block. Monk counts calls
// and tokens, so amount and limit are the honest shape: used percent alone
// would hide how many are left.
function windowOf(name, w, { span, unit, display } = {}) {
  if (!w || typeof w !== "object") return null
  const amount = firstNum(w.used)
  const limit = firstNum(w.limit)
  const reset = typeof w.resets_at === "string" && w.resets_at ? w.resets_at : undefined
  if (amount === null && limit === null && !display) return null
  const out = { name, span, resetsAt: reset }
  if (unit) out.unit = unit
  if (amount !== null) out.amount = amount
  if (limit !== null) out.limit = limit
  if (display) out.display = display
  return out
}

function planText(me, wallet) {
  const plan = me?.plan ?? {}
  const status = String(plan.status ?? "")
  const days = num(plan.days_left)
  if (status === "expired") return "Subscription expired"
  if (status === "active" && days !== null) return `Subscription · ${days} days left`
  if (days !== null && plan.expires_at) return `Subscription · ${days} days left`
  if (wallet !== null) return "Monk Pro"
  return ""
}

// The card's buttons, in the window's language as magpie shows it.
const ACTIONS = [
  { id: "renew", label: "Renew", labels: { zh: "续费", "zh-TW": "續費", ja: "更新" } },
  { id: "pro", label: "Monk Pro", labels: { zh: "Pro 充值", "zh-TW": "Pro 儲值", ja: "Pro チャージ" } },
  { id: "usage", label: "Dashboard", labels: { zh: "用量明细", "zh-TW": "用量明細", ja: "ダッシュボード" } },
]
const URLS = { renew: `${SITE}/me/#keys`, pro: `${SITE}/me/#pro`, usage: `${SITE}/me/` }

export function createPlugin({ fetchImpl = fetch, magpie } = {}) {
  const ask = async (path, key, { signal, method = "GET", body } = {}) => {
    const res = await fetchImpl(`${BASE}${path}`, {
      method,
      signal,
      headers: {
        authorization: `Bearer ${key}`,
        "x-monk-agent": "magpie",
        "user-agent": CLIENT,
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {}
    return { ok: res.ok, status: res.status, data }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // ??= so a provider the user already configured wins: whoever got the
      // id first keeps it, and magpie hands this plugin the id monk-plugin if
      // that first one is also called monk.
      cfg.provider[ID] ??= {
        name: "Monk",
        npm: "@ai-sdk/openai-compatible",
        api: BASE,
        models: configModels(),
      }
    },

    auth: {
      provider: ID,
      // Monk's own limit: four requests in flight on one key (GET /v1/me says
      // limits.concurrency.limit). A fifth waits at Monk and comes back 429.
      maxConcurrency: 4,
      methods: [
        { type: "api", label: "Monk API key", placeholder: "sk-…  (from the purchase email)" },
      ],

      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        return {
          baseURL: BASE,
          apiKey: auth.key,
          fetch: async (input, init) => {
            const headers = new Headers(init?.headers)
            // magpie names the agent making the request, then strips these
            // headers itself. Monk keeps usage, budgets and loop pauses per
            // agent, so pass the agent along instead of one "magpie" bucket.
            const caller = headers.get("x-magpie-caller-agent") ?? headers.get("x-magpie-caller-name")
            let agent = "magpie"
            if (caller) {
              try {
                agent = agentTag(decodeURIComponent(caller))
              } catch {}
            }
            headers.set("x-monk-agent", agent)
            headers.set("user-agent", CLIENT)
            return fetchImpl(input, { ...init, headers })
          },
        }
      },

      // magpie's own hook: the plan, the limits Monk counts and the Pro
      // wallet, from the one endpoint Monk keeps readable for a key that is
      // expired or limited.
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return { windows: [] }

        let r
        try {
          r = await ask("/me", auth.key)
        } catch (e) {
          return { windows: [], error: `Monk could not be reached (${e?.message ?? "network error"}).` }
        }
        if (r.status === 401 || r.status === 403) {
          return { windows: [], error: "Monk says this API key is invalid or inactive.", signIn: "expired" }
        }
        if (!r.ok || !r.data) return { windows: [], error: `Monk answered ${r.status}.` }

        const me = r.data
        const limits = me.limits ?? {}
        const pro = me.opus ?? me.pro ?? null
        const balance = firstNum(pro?.balance_cny, pro?.balance, pro?.wallet_cny, pro?.wallet)
        const proDaily = firstNum(pro?.daily_limit_cny, pro?.daily_limit)
        const proToday = firstNum(pro?.today_cost_cny, pro?.today_cost, pro?.today_charges_cny, pro?.today_charges) ?? 0

        const windows = []
        // Calls, not tokens: Monk's hourly brake counts requests, so say how
        // many are used instead of leaving the column to a percentage.
        const calls = (label, w, span) => {
          const out = windowOf(label, w, { span, unit: "requests" })
          if (!out) return null
          const used = out.amount ?? 0
          out.display = out.limit === undefined ? `${fmtNum(used)} calls` : `${fmtNum(used)} / ${fmtNum(out.limit)} calls`
          return out
        }
        const hour = calls("1 hour", limits.requests_1h, 3600)
        if (hour) windows.push(hour)
        const six = calls("6 hours", limits.requests_6h, 21600)
        if (six) windows.push(six)
        const day = limits.prompt_tokens_today
        const today = windowOf("Today", day, {
          span: 86400,
          unit: "tokens",
          display: `${tokens(day?.used ?? 0)} / ${tokens(day?.limit ?? 0)} tokens`,
        })
        if (today) windows.push(today)
        const cost = limits.daily_cost_cny
        const daily = windowOf("Daily cost", cost, {
          span: 86400,
          unit: "CNY",
          display: `${money(cost?.used ?? 0)} / ${money(cost?.limit ?? 0)}`,
        })
        if (daily) windows.push(daily)
        if (balance !== null) windows.push({ name: "Monk Pro", balance, balanceText: money(balance), unit: "CNY" })
        if (proDaily !== null) {
          windows.push({
            name: "Monk Pro · today",
            amount: proToday,
            limit: proDaily,
            unit: "CNY",
            display: `${money(proToday)} / ${money(proDaily)}`,
          })
        }

        const until = typeof me.plan?.expires_at === "string" ? me.plan.expires_at : undefined
        const limited = limits.limited ?? null

        return {
          plan: planText(me, balance),
          until,
          windows,
          // Only when the gateway is actually holding this key back.
          ...(limited?.until || limited?.reason
            ? { error: String(limited.reason ?? "Monk is limiting this key until it resets.") }
            : {}),
          // magpie < 0.1.5169 shows no card actions; only offer them when it can.
          ...(magpie?.cardActions ? { actions: ACTIONS } : {}),
        }
      },

      async action(_getAuth, _provider, { id } = {}) {
        if (!Object.hasOwn(URLS, id)) return { message: "Unknown action." }
        // Monk's pages need the browser's own session; there is no API to
        // renew, top up or read the ledger from.
        return { url: URLS[id] }
      },
    },

    // The account's own list: a key without a Pro wallet gets no Pro models,
    // and an expired key gets nothing new. When the call fails, the declared
    // list stays, so the picker keeps working offline.
    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        let r
        try {
          r = await ask("/models", auth.key)
        } catch {
          return provider.models
        }
        if (!r.ok || !r.data) return provider.models
        const list = Array.isArray(r.data.data) ? r.data.data : Array.isArray(r.data.models) ? r.data.models : []
        const ids = list.map((m) => (typeof m === "string" ? m : m?.id)).filter((id) => typeof id === "string" && id)
        if (!ids.length) return provider.models
        const byId = new Map(list.filter((m) => m && typeof m === "object").map((m) => [m.id, m]))
        const out = {}
        for (const id of [...ORDER.filter((i) => ids.includes(i)), ...ids.filter((i) => !ORDER.includes(i))]) {
          out[id] = modelOf(id, byId.get(id) ?? {})
        }
        return out
      },
    },
  }
}

export const MonkPlugin = async (input = {}) => createPlugin({ magpie: input.magpie })
export const _internal = { createPlugin, configModels, modelOf, windowOf, planText, agentTag, ACTIONS, URLS, SPECS, BASE, SITE, ID }
