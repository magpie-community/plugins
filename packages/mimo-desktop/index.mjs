import { STATUS_CODES } from "node:http"
import { MODELS } from "./models.mjs"
import { BASE, LEAD_MS, Lapsed, UA, cookieHeader, fromAuth, session, signedInWith, startSignIn, toAuth, waitPoll } from "./session.mjs"
import { APP_VERSION, collectChatCompletion, normalizeBody, upstreamHeaders } from "./upstream.mjs"

export const ID = "mimo-desktop"

const SIGN_IN_GONE = "Xiaomi MiMo: the Xiaomi sign-in has lapsed; sign in again"

const expiredSignIn = (message = SIGN_IN_GONE) => Object.assign(new Error(message), { signIn: "expired" })

const rewrapWithSignIn = (res, v) => {
  const h = new Headers(res.headers)
  h.delete("content-encoding")
  h.delete("content-length")
  h.set("X-Magpie-Sign-In", v)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h })
}

const statusLine = (status) => `${status} ${STATUS_CODES[status] ?? ""}`.trim()

function vendorError(text, fallback) {
  let v
  try {
    v = JSON.parse(text)
  } catch {}
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const err = v.detail !== undefined && v.detail !== null ? v.detail : v.error
    if (err && typeof err === "object" && typeof err.message === "string" && err.message) return err.message
    if (typeof err === "string" && err) return err
    const m = (typeof v.message === "string" && v.message) || (typeof v.msg === "string" && v.msg)
    if (m) return m
  }
  const s = String(text ?? "").split(/\s+/).filter(Boolean).join(" ")
  if (!s || s.startsWith("<")) return fallback
  const r = [...s]
  return fallback + ": " + (r.length > 300 ? r.slice(0, 300).join("") + "…" : s)
}

// A server time without a zone is Beijing's, as the app shows it.
export function serverTime(v) {
  const s = String(v ?? "").trim()
  let iso = ""
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/i.test(s)) iso = s
  else if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?$/.test(s)) iso = s.replace(" ", "T") + "+08:00"
  else if (/^\d{4}-\d\d-\d\d$/.test(s)) iso = s + "T00:00:00+08:00"
  const t = iso ? Date.parse(iso) : NaN
  return isNaN(t) ? undefined : new Date(t).toISOString()
}

