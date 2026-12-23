// Mistral's browser sign-in for a Vibe key, as Vibe's own CLI does it
// (mistralai/mistral-vibe, vibe/setup/auth/browser_sign_in.py and
// http_browser_sign_in_gateway.py), ported from magpie's
// internal/provider/mistral_signin.go:
//
//  1. POST console.mistral.ai/api/vibe/sign-in {code_challenge,
//     code_challenge_method: S256} gives a process_id, the sign_in_url the
//     user signs in on in their own browser, the poll_url (under
//     console.mistral.ai/api) and when it expires_at;
//  2. GET poll_url answers {"status":"pending"} until the user has signed
//     in, then "completed" with an exchange_token; "expired", "denied" or
//     "error" (with a message) end it, as a 410 does;
//  3. POST /api/vibe/sign-in/{process_id}/exchange {exchange_token,
//     code_verifier} gives {"api_key": …}. A 403 with error_code 9004 is a
//     workspace that can't make one.
import { createHash, randomBytes } from "node:crypto"

const CONSOLE_API = "https://console.mistral.ai/api"

export function consoleAPI(env = process.env) {
  return (env.VIBE_BRIDGE_CONSOLE || "").trim().replace(/\/+$/, "") || CONSOLE_API
}

export function pkce() {
  const verifier = randomBytes(64).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  return { verifier, challenge }
}

// under reports whether u is at base's origin and under its path, as Vibe
// checks the URLs the console gives back before it opens or asks them.
export function under(u, base) {
  let a, b
  try {
    a = new URL(u)
    b = new URL(base)
  } catch {
    return false
  }
  if (a.username || a.password || a.protocol !== b.protocol || a.host.toLowerCase() !== b.host.toLowerCase()) return false
  const clean = (p) => {
    const out = []
    for (const part of decodeURIComponent(p).split("/")) {
      if (!part || part === ".") continue
      if (part === "..") out.pop()
      else out.push(part)
    }
    return "/" + out.join("/")
  }
  const ap = clean(a.pathname)
  const bp = clean(b.pathname).replace(/\/$/, "")
  return bp === "" || ap === bp || ap.startsWith(bp + "/")
}

async function ask(method, url, body, signal) {
  const res = await fetch(url, {
    method,
    signal,
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text: text.slice(0, 200), retryAfter: retryAfter(res.headers.get("retry-after")) }
}

// retryAfter is a Retry-After header (seconds, or a date) in ms, 0 for none.
function retryAfter(value) {
  const v = String(value ?? "").trim()
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - Date.now()
  return ms > 0 ? ms : 0
}

// slower is the wait after a 429: twice the last one, or as long as Mistral
// asked for, up to SLOWEST. The console takes about 10 requests in 30
// seconds from one address (mistralai/mistral-vibe#1723), which a poll every
// 3 seconds is already at, so the slower pace is kept for the rest of the
// sign-in.
const SLOWEST = 30_000
const slower = (ms, answer) => Math.min(SLOWEST, Math.max(ms * 2, answer.retryAfter))

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms)
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason ?? new Error("aborted")) }, { once: true })
})

// startSignIn asks the console for a sign-in: the page to open, and
// wait(), which polls until the user has signed in there and gives the key.
export async function startSignIn({ env = process.env, pollMs = 3000 } = {}) {
  const api = consoleAPI(env)
  const { verifier, challenge } = pkce()
  let r
  try {
    r = await ask("POST", api + "/vibe/sign-in", { code_challenge: challenge, code_challenge_method: "S256" })
  } catch (error) {
    throw new Error(`couldn't reach Mistral: ${error?.message || error}`)
  }
  const j = r.json || {}
  if (r.status >= 300 || !j.process_id || !j.sign_in_url || !j.poll_url) {
    throw new Error(`Mistral didn't start a sign-in: ${r.status} ${r.text}`)
  }
  if (!under(j.sign_in_url, new URL(api).origin) || !under(j.poll_url, api)) {
    throw new Error("Mistral's sign-in pointed outside console.mistral.ai: it wasn't opened")
  }
  let life = 10 * 60_000
  const until = Date.parse(j.expires_at || "")
  if (Number.isFinite(until)) {
    const d = until - Date.now()
    if (d > 0 && d < 30 * 60_000) life = d
  }
  const wait = async () => {
    const stop = AbortSignal.timeout(life)
    const expired = () => new Error("the sign-in page ran out before you signed in: sign in again")
    let failed = 0
    let every = pollMs
    for (;;) {
      try {
        await sleep(every, stop)
      } catch {
        throw expired()
      }
      let p
      try {
        p = await ask("GET", j.poll_url, null, stop)
      } catch (error) {
        if (stop.aborted) throw expired()
        if (++failed >= 3) throw new Error(`couldn't ask Mistral how the sign-in goes: ${error?.message || error}`)
        continue
      }
      if (p.status === 410) throw expired()
      // asked too often: that says nothing of the sign-in, which goes on
      // until its page runs out (plugins#2854)
      if (p.status === 429) {
        every = slower(every, p)
        continue
      }
      if (p.status >= 300 || !p.json) {
        if (++failed >= 3) throw new Error(`Mistral didn't say how the sign-in goes: ${p.status} ${p.text}`)
        continue
      }
      failed = 0
      switch (p.json.status) {
        case "pending":
          continue
        case "completed":
          if (!p.json.exchange_token) throw new Error("you signed in, but Mistral gave nothing to finish it with: sign in again")
          return exchange(api, j.process_id, p.json.exchange_token, verifier, { every, stop })
        case "expired":
          throw expired()
        case "denied":
          throw new Error("the sign-in was refused on Mistral's page")
        case "error":
          throw new Error(String(p.json.message || "").trim() ? `Mistral: ${String(p.json.message).trim()}` : "Mistral ended the sign-in with an error")
        default:
          throw new Error(`Mistral answered the sign-in in a form this plugin doesn't know: ${p.text}`)
      }
    }
  }
  return { url: j.sign_in_url, wait }
}

async function exchange(api, processId, token, verifier, { every, stop }) {
  let r
  for (;;) {
    try {
      r = await ask("POST", `${api}/vibe/sign-in/${encodeURIComponent(processId)}/exchange`, { exchange_token: token, code_verifier: verifier })
    } catch (error) {
      throw new Error(`couldn't reach Mistral to finish the sign-in: ${error?.message || error}`)
    }
    if (r.status !== 429) break
    // the polls used up the address's requests: the token waits for its turn
    every = slower(every, r)
    try {
      await sleep(every, stop)
    } catch {
      break
    }
  }
  if (r.status === 403 && r.json?.error_code === 9004) {
    throw new Error("this Mistral workspace can't make a Vibe key: sign in again and pick another workspace, or ask its admin")
  }
  if (r.status >= 300) throw new Error(`Mistral didn't finish the sign-in: ${r.status} ${r.text}`)
  const key = String(r.json?.api_key || "").trim()
  if (!key) throw new Error("Mistral finished the sign-in without a key: sign in again")
  return key
}