export const MimoDesktopPlugin = async ({ client }) => {
  const renewing = new Map()
  const renewed = new Map()

  const save = async (auth) => {
    if (typeof client?.auth?.set !== "function") return
    let why
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, 100 * i))
      try {
        await client.auth.set({ path: { id: ID }, body: auth })
        return
      } catch (e) {
        why = e
      }
    }
    try {
      await client.app?.log?.({ body: { service: ID, level: "error", message: `saving the renewed Xiaomi MiMo sign-in: ${why?.message ?? why}` } })
    } catch {}
  }

  // renew signs the account on again, once at a time per account.
  const renew = (a, keep) => {
    const who = String(a.creds.userId ?? "")
    let r = renewing.get(who)
    if (!r) {
      r = (async () => {
        const s = await session(a.creds, a.creds.base)
        const issued = Date.now()
        const expires = issued + 24 * 60 * 60 * 1000
        const got = { creds: a.creds, cookies: s.cookies, expires, renewed: true }
        renewed.set(who, got)
        if (keep) await save(toAuth(a.creds, s.cookies, issued))
        return got
      })().finally(() => renewing.delete(who))
      renewing.set(who, r)
    }
    return r
  }

  const fresh = async (getAuth, force) => {
    const stored = await getAuth()
    const a = fromAuth(stored)
    if (!a) throw new Error("Xiaomi MiMo: not signed in")
    if (!force && Object.keys(a.cookies).length && a.expires - Date.now() > LEAD_MS) {
      return { creds: a.creds, cookies: a.cookies, expires: a.expires, renewed: false }
    }
    return await renew(a, true)
  }

  const refresh = async (auth) => {
    const a = fromAuth(auth)
    if (!a) return undefined
    const last = renewed.get(String(a.creds.userId ?? ""))
    if (last && last.expires > a.expires && Date.now() < last.expires - LEAD_MS) {
      return { access: JSON.stringify(last.cookies), expires: last.expires }
    }
    try {
      const s = await renew(a, false)
      return { access: JSON.stringify(s.cookies), expires: s.expires }
    } catch (e) {
      if (e instanceof Lapsed) throw expiredSignIn(e.message)
      throw e
    }
  }

  // read asks one of the MiMo server's pages with the session, signing on
  // again once when the server turns it away.
  const read = async (getAuth, path) => {
    let marked = "kept"
    for (let t = 0; ; t++) {
      let s
      try {
        s = await fresh(getAuth, t > 0)
      } catch (e) {
        if (e instanceof Lapsed) throw expiredSignIn()
        throw e
      }
      if (s.renewed) marked = "renewed"
      const res = await fetch(s.creds.base.replace(/\/+$/, "") + path, {
        headers: { Cookie: cookieHeader(s.cookies), "X-Mimo-Source": "mimocode-cli-free", "X-Client-Version": APP_VERSION, "User-Agent": UA },
        signal: AbortSignal.timeout(20_000),
      })
      const text = await res.text()
      let env
      try {
        env = JSON.parse(text)
      } catch {}
      if (res.status === 401 && t === 0) continue
      if (res.status !== 200 || !env || typeof env !== "object") {
        throw Object.assign(new Error(`Xiaomi MiMo ${path}: ${vendorError(text, statusLine(res.status))}`), { signIn: marked })
      }
      if ((env.code ?? 0) !== 0) throw Object.assign(new Error(`Xiaomi MiMo ${path}: code ${env.code} ${env.msg ?? ""}`), { signIn: marked })
      return { data: env.data, signIn: marked }
    }
  }

  const usage = async (getAuth) => {
    let got
    try {
      got = await read(getAuth, "/user/usage")
    } catch (e) {
      return { error: e?.message ?? String(e), signIn: e?.signIn ?? "kept" }
    }
    const use = got.data
    const out = { plan: "Free", signIn: got.signIn }
    const percent = use?.percent
    if (typeof percent === "number" && Number.isFinite(percent)) {
      const w = { name: "7 days", used: Math.max(0, Math.min(100, 100 - percent)), span: 7 * 24 * 3600 }
      const resetAt = use?.resetAt === null || use?.resetAt === undefined || use?.resetAt === "" ? NaN : Number(use.resetAt)
      const at = Number.isFinite(resetAt) && resetAt > 0 ? new Date(resetAt * 1000).toISOString() : serverTime(use?.resetDate)
      if (at) w.resetsAt = at
      out.windows = [w]
    }
    return out
  }

  const loader = async (getAuth) => {
    const a = fromAuth(await getAuth())
    if (!a) return {}
    return {
      baseURL: a.creds.base.replace(/\/+$/, "") + "/route",
      apiKey: "mimo",
      async fetch(input, init = {}) {
        try {
          const req = input instanceof Request ? input : null
          const url = req ? req.url : String(input)
          const method = init.method ?? req?.method ?? "POST"
          let body = init.body ?? (req ? await req.text() : undefined)
          if (body instanceof ArrayBuffer) body = new TextDecoder().decode(body)
          else if (ArrayBuffer.isView(body)) body = new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))
          const normalized = method === "POST" ? normalizeBody(body) : { body, stream: false, model: "" }
          let send = await fresh(getAuth, false)
          const attempt = async (s) => {
            const headers = new Headers(init.headers ?? req?.headers)
            headers.delete("authorization")
            for (const key of ["x-api-key", "host", "content-length", "origin"]) headers.delete(key)
            for (const key of [...headers.keys()]) if (key.startsWith("x-magpie-")) headers.delete(key)
            for (const [k, v] of Object.entries(upstreamHeaders(cookieHeader(s.cookies)))) headers.set(k, v)
            return await fetch(url, { ...init, method, headers, body: normalized.body })
          }
          let res = await attempt(send)
          if (res.status === 401) {
            send = await fresh(getAuth, true)
            res = await attempt(send)
          }
          const type = res.headers.get("content-type") ?? ""
          if (!normalized.stream && res.ok && type.includes("text/event-stream")) {
            return rewrapWithSignIn(await collectChatCompletion(res, normalized.model), send.renewed ? "renewed" : "kept")
          }
          return rewrapWithSignIn(res, send.renewed ? "renewed" : "kept")
        } catch (e) {
          if (e instanceof Lapsed) throw expiredSignIn()
          throw e
        }
      },
    }
  }

  return {
    config: async (config) => {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: "MiMo Desktop",
        npm: "@ai-sdk/openai-compatible",
        api: BASE + "/route",
        ...was,
        models: { ...MODELS, ...(was.models ?? {}) },
      }
    },
    auth: {
      provider: ID,
      usage,
      refreshLead: LEAD_MS,
      refresh,
      loader,
      methods: [
        {
          type: "oauth",
          label: "Xiaomi account",
          authorize: async () => {
            const t = await startSignIn()
            return {
              url: t.url,
              instructions: "Sign in to your Xiaomi account on the page that opens (or scan its QR code with the Xiaomi app). The sign-in finishes here by itself.",
              method: "auto",
              callback: async () => {
                try {
                  const p = await waitPoll(t)
                  const { creds, cookies } = await signedInWith(p, t.device)
                  return { ...toAuth(creds, cookies, Date.now()), type: "success" }
                } catch (e) {
                  return { type: "failed", error: e.message }
                }
              },
            }
          },
        },
      ],
    },
  }
}

export default MimoDesktopPlugin
