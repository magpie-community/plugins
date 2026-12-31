/**
 * opencode-orcaterm-auth
 *
 * OrcaTerm (Tencent Cloud's terminal; 腾讯云遨驰终端) AI reverse proxy: both an
 * OpenCode v1 plugin and a magpie provider plugin.
 *
 * Upstream protocol (reverse-engineered from orcaterm.cloud.tencent.com's
 * frontend bundle, the 2026-10 build):
 *   chat endpoint   POST {ASSISTANT_BASE}/chat?name=<assistant>&mode=<0|1|2>&csrfCode=<skey-hash>
 *                   body: {conversationId, user:{id, setting:{...}}, input:{id, type:"start",
 *                          input:<system prefix + transcript + current turn>, files:[], historyMessages:[]}, stream:true}
 *                   headers: x-seqid + cookie(uin/skey) + the browser-family headers
 *                   response: SSE, one `data: {...}` per line; the text is in content, the
 *                   thinking in reasoningContent
 *   account API     POST https://api.orcaterm.cloud.tencent.com/cgi/api for uin/skey,
 *                   or https://orcaterm.com/cgi/api for the OAuth ot_session cookie.
 *                   body: {action, data}; console cookies also require X-CsrfCode.
 *
 * The outward contract of this file follows magpie's docs exactly:
 *   config / auth{methods, loader, usage} / provider.models / chat.headers
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import {
  OAUTH_BASE,
  createLocalCapture,
  exchangeCode,
  looksLikeAccessToken,
  looksLikeRefreshToken,
  readTokenClaims,
  refreshAccessToken,
  startWechatLogin,
} from "./wechat.mjs"

const PROVIDER = "orcaterm"

// ---- upstream constants (the only place to change them) ---------------------
const ASSISTANT_BASE = "https://lightai.cloud.tencent.com/assistant"
const CAPI_ORIGIN = "https://orcaterm.cloud.tencent.com"
const CAPI_URL = "https://api.orcaterm.cloud.tencent.com/cgi/api"
const WEB_TERMINAL = "https://orcaterm.cloud.tencent.com/terminal"

/** OrcaTerm's built-in assistants (lighthouse/orcaterm/cvm...): which script and tool set runs */
const ASSISTANT = {
  orcaterm: "orcaterm",
  lighthouse: "lighthouse",
}
/** 0=RE_ACT 1=PLAN_ACT 2=AUTO_ACT */
const MODE = { react: 0, planact: 1, autoact: 2 }

/**
 * Upstream model ids (the frontend's bt.* constants, 2026-10 snapshot).
 *
 * `id` is what actually goes into the request body as the model; `name` is only
 * shown in the picker, so it has to match the id — earlier the marketing names
 * on the UI (DeepSeek-V4-Pro, GLM-5.2, Kimi-k2.6) were taken for model names.
 * Those were guessed from interface copy, with nothing behind them, and they
 * don't match what the server actually serves.
 *
 * The context and output caps are estimates too: upstream never publishes a
 * window size for a model.
 */
/**
 * What OrcaTerm actually serves, and what to call it.
 *
 * The desktop client's own table keeps two fields apart, and that is the trap
 * here: `newModelId` is the id sent upstream, `modelName` is the label its
 * picker shows. They are not the same string, and the ids carry a namespace — so
 * the wire id is `TokenHub/glm-5.3` or `Hunyuan3/hy3`, not `glm-5.3`. Sent bare,
 * upstream answers `LLM(glm-5.3) is not loaded`.
 *
 * `id` is what goes on the wire; `name` is what the user reads. Older ids stay in
 * `aliases` so a config written against them keeps resolving.
 *
 * `listed: false` keeps an id resolvable but out of `provider.models`: the README
 * says not to use those, because they answer on the endpoint yet cannot be
 * selected in OrcaTerm's own picker, so calling them goes around the product's
 * interface. They stay only so an existing config does not break.
 */
const MODEL_SPECS = [
  // ---- the picker's current ten, as the 2026-12-30 table labels them -------
  {
    id: "TokenHub/deepseek-v4-pro",
    name: "Deepseek-V4-Pro",
    reasoning: true,
    context: 128000,
    output: 32000,
    tool_call: false,
    aliases: ["Deepseek-V4-Pro", "deepseek-v4-pro", "deepseek-chat-latest", "deepseek-chat", "deepseek", "deepseek-v4"],
  },
  {
    id: "TokenHub/deepseek-v4-flash",
    name: "DeepSeek-V4-Flash",
    reasoning: false,
    context: 128000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["DeepSeek-V4-Flash", "deepseek-v4-flash", "deepseek-flash"],
  },
  {
    id: "TokenHub/deepseek-v4.1-flash",
    name: "DeepSeek-V4.1-Flash",
    reasoning: false,
    context: 128000,
    output: 32000,
    tool_call: false,
    aliases: ["DeepSeek-V4.1-Flash", "deepseek-v4.1-flash"],
  },
  {
    id: "TokenHub/glm-5.3",
    name: "GLM-5.3",
    reasoning: true,
    context: 200000,
    output: 32000,
    tool_call: false,
    aliases: ["GLM-5.3", "glm-5.3", "glm"],
  },
  {
    id: "TokenHub/glm-5.3-flash",
    name: "GLM-5.3-Flash",
    reasoning: false,
    context: 200000,
    output: 32000,
    tool_call: false,
    aliases: ["GLM-5.3-Flash", "glm-5.3-flash"],
  },
  {
    id: "TokenHub/glm-5.2",
    name: "GLM-5.2",
    reasoning: false,
    context: 200000,
    output: 32000,
    tool_call: false,
    listed: false,
    // the older glm-4.7 is the same entry under its previous id
    aliases: ["GLM-5.2", "glm-5.2", "glm-4.7", "bigmodel"],
  },
  {
    id: "TokenHub/kimi-k3",
    name: "Kimi-K3",
    reasoning: false,
    context: 256000,
    output: 32000,
    tool_call: false,
    // the picker used to label this entry "Kimi-k2.6" with id kimi-k2
    aliases: ["Kimi-K3", "kimi-k3", "kimi", "kimi-k2", "kimi-k2.6", "Kimi-k2.6", "moonshot"],
  },
  {
    id: "Hunyuan3/hy4",
    name: "Hy4",
    reasoning: true,
    context: 256000,
    output: 32000,
    tool_call: false,
    // hy4-preview and hy3 are the retired ids; keep them resolving to the
    // current Hunyuan model so old configs don't hang on a removed model.
    aliases: ["Hy4", "hy4", "hy4-preview", "Hy4-preview", "hunyuan4", "Hy3", "hy3", "hy3-preview", "Hy3-preview", "hunyuan", "hunyuan-t1", "hunyuan-3"],
  },
  {
    id: "Hunyuan3/hy4-flash",
    name: "Hy4.1-flash",
    reasoning: true,
    context: 256000,
    output: 32000,
    tool_call: false,
    aliases: ["Hy4.1-flash", "hy4.1-flash", "hy4-flash", "Hy4-flash", "hy4.1", "hunyuan4f"],
  },
  {
    id: "TokenHub/glm-5.4",
    name: "GLM-5.4",
    reasoning: true,
    context: 200000,
    output: 32000,
    tool_call: false,
    aliases: ["GLM-5.4", "glm-5.4"],
  },
  {
    id: "TokenHub/kimi-k3.1-pro",
    name: "Kimi-K3.1-Pro",
    reasoning: true,
    context: 256000,
    output: 32000,
    tool_call: false,
    aliases: ["Kimi-K3.1-Pro", "kimi-k3.1-pro", "kimi-k3.1"],
  },
  {
    id: "TokenHub/minimax-m4",
    name: "Minimax-M4",
    reasoning: true,
    context: 200000,
    output: 32000,
    tool_call: false,
    aliases: ["Minimax-M4", "minimax-m4"],
  },

  // ---- also served, and worth offering ------------------------------------
  {
    id: "glm-4.7-thinking",
    name: "GLM-5.2 Thinking",
    reasoning: true,
    context: 200000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["glm-thinking", "glm-5.2-thinking", "GLM-5.2-Thinking"],
  },
  {
    id: "kimi-k2-thinking",
    name: "Kimi-k2.6 Thinking",
    reasoning: true,
    context: 256000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["kimi-thinking", "Kimi-k2.6-Thinking"],
  },
  {
    id: "kimi-k2.5",
    name: "Kimi-k2.5",
    reasoning: false,
    context: 256000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["Kimi-k2.5"],
  },
  {
    id: "kimi-k2.5-thinking",
    name: "Kimi-k2.5 Thinking",
    reasoning: true,
    context: 256000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["Kimi-k2.5-Thinking"],
  },
  {
    id: "kimi-latest",
    name: "Kimi Latest",
    reasoning: false,
    context: 256000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["Kimi-Latest"],
  },
  {
    id: "hunyuan-turbos",
    name: "Hunyuan-TurboS",
    reasoning: false,
    context: 128000,
    output: 16000,
    tool_call: false,
    listed: false,
    aliases: ["Hunyuan-TurboS", "turbos"],
  },
  {
    id: "qwen3",
    name: "Qwen3",
    reasoning: false,
    context: 128000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["Qwen3", "qwen"],
  },
  {
    id: "deepseek-reasoner",
    name: "DeepSeek Reasoner",
    reasoning: true,
    context: 128000,
    output: 32000,
    tool_call: false,
    listed: false,
    aliases: ["DeepSeek-Reasoner", "deepseek-r1"],
  },
]

function createPacer({ limit = 10, windowMs = 60000, useEnv = true } = {}) {
  /** When each recent chat was sent. */
  const sent = []
  /** No request may go before this time after a 429. */
  let blockedUntil = 0

  // Read at call time, not construction time: the budget is per account and the
  // operator may want to leave room for the desktop client, and the test suite
  // sends far more than ten requests in a row.
  const budget = () => {
    if (!useEnv) return limit
    const n = Number(process.env.ORCATERM_CHAT_RPM)
    return Number.isFinite(n) && n > 0 ? n : limit
  }

  const prune = (now) => {
    while (sent.length && now - sent[0] >= windowMs) sent.shift()
  }

  return {
    async wait(signal) {
      // A test suite (or a script driving the plugin) can turn the pacer off
      // wholesale: it is a courtesy to the account budget, not a correctness rule.
      if (process.env.ORCATERM_NO_PACE) return
      for (;;) {
        if (signal?.aborted) return
        const now = Date.now()
        prune(now)
        if (now < blockedUntil) {
          await sleep(Math.min(blockedUntil - now, 5000), signal)
          continue
        }
        if (sent.length < budget()) {
          sent.push(now)
          return
        }
        // the oldest must fall out of the window before another may go
        const waitFor = Math.max(50, windowMs - (now - sent[0]) + 5)
        await sleep(Math.min(waitFor, 5000), signal)
      }
    },
    /** A 429 came back: hold everything for a window rather than retry into it. */
    penalize(ms = 15000) {
      if (process.env.ORCATERM_NO_PACE) return
      blockedUntil = Math.max(blockedUntil, Date.now() + ms)
    },
    /** How long this pacer is holding requests back (for tests). */
    blockedForTest() {
      return Math.max(0, blockedUntil - Date.now())
    },
    /** How many are counted right now (for tests). */
    size() {
      prune(Date.now())
      return sent.length
    },
  }
}

/**
 * One pacer per account, not one for the whole module.
 *
 * The limit is per account upstream, so a shared instance would make one
 * account's sends — and its 429 cool-down — hold up every other account magpie
 * has signed in. Keyed by `fingerprint(auth)`, which is the same identity the
 * conversation and the account card use.
 */
const pacers = new Map()

function pacerFor(auth) {
  const key = fingerprint(auth)
  let p = pacers.get(key)
  if (!p) {
    // Bound the map the way the session map is bounded. Evict the oldest entry
    // rather than clearing: `clear()` would also drop live cool-downs, handing
    // every account a fresh budget the moment the map filled up.
    if (pacers.size >= 64) {
      const oldest = pacers.keys().next().value
      if (oldest !== undefined) pacers.delete(oldest)
    }
    p = createPacer()
    pacers.set(key, p)
  }
  return p
}

/**
 * Wait `ms`, but stop early if the caller goes away.
 *
 * The abort listener is removed when the timeout wins, so a long-lived signal
 * does not accumulate listeners across waits; and an already-aborted signal
 * resolves at once instead of waiting the full time.
 */
function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal?.addEventListener?.("abort", finish, { once: true })
  })
}

const ALIAS_TO_ID = (() => {
  const m = new Map()
  for (const spec of MODEL_SPECS) {
    m.set(spec.id.toLowerCase(), spec.id)
    for (const a of spec.aliases) m.set(a.toLowerCase(), spec.id)
  }
  return m
})()

// ---- small helpers ----------------------------------------------------------
function uid(prefix = "") {
  return prefix + randomBytes(12).toString("hex")
}

/**
 * The id the web client puts in `input.id` — a plain uuid v4, 36 characters with
 * hyphens (module 73383's `Ub` is uuid v4, bundle 2026-10).
 *
 * This has to match, not merely be unique. Upstream rejected the ids this plugin
 * used to make (`in-` + 24 hex) with `Invalid inputId`, and the bundle shows
 * nothing that registers an input before `/chat`, so upstream is reading the
 * shape of the id itself.
 */
function inputId() {
  return randomUUID()
}

/** Tencent's skey-style csrf: djb2 of the cookie's skey, & 0x7fffffff */
function csrfCode(skey) {
  if (!skey) return ""
  let h = 5381
  for (let i = 0; i < skey.length; i++) h = ((h << 5) + h + skey.charCodeAt(i)) | 0
  return String(h & 0x7fffffff)
}

function parseTicket(raw) {
  const text = String(raw ?? "").trim()
  if (!text) return null
  const out = { uin: "", skey: "", p_skey: "", p_uin: "", raw: "" }

  if (text.includes("=") && text.includes(";")) {
    out.raw = text
    for (const part of text.split(";")) {
      const eq = part.indexOf("=")
      if (eq < 0) continue
      const k = part.slice(0, eq).trim()
      const v = part.slice(eq + 1).trim()
      if (k === "uin" || k === "p_uin") out[k] = v
      else if (k === "skey" || k === "p_skey") out[k] = v
    }
  } else if (text.includes("=")) {
    // a single k=v, or k=v&k=v
    const pairs = text.split(/[&\s]+/)
    const obj = {}
    for (const p of pairs) {
      const eq = p.indexOf("=")
      if (eq > 0) obj[p.slice(0, eq).trim()] = p.slice(eq + 1).trim()
    }
    if (obj.skey || obj.p_skey || obj.uin || obj.p_uin) {
      Object.assign(out, {
        uin: obj.uin || obj.p_uin || "",
        skey: obj.skey || "",
        p_skey: obj.p_skey || obj.skey || "",
        p_uin: obj.p_uin || obj.uin || "",
      })
      out.raw = text
    } else {
      // one value alone: treat it as the skey
      out.skey = text
    }
  } else {
    out.skey = text
  }

  if (!out.skey && out.p_skey) out.skey = out.p_skey
  if (!out.uin && out.p_uin) out.uin = out.p_uin
  if (!out.skey) return null
  if (!out.raw) {
    out.raw = [out.uin && `uin=${out.uin}`, `skey=${out.skey}`].filter(Boolean).join("; ")
  }
  return out
}

/**
 * The cookie header upstream accepts.
 *
 * Measured (2026-10-26, lightai gateway):
 *   - skey alone          → NEED_UIN_AND_SKEY
 *   - p_uin+p_skey alone  → NEED_UIN_AND_SKEY
 *   - uin + skey          → VERIFY_SKEY_UIN_FAILED (it reaches the verify layer;
 *                           fake credentials stop there)
 *   - uin with or without the o prefix → both accepted
 * So uin and skey must be a pair, and both real: no placeholder uin is derived
 * here any more.
 */
function cookieHeader(auth) {
  const t = auth?.ticket
  if (!t?.skey || !t?.uin) return ""
  const parts = [`uin=${t.uin}`, `skey=${t.skey}`]
  if (t.p_skey) parts.push(`p_skey=${t.p_skey}`)
  if (t.p_uin) parts.push(`p_uin=${t.p_uin}`)
  return parts.join("; ")
}

function fingerprint(auth) {
  // Account identity: a WeChat access token carries a userId; a console session
  // is uin + the first 12 characters of skey.
  //
  // The fallback is deliberately a constant, not a slice of the token: a token
  // without a `userId` claim is replaced on every renewal, and keying on its
  // tail would hand that account a brand-new pacer — and a brand-new budget —
  // every two hours. One shared fallback key is the conservative choice.
  const bearer = bearerOf(auth)
  if (bearer) return `wechat:${readTokenClaims(bearer).userId || "unknown"}`
  const t = auth?.ticket
  const uin = t?.uin || t?.p_uin || ""
  return `${uin}:${String(t?.skey ?? "").slice(0, 12)}`
}

/**
 * The WeChat OAuth access token, when this account signed in by scanning.
 *
 * Two credentials can drive upstream and they are not interchangeable:
 *   - `uin` + `skey` — the console session cookie; full account authority.
 *   - a WeChat OAuth access token — a 1024-character JWT, two hours, renewable,
 *     confined to this product. Measured 2026-10-27: it drives /assistant/chat
 *     fine, namespaced model ids included.
 * Recognised by shape, so a pasted token works without any metadata.
 */
function bearerOf(auth) {
  const candidates = [auth?.key, auth?.access, auth?.metadata?.accessToken, auth?.ticket?.raw]
  for (const c of candidates) {
    const s = String(c ?? "").trim()
    if (looksLikeAccessToken(s)) return s
  }
  return ""
}

function baseHeaders(extra = {}) {
  return {
    accept: "text/event-stream",
    "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
    "content-type": "application/json",
    origin: CAPI_ORIGIN,
    referer: `${WEB_TERMINAL}`,
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ...extra,
  }
}

/**
 * magpie's docs: init.body is a JSON string, **or bytes when it isn't UTF-8
 * text**. This folds the shapes (string / Uint8Array / ArrayBuffer / any object
 * that isn't a readable stream) into text.
 */
function bodyToText(body) {
  if (body == null) return ""
  if (typeof body === "string") return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  if (ArrayBuffer.isView(body)) return new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))
  if (typeof body === "object") {
    // URLSearchParams and the like
    if (typeof body.toString === "function" && body.constructor?.name !== "Object") return String(body)
    try {
      return JSON.stringify(body)
    } catch {
      return ""
    }
  }
  return String(body)
}

// ---- model resolution -------------------------------------------------------
function resolveModel(requested) {
  const raw = String(requested ?? "").trim()
  const key = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1).trim() : raw
  // An empty string, or a bare slash ("orcaterm/"), falls back to the default
  // model: an empty model must never be sent upstream
  if (!key) return MODEL_SPECS[0].id
  const hit = ALIAS_TO_ID.get(key.toLowerCase())
  if (hit) return hit
  // so a model upstream adds later doesn't 404: pass it through as given
  return key
}


// ---- request body: OpenAI Chat Completions → OrcaTerm assistant -------------
/**
 * OrcaTerm's assistant only takes "one user message + a list of history
 * messages"; it has no system field. So OpenAI's messages are squeezed into:
 *   - system/developer joined together at the head of input.input (marked, so
 *     the model can tell them apart)
 *   - earlier turns become a transcript in input.input; historyMessages stays empty
 *   - assistant.tool_calls / tool results degrade into plain text turns
 */
function toUpstreamBody(body, { conversationId, userId }) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const systems = []
  const turns = []

  const textOf = (content) => {
    if (typeof content === "string") return content
    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === "string") return part
          if (part?.type === "text") return part.text ?? ""
          if (part?.type === "image_url") return "[image]"
          return ""
        })
        .filter(Boolean)
        .join("\n")
    }
    return ""
  }

  for (const msg of messages) {
    const role = msg?.role ?? "user"
    if (role === "system" || role === "developer") {
      const t = textOf(msg.content).trim()
      if (t) systems.push(t)
      continue
    }
    if (role === "tool") {
      const t = textOf(msg.content).trim()
      if (t) turns.push({ role: "user", content: `[tool result ${msg.tool_call_id ?? ""}]\n${t}` })
      continue
    }
    if (role === "assistant") {
      // An earlier reply the agent kept in the envelope's shape goes up as its
      // answer: sent back as the assistant's own turn, the model took it as
      // the format to answer in (#564). `_raw` carries an already-unwrapped
      // broken tool call on the plugin's own retry turn so answerOf doesn't
      // strip the very payload we are asking the model to fix.
      const raw = textOf(msg.content)
      const t = (msg._raw ? raw : answerOf(raw)).trim()
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      if (t) turns.push({ role: "assistant", content: t })
      // In the shape the tool instruction asks for: the model writes its calls
      // the way it sees its past ones, and `[called tool]\nname(args)` taught it
      // a shape that went out to the agent as text (aaron0x10, 0.1.9).
      if (calls.length) turns.push({ role: "assistant", content: callText(calls) })
      continue
    }
    const t = textOf(msg.content)
    turns.push({ role: "user", content: t })
  }

  const lastUser = (() => {
    for (let i = turns.length - 1; i >= 0; i--) if (turns[i].role === "user") return i
    return -1
  })()

  let inputText = ""
  const history = []
  if (lastUser === -1) {
    // all assistant / empty: use the last turn as the input
    inputText = turns.length ? turns[turns.length - 1].content : ""
    history.push(...turns.slice(0, -1))
  } else {
    inputText = turns[lastUser].content
    history.push(...turns.slice(0, lastUser))
    // Only what came before the last user turn is context. An assistant turn
    // after it is the reply the caller wants continued, not something to put in
    // front of the question.
  }

  // Nothing goes up as `historyMessages`, and the conversation id can't carry the
  // thread either: magpie hands every request a fresh `sessionID`
  // (`magpie-<random>`, measured 2026-10-27 — four requests, four ids), so each
  // turn would otherwise reach upstream as a new conversation and the assistant
  // would forget everything said before it.
  //
  // What magpie does give is the whole message list every time, so the earlier
  // turns travel in the text as a transcript — the one thing a stateless gateway
  // can rely on.
  //
  // (`historyMessages` itself was tried: an entry's kind is in `type`, not
  // `role`, and with the wrong field upstream fails inside its own handler with
  // "[type] is not a function". With the right field it is accepted but the text
  // comes back echoed into the answer, so the transcript is better.)
  const historyMessages = []

  const transcript = history
    .filter((t) => (t.content ?? "").trim())
    .map((t) => (t.role === "assistant" ? `assistant: ${t.content.trim()}` : `user: ${t.content.trim()}`))
  const transcriptPrefix = transcript.length
    ? `[earlier in this conversation]\n${transcript.join("\n")}\n[end of earlier conversation]\n\n`
    : ""

  // Tool traffic has to survive too: with no history on the wire, a tool's
  // result is invisible upstream, and dropping it silently loses what the tool
  // found. It is already part of `transcript`; this keeps it visible when it
  // fell outside it.
  const toolNotes = history
    .filter((t) => (t.content ?? "").trim() && /\[tool result|^\{"tool_calls":/.test(t.content))
    .map((t) => t.content.trim())
    .filter((note) => !transcriptPrefix.includes(note))
  const toolPrefix = toolNotes.length ? `${toolNotes.join("\n")}\n\n` : ""

  // The agent's tools travel as instructions: the chat takes none (see
  // `tools: []` below), and an agent that gets no call back ends its task.
  const spec = toolsOf(body)
  if (spec) systems.push(toolInstruction(spec))
  const prefix = systems.length
    ? `[system instructions, higher priority than the conversation]\n${systems.join("\n\n")}\n[end of system instructions]\n\n`
    : ""

  // Upstream requires input.content to be non-empty: an empty messages list or
  // a null content can't go up blank
  let content = prefix + transcriptPrefix + toolPrefix + inputText
  if (!content.trim()) {
    content = prefix
      ? `${prefix}(no content was given; ask briefly what is needed)`
      : "(no content was given; ask briefly what is needed)"
  }

  return {
    conversationId,
    user: {
      id: userId,
      setting: {
        model: null, // filled in by the caller
        enableThinking: false,
        language: "zh",
        multimodal: false,
        // Turn off upstream's own tools and MCP so this request is a plain
        // question and answer.
        //
        // Note: these fields mean "give it no tools", not "forbid it to act".
        // The assistant runs in RE_ACT mode, so upstream may still decide by
        // itself to call a built-in ability (running a command on the user's
        // server, say). That can't be confirmed from this plugin's side, so:
        //   - declare no tools and approve none;
        //   - hideToolMessage: false — if it does call one, the trace shows up
        //     in the reply where the user can see it, instead of being quietly
        //     hidden.
        tools: [],
        mcpServers: [],
        uiServers: [],
        approvedTools: [],
        approvedMCPTools: [],
        hideToolMessage: false,
        isNormalToolMessageIgnored: false,
      },
    },
    // The web client's own shape for a first turn: `type: "start"` and the text
    // in `input.input` — not `content`, and not an invented `in-…` id.
    input: {
      id: inputId(),
      type: "start",
      input: content,
      files: [],
      historyMessages,
    },
    stream: true,
  }
}

// ---- SSE parsing: upstream data lines → delta {content, reasoning} ----------
/**
 * Cut complete lines out of the buffer.
 * SSE allows \r\n, \n and \r line ends, and all three are handled here.
 * Returns [lines, rest]; rest is the tail that hasn't seen a line end yet.
 */
function takeSseLines(buf) {
  const lines = []
  let i = 0
  let start = 0
  while (i < buf.length) {
    const ch = buf[i]
    if (ch === "\n") {
      lines.push(buf.slice(start, i))
      i += 1
      start = i
    } else if (ch === "\r") {
      lines.push(buf.slice(start, i))
      i += buf[i + 1] === "\n" ? 2 : 1
      start = i
    } else {
      i += 1
    }
  }
  return [lines, buf.slice(start)]
}

function parseSseLine(line) {
  const trimmed = line.trim()
  if (!trimmed) return null
  if (!trimmed.startsWith("data:")) return null
  const payload = trimmed.slice(5).trim()
  if (!payload) return null
  if (payload === "[DONE]") return { done: true }
  if (payload.startsWith("[ERROR]")) {
    return { error: payload.replace(/^\[ERROR\]:?\s*/, "") || "the upstream returned an error" }
  }
  if (payload.startsWith("[ABORTED]")) return { done: true }
  try {
    const obj = JSON.parse(payload)
    // both wrappers have been seen: a bare object, and {data: {...}}
    const d = obj?.data && typeof obj.data === "object" ? obj.data : obj
    const content = typeof d?.content === "string" ? d.content : ""
    const reasoning =
      typeof d?.reasoningContent === "string"
        ? d.reasoningContent
        : typeof d?.reasoning === "string"
          ? d.reasoning
          : ""
    const full =
      typeof d?.fullContent === "string" ? d.fullContent : undefined
    return { content, reasoning, full, raw: d }
  } catch {
    return null
  }
}

/**
 * `fullContent` is the whole text so far, turned into the delta this frame
 * should send.
 *
 * Two cases:
 *   - it continues on top of what was sent (same prefix) → the difference is
 *     the delta;
 *   - it rewrote what came before (different prefix) → the difference means
 *     nothing, so send the whole thing again and let the client see the
 *     complete new text, instead of gluing two halves into garbage.
 *     The earlier implementation only did slice(sent.length), so "xyzw" after
 *     "abc" came out as "w".
 */
function fullToDelta(full, sent) {
  if (full === sent) return ""
  if (full.startsWith(sent)) return full.slice(sent.length)
  return full
}
/**
 * The trailing action envelope, cut out of an answer that already arrived.
 *
 * Upstream sometimes puts the prose first and the envelope after it, in one
 * answer: some prose followed by a ```` ```json ```` fenced
 * `{"action": "completion", "taskCompletion": "…"}`. A streaming reader sees the
 * prose go by before there is any envelope to recognise, so the envelope is
 * removed from the tail instead.
 *
 * The opening is matched leniently — `{"action"`, `{" action"`, and a fence in
 * front of it — because the assistant formats its own JSON and does not always
 * write it the same way.
 */
/** An empty review envelope: protocol bookkeeping with only action/ph_* keys. */
function isEmptyActionEnvelope(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false
  if (obj.action !== "review") return false
  const keys = Object.keys(obj)
  return keys.some((k) => k.startsWith("ph_")) && keys.every((k) => k === "action" || k.startsWith("ph_"))
}

function stripTrailingEnvelope(text) {
  const raw = String(text ?? "")
  const unfenced1 = raw.trimEnd().replace(/\s*```$/, "").trimEnd()
  const unfenced2 = unfenced1.replace(/\s*```$/, "").trimEnd()
  if (!unfenced1.endsWith("}") && !unfenced2.endsWith("}")) return raw
  const opening = /\{\s*"action"\s*:/gi
  const starts = Array.from(raw.matchAll(opening), (m) => m.index)
  if (!starts.length) return raw
  let lastFieldAt = -1
  const fieldRe = /"(?:taskCompletion|question)"\s{0,8}:\s{0,8}"/gi
  for (const m of raw.matchAll(fieldRe)) lastFieldAt = m.index
  // from the last candidate backwards: the first one whose tail parses wins
  for (let k = starts.length - 1; k >= 0; k--) {
    const startAt = starts[k]
    // a fence in front of the object belongs to it, not to the prose
    const idx = fenceStartBefore(raw, startAt)
    if (unfenced1.endsWith("}") && startAt < unfenced1.length && objectEnd(unfenced1, startAt) === unfenced1.length - 1) {
      const tail = unfenced1.slice(startAt).trimStart()
      try {
        const obj = JSON.parse(tail)
        const emptyReview = isEmptyActionEnvelope(obj)
        if ((isActionEnvelope(obj) || emptyReview) && (raw.slice(0, idx).trim() || emptyReview)) {
          if (emptyReview && !isActionEnvelope(obj)) return raw.slice(0, idx).replace(/\s+$/, "")
          return proseWithTrailingEnvelope(raw.slice(0, idx), tail)
        }
        continue
      } catch {
        /* fall through to loose check */
      }
    }
    if (lastFieldAt > startAt) {
      const tail = raw
        .slice(startAt)
        .trim()
        .replace(/\s*```$/, "")
        .trim()
      // not JSON from here: it is still the envelope when its answer was
      // written with bare line breaks or quotes (#564); else try an earlier
      // opening
      if (looseEnvelopeAnswer(tail) !== null && raw.slice(0, idx).trim()) {
        return proseWithTrailingEnvelope(raw.slice(0, idx), tail)
      }
    }
  }
  return raw
}

/**
 * What a reply leaves when a trailing envelope is taken off it: the prose, and,
 * when the envelope is an ask, the question it asks.
 *
 * A completion's envelope is the model's own bookkeeping for the prose in front
 * of it, and is dropped, as it always was. An ask's is not bookkeeping: the
 * question is what the user has to answer, and dropping it left the user with
 * prose and no way to reply (found in review).
 */
function proseWithTrailingEnvelope(prose, tail) {
  let asked = null
  try {
    const obj = JSON.parse(tail)
    asked = isActionEnvelope(obj) ? askAnswer(obj) : null
  } catch {
    if (/^\{\s*"action"\s*:\s*"ask"\s*,/i.test(tail)) asked = looseEnvelopeAnswer(tail)
  }
  if (!asked) return prose
  return prose.endsWith("\n") ? prose + asked : `${prose}\n${asked}`
}

/**
 * The answer arrives wrapped in the assistant's own action envelope, not as
 * plain prose:
 *
 *   {"action": "completion", "ph_1": "--", "taskCompletion": "…the answer…"}
 *
 * The web client parses that object (`parseJson`, module 72825) and shows
 * `taskCompletion`; it also `JSON.parse`s tool-call and review actions the same
 * way. Passed on raw, the extension or agent behind magpie shows the whole
 * object as the reply, braces and all — which is what happened before this.
 *
 * Two jobs, then:
 *   - `taskCompletion` is the answer, so that is what comes out;
 *   - every other action (`review`, tool traffic) is not prose an OpenAI client
 *     can use; a `tool` payload is an error the gateway can fail over on
 *     (TOOL_ENVELOPE below), and anything else is kept as written rather than
 *     invented into prose.
 *
 * A reply that is not an envelope at all is returned untouched: the model may
 * well answer with braces of its own.
 */
function unwrapAnswer(text) {
  const raw = String(text ?? "")
  // The assistant sometimes fences the envelope the way it fences code, so the
  // fence comes off first — `parseJson` in the web client strips ```` ```json ````
  // the same way before parsing.
  const s = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim()
  if (!s.startsWith("{")) return raw
  let obj
  try {
    obj = JSON.parse(s)
  } catch {
    // still arriving, or the model wrote braces that don't parse: leave it be
    return raw
  }
  // Key lookup is case-insensitive, the same way `isActionEnvelope` treats the
  // verb: the assistant writes its own JSON and does not always keep the case.
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return raw
  const action = obj.action ?? obj.Action
  if (typeof action !== "string") return raw
  const completion = obj.taskCompletion ?? obj.TaskCompletion
  if (typeof completion === "string") return completion
  // An ask carries its answer in `question`, with the choices the client shows
  // under it. Only `taskCompletion` was read here, so the whole object went out
  // as the reply. Only an `ask` is read this way: another action's `question` is
  // a note rather than an answer, and taking it for one would turn a reply into
  // half of itself.
  if (action.toLowerCase() !== "ask") return raw
  return askAnswer(obj) ?? raw
}

/** JSON string escapes, for reading the envelope's answer as it arrives. */
const JSON_ESCAPES = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }

/**
 * How much of a plain reply is held back so an envelope appended after the
 * prose is still recognised. Big enough for `{"action": …` to appear, small
 * enough that a reply starting to stream is not visibly delayed.
 */
const ENVELOPE_TAIL = 48

// ---- a tool call the model wrote into its text -------------------------------
// The request goes up with no tools at all (`tools: []`, see toUpstreamBody), yet
// the models behind the assistant write calls into the text anyway: DeepSeek's
// `<｜｜DSML｜｜ invoke name="…">` blocks, and the `<tool_call>` shape the other
// providers' packages already read. Nothing here can run one, so a block that
// reaches the client is not an answer — it is the raw protocol, which the agent
// reads as prose and the user sees as garbage (measured 2026-11-11: three turns
// of `auto/deepseek-v4.1-flash` via orcaterm, one of them 2477 characters).
//
// So the answer is cut at the first opening tag and the turn ends as an error,
// the same way trae (plugins#38) and qoder (plugins#132) treat a call that
// cannot be honoured: a 200 with the block as text is something nothing can fail
// over on.
//
// What magpie can do with that error depends on when it arrives, which is worth
// knowing before choosing this over sending the block on: the gateway holds a
// stream for another account only until the first content has gone out. A reply
// that opens with the call therefore fails over; one that streamed prose first
// reaches the agent as a mid-stream error, with no failover at all, and the same
// prompt tends to produce the same call on the next account too.
const TEXT_CALL_TAG_OPEN = new RegExp(
  [
    // DeepSeek's, with the bars on each side counted once or twice (the
    // observed reply wrote <｜｜DSML｜｜).
    String.raw`<\s*\/?\s*[|｜][\s|｜]*DSML[\s|｜]*`,
    // <tool_call> and <toolcall>. `<tool_call_id>` is not one: `_` is a word
    // character, so the boundary fails there.
    String.raw`<tool_?call\b`,
    String.raw`<function_calls>`,
    String.raw`<function=\w`,
    String.raw`<antml:function_calls>`,
    String.raw`<antml:invoke\s+name\s*=`,
  ].join("|"),
  "i",
)

const TEXT_CALL_MID_LINE_OPEN = new RegExp(
  [
    TEXT_CALL_TAG_OPEN.source,
    String.raw`(?<=\n)[ \t]*\{\s*"tool_calls"\s*:\s*\[\s*\{`,
  ].join("|"),
  "i",
)

const TEXT_CALL_OPEN = new RegExp(
  [
    TEXT_CALL_TAG_OPEN.source,
    // plugins#1114: OpenAI's own wire shape written as text,
    // {"tool_calls":[{…}]}, on a line of its own. The match starts at the
    // line's "{" (or its indent), so the line break before it stays prose.
    String.raw`(?<=^|\n)[ \t]*\{\s*"tool_calls"\s*:\s*\[\s*\{`,
  ].join("|"),
  "i",
)

/**
 * Where the first text-form tool call begins in `s`, or -1.
 *
 * `s` is what has arrived, and while the reply is still streaming that is the
 * reply minus its tail, so it can end on any character. A match ending exactly
 * there is not trusted: `<tool_call` is what `<tool_calls>` looks like on its
 * way in, and `\b` fires at the end of any string, so latching on one would cut
 * an answer that merely mentions the tag. A tag with text after it is one; at
 * `final` the text as it stands is all there will be, and an opener the stream
 * ended inside is a call cut short rather than prose.
 */
function textCallAt(s, final = false) {
  const m = s.match(TEXT_CALL_OPEN)
  if (!m) return -1
  return final || m.index + m[0].length < s.length ? m.index : -1
}

/**
 * Whether `s` ends inside a code fence or inline code: a tag there is being
 * shown, not written. The rule is trae's (packages/trae), so a client that
 * quotes a file, a log or a page about the format is not answered with an error.
 */
function quoted(s) {
  if ((s.match(/```/g)?.length ?? 0) % 2) return true
  const line = s.slice(s.lastIndexOf("\n") + 1).replace(/```/g, "")
  return (line.match(/`/g)?.length ?? 0) % 2 === 1
}

/** Where a call begins in a reply whose text is all here, or -1 when it is prose. */
function textCallIn(s) {
  const at = textCallAt(s, true)
  return at >= 0 && !quoted(s.slice(0, at)) ? at : -1
}

/**
 * The openers as literal text, for the one thing a regex can't answer while the
 * reply is still arriving: whether the `<` that just came in is the start of one.
 * Every opener begins with `<`, so a tail running from the last `<` that is a
 * prefix of any of these is held back rather than sent. Without that, the two
 * bars opening a DSML tag go out and the block behind it is cut off halfway:
 * the turn then reads as prose that stops mid-tag, the worst of both.
 */
const TEXT_CALL_MARKS = [
  "<|DSML|",
  "<\uFF5CDSML\uFF5C",
  "<||DSML||",
  "<\uFF5C\uFF5CDSML\uFF5C\uFF5C",
  "</|DSML|",
  "</\uFF5CDSML\uFF5C",
  "</||DSML||",
  "</\uFF5C\uFF5CDSML\uFF5C\uFF5C",
  "<tool_call",
  "<toolcall",
  "<function_calls>",
  "<function=",
  "<antml:function_calls>",
  "<antml:invoke ",
]

/**
 * How much of the tail from the last `<` has to be held back because it may be
 * the start of an opener: `-1` when the tail can go out as it stands.
 *
 * Two cases. The tail can still grow into one (a prefix of a mark: `<`, `<|`,
 * `<tool_cal`), or it already is one with nothing after it yet -- a DSML opener
 * whose trailing blanks take the space, so there is no settled match and sending
 * it would put the opener itself out as prose.
 */
function textCallHold(s) {
  const line = s.lastIndexOf("\n") + 1
  const json = jsonCallHold(s.slice(line)) ? line : -1
  const at = s.lastIndexOf("<")
  if (at < 0) return json
  const tail = s.slice(at)
  const low = tail.toLowerCase()
  const tag = textCallAt(tail, true) === 0 || TEXT_CALL_MARKS.some((m) => m.toLowerCase().startsWith(low)) ? at : -1
  return json >= 0 && (tag < 0 || json < tag) ? json : tag
}

/**
 * Whether a last line may still grow into {"tool_calls":[{ (plugins#1114).
 * A line of indent alone is held too, so the indent before such a call
 * isn't sent ahead of it; the next character settles it.
 */
function jsonCallHold(line) {
  const bare = line.replace(/\s+/g, "")
  return line !== "" && '{"tool_calls":[{'.startsWith(bare)
}

/** A call the model wrote as text, with nothing left to send. */
const TEXT_CALL =
  "the model wrote a tool call as text; OrcaTerm was sent no tools, so it can't be run, and it is not sent on as the answer"

/** A tool action envelope the model answered with, with nothing left to send.
 *
 * The assistant behind OrcaTerm has tools of its own, and a prompt that makes
 * it act (an agent turn asking for a command, a file, a page) is answered with
 * the envelope its own client runs tools from:
 *
 *   {"action": "review", "ph_1": "--", "tool": {"type": "mcp", …}}
 *
 * The `tool` it asks for is that assistant's own protocol — an MCP call its
 * terminal runs — not a call to a tool this request declared (those travel as
 * instructions in the prompt, see above), so nothing here can run it, and the
 * object is not an answer an OpenAI client can use either — measured
 * 2026-11-19: glm-5.3 answered a whole pi agent turn as exactly that envelope,
 * and it reached the agent as text with a 200, which nothing could fail over
 * on. The reply is held (an envelope never streams before it is whole) and the
 * turn ends as an error instead, the same treatment as TEXT_CALL above.
 */
const TOOL_ENVELOPE =
  "the model answered with a tool action envelope (a review with a tool payload); that is OrcaTerm's own client protocol, not a call to a tool this request declared, so it can't be run, and it is not sent on as the answer"

// ---- the agent's tools, over the prompt ---------------------------------------
// OrcaTerm's chat takes no tool definitions (`tools: []`, see toUpstreamBody), but
// an agent such as Codex works only through its tools: a turn that brings back no
// call ends the agent's task. So when the request declares tools, they travel as
// instructions in the prompt, and a call the model writes back in the instructed
// shape, on lines of its own, is lifted out of the text and handed to the agent
// as a real tool call (catpaw does the same, catpaw 0.2.8).
//
// aaron0x10 (on X, 0.1.9): with Codex, a turn ended on text like
// `…/Desktop/aaron/arunbot","yield_time_ms":30000})`. That is a call, written
// `exec_command({…})` in the very shape this plugin used to show the agent's past
// calls in (`[called tool]\nname(args)`), which nothing read back: it went out as
// the answer, finish_reason stop, and Codex stopped. Past calls are now shown in
// the instructed shape, and both shapes are read as calls.

/** {mode, name} of an OpenAI or Anthropic tool_choice. */
function normalizeToolChoice(toolChoice) {
  if (toolChoice === undefined || toolChoice === null) return { mode: "auto" }
  if (typeof toolChoice === "string") {
    if (toolChoice === "none") return { mode: "none" }
    if (toolChoice === "required" || toolChoice === "any") return { mode: "required" }
    return { mode: "auto" }
  }
  if (typeof toolChoice === "object") {
    const type = toolChoice.type || "auto"
    if (type === "none") return { mode: "none" }
    if (type === "required" || type === "any") return { mode: "required" }
    if (type === "tool" || type === "function") {
      const name = toolChoice.name || toolChoice.function?.name || ""
      return name ? { mode: "named", name } : { mode: "required" }
    }
  }
  return { mode: "auto" }
}

function toolNameOf(tool) {
  return tool?.function?.name || tool?.name || ""
}

function toolParamsOf(tool) {
  return tool?.function?.parameters || tool?.input_schema || tool?.parameters || {}
}

/**
 * The tools a request lets the model call, or null when there are none to call:
 * no tools declared, or tool_choice "none".
 */
function toolsOf(body) {
  const tools = Array.isArray(body?.tools) ? body.tools.filter((t) => toolNameOf(t)) : []
  if (!tools.length) return null
  const toolChoice = body?.tool_choice
  if (normalizeToolChoice(toolChoice).mode === "none") return null
  return { tools, toolChoice }
}

function summarizeTool(tool) {
  const schema = toolParamsOf(tool)
  const props = schema?.properties && typeof schema.properties === "object" ? schema.properties : {}
  const required = new Set(Array.isArray(schema?.required) ? schema.required : [])
  const names = Object.keys(props).slice(0, 16)
  const params = names.length
    ? `args: ${names.map((n) => `${n}: ${props[n]?.type ?? "?"}${required.has(n) ? "*" : ""}`).join(", ")}`
    : "args: object"
  const desc = String(tool?.function?.description || tool?.description || "").replace(/\s+/g, " ").trim()
  return `- ${toolNameOf(tool)}: ${desc ? desc.slice(0, 160) : "No description"} (${params})`
}

/** The shape a call is asked for in, and shown in for the calls already made. */
const CALL_SHAPE = '{"tool_calls":[{"name":"ToolName","arguments":{"arg":"value"}}]}'

function toolInstruction({ tools, toolChoice }) {
  const choice = normalizeToolChoice(toolChoice)
  const lines = [
    "You can call the tools listed below. They are not yours to run: the caller runs a call and sends back its result.",
    "To call tools, write exactly one JSON object on a line of its own, in this shape, and nothing after it:",
    CALL_SHAPE,
    "Several calls go in the one tool_calls array. Required arguments are marked with *.",
    "Never say that you ran, read, searched or changed anything unless you called a tool for it and saw its result.",
  ]
  if (choice.mode === "required") lines.push("This turn must call a tool.")
  else if (choice.mode === "named") lines.push(`This turn must call the tool "${choice.name}", and only that tool.`)
  else lines.push("When no tool is needed, answer normally.")
  lines.push("Available tools:", ...tools.map(summarizeTool))
  return lines.join("\n")
}

/** A past call in the instructed shape, so the model copies that and nothing else. */
function callText(calls) {
  return JSON.stringify({
    tool_calls: calls.map((c) => {
      const name = c?.function?.name || c?.name || "tool"
      const args = c?.function?.arguments ?? c?.arguments ?? "{}"
      const parsed = typeof args === "string" ? (parseJsonLoose(args) ?? args) : args
      return { name, arguments: parsed }
    }),
  })
}

const parseJsonLoose = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// A model can write a long command with its line breaks or tabs bare inside a
// string; JSON.parse refuses that. Only control characters inside string
// literals are escaped, and only after a strict parse failed.
function repairJsonControlChars(text) {
  let out = ""
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString && ch === "\\") {
      out += ch + (text[i + 1] ?? "")
      i++
      continue
    }
    if (ch === '"') inString = !inString
    if (inString && (ch === "\n" || ch === "\r" || ch === "\t")) {
      out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : "\\t"
      continue
    }
    out += ch
  }
  return parseJsonLoose(out)
}

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v)

const parsePayload = (text) => parseJsonLoose(text) ?? repairJsonControlChars(text)

// ---- a call the model wrote almost right (plugins#2788, catpaw 0.2.10) -------
//
// Models behind prompt-based tool calling sometimes write the instructed
// {"tool_calls":[…]} slightly wrong: a bracket too many or too few, a call tag
// around it or a cut-off piece of one after it, or a backslash JSON has no
// escape for (grep "\d+"). JSON.parse refuses those, and the call went to the
// agent as text with finish_reason stop: the agent ran nothing. repairJson
// mends just those, within bounds, and a mended call is taken only when it
// parses, names a declared tool, has an object for its arguments written by
// the model (no {} for missing ones) and every required argument. It never
// adds a value: a reply cut inside a string, after a key or comma, or inside
// the arguments is not closed.

const CALL_TAG = /^<\|?\/?[^<>\s]{0,48}>/
const isCallTag = (tag) => /tool|function/i.test(tag)
// What may follow a call's closing bracket and still leave it a call:
// closing tags or the cut-off rest of one (</tool_ca, call>), brackets too
// many, a fence's end. Each piece reads one way only, so a tail that isn't
// junk fails at once, however long.
const TAIL_JUNK = /^(?:\s|<[^<>\s]{0,48}>|<[^<>\s]{0,48}$|[^<>\s\]}`]{1,48}>|[\]}]|```)*$/
// A line with nothing but a call's closing tag, or the start of one where
// the reply ends: </longcat_tool_call>, <|tool_call_end|>, </tool_ca
const CLOSING_TAG = /^<(?:\/[^<>\s]{1,48}|\|[^<>\s]{0,40}end[^<>\s]{0,8})>?$/i
const closingTagLine = (line) =>
  line.length > 0 && line.length <= 160 && isCallTag(line) && line.split(/(?=<)/).every((t) => CLOSING_TAG.test(t.trim()))
// A line still too short to tell from a tag's start.
const tagSoFar = (line) => /^<\|?\/?[^<>\s]{0,48}$/.test(line)
// Mended brackets in one call at most: a model's slip, not a rewrite.
const MAX_BRACKET_FIXES = 6

/** The call tags and fence that open text, skipped: where its JSON starts. */
function payloadStart(text) {
  let s = String(text ?? "").trim()
  const fence = s.match(/^```(?:json)?[ \t]*\n?/i)
  if (fence) s = s.slice(fence[0].length).trimStart()
  let tagged = false
  for (let tag; (tag = s.match(CALL_TAG)) && isCallTag(tag[0]); tagged = true) s = s.slice(tag[0].length).trimStart()
  return { s, tagged }
}

/**
 * The tool-call JSON in text, mended: `{value, closed}` (closed: brackets
 * were added where the text ended), `{cut: true}` for a text that ends inside
 * a value, or `null`. `dropStray`: a closing bracket that doesn't close what
 * is open is dropped, else the brackets it skips are closed before it (both
 * are tried).
 */
function repairJson(text, dropStray) {
  const { s, tagged } = payloadStart(text)
  if (tagged && s === "") return { cut: true }
  if (s[0] !== "{" && s[0] !== "[") return null
  let out = ""
  const stack = []
  let inString = false
  let fixes = 0
  let i = 0
  let closed = false
  for (; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      if (ch === "\\") {
        const n = s[i + 1]
        if (n === undefined) return { cut: true }
        if ('"\\/bfnrt'.includes(n)) {
          out += ch + n
          i++
        } else if (n === "u" && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
          out += s.slice(i, i + 6)
          i += 5
        } else out += "\\\\" // a backslash JSON has no escape for stands for itself
        continue
      }
      if (ch === '"') inString = false
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
        continue
      }
      out += ch
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]")
      out += ch
      continue
    }
    if (ch === "}" || ch === "]") {
      if (stack.at(-1) !== ch) {
        if (++fixes > MAX_BRACKET_FIXES) return null
        const under = stack.lastIndexOf(ch)
        if (dropStray || under === -1) continue
        while (stack.length > under + 1) out += stack.pop()
      }
      stack.pop()
      out += ch
      if (!stack.length) {
        closed = true
        break
      }
      continue
    }
    // A tag or a fence where the JSON should go on: the call ended there,
    // its brackets left open.
    if ((ch === "<" || ch === "`") && TAIL_JUNK.test(s.slice(i))) break
    out += ch
  }
  if (inString) return { cut: true }
  if (closed) {
    if (!TAIL_JUNK.test(s.slice(i + 1))) return null
    const value = parseJsonLoose(out)
    return value == null ? null : { value, closed: false }
  }
  // Still open where the text ends: closed only after a whole value, and only
  // where every call's arguments are whole already. A text cut inside the
  // arguments ("command":["rm","-rf","/tmp/a" of a longer list) closed there
  // would run another command than the one the model was writing.
  const callDepth = s[0] === "[" ? 2 : /^\{\s*"(?:tool_calls|tool_uses)"/.test(s) ? 3 : 1
  if (!/(?:["}\]\d]|true|false|null)\s*$/.test(out) || stack.length > callDepth || fixes + stack.length > MAX_BRACKET_FIXES) {
    return { cut: true }
  }
  const value = parseJsonLoose(out + stack.reverse().join(""))
  return value == null ? { cut: true } : { value, closed: true }
}

/**
 * Whether text is a tool call the model meant to write: the instructed
 * `{"tool_calls":…}` (or `{"tool_uses":…}`), an object after a call tag, or a
 * bare `{"name": a declared tool, "arguments": …}`. Such a text that can't be
 * read is never the answer (`callsOfBody`).
 */
function meantAsCall(text, tools) {
  const { s, tagged } = payloadStart(text)
  if (tagged && (s === "" || s.startsWith("{"))) return true
  if (/^\{\s*"(?:tool_calls|tool_uses)"\s*:/.test(s)) return true
  const bare = s.match(/^\{\s*"name"\s*:\s*"([^"\\]{1,128})"\s*,\s*"arguments"\s*:/)
  return !!bare && Array.isArray(tools) && !!resolveToolName(bare[1], tools)
}

/**
 * A payload's text → its calls, read as it is first and mended when that
 * fails. `broken`, when no call could be read from a text meant as one
 * (`meantAsCall`): `"cut"` for one that ends before it is whole,
 * `"unreadable"` for one that is whole and still can't be read, or that reads
 * only mended and then not as a call it may make.
 */
function callsOfBody(body, spec, strict = false) {
  const parsed = parsePayload(body)
  if (parsed) return { calls: callsOfPayload(parsed, spec, strict), broken: null }
  let cut = false
  for (const dropStray of [true, false]) {
    const mended = repairJson(body, dropStray)
    if (!mended) continue
    if (mended.cut || mended.closed) cut = true
    if (!mended.value) continue
    // Mended, a call is held to its tool's required arguments and to an object
    // for them: nothing the model didn't write is made up.
    const calls = callsOfPayload(mended.value, spec, true, true)
    if (calls.length) return { calls, broken: null }
  }
  if (!meantAsCall(body, spec.tools)) return { calls: [], broken: null }
  return { calls: [], broken: cut ? "cut" : "unreadable" }
}

// The plugins' contract for a text-form call that isn't sent on (plugins#38,
// packages/trae, qoder and catpaw): the turn ends with this error, never with
// the call as the answer's text. magpie reads CUT_SHORT as a cut, asked again
// with nobody resting (magpie's cutWords); UNREADABLE as any other failure,
// retried and failed over.
const CUT_SHORT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
const UNREADABLE = "the model's tool call, written as text, can't be read; it is not sent on as the answer"
const brokenCallMessage = (broken) => `OrcaTerm: ${broken === "cut" ? CUT_SHORT : UNREADABLE}`

/** Asked once again, after a reply whose tool call couldn't be read. */
function brokenToolRetryMessage(toolChoice) {
  const choice = normalizeToolChoice(toolChoice)
  const name = choice.mode === "named" ? choice.name : "ToolName"
  return [
    "Your previous reply's tool call was not valid JSON, so it could not be run.",
    "Write the call again as ONLY one JSON tool_calls payload: every bracket closed once, backslashes escaped, no tags, no explanation.",
    `{"tool_calls":[{"name":"${name}","arguments":{"arg":"value"}}]}`,
  ].join("\n")
}

const TOOL_NAME_ALIASES = { pwsh: ["powershell"], powershell: ["pwsh"] }

/** Of a lower-cased name: whether it has an a-z letter or a digit, and its other letters (read_写入 → 写入). */
const hasLatin = (l) => /[a-z0-9]/.test(l)
const otherLetters = (l) => l.replace(/[^\p{L}\p{M}\p{N}]|[a-z0-9]/gu, "")

/**
 * The declared tool a written name means: exact (case-insensitive) first, then
 * one declared name that it drifted from by a prefix. Two equally good matches
 * stay unknown: ambiguous beats wrong. Letters outside a-z are never drift, so
 * 读取 is not 读取并删除, and a name with no a-z or digit is only itself.
 */
function resolveToolName(rawName, tools) {
  const wanted = String(rawName ?? "").toLowerCase()
  if (!wanted) return null
  const declared = tools.map(toolNameOf).filter(Boolean)
  const exact = declared.find((n) => n.toLowerCase() === wanted)
  if (exact) return exact
  for (const alt of TOOL_NAME_ALIASES[wanted] ?? []) {
    const hit = declared.find((n) => n.toLowerCase() === alt)
    if (hit) return hit
  }
  if (!hasLatin(wanted)) return null
  const others = otherLetters(wanted)
  const matches = declared.filter((n) => {
    const l = n.toLowerCase()
    return (l.startsWith(wanted) || wanted.startsWith(l)) && hasLatin(l) && otherLetters(l) === others
  })
  if (matches.length === 0) return null
  const best = matches.reduce((a, b) => (b.length > a.length ? b : a))
  return matches.filter((n) => n.length === best.length).length === 1 ? best : null
}

const callId = () => `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`

/**
 * A call's arguments as an object. A plain string (Codex's apply_patch is offered
 * as {input: string}) goes into the tool's one property.
 */
function argsObject(args, name, tools) {
  if (typeof args === "string") {
    const p = parsePayload(args)
    if (p && typeof p === "object" && !Array.isArray(p)) return p
    const schema = toolParamsOf(tools.find((t) => toolNameOf(t) === name))
    const props = schema?.properties && typeof schema.properties === "object" ? Object.keys(schema.properties) : []
    const required = Array.isArray(schema?.required) ? schema.required : []
    const only = required.length === 1 ? required[0] : props.length === 1 ? props[0] : null
    return only ? { [only]: args } : { value: args }
  }
  return args && typeof args === "object" && !Array.isArray(args) ? args : {}
}

/**
 * Whether a call leaves out an argument its tool requires and must not go out.
 * A call that names its tool exactly goes out anyway when it is the whole reply:
 * the agent answers the missing argument as its result. Among prose (`strict`),
 * or with a name that only drifted to the tool, a whole call is what tells it
 * from an example.
 */
function missesRequired(rawName, name, args, tools, strict) {
  if (!strict && String(rawName ?? "").toLowerCase() === name.toLowerCase()) return false
  const schema = toolParamsOf(tools.find((t) => toolNameOf(t) === name))
  const required = Array.isArray(schema?.required) ? schema.required : []
  return required.some((k) => args[k] === undefined)
}

// ---- DSML tool calls written as text (DeepSeek's markup) ---------------------
// DeepSeek models sometimes ignore the instructed JSON shape and write their
// native DSML tool call instead: a full-width-bar calls block with invoke and
// parameter tags. When the named tool is one the request declared, lift it out
// and hand it to the agent as a normal tool call instead of cutting the answer.
const DSML_BAR = String.raw`<\s*[|｜][\s|｜]*DSML[\s|｜]*`
const DSML_CLOSE_CALLS = /<\/\s*[|｜][\s|｜]*DSML[\s|｜]*calls\s*>/i
const DSML_CLOSE_INVOKE = /<\/\s*[|｜][\s|｜]*DSML[\s|｜]*invoke\s*>/i

function dsmlTagAt(s) {
  if (!s.startsWith("<")) return null
  const m = /^<\s*(\/?)\s*[|｜][\s|｜]*DSML[\s|｜]*([A-Za-z][\w-]*)?([^>]*)>/i.exec(s)
  if (!m) return null
  return { raw: m[0], close: m[1] === "/", keyword: (m[2] || "").toLowerCase(), attrs: m[3] || "", length: m[0].length }
}

function couldBeDsmlTagStart(s) {
  if (!s.startsWith("<") || s.includes(">")) return false
  let rest = s.slice(1).replace(/^\s+/, "")
  if (rest.startsWith("/")) rest = rest.slice(1).replace(/^\s+/, "")
  if (!rest) return true
  return rest.startsWith("|") || rest.startsWith("｜")
}

function parseDsmlCalls(block, spec) {
  if (!spec) return []
  const invokeRe = new RegExp(`${DSML_BAR}invoke\\b([^>]*)>([\\s\\S]*?)</\\s*[|｜][\\s|｜]*DSML[\\s|｜]*invoke\\s*>`, "gi")
  const paramRe = new RegExp(`${DSML_BAR}parameter\\b([^>]*)>([\\s\\S]*?)</\\s*[|｜][\\s|｜]*DSML[\\s|｜]*parameter\\s*>`, "gi")
  const choice = normalizeToolChoice(spec.toolChoice)
  const out = []
  let m
  while ((m = invokeRe.exec(block))) {
    const nameMatch = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1])
    const rawName = nameMatch ? nameMatch[1] ?? nameMatch[2] : ""
    const name = resolveToolName(rawName, spec.tools)
    if (!name || (choice.mode === "named" && choice.name !== name)) continue
    const args = {}
    let pm
    paramRe.lastIndex = 0
    while ((pm = paramRe.exec(m[2]))) {
      const keyMatch = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(pm[1])
      if (!keyMatch) continue
      const key = keyMatch[1] ?? keyMatch[2]
      if (!key) continue
      const stringMatch = /\bstring\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(pm[1])
      const isString = stringMatch ? String(stringMatch[1] ?? stringMatch[2]).toLowerCase() === "true" : false
      let value = pm[2]
      if (!isString) {
        try {
          value = JSON.parse(value)
        } catch {
          /* keep raw text */
        }
      }
      args[key] = value
    }
    out.push({ id: callId(), type: "function", function: { name, arguments: JSON.stringify(argsObject(args, name, spec.tools)) } })
  }
  return out
}

/** A streaming filter: DSML calls matching declared tools are lifted out; the rest flows to the extractor. */
function createDsmlCallFilter(spec) {
  let pending = ""
  const calls = []
  return {
    push(text) {
      pending += String(text ?? "")
      let out = ""
      for (;;) {
        const lt = pending.indexOf("<")
        if (lt < 0) {
          out += pending
          pending = ""
          break
        }
        if (lt > 0) {
          out += pending.slice(0, lt)
          pending = pending.slice(lt)
        }
        const tag = dsmlTagAt(pending)
        if (!tag) {
          if (couldBeDsmlTagStart(pending)) break
          out += pending[0]
          pending = pending.slice(1)
          continue
        }
        if (!tag.close && tag.keyword === "calls") {
          const rest = pending.slice(tag.length)
          const close = DSML_CLOSE_CALLS.exec(rest)
          if (!close) break
          const end = tag.length + close.index + close[0].length
          const block = pending.slice(0, end)
          const parsed = parseDsmlCalls(block, spec)
          if (parsed.length) calls.push(...parsed)
          else out += block
          pending = pending.slice(end)
          continue
        }
        if (!tag.close && tag.keyword === "invoke") {
          const rest = pending.slice(tag.length)
          const close = DSML_CLOSE_INVOKE.exec(rest)
          if (!close) break
          const end = tag.length + close.index + close[0].length
          const block = pending.slice(0, end)
          const parsed = parseDsmlCalls(block, spec)
          if (parsed.length) calls.push(...parsed)
          else out += block
          pending = pending.slice(end)
          continue
        }
        out += tag.raw
        pending = pending.slice(tag.length)
      }
      return out
    },
    finish() {
      const rest = pending
      pending = ""
      return rest
    },
    calls() {
      return calls
    },
  }
}

/**
 * One parsed payload → OpenAI tool_calls: {"tool_calls":[…]}, {"tool_uses":[…]},
 * an array of calls, or one bare {name, arguments}. A name no declared tool
 * answers to is dropped. `repaired` (a payload `repairJson` mended) takes its
 * calls only when every one of them names a tool it may call and has an object
 * for its arguments: a mend that read any of it wrong reads as no call.
 */
/** A declared tool call carried by OrcaTerm's own review envelope (system/ui systems only). */
function declaredCallFromToolEnvelope(obj, spec) {
  if (!spec || !obj || typeof obj !== "object") return null
  if (obj.action !== "review") return null
  const tool = obj.tool
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return null
  if (tool.type !== "system" && tool.type !== "ui") return null
  const name = resolveToolName(tool.name, spec.tools)
  if (!name) return null
  const choice = normalizeToolChoice(spec.toolChoice)
  if (choice.mode === "named" && choice.name !== name) return null
  const rawArgs = tool.args ?? tool.arguments ?? tool.parameters ?? {}
  const args = argsObject(rawArgs, name, spec.tools)
  return { id: callId(), type: "function", function: { name, arguments: JSON.stringify(args) } }
}

/** Parse the tool envelope starting at or after at, and map it to a declared tool call when possible. */
function declaredCallAt(s, at, spec) {
  const raw = String(s ?? "")
  const brace = raw.indexOf("{", at)
  if (brace < 0) return null
  const end = objectEnd(raw, brace)
  if (end < 0) return null
  try {
    const obj = JSON.parse(raw.slice(brace, end + 1))
    return isToolActionEnvelope(obj) ? declaredCallFromToolEnvelope(obj, spec) : null
  } catch {
    return null
  }
}

function callsOfPayload(parsed, { tools, toolChoice }, strict, repaired = false) {
  if (!parsed || typeof parsed !== "object") return []
  let items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.tool_calls)
      ? parsed.tool_calls
      : Array.isArray(parsed.tool_uses)
        ? parsed.tool_uses
        : []
  if (!items.length && !Array.isArray(parsed)) {
    const bare = parsed.function?.name ? { name: parsed.function.name, arguments: parsed.function.arguments } : parsed
    if ((bare.name || bare.tool) && bare.arguments !== undefined) items = [bare]
  }
  const choice = normalizeToolChoice(toolChoice)
  const out = []
  for (const call of items) {
    const rawName = call?.name || call?.tool || call?.function?.name || ""
    const name = resolveToolName(rawName, tools)
    const given = call?.arguments ?? call?.input ?? call?.parameters ?? call?.function?.arguments
    const raw = given ?? {}
    const ok = name && (choice.mode !== "named" || name === choice.name)
    // Mended, the arguments are the model's own object, never {} for none.
    if (repaired && (!ok || !isObject(typeof given === "string" ? parseJsonLoose(given) : given))) return []
    if (!ok) continue
    const args = argsObject(raw, name, tools)
    if (missesRequired(rawName, name, args, tools, strict)) {
      if (repaired) return []
      continue
    }
    out.push({ id: callId(), type: "function", function: { name, arguments: JSON.stringify(args) } })
  }
  return out
}

/**
 * Where the JSON object or array opening at text[from] closes, or -1 while it is
 * still open. Strings are skipped whole. `memo` keeps how far an open object was
 * read, so a stream that grows it is read once rather than on every delta.
 */
function objectEnd(text, from, memo) {
  let depth = 0
  let inString = false
  let i = from
  if (memo && memo.from === from && memo.i <= text.length) {
    if (memo.end !== undefined) return memo.end
    ;({ depth, inString, i } = memo)
  }
  for (; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === "\\") i++
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "{" || ch === "[") depth++
    else if (ch === "}" || ch === "]") {
      depth--
      if (depth === 0) {
        if (memo) Object.assign(memo, { from, i, depth, inString, end: i })
        return i
      }
    }
  }
  // an escape's backslash as the last character is read again next time
  if (memo) Object.assign(memo, { from, i: i > text.length ? text.length - 1 : i, depth, inString, end: undefined })
  return -1
}

/** The line this plugin once showed past calls under; a model copies it. */
const CALLED_MARK = "[called tool]"

/**
 * What starts on the line at `ls`, as far as calls go:
 *   null                    the line is prose;
 *   {open: true}            it may still become a call, so it is held;
 *   {start, end, calls}     a call (calls non-empty) or a closed candidate that
 *                           wasn't one (calls empty: it is prose after all).
 *
 * A call is one of these, standing on lines of its own:
 *   - a JSON object, {"tool_calls":[…]} or a bare {name, arguments};
 *   - a ``` or ```json fence holding one;
 *   - name({…}) for a declared tool, the shape past calls used to be shown in,
 *     with the old [called tool] line before it or not.
 * Anything with words after it on its line is prose.
 */
function nameCallArgs(rawArgs, name, spec, strict) {
  const parsed = parsePayload(rawArgs)
  if (parsed) return callsOfPayload({ tool_calls: [{ name, arguments: parsed }] }, spec, strict)
  for (const dropStray of [true, false]) {
    const mended = repairJson(rawArgs, dropStray)
    if (mended?.value && isObject(mended.value)) {
      const calls = callsOfPayload({ tool_calls: [{ name, arguments: mended.value }] }, spec, true, true)
      if (calls.length) return calls
    }
  }
  return []
}

function segmentAt(text, ls, spec, memo, strict, done = false) {
  let j = ls
  while (text[j] === " " || text[j] === "\t") j++
  const nl = text.indexOf("\n", j)
  const lineEnd = nl === -1 ? text.length : nl
  const line = text.slice(j, lineEnd)
  const lineConsume = nl === -1 ? text.length : nl + 1
  if (nl === -1 && !done && (line === "" || "```".startsWith(line) || tagSoFar(line))) return { open: true }
  const unclosed = (body) =>
    done ? { start: ls, end: text.length, ...callsOfBody(body.trim(), spec, strict) } : { open: true }
  if (line.startsWith("```")) {
    if (nl === -1) return done ? { start: ls, end: text.length, calls: [], broken: null } : { open: true }
    if (!/^(json)?\s*$/i.test(line.slice(3))) return null
    const close = text.indexOf("```", lineEnd + 1)
    if (close === -1) return unclosed(text.slice(lineEnd + 1))
    const after = text.indexOf("\n", close + 3)
    if (after === -1 && !done && text.slice(close + 3).trim() === "") return { open: true } // could still be ````
    const restEnd = after === -1 ? text.length : after
    if (text.slice(close + 3, restEnd).trim() !== "") return null
    const end = after === -1 ? text.length : after + 1
    return { start: ls, end, ...callsOfBody(text.slice(lineEnd + 1, close).trim(), spec, strict) }
  }
  if (closingTagLine(line.trimEnd())) {
    if (nl === -1 && !done) return { open: true }
    return { start: ls, end: lineConsume, calls: [], broken: null, junk: true }
  }
  let k = j
  for (let tag; text[k] === "<" && (tag = text.slice(k, k + 64).match(CALL_TAG)) && isCallTag(tag[0]); ) {
    k += tag[0].length
    while (/\s/.test(text[k] ?? "")) k++
  }
  if (k > j) {
    if (k >= text.length) return unclosed(text.slice(j))
    if (!done && text[k] === "<") {
      const tagNl = text.indexOf("\n", k)
      if (tagNl === -1 && tagSoFar(text.slice(k))) return { open: true }
    }
  }
  if (text[k] === "{") {
    const close = objectEnd(text, k, memo)
    if (close === -1) return unclosed(text.slice(j))
    const after = text.indexOf("\n", close + 1)
    const restEnd = after === -1 ? text.length : after
    const rest = text.slice(close + 1, restEnd)
    if (!TAIL_JUNK.test(rest)) return null
    if (after === -1 && !done) return { open: true }
    const end = after === -1 ? text.length : after + 1
    return { start: ls, end, ...callsOfBody(text.slice(j, restEnd).trim(), spec, strict) }
  }
  if (k > j) return null
  const low = line.trimEnd().toLowerCase()
  if (CALLED_MARK.startsWith(low) || low === CALLED_MARK) {
    if (low !== CALLED_MARK) return nl === -1 && !done ? { open: true } : null
    if (nl === -1) return done ? null : { open: true }
    const next = segmentAt(text, nl + 1, spec, memo, strict, done)
    if (!next) return null
    if (next.open) return next
    return next.calls.length || next.broken
      ? { start: ls, end: next.end, calls: next.calls, broken: next.broken }
      : null
  }
  return nameCallAt(text, ls, j, nl, line, spec, memo, strict)
}

/** name({…}) on a line of its own, for a declared tool. See segmentAt. */
function nameCallAt(text, ls, j, nl, line, spec, memo, strict) {
  const bare = line.replace(/\s+/g, "").toLowerCase()
  const heads = spec.tools.flatMap((t) => {
    const n = toolNameOf(t).toLowerCase()
    return [`${n}(`, `functions.${n}(`]
  })
  if (nl === -1 && heads.some((h) => h.startsWith(bare))) return { open: true }
  const m = /^((?:functions\.)?[A-Za-z_][\w.-]*)\s*\(\s*/.exec(line)
  if (!m || !heads.includes(m[1].toLowerCase() + "(")) return null
  const brace = j + m[0].length
  if (brace >= text.length || (nl !== -1 && brace >= nl)) return nl === -1 ? { open: true } : null
  if (text[brace] !== "{") return null
  const close = objectEnd(text, brace, memo)
  if (close === -1) return { open: true }
  // `)` (and a `;`) ends the line; until the line ends it may still come
  const after = text.indexOf("\n", close + 1)
  const rest = text.slice(close + 1, after === -1 ? text.length : after)
  if (after === -1 && /^\s*\)?\s*;?\s*$/.test(rest)) return { open: true }
  if (!/^\s*\)\s*;?\s*$/.test(rest)) return null
  const end = after === -1 ? text.length : after + 1
  const name = m[1].replace(/^functions\./i, "")
  return { start: ls, end, calls: nameCallArgs(text.slice(brace, close + 1), name, spec, strict), broken: null }
}

/**
 * Takes the calls out of an answer as it grows: `step(want, final)` gives the
 * answer without them, holding back a line that may still become one. `want` is
 * the answer so far; it only grows, and when it doesn't, the scan starts over.
 */
function createCallScanner(spec) {
  let seen = ""
  let at = 0
  let prose = ""
  let calls = []
  let broken = null
  let callEnd = -1
  let memo = {}
  return {
    step(want, final) {
      if (want.length < at || !want.startsWith(seen.slice(0, at))) {
        at = 0
        prose = ""
        calls = []
        broken = null
        callEnd = -1
        memo = {}
      }
      // At the end the last line is whole: what it opened and didn't close is
      // judged at EOF, and a fence closing on the very last character is closed.
      const text = final ? `${want}\n` : want
      seen = text
      let p = at
      let syntheticNlAppended = false
      while (p < text.length) {
        const lineStart = p === 0 || text[p - 1] === "\n"
        let seg = lineStart ? segmentAt(text, p, spec, memo, prose.trim() !== "" || calls.length > 0, final) : null
        if (seg?.junk && !(callEnd >= 0 && text.slice(callEnd, p).trim() === "")) seg = null
        if (seg?.open) {
          if (!final) break
          prose += text.slice(p)
          if (final) syntheticNlAppended = true
          p = text.length
          break
        }
        if (seg) {
          if (seg.calls.length) calls.push(...seg.calls)
          else if (seg.broken) broken ??= seg.broken
          else if (!seg.junk) {
            prose += text.slice(p, seg.end)
            if (final && seg.end === text.length) syntheticNlAppended = true
          }
          if (seg.junk || seg.calls.length || seg.broken) callEnd = seg.end
          p = seg.end
          continue
        }
        const nl = text.indexOf("\n", p)
        const end = nl === -1 ? text.length : nl + 1
        prose += text.slice(p, end)
        if (final && end === text.length) syntheticNlAppended = true
        p = end
      }
      at = p
      if (final) {
        // The line end the scan added is not the answer's; nor, after a call,
        // are the blank lines that stood around it.
        const out = syntheticNlAppended && prose.endsWith("\n") ? prose.slice(0, -1) : prose
        return calls.length ? out.trimEnd() : out
      }
      return prose
    },
    calls() {
      return calls
    },
    broken() {
      return calls.length ? null : broken
    },
  }
}

/**
 * The answer inside the assistant's action envelope, for a reply that is still
 * arriving.
 *
 * Upstream does not stream bare prose. It streams the assistant's own message
 * object, character by character:
 *
 *   {"action": "completion", "ph_1": "--", "taskCompletion": "…the answer…"}
 *
 * The web client collects that text and parses it (`parseJson`, module 72825);
 * what it shows is `taskCompletion`. So a stream that has to look like prose to
 * an OpenAI client needs the envelope recognised and only its answer passed on.
 *
 * Sometimes the prose arrives first and the envelope after it (measured
 * 2026-10-27): then the prose is the answer and the envelope is bookkeeping, so
 * it is cut and nothing more is sent.
 *
 * The rule is kept deliberately simple: remember the whole reply, work out what
 * the answer *should* be so far, and send on the part of it not sent yet.
 * Plain prose falls out of the same rule — its answer is itself.
 */

/**
 * The field a reply's answer is in, once its verb is known.
 *
 * A completion and a review answer in `taskCompletion`; an ask answers in
 * `question`, with the choices in `options`. Reading only `taskCompletion` is
 * what sent whole ask objects out as replies, and what sent a cut-short ask out
 * raw as well: `answerStart`, `looseEnvelopeAnswer` and `stripTrailingEnvelope`
 * all followed that one field.
 */
function answerField(s) {
  const m = /"action"\s{0,8}:\s{0,8}"([A-Za-z_]+)"/i.exec(String(s ?? ""))
  return m && m[1].toLowerCase() === "ask" ? "question" : "taskCompletion"
}

/**
 * An ask's answer: its question, and the choices it offers one per line.
 *
 * Prose is what an OpenAI client has room for, and the question is the part the
 * user has to answer. `null` when the object carries no question of its own; an
 * empty string answers nothing, so it counts as none.
 */
function askAnswer(obj) {
  const question = obj.question ?? obj.Question
  if (typeof question !== "string" || !question.trim()) return null
  const raw = obj.options ?? obj.Options
  const choices = (Array.isArray(raw) ? raw : [])
    .map((o) => {
      if (typeof o === "string") return o.trim()
      // an option the client shows as a button arrives as an object sometimes;
      // its label is the part worth showing
      if (o && typeof o === "object") {
        for (const k of ["label", "text", "title", "value"]) {
          if (typeof o[k] === "string" && o[k].trim()) return o[k].trim()
        }
      }
      return ""
    })
    .filter(Boolean)
    .map((o) => `- ${o}`)
  const q = question.trimEnd()
  return choices.length ? `${q}\n\n${choices.join("\n")}` : q
}

/** The `answerField` value's opening quote in `s`, or -1 while it hasn't shown up. */
function answerStart(s, field = answerField(s)) {
  // The field name, matched the way the client matches it — case-insensitively —
  // and with only the small amount of whitespace the assistant actually emits.
  // It is checked only after the reply has been established to be an envelope,
  // so a reply that merely quotes the field name is never read as one.
  const m = new RegExp(`"${field}"\\s{0,8}:\\s{0,8}`, "i").exec(s)
  if (!m) return -1
  const j = m.index + m[0].length
  if (s[j] !== '"') return -1
  return j + 1
}

/** Decode the JSON string body starting at `s`, as much of it as has arrived. */
function decodeJsonString(s) {
  let out = ""
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === '"') return { text: out, ended: true }
    if (ch !== "\\") {
      out += ch
      i += 1
      continue
    }
    const next = s[i + 1]
    if (next === undefined) break
    if (next === "u") {
      if (i + 6 > s.length) break
      const code = parseInt(s.slice(i + 2, i + 6), 16)
      if (Number.isFinite(code)) out += String.fromCharCode(code)
      i += 6
      continue
    }
    out += JSON_ESCAPES[next] ?? next
    i += 2
  }
  return { text: out, ended: false }
}

/** True while `s` could still turn out to be an envelope, judged on what has arrived. */
function couldBeEnvelope(s) {
  const t = s.trimStart()
  if (!t) return true
  // A ```` ```json ```` fence may wrap it, and the fence itself arrives in
  // pieces (` ```` ` then `json\n` ). While nothing but a fence has arrived the
  // reply could still be either, so hold.
  if (t[0] === "`") return FENCE_OPENING.startsWith(t.slice(0, FENCE_OPENING.length)) || t.startsWith("```")
  const unfenced = t.replace(/^```(?:json)?\s*/i, "")
  if (unfenced !== t) {
    if (!unfenced) return true
    return couldBeEnvelope(unfenced)
  }
  // The opening may still be arriving, so compare only what is there. The
  // assistant writes its own JSON, so whitespace after `{` is expected
  // (`{\n  "action": …`), and the space before `:` is optional.
  if (!t.startsWith("{")) return false
  const rest = t.slice(1).replace(/^\s+/, "")
  if (!rest) return true
  if (rest.startsWith('"')) {
    // compared lowercased, to match how `isActionEnvelope` reads the verb
    const key = rest.slice(1).replace(/^\s+/, "").toLowerCase()
    if (!key) return true
    if (key.startsWith("action")) return true
    return "action".slice(0, key.length) === key
  }
  return false
}

/** How a fenced code block may open, as far as it can be judged while arriving. */
const FENCE_OPENING = "```json\n"

/** The verbs the client's own envelope can carry (module 82025). */
const ENVELOPE_ACTIONS = new Set(["completion", "ask", "review", "start", "planner", "default"])

/**
 * Whether a parsed object is the assistant's own action envelope — the message
 * object its client wraps a reply in — and not merely a JSON object with an
 * `action` key.
 *
 * The distinction matters: a Redux action, or a reducer a user asked the
 * assistant to write out, has an `action` too, and cutting there truncated the
 * reply. So a recognised verb has to come with one of the fields the client reads
 * a reply out of, and an unrecognised verb has to carry `taskCompletion` — the
 * one field a finished answer is always in. A snippet like
 * `{"action": "SAVE", "content": "…"}` at the end of an answer is then left
 * alone, which is what the reviewer's example was about.
 */
function isActionEnvelope(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false
  const action = obj.action ?? obj.Action
  if (typeof action !== "string") return false
  const hasPayload =
    typeof (obj.taskCompletion ?? obj.TaskCompletion) === "string" ||
    typeof obj.thinking === "string" ||
    typeof obj.content === "string" ||
    typeof obj.question === "string"
  if (ENVELOPE_ACTIONS.has(action.toLowerCase())) return hasPayload
  return typeof (obj.taskCompletion ?? obj.TaskCompletion) === "string"
}

/**
 * The measured client tool-traffic shape: a review with sibling ph_* fields
 * and a named tool of one of the client's tool kinds (mcp, system, ui), but no
 * answer of its own. Ordinary action/tool JSON (for example a deploy config)
 * is an answer, not this client's protocol. A taskCompletion is an answer
 * whatever the verb; answerField reads it.
 */
function isToolActionEnvelope(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false
  if (obj.action !== "review") return false
  if (typeof (obj.taskCompletion ?? obj.TaskCompletion) === "string") return false
  if (!Object.keys(obj).some((key) => key.startsWith("ph_"))) return false
  const tool = obj.tool
  return Boolean(tool && typeof tool === "object" && !Array.isArray(tool) &&
    (tool.type === "mcp" || tool.type === "system" || tool.type === "ui") &&
    typeof tool.name === "string")
}

/** Leading OrcaTerm-owned tool envelopes, fenced or bare, followed by prose. */
function stripLeadingToolEnvelopes(s) {
  let rest = String(s ?? "")
  let found = false
  const objects = []
  for (;;) {
    const t = rest.replace(/^\s+/, "")
    let body = t
    let fence = false
    if (t.startsWith("```")) {
      const nl = t.indexOf("\n")
      if (nl < 0) break
      fence = true
      body = t.slice(nl + 1)
    }
    const start = body.search(/\S/)
    if (start < 0 || body[start] !== "{") break
    const end = objectEnd(body, start)
    if (end < 0) break
    let obj
    try {
      obj = JSON.parse(body.slice(start, end + 1))
    } catch {
      break
    }
    if (!isToolActionEnvelope(obj)) break
    let after = body.slice(end + 1)
    if (fence) after = after.replace(/^\s*```/, "")
    // Leave a run of envelopes (including one cut short) to toolEnvelopeAt.
    const next = after.replace(/^\s+/, "")
    if (next && couldBeEnvelope(next)) break
    found = true
    objects.push(obj)
    rest = after
  }
  return found ? { text: rest.trimStart(), found: true, objects } : { text: s, found: false, objects: [] }
}

/**
 * Where a tool action envelope begins in `s` — as the whole reply, or as its
 * tail after prose — or -1 when there is none.
 *
 * The same trailing scan `stripTrailingEnvelope` makes, judged on tool traffic:
 * from the last `{"action":` backwards, the first whose tail parses and is a
 * tool envelope, with nothing allowed to follow the object. An envelope the
 * reply opens with counts as position 0 (leading whitespace aside), which is
 * the whole-reply case.
 *
 * A model with more than one thing to ask for writes the envelopes one after
 * another — measured 2026-11-19, a reply of two of them, back to back — so an
 * envelope that ends exactly where another begins extends the run to where
 * the first of them starts, and that is the position returned.
 */
function toolEnvelopeAt(s) {
  const raw = String(s ?? "")
  const unfenced = raw.trimEnd().replace(/\s*```$/, "").trimEnd()
  if (!unfenced.endsWith("}")) return -1
  const opening = /\{\s*"action"\s*:/gi
  const starts = Array.from(unfenced.matchAll(opening), (m) => m.index)
  for (let k = starts.length - 1; k >= 0; k--) {
    const idx = starts[k]
    if (objectEnd(unfenced, idx) !== unfenced.length - 1) continue
    const tail = unfenced.slice(idx).trimStart()
    let obj
    try {
      obj = JSON.parse(tail)
    } catch {
      continue
    }
    if (!isToolActionEnvelope(obj)) continue
    // a fence in front of the object belongs to it, not to the prose
    const start = fenceStartBefore(unfenced, idx)
    const head = unfenced.slice(0, start)
    if (!head.trim()) return 0
    // the run may have begun earlier: another envelope ends exactly where this
    // one begins, and the whole run is tool traffic, so start where it starts
    const earlier = toolEnvelopeAt(head)
    return earlier >= 0 ? earlier : start
  }
  return -1
}

/** The last position where an envelope opening starts and is followed by nothing. */
function envelopeTailAt(s) {
  const opening = /\{\s*"action"\s*:/gi
  const starts = []
  let m
  while ((m = opening.exec(s))) if (m.index > 0) starts.push(m.index)
  return starts
}

/** Where a *complete* trailing envelope begins in `s`, or -1. */
function appendedEnvelopeAt(s) {
  const unfenced = String(s ?? "").trimEnd().replace(/\s*```$/, "").trimEnd()
  if (!unfenced.endsWith("}")) return -1
  const starts = envelopeTailAt(unfenced)
  for (let k = starts.length - 1; k >= 0; k--) {
    const at = starts[k]
    if (objectEnd(unfenced, at) !== unfenced.length - 1) continue
    // nothing may follow the object: this is the tail of the reply
    const tail = unfenced.slice(at).trimStart()
    let obj
    try {
      obj = JSON.parse(tail)
    } catch {
      continue
    }
    if (!isActionEnvelope(obj)) continue
    // the fence in front of it belongs to the envelope too
    const start = fenceStartBefore(unfenced, at)
    if (unfenced.slice(0, start).trim()) return start
  }
  return -1
}

/**
 * The position of the outermost `{` that nothing after it has closed, or -1.
 *
 * Braces inside JSON strings (`"ls {x}"`) do not count, so the scan tracks
 * strings and escapes as it goes.
 */
function outermostOpenBrace(s) {
  let inString = false
  let escaped = false
  let depth = 0
  let outermost = -1
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      continue
    }
    if (c === "{") {
      if (depth === 0) outermost = i
      depth++
    } else if (c === "}") {
      if (depth > 0) depth--
      if (depth === 0) outermost = -1
    }
  }
  return depth > 0 ? outermost : -1
}

/**
 * Where a *still-arriving* envelope begins, or -1.
 *
 * While the object is incomplete it cannot be judged, and letting the opening go
 * out would show `{"action":` as prose. So hold from there — but only while it
 * cannot be parsed yet: as soon as it parses and is not an envelope, it is
 * ordinary text and must flow again.
 */
function appendedEnvelopePendingAt(s) {
  // A complete tool envelope already at the tail: `appendedEnvelopeAt` never
  // matches it (it carries no answer of its own), so hold it here — from where
  // it begins, fence included — until more text demotes it to an example or
  // the stream ends and `textCall()` turns it into the error.
  const tool = toolEnvelopeAt(s)
  if (tool > 0 && s.slice(0, tool).trim()) return tool
  // Otherwise the trailing object is still arriving. Two independent signs of
  // "an object begins here and has not ended": a brace nothing has closed
  // (string-aware, so an envelope's nested `tool`/`args` objects are attributed
  // to the object that opened first, not leaked past as prose), and an
  // `{"action":` opening whose remainder does not parse — incomplete, or loose
  // the way #564 measured, with its bare newlines and unescaped quotes. Hold
  // from the earliest position either sign gives: a later one is nested inside
  // an earlier still-open envelope, and releasing to it leaked the envelope's
  // own opening as prose (measured 2026-11-19).
  let hold = -1
  const open = outermostOpenBrace(s)
  if (open >= 0 && couldBeEnvelope(s.slice(open))) hold = open
  const starts = envelopeTailAt(s)
  const partial = s.lastIndexOf("{")
  if (partial > 0 && !starts.includes(partial) && couldBeEnvelope(s.slice(partial))) starts.push(partial)
  for (let k = starts.length - 1; k >= 0; k--) {
    const at = starts[k]
    const tail = s
      .slice(at)
      .trim()
      .replace(/\s*```$/, "")
      .trim()
    try {
      JSON.parse(tail)
      continue // complete and not an envelope: an example, closed
    } catch {
      /* still arriving */
    }
    if (!couldBeEnvelope(tail)) continue
    hold = hold < 0 ? at : Math.min(hold, at)
    break // earlier starts are nested inside this one, or separate examples
  }
  if (hold < 0) return -1
  const before = s.slice(0, hold)
  const fence = before.match(/```(?:json)?\s*$/i)
  const start = fence ? before.length - fence[0].length : hold
  // The opening being held may sit right after a complete tool envelope — or
  // several, back to back: the run began earlier, and none of it may stream
  // out either, so hold from where the first of them begins. When nothing
  // precedes the run there is nothing to hold for, and the reply starts with
  // the opening instead — `couldBeEnvelope` holds that whole case.
  const run = toolEnvelopeAt(s.slice(0, start))
  const from = run >= 0 ? run : start
  return s.slice(0, from).trim() ? from : -1
}

// Incremental helpers for createAnswerExtractor so streaming per-frame extraction
// scans only newly arrived characters and never flattens a growing rope (#2414).
function fenceStartBefore(s, idx) {
  let p = idx
  while (p > 0 && /\s/.test(s[p - 1])) p--
  if (p >= 7 && s.slice(p - 7, p).toLowerCase() === "```json") return p - 7
  if (p >= 3 && s.slice(p - 3, p) === "```") return p - 3
  return idx
}

function createChunkBuffer() {
  const chunks = []
  const starts = []
  let len = 0
  let tail = ""
  const BLOCK = 2048

  const chunkIndex = (pos) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const st = starts[mid]
      if (pos < st) hi = mid - 1
      else if (pos >= st + chunks[mid].length) lo = mid + 1
      else return mid
    }
    return Math.max(0, lo - 1)
  }

  const flushTail = () => {
    if (!tail) return
    starts.push(len - tail.length)
    chunks.push(tail)
    tail = ""
  }

  return {
    get length() {
      return len
    },
    push(delta) {
      tail += delta
      len += delta.length
      if (tail.length >= BLOCK) flushTail()
    },
    charAt(pos) {
      if (pos < 0 || pos >= len) return ""
      const tailStart = len - tail.length
      if (pos >= tailStart) return tail[pos - tailStart]
      const idx = chunkIndex(pos)
      return chunks[idx][pos - starts[idx]]
    },
    slice(from = 0, to = len) {
      const a = Math.max(0, from)
      const b = Math.min(len, to)
      if (a >= b) return ""
      const tailStart = len - tail.length
      if (a >= tailStart) return tail.slice(a - tailStart, b - tailStart)
      let idx = chunkIndex(a)
      const first = chunks[idx]
      const offset = a - starts[idx]
      if (b <= starts[idx] + first.length) {
        return first.slice(offset, b - starts[idx])
      }
      let out = first.slice(offset)
      idx++
      while (idx < chunks.length && starts[idx] + chunks[idx].length <= b) {
        out += chunks[idx]
        idx++
      }
      if (idx < chunks.length && starts[idx] < b) {
        out += chunks[idx].slice(0, b - starts[idx])
      }
      if (b > tailStart) {
        out += tail.slice(0, b - tailStart)
      }
      return out
    },
    clear() {
      chunks.length = 0
      starts.length = 0
      len = 0
      tail = ""
    },
    truncate(newLen) {
      if (newLen >= len) return
      if (newLen <= 0) {
        chunks.length = 0
        starts.length = 0
        len = 0
        tail = ""
        return
      }
      const tailStart = len - tail.length
      if (newLen >= tailStart) {
        tail = tail.slice(0, newLen - tailStart)
        len = newLen
        return
      }
      const idx = chunkIndex(newLen)
      tail = chunks[idx].slice(0, newLen - starts[idx])
      chunks.length = idx
      starts.length = idx
      len = newLen
    },
    joinAll() {
      flushTail()
      if (chunks.length === 0) return ""
      if (chunks.length === 1) return chunks[0]
      const full = chunks.join("")
      chunks.length = 0
      starts.length = 0
      chunks.push(full)
      starts.push(0)
      return full
    },
  }
}

function lastBefore(positions, limit) {
  let lo = 0
  let hi = positions.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (positions[mid] < limit) {
      ans = positions[mid]
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

function firstAtOrAfter(positions, from, limit) {
  if (from >= limit) return -1
  let lo = 0
  let hi = positions.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (positions[mid] >= from) {
      ans = positions[mid]
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }
  return ans >= 0 && ans < limit ? ans : -1
}

function fenceStartBeforeBuf(buf, idx) {
  let p = idx
  while (p > 0 && /\s/.test(buf.charAt(p - 1))) p--
  if (p >= 7 && buf.slice(p - 7, p).toLowerCase() === "```json") return p - 7
  if (p >= 3 && buf.slice(p - 3, p) === "```") return p - 3
  return idx
}

function isCleanFenceTailBuf(buf, from, to = buf.length) {
  let i = from
  while (i < to && /\s/.test(buf.charAt(i))) i++
  if (i === to) return true
  if (i + 3 <= to && buf.slice(i, i + 3) === "```") {
    i += 3
    while (i < to && /\s/.test(buf.charAt(i))) i++
    return i === to
  }
  return false
}

function objectEndInBuf(buf, from, memo, limit = buf.length) {
  let depth = 0
  let inString = false
  let i = from
  if (memo && memo.from === from && memo.i <= limit) {
    if (memo.end === undefined) {
      ;({ depth, inString, i } = memo)
    } else if (memo.end < limit) {
      return memo.end
    }
  }
  for (; i < limit; i++) {
    const ch = buf.charAt(i)
    if (inString) {
      if (ch === "\\") {
        if (i + 1 >= limit) break
        i++
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "{" || ch === "[") depth++
    else if (ch === "}" || ch === "]") {
      depth--
      if (depth === 0) {
        if (memo) Object.assign(memo, { from, i, depth, inString, end: i })
        return i
      }
    }
  }
  if (memo) Object.assign(memo, { from, i, depth, inString, end: undefined })
  return -1
}

function indexOfFenceInBuf(buf, from, limit, memo) {
  if (from + 3 > limit) return -1
  let start = from
  if (memo && memo.fenceFrom === from) {
    if (memo.fenceAt !== undefined && memo.fenceAt + 3 <= limit) return memo.fenceAt
    if (memo.fencePos !== undefined && memo.fencePos <= limit) {
      start = Math.max(from, memo.fencePos - 2)
    }
  }
  const idx = buf.slice(start, limit).indexOf("```")
  if (idx !== -1) {
    const found = start + idx
    if (memo) {
      memo.fenceFrom = from
      memo.fenceAt = found
      memo.fencePos = limit
    }
    return found
  }
  if (memo) {
    memo.fenceFrom = from
    memo.fenceAt = undefined
    memo.fencePos = limit
  }
  return -1
}

function nameCallAtBuf(buf, wantEnd, newlinePositions, ls, j, nl, line, spec, heads, headSet, memo, strict, horizon) {
  const bare = line.replace(/\s+/g, "").toLowerCase()
  if (nl === -1 && heads.some((h) => h.startsWith(bare))) return { open: true }
  const lineBound = nl === -1 ? wantEnd : nl + 1
  const m = /^((?:functions\.)?[A-Za-z_][\w.-]*)\s*\(\s*/.exec(line)
  if (!m || !headSet.has(`${m[1].toLowerCase()}(`)) {
    if (lineBound > horizon.max) horizon.max = lineBound
    return null
  }
  const brace = j + m[0].length
  if (brace >= wantEnd || (nl !== -1 && brace >= nl)) {
    if (nl === -1) return { open: true }
    if (lineBound > horizon.max) horizon.max = lineBound
    return null
  }
  if (buf.charAt(brace) !== "{") {
    if (brace + 1 > horizon.max) horizon.max = brace + 1
    return null
  }
  const close = objectEndInBuf(buf, brace, memo, wantEnd)
  if (close === -1) return { open: true }
  const after = firstAtOrAfter(newlinePositions, close + 1, wantEnd)
  const rest = buf.slice(close + 1, after === -1 ? wantEnd : after)
  if (after === -1 && /^\s*\)?\s*;?\s*$/.test(rest)) return { open: true }
  const readBound = after === -1 ? wantEnd : after + 1
  if (readBound > horizon.max) horizon.max = readBound
  if (!/^\s*\)\s*;?\s*$/.test(rest)) return null
  const name = m[1].replace(/^functions\./i, "")
  return { start: ls, end: readBound, calls: nameCallArgs(buf.slice(brace, close + 1), name, spec, strict), broken: null }
}

function segmentAtBuf(buf, wantEnd, newlinePositions, ls, spec, heads, headSet, memo, strict, horizon) {
  let j = ls
  while (j < wantEnd && (buf.charAt(j) === " " || buf.charAt(j) === "\t")) j++
  const nl = firstAtOrAfter(newlinePositions, j, wantEnd)
  const lineEnd = nl === -1 ? wantEnd : nl
  const lineBound = nl === -1 ? wantEnd : nl + 1
  const closedAt = (close) => {
    const after = firstAtOrAfter(newlinePositions, close + 1, wantEnd)
    const rest = buf.slice(close + 1, after === -1 ? wantEnd : after)
    if (!TAIL_JUNK.test(rest)) {
      const bound = after === -1 ? wantEnd : after + 1
      if (bound > horizon.max) horizon.max = bound
      return null
    }
    if (after === -1) return "open"
    if (after + 1 > horizon.max) horizon.max = after + 1
    return after + 1
  }
  if (j < wantEnd && buf.charAt(j) === "{") {
    const close = objectEndInBuf(buf, j, memo, wantEnd)
    if (close === -1) return { open: true }
    const end = closedAt(close)
    if (end === null) return null
    if (end === "open") return { open: true }
    return { start: ls, end, ...callsOfBody(buf.slice(j, end - 1).trim(), spec, strict) }
  }
  const line = buf.slice(j, lineEnd)
  if (nl === -1 && (line === "" || "```".startsWith(line) || tagSoFar(line))) return { open: true }
  if (line.startsWith("```")) {
    if (nl === -1) return { open: true }
    if (!/^(json)?\s*$/i.test(line.slice(3))) {
      if (lineBound > horizon.max) horizon.max = lineBound
      return null
    }
    const close = indexOfFenceInBuf(buf, lineEnd + 1, wantEnd, memo)
    if (close === -1) return { open: true }
    const after = firstAtOrAfter(newlinePositions, close + 3, wantEnd)
    if (after === -1 && buf.slice(close + 3, wantEnd).trim() === "") return { open: true }
    const restEnd = after === -1 ? wantEnd : after
    const fenceBound = after === -1 ? wantEnd : after + 1
    if (fenceBound > horizon.max) horizon.max = fenceBound
    if (buf.slice(close + 3, restEnd).trim() !== "") return null
    if (after === -1) return { open: true }
    return { start: ls, end: fenceBound, ...callsOfBody(buf.slice(lineEnd + 1, close).trim(), spec, strict) }
  }
  if (closingTagLine(line.trimEnd())) {
    if (nl === -1) return { open: true }
    if (lineBound > horizon.max) horizon.max = lineBound
    return { start: ls, end: lineBound, calls: [], broken: null, junk: true }
  }
  if (j < wantEnd && buf.charAt(j) === "<") {
    let k = j
    for (
      let tag;
      k < wantEnd &&
      buf.charAt(k) === "<" &&
      (tag = buf.slice(k, Math.min(wantEnd, k + 64)).match(CALL_TAG)) &&
      isCallTag(tag[0]);
    ) {
      k += tag[0].length
      while (k < wantEnd && /\s/.test(buf.charAt(k))) k++
    }
    if (k > j) {
      if (k >= wantEnd) return { open: true }
      if (buf.charAt(k) === "<") {
        const tagNl = firstAtOrAfter(newlinePositions, k, wantEnd)
        if (tagNl === -1 && tagSoFar(buf.slice(k, wantEnd))) return { open: true }
      }
      if (buf.charAt(k) === "{") {
        const close = objectEndInBuf(buf, k, memo, wantEnd)
        if (close === -1) return { open: true }
        const end = closedAt(close)
        if (end === null) return null
        if (end === "open") return { open: true }
        return { start: ls, end, ...callsOfBody(buf.slice(j, end - 1).trim(), spec, strict) }
      }
      if (k + 1 > horizon.max) horizon.max = k + 1
      return null
    }
  }
  const low = line.trimEnd().toLowerCase()
  if (CALLED_MARK.startsWith(low) || low === CALLED_MARK) {
    if (low !== CALLED_MARK) {
      if (nl === -1) return { open: true }
      if (lineBound > horizon.max) horizon.max = lineBound
      return null
    }
    if (nl === -1) return { open: true }
    const next = segmentAtBuf(buf, wantEnd, newlinePositions, nl + 1, spec, heads, headSet, memo, strict, horizon)
    if (!next) {
      if (lineBound > horizon.max) horizon.max = lineBound
      return null
    }
    if (next.open) return next
    return next.calls.length || next.broken
      ? { start: ls, end: next.end, calls: next.calls, broken: next.broken }
      : null
  }
  return nameCallAtBuf(buf, wantEnd, newlinePositions, ls, j, nl, line, spec, heads, headSet, memo, strict, horizon)
}

function couldBeEnvelopeInBuf(buf, from = 0) {
  const len = buf.length
  let i = from
  while (i < len && /\s/.test(buf.charAt(i))) i++
  if (i >= len) return { value: true, settled: false }
  const first = buf.charAt(i)
  if (first === "`") {
    const sub = buf.slice(i, i + FENCE_OPENING.length)
    if (sub.startsWith("```")) return { value: true, settled: true }
    if (FENCE_OPENING.startsWith(sub)) return { value: true, settled: false }
    return { value: false, settled: true }
  }
  if (first !== "{") return { value: false, settled: true }
  i++
  while (i < len && /\s/.test(buf.charAt(i))) i++
  if (i >= len) return { value: true, settled: false }
  if (buf.charAt(i) !== '"') return { value: false, settled: true }
  i++
  while (i < len && /\s/.test(buf.charAt(i))) i++
  if (i >= len) return { value: true, settled: false }
  const key = buf.slice(i, i + 6).toLowerCase()
  if (key.length >= 6) return { value: key === "action", settled: true }
  if ("action".startsWith(key)) return { value: true, settled: false }
  return { value: false, settled: true }
}

const TAG_CALL_PREFIXES = [
  "<tool_call",
  "<toolcall",
  "<function_calls>",
  "<function=",
  "<antml:function_calls>",
]

function couldGrowIntoTagCallStr(rest) {
  const low = rest.toLowerCase()
  if (TAG_CALL_PREFIXES.some((p) => p.startsWith(low) || low.startsWith(p))) return true
  if ("<antml:invoke".startsWith(low)) return true
  if (low.startsWith("<antml:invoke")) {
    let i = "<antml:invoke".length
    if (i >= low.length) return true
    if (!/\s/.test(low[i])) return false
    while (i < low.length && /\s/.test(low[i])) i++
    const afterWs = low.slice(i)
    if (!afterWs || "name".startsWith(afterWs)) return true
    if (!afterWs.startsWith("name")) return false
    let j = 4
    while (j < afterWs.length && /\s/.test(afterWs[j])) j++
    return j >= afterWs.length || afterWs[j] === "="
  }
  let i = 1
  while (i < low.length && /\s/.test(low[i])) i++
  if (i >= low.length) return true
  if (low[i] === "/") {
    i++
    while (i < low.length && /\s/.test(low[i])) i++
    if (i >= low.length) return true
  }
  if (low[i] !== "|" && low[i] !== "｜") return false
  while (i < low.length && (low[i] === "|" || low[i] === "｜" || /\s/.test(low[i]))) i++
  if (i >= low.length) return true
  const tail = low.slice(i)
  if ("dsml".startsWith(tail)) return true
  if (!tail.startsWith("dsml")) return false
  for (let k = 4; k < tail.length; k++) {
    if (tail[k] !== "|" && tail[k] !== "｜" && !/\s/.test(tail[k])) return false
  }
  return true
}

function couldGrowIntoTagCallBuf(buf, at, end) {
  // Fast check on the first 48 chars; only scan further if still all whitespace/bars.
  const sample = buf.slice(at, Math.min(end, at + 48))
  if (!couldGrowIntoTagCallStr(sample)) return false
  if (end - at <= 48) return true
  return couldGrowIntoTagCallStr(buf.slice(at, end))
}

const JSON_TOOL_CALLS_SEQ = '{"tool_calls":[{'

function jsonCallHoldInBuf(buf, lineStart, end) {
  if (lineStart >= end) return false
  let k = 0
  for (let i = lineStart; i < end; i++) {
    const ch = buf.charAt(i)
    if (/\s/.test(ch)) continue
    if (k >= JSON_TOOL_CALLS_SEQ.length || ch !== JSON_TOOL_CALLS_SEQ[k]) return false
    k++
  }
  return true
}

function couldGrowIntoJsonCallLineBuf(buf, lineStart, end) {
  let i = lineStart
  while (i < end && /\s/.test(buf.charAt(i))) i++
  if (i >= end) return true
  if (buf.charAt(i) !== "{") return false
  let k = 0
  for (; i < end; i++) {
    const ch = buf.charAt(i)
    if (/\s/.test(ch)) {
      if (k >= 2 && k <= 12) return false
      continue
    }
    if (k >= JSON_TOOL_CALLS_SEQ.length) return false
    if (ch.toLowerCase() !== JSON_TOOL_CALLS_SEQ[k]) return false
    k++
  }
  return true
}

const TEXT_CALL_TAG_AT_ZERO = new RegExp(`^(?:${TEXT_CALL_TAG_OPEN.source})`, "i")

function textCallHoldInBuf(buf, wantEnd, newlinePositions, ltPositions) {
  if (wantEnd <= 0) return -1
  const lastNl = lastBefore(newlinePositions, wantEnd)
  const lineStart = lastNl + 1
  const json = jsonCallHoldInBuf(buf, lineStart, wantEnd) ? lineStart : -1
  const at = lastBefore(ltPositions, wantEnd)
  if (at < 0) return json
  const span = wantEnd - at
  const head = buf.slice(at, Math.min(wantEnd, at + 64))
  let isTagHold = false
  if (TEXT_CALL_TAG_AT_ZERO.test(head)) {
    isTagHold = true
  } else if (span <= 64) {
    const low = head.toLowerCase()
    isTagHold = TEXT_CALL_MARKS.some((m) => m.toLowerCase().startsWith(low))
  } else if (couldGrowIntoTagCallStr(head)) {
    isTagHold = TEXT_CALL_TAG_AT_ZERO.test(buf.slice(at, wantEnd))
  }
  const tag = isTagHold ? at : -1
  return json >= 0 && (tag < 0 || json < tag) ? json : tag
}

function quotedInBufAt(buf, newlinePositions, fencePositions, at) {
  let lo = 0
  let hi = fencePositions.length - 1
  let count = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (fencePositions[mid] <= at - 3) {
      count = mid + 1
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (count % 2 === 1) return true
  const lineStart = lastBefore(newlinePositions, at) + 1
  const line = buf.slice(lineStart, at).replace(/```/g, "")
  return (line.match(/`/g)?.length ?? 0) % 2 === 1
}

function createTextCallTracker(targetBuf, nlPos, ltPos, fencePos) {
  let tcSafePos = 0
  let tcPrevLen = 0
  let tcSettled = false
  let tcFirstAt = -1
  let tcFirstQuoted = false
  let tcConfirmedEnd = 0

  return {
    reset() {
      tcSafePos = 0
      tcPrevLen = 0
      tcSettled = false
      tcFirstAt = -1
      tcFirstQuoted = false
      tcConfirmedEnd = 0
    },
    cutAt(wantEnd) {
      if (wantEnd <= 0) {
        tcPrevLen = 0
        return -1
      }
      if (tcSettled) {
        if (tcConfirmedEnd <= wantEnd) {
          tcPrevLen = wantEnd
          return tcFirstQuoted ? -1 : tcFirstAt
        }
        tcSettled = false
        tcSafePos = lastBefore(nlPos, Math.min(tcFirstAt, wantEnd)) + 1
      } else if (wantEnd < tcPrevLen && tcSafePos > wantEnd) {
        tcSafePos = lastBefore(nlPos, wantEnd) + 1
      }
      tcPrevLen = wantEnd
      const atLineStart = tcSafePos === 0 || targetBuf.charAt(tcSafePos - 1) === "\n"
      const sub = targetBuf.slice(tcSafePos, wantEnd)
      const m = sub.match(atLineStart ? TEXT_CALL_OPEN : TEXT_CALL_MID_LINE_OPEN)
      if (m) {
        const matchAt = tcSafePos + m.index
        const matchEnd = matchAt + m[0].length
        if (matchEnd < wantEnd) {
          tcFirstAt = matchAt
          tcFirstQuoted = quotedInBufAt(targetBuf, nlPos, fencePos, matchAt)
          tcConfirmedEnd = matchEnd + 1
          tcSettled = true
          tcSafePos = lastBefore(nlPos, matchAt) + 1
          return tcFirstQuoted ? -1 : tcFirstAt
        }
        const matchLineStart = lastBefore(nlPos, matchAt) + 1
        tcSafePos = atLineStart && matchLineStart >= tcSafePos ? matchLineStart : matchAt
        return -1
      }
      const lastNl = lastBefore(nlPos, wantEnd) + 1
      const lastLt = lastBefore(ltPos, wantEnd)
      let nextSafe = wantEnd
      if (couldGrowIntoJsonCallLineBuf(targetBuf, lastNl, wantEnd)) {
        nextSafe = lastNl
      }
      if (lastLt >= tcSafePos && couldGrowIntoTagCallBuf(targetBuf, lastLt, wantEnd)) {
        if (lastLt < nextSafe) nextSafe = lastLt
      }
      tcSafePos = nextSafe
      return -1
    },
  }
}

function createAnswerExtractor(spec = null) {
  const toolHeads = spec
    ? spec.tools.flatMap((t) => {
        const n = toolNameOf(t).toLowerCase()
        return [`${n}(`, `functions.${n}(`]
      })
    : []
  const toolHeadSet = new Set(toolHeads)
  /** Chunked buffer so streaming frames never flatten a growing rope string. */
  const buf = createChunkBuffer()
  /** How many characters of the answer have already been sent. */
  let sent = 0
  /** The answer can grow no more. */
  let closed = false
  /** Nothing more will arrive: stop holding a tail back. */
  let final = false
  /** Where the call the model wrote as text begins, once one is seen. */
  let callAt = -1
  /** True when the reply is (or ends with) a tool action envelope. */
  let toolEnvelope = false

  // Incremental scan state over incoming deltas.
  let firstNonWs = -1
  let headSettled = false
  let headCouldBe = true
  let braceInString = false
  let braceEscaped = false
  let braceDepth = 0
  let braceOutermost = -1
  let lastBrace = -1
  let actState = 0
  let actStart = -1
  const ACTION_WORD = "action"
  const newlinePositions = []
  const ltPositions = []
  const fencePositions = []
  let backtickRun = 0

  // All `{\s*"action"\s*:` occurrences seen so far, in ascending `at` order.
  const envelopes = []
  let openEnvelopeIdxs = []
  let liveClosedIdxs = []
  const closedToolIdxs = []

  const rawTextCallTracker = createTextCallTracker(buf, newlinePositions, ltPositions, fencePositions)

  // Single unified incremental call-scanner + prose buffer when `spec !== null`:
  // line-boundary checkpoints with read-horizon tracking make tail rewinds O(1).
  let scanAt = 0
  let scanCalls = []
  let scanBroken = null
  let scanCallEnd = -1
  let scanHasProse = false
  let scanMemo = {}
  const scanHorizon = { max: 0 }
  let customSeen = null
  let customSafePrefix = 0
  let taintedByCustom = false
  let finalAnswer = ""
  const scanCheckpoints = [{ at: 0, maxRead: 0, proseLen: 0, callsLen: 0, hasProse: false, broken: null, callEnd: -1 }]
  const scanProseBuf = spec ? createChunkBuffer() : null
  const scanNlPositions = []
  const scanLtPositions = []
  const scanFencePositions = []
  let scanBacktickRun = 0
  const scanTextCallTracker = spec
    ? createTextCallTracker(scanProseBuf, scanNlPositions, scanLtPositions, scanFencePositions)
    : null

  const rewindScanProseTo = (targetLen) => {
    if (!scanProseBuf) return
    scanProseBuf.truncate(targetLen)
    while (scanNlPositions.length && scanNlPositions[scanNlPositions.length - 1] >= targetLen) scanNlPositions.pop()
    while (scanLtPositions.length && scanLtPositions[scanLtPositions.length - 1] >= targetLen) scanLtPositions.pop()
    while (scanFencePositions.length && scanFencePositions[scanFencePositions.length - 1] >= targetLen) {
      scanFencePositions.pop()
    }
    const fenceFloor = scanFencePositions.length ? scanFencePositions[scanFencePositions.length - 1] + 3 : 0
    let run = 0
    while (targetLen - 1 - run >= fenceFloor && scanProseBuf.charAt(targetLen - 1 - run) === "`") run++
    scanBacktickRun = run % 3
  }

  const rewindScannerTo = (maxValidPos) => {
    const bound = taintedByCustom ? 0 : maxValidPos
    if (taintedByCustom) taintedByCustom = false
    while (
      scanCheckpoints.length > 1 &&
      (scanCheckpoints[scanCheckpoints.length - 1].at > bound ||
        scanCheckpoints[scanCheckpoints.length - 1].maxRead > bound)
    ) {
      scanCheckpoints.pop()
    }
    const cp = scanCheckpoints[scanCheckpoints.length - 1]
    scanAt = cp.at
    scanHorizon.max = cp.maxRead
    scanCalls.length = cp.callsLen
    scanHasProse = cp.hasProse
    scanBroken = cp.broken
    scanCallEnd = cp.callEnd
    scanMemo = {}
    rewindScanProseTo(cp.proseLen)
    if (cp.proseLen === 0) scanTextCallTracker?.reset()
  }

  const recordCheckpointIfLineStart = (p) => {
    if (p > 0 && buf.charAt(p - 1) === "\n" && scanCheckpoints[scanCheckpoints.length - 1].at < p) {
      if (p > scanHorizon.max) scanHorizon.max = p
      scanCheckpoints.push({
        at: p,
        maxRead: scanHorizon.max,
        proseLen: scanProseBuf.length,
        callsLen: scanCalls.length,
        hasProse: scanHasProse,
        broken: scanBroken,
        callEnd: scanCallEnd,
      })
    }
  }

  const appendScanProse = (chunk) => {
    if (!chunk || !scanProseBuf) return
    if (!scanHasProse && /\S/.test(chunk)) scanHasProse = true
    const base = scanProseBuf.length
    scanProseBuf.push(chunk)
    for (let i = 0; i < chunk.length; i++) {
      const pos = base + i
      const c = chunk[i]
      if (c === "\n") scanNlPositions.push(pos)
      else if (c === "<") scanLtPositions.push(pos)
      if (c === "`") {
        scanBacktickRun++
        if (scanBacktickRun === 3) {
          scanFencePositions.push(pos - 2)
          scanBacktickRun = 0
        }
      } else {
        scanBacktickRun = 0
      }
    }
  }

  const stepIncrementalScanner = (wantEnd) => {
    if (customSeen !== null) {
      if (
        wantEnd < scanAt ||
        (scanAt > customSafePrefix && buf.slice(customSafePrefix, scanAt) !== customSeen.slice(customSafePrefix, scanAt))
      ) {
        rewindScannerTo(Math.min(wantEnd, customSafePrefix))
      }
      customSeen = null
      customSafePrefix = 0
    } else if (wantEnd < scanAt) {
      rewindScannerTo(wantEnd)
    }
    let p = scanAt
    while (p < wantEnd) {
      recordCheckpointIfLineStart(p)
      const lineStart = p === 0 || buf.charAt(p - 1) === "\n"
      let seg = lineStart
        ? segmentAtBuf(
            buf,
            wantEnd,
            newlinePositions,
            p,
            spec,
            toolHeads,
            toolHeadSet,
            scanMemo,
            scanHasProse || scanCalls.length > 0,
            scanHorizon,
          )
        : null
      if (seg?.junk && !(scanCallEnd >= 0 && buf.slice(scanCallEnd, p).trim() === "")) seg = null
      if (seg?.open) break
      if (seg) {
        if (seg.calls.length) scanCalls.push(...seg.calls)
        else if (seg.broken) scanBroken ??= seg.broken
        else if (!seg.junk) appendScanProse(buf.slice(p, seg.end))
        if (seg.junk || seg.calls.length || seg.broken) scanCallEnd = seg.end
        p = seg.end
        if (p > scanHorizon.max) scanHorizon.max = p
        continue
      }
      const nl = firstAtOrAfter(newlinePositions, p, wantEnd)
      const end = nl === -1 ? wantEnd : nl + 1
      appendScanProse(buf.slice(p, end))
      p = end
      if (p > scanHorizon.max) scanHorizon.max = p
    }
    recordCheckpointIfLineStart(p)
    scanAt = p
  }

  const stepCustomString = (wantStr, isFinal, commonPrefixLen) => {
    let mismatch = wantStr.length < scanAt
    if (!mismatch && scanAt > 0) {
      if (customSeen !== null) {
        mismatch = !wantStr.startsWith(customSeen.slice(0, scanAt))
      } else if (scanAt > commonPrefixLen) {
        mismatch = true
      }
    }
    if (mismatch) {
      rewindScannerTo(Math.min(commonPrefixLen, wantStr.length))
    }
    // Switching from the chunk buffer to a flattened/unwrapped string invalidates
    // any partial objectEnd memo recorded on the buffer.
    if (customSeen === null || isFinal) scanMemo = {}
    const text = isFinal ? `${wantStr}\n` : wantStr
    if (!isFinal) taintedByCustom = true
    customSeen = text
    customSafePrefix = commonPrefixLen
    let p = scanAt
    let syntheticNlAppended = false
    while (p < text.length) {
      const lineStart = p === 0 || text[p - 1] === "\n"
      let seg = lineStart
        ? segmentAt(text, p, spec, scanMemo, scanHasProse || scanCalls.length > 0, isFinal)
        : null
      if (seg?.junk && !(scanCallEnd >= 0 && text.slice(scanCallEnd, p).trim() === "")) seg = null
      if (seg?.open) {
        if (!isFinal) break
        appendScanProse(text.slice(p))
        if (isFinal) syntheticNlAppended = true
        p = text.length
        break
      }
      if (seg) {
        if (seg.calls.length) scanCalls.push(...seg.calls)
        else if (seg.broken) scanBroken ??= seg.broken
        else if (!seg.junk) {
          appendScanProse(text.slice(p, seg.end))
          if (isFinal && seg.end === text.length) syntheticNlAppended = true
        }
        if (seg.junk || seg.calls.length || seg.broken) scanCallEnd = seg.end
        p = seg.end
        continue
      }
      const nl = text.indexOf("\n", p)
      const end = nl === -1 ? text.length : nl + 1
      appendScanProse(text.slice(p, end))
      if (isFinal && end === text.length) syntheticNlAppended = true
      p = end
    }
    scanAt = p
    if (isFinal) {
      const fullProse = scanProseBuf.joinAll()
      const out = syntheticNlAppended && fullProse.endsWith("\n") ? fullProse.slice(0, -1) : fullProse
      return scanCalls.length ? out.trimEnd() : out
    }
    return null
  }

  const advanceTailState = (e) => {
    if (e.tailState === 2) return false
    const total = buf.length
    while (e.tailPos < total) {
      const ch = buf.charAt(e.tailPos)
      if (/\s/.test(ch)) {
        e.tailPos++
        continue
      }
      if (e.tailState === 0 && ch === "`") {
        const rem = total - e.tailPos
        if (rem < 3) return false
        if (buf.slice(e.tailPos, e.tailPos + 3) === "```") {
          e.tailPos += 3
          e.tailState = 1
          continue
        }
      }
      e.tailState = 2
      return false
    }
    return true
  }

  const closeEnvelopeIfReady = (idx) => {
    const e = envelopes[idx]
    if (e.close >= 0) return true
    const c = objectEndInBuf(buf, e.at, e.memo)
    if (c < 0) return false
    e.close = c
    e.tailPos = c + 1
    e.tailState = 0
    try {
      const obj = JSON.parse(buf.slice(e.at, c + 1))
      e.validJson = true
      e.isAction = isActionEnvelope(obj)
      e.isTool = isToolActionEnvelope(obj)
      if (e.isAction) e.asked = askAnswer(obj)
    } catch {
      e.validJson = false
    }
    if (e.isTool) {
      let runStart = e.hasProseBefore ? e.fenceStart : 0
      for (let k = closedToolIdxs.length - 1; k >= 0; k--) {
        const prev = envelopes[closedToolIdxs[k]]
        if (prev.close >= e.fenceStart) continue
        if (isCleanFenceTailBuf(buf, prev.close + 1, e.fenceStart)) {
          runStart = prev.toolRunStart
        }
        break
      }
      e.toolRunStart = runStart
      closedToolIdxs.push(idx)
    }
    liveClosedIdxs.push(idx)
    return true
  }

  const scanDelta = (delta, baseOffset) => {
    for (let j = 0; j < delta.length; j++) {
      const pos = baseOffset + j
      const c = delta[j]
      if (firstNonWs < 0 && !/\s/.test(c)) firstNonWs = pos
      if (c === "\n") newlinePositions.push(pos)
      else if (c === "<") ltPositions.push(pos)

      if (c === "`") {
        backtickRun++
        if (backtickRun === 3) {
          fencePositions.push(pos - 2)
          backtickRun = 0
        }
      } else {
        backtickRun = 0
      }

      // 1) String-aware outermost open `{`
      if (braceInString) {
        if (braceEscaped) braceEscaped = false
        else if (c === "\\") braceEscaped = true
        else if (c === '"') braceInString = false
      } else if (c === '"') {
        braceInString = true
      } else if (c === "{") {
        if (braceDepth === 0) braceOutermost = pos
        braceDepth++
      } else if (c === "}") {
        if (braceDepth > 0) braceDepth--
        if (braceDepth === 0) braceOutermost = -1
      }

      // 2) Last `{` anywhere and `/\{\s*"action"\s*:/gi` DFA
      if (c === "{") {
        lastBrace = pos
        actStart = pos
        actState = 1
      } else if (actState === 1) {
        if (c === '"') actState = 2
        else if (!/\s/.test(c)) actState = 0
      } else if (actState >= 2 && actState <= 7) {
        if (c.toLowerCase() === ACTION_WORD[actState - 2]) actState++
        else actState = 0
      } else if (actState === 8) {
        if (c === '"') actState = 9
        else actState = 0
      } else if (actState === 9) {
        if (c === ":") {
          const fenceStart = fenceStartBeforeBuf(buf, actStart)
          const idx = envelopes.length
          envelopes.push({
            at: actStart,
            fenceStart,
            hasProseBefore: firstNonWs >= 0 && firstNonWs < fenceStart,
            memo: {},
            close: -1,
            validJson: false,
            isAction: false,
            isTool: false,
            asked: null,
            toolRunStart: -1,
            tailPos: 0,
            tailState: 0,
          })
          openEnvelopeIdxs.push(idx)
          actState = 0
        } else if (!/\s/.test(c)) {
          actState = 0
        }
      }
    }

    if (!headSettled && firstNonWs >= 0) {
      const h = couldBeEnvelopeInBuf(buf, firstNonWs)
      headCouldBe = h.value
      headSettled = h.settled
    }

    if (openEnvelopeIdxs.length) {
      const stillOpen = []
      for (const idx of openEnvelopeIdxs) {
        if (!closeEnvelopeIfReady(idx)) stillOpen.push(idx)
      }
      openEnvelopeIdxs = stillOpen
    }

    if (liveClosedIdxs.length) {
      const stillLive = []
      for (const idx of liveClosedIdxs) {
        advanceTailState(envelopes[idx])
        if (envelopes[idx].tailState !== 2) stillLive.push(idx)
      }
      liveClosedIdxs = stillLive
    }
  }

  const toolEnvelopeRunEndingAt = (limit) => {
    if (closedToolIdxs.length === 0) return -1
    for (let k = closedToolIdxs.length - 1; k >= 0; k--) {
      const e = envelopes[closedToolIdxs[k]]
      if (e.close >= limit) continue
      return isCleanFenceTailBuf(buf, e.close + 1, limit) ? e.toolRunStart : -1
    }
    return -1
  }

  const appendedAtStreaming = () => {
    for (let k = liveClosedIdxs.length - 1; k >= 0; k--) {
      const e = envelopes[liveClosedIdxs[k]]
      if (e.at === 0) continue
      if (!advanceTailState(e)) continue
      if (e.isAction && e.hasProseBefore) return e
    }
    return null
  }

  const pendingAtStreaming = () => {
    // 1) A complete tool envelope currently at the tail of `buf`
    for (let k = liveClosedIdxs.length - 1; k >= 0; k--) {
      const e = envelopes[liveClosedIdxs[k]]
      if (!advanceTailState(e)) continue
      if (e.isTool) {
        const tool = e.toolRunStart
        if (tool > 0 && firstNonWs >= 0 && firstNonWs < tool) return tool
        break
      }
    }

    // 2) An unclosed outer `{` or an `{"action":` / trailing `{` whose tail does not parse
    let hold = -1
    let holdFence = -1
    const open = braceDepth > 0 ? braceOutermost : -1
    if (open >= 0 && couldBeEnvelopeInBuf(buf, open).value) hold = open

    const lastEnvAt = envelopes.length ? envelopes[envelopes.length - 1].at : -1
    let matchedPartial = false
    if (lastBrace > 0 && lastBrace > lastEnvAt) {
      if (couldBeEnvelopeInBuf(buf, lastBrace).value) {
        if (hold < 0 || lastBrace < hold) {
          hold = lastBrace
          holdFence = -1
        }
        matchedPartial = true
      }
    }
    if (!matchedPartial) {
      for (let k = envelopes.length - 1; k >= 0; k--) {
        const e = envelopes[k]
        if (e.at === 0) continue
        if (e.validJson && e.close >= 0 && e.tailState !== 2 && advanceTailState(e)) {
          continue // complete and not an envelope: an example, closed
        }
        if (hold < 0 || e.at < hold) {
          hold = e.at
          holdFence = e.fenceStart
        }
        break
      }
    }

    if (hold < 0) return -1
    const start = holdFence >= 0 ? holdFence : fenceStartBeforeBuf(buf, hold)
    const run = toolEnvelopeRunEndingAt(start)
    const from = run >= 0 ? run : start
    return firstNonWs >= 0 && firstNonWs < from ? from : -1
  }

  /**
   * What the answer should be, given everything received so far.
   *
   * A reply that starts like an envelope is ambiguous until EOF: it can also
   * be a JSON example followed by prose. Hold that candidate until its complete
   * shape is known, so decoding it never discards later text. Ordinary prose
   * and reasoning still stream as they arrive.
   */
  const answerFinal = (raw) => {
    const leading = stripLeadingToolEnvelopes(raw)
    if (leading.found) {
      let allMapped = true
      for (const obj of leading.objects ?? []) {
        const call = declaredCallFromToolEnvelope(obj, spec)
        if (call) scanCalls.push(call)
        else allMapped = false
      }
      if (!leading.text.trim()) {
        if (!allMapped) {
          toolEnvelope = true
          return ""
        }
        return ""
      }
      raw = leading.text
    }
    if (couldBeEnvelope(raw)) {
      if (isEnvelope(raw)) return unwrapAnswer(raw)
      // The reply is a tool action envelope — a review with a `tool` payload —
      // the assistant asking its own client to run something. Nothing here can
      // run it and the raw object is not an answer, so nothing of it goes out
      // and the turn ends as the error in `textCall()` (TOOL_ENVELOPE).
      if (toolEnvelopeAt(raw) === 0) {
        toolEnvelope = true
        return ""
      }
      const loose = looseEnvelopeAnswer(raw)
      if (loose !== null) return loose
      // Preserve the decoded prefix if upstream ended inside the answer string.
      // A closed string followed by prose is an example, so keep it verbatim.
      // The field is the verb's: a cut-short ask ends inside `question`, and
      // reading only `taskCompletion` sent the raw object out instead.
      const start = answerStart(raw, answerField(raw))
      if (start >= 0) {
        const decoded = decodeJsonString(raw.slice(start))
        if (!decoded.ended) return decoded.text
      }
      // The stream ended inside a later member of a run of tool envelopes —
      // measured 2026-11-19, two of them back to back — so a complete one ends
      // exactly where the truncated one opens: all of it is tool traffic, and
      // none of it goes out as text.
      const partial = outermostOpenBrace(raw)
      if (partial > 0 && toolEnvelopeAt(raw.slice(0, partial)) === 0) {
        toolEnvelope = true
        return ""
      }
      return stripTrailingEnvelope(raw)
    }
    const appended = appendedEnvelopeAt(raw)
    if (appended > 0) {
      // A completion after prose is bookkeeping; an ask after prose is the
      // question, and dropping it left the user with prose and nothing to answer.
      const tail = raw
        .slice(appended)
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim()
      return proseWithTrailingEnvelope(raw.slice(0, appended), tail)
    }
    // no envelope at all: the reply is its own answer
    // prose first, a tool action envelope after it: the answer is cut where
    // the envelope begins, and the turn ends as the error in `textCall()`
    // (TOOL_ENVELOPE) — the same cut a DSML block written after prose gets
    const toolAt = toolEnvelopeAt(raw)
    if (toolAt >= 0) {
      const call = declaredCallAt(raw, toolAt, spec)
      if (call) scanCalls.push(call)
      else toolEnvelope = true
      return raw.slice(0, toolAt)
    }
    // The stream can end inside a later member of a run instead: complete
    // tool envelopes ending where the truncated one opens are tool traffic
    // too, and treating them as text would leak them out. A truncated
    // opening with nothing tool-shaped in front of it keeps the original
    // treatment: it stays text, like a truncated answer.
    const pendingAt = appendedEnvelopePendingAt(raw)
    if (pendingAt >= 0) {
      const run = raw.slice(pendingAt)
      const partial = outermostOpenBrace(run)
      if (partial > 0 && toolEnvelopeAt(run.slice(0, partial)) >= 0) {
        toolEnvelope = true
        return raw.slice(0, pendingAt)
      }
    }
    return stripTrailingEnvelope(raw)
  }

  const emitFromTrackedBuf = (targetBuf, limit, tracker, nlPos, ltPos) => {
    const cutAt = tracker.cutAt(limit)
    let end = limit
    if (cutAt >= 0) {
      callAt = cutAt
      end = cutAt
    } else {
      const hold = textCallHoldInBuf(targetBuf, limit, nlPos, ltPos)
      if (hold >= 0) end = hold
    }
    if (end <= sent) return ""
    const out = targetBuf.slice(sent, end)
    sent = end
    return out
  }

  /**
   * The answer, cut where a tool call the model wrote as text begins.
   *
   * Nothing after that point is the answer: it is the call, and OrcaTerm was
   * sent no tools for it to be a call to. Holding it back is also what keeps a
   * half-arrived tag from going out: the whole point is that the client never
   * sees the opening bars of a DSML invoke as prose.
   *
   * What is in a code fence or in backticks is being shown, not written, so a
   * quoted tag is ordinary text and the reply goes on (trae's rule).
   */
  const emitCustomString = (wantStr, safePrefixLen) => {
    // The agent's calls come out first: what is left is the answer, and a call
    // still arriving is held, not sent as prose.
    if (spec && !final) {
      stepCustomString(wantStr, false, safePrefixLen)
      return emitFromTrackedBuf(scanProseBuf, scanProseBuf.length, scanTextCallTracker, scanNlPositions, scanLtPositions)
    }
    const want = spec ? stepCustomString(wantStr, true, safePrefixLen) : wantStr
    const at = textCallAt(want, final)
    let cut = want
    if (at >= 0 && !quoted(want.slice(0, at))) {
      callAt = at
      cut = want.slice(0, at)
    } else if (!final) {
      // Still arriving: the `<` at the tail may be the start of one, so hold it.
      // At the end there is nothing more to wait for, and the text as it stands is
      // the answer — `the answer is a < b` must not lose its ` < b`.
      const hold = textCallHold(want)
      if (hold >= 0) cut = want.slice(0, hold)
    }
    if (cut.length <= sent) return ""
    const out = cut.slice(sent)
    sent = cut.length
    return out
  }

  const emitPrefix = (wantEnd) => {
    if (!spec) {
      return emitFromTrackedBuf(buf, wantEnd, rawTextCallTracker, newlinePositions, ltPositions)
    }
    stepIncrementalScanner(wantEnd)
    return emitFromTrackedBuf(scanProseBuf, scanProseBuf.length, scanTextCallTracker, scanNlPositions, scanLtPositions)
  }

  const emitStreaming = () => {
    if (firstNonWs < 0 || headCouldBe) {
      return spec ? emitPrefix(0) : ""
    }
    const appended = appendedAtStreaming()
    if (appended) {
      if (appended.asked) {
        const prose = buf.slice(0, appended.fenceStart)
        const full = prose.endsWith("\n") ? `${prose}${appended.asked}` : `${prose}\n${appended.asked}`
        return emitCustomString(full, appended.fenceStart)
      }
      return emitPrefix(appended.fenceStart)
    }

    // A trailing object is still arriving and could be the envelope: hold from
    // there rather than show `{"action":` as prose. Once it parses and turns out
    // not to be one, this stops matching and the text flows again.
    const pending = pendingAtStreaming()
    const wantEnd = pending > 0 ? pending : Math.max(0, buf.length - ENVELOPE_TAIL)
    return emitPrefix(wantEnd)
  }

  return {
    /** A raw delta in; returns the part of the answer to send on now. */
    push(delta) {
      if (!delta || closed) return ""
      const baseOffset = buf.length
      buf.push(delta)
      scanDelta(delta, baseOffset)
      // Deliberately never closes here. A complete envelope-shaped object is
      // only "trailing" as far as what has arrived: if more text follows it, it
      // was an example inside the answer, not the envelope, and closing early
      // dropped everything after it. Cutting the *output* is enough — sending
      // stops at the object — and `finish()` is what ends the stream.
      return emitStreaming()
    },
    /** Whatever is held back when the stream ends. */
    finish() {
      if (closed) return ""
      // Nothing more is coming: judge the whole text as it stands, without
      // holding a tail back for an envelope that will never arrive.
      final = true
      const raw = buf.joinAll()
      const finalAns = answerFinal(raw)
      finalAnswer = finalAns
      let commonPrefix = 0
      if (finalAns === raw) {
        commonPrefix = raw.length
      } else {
        const lim = Math.min(raw.length, finalAns.length)
        while (commonPrefix < lim && raw.charCodeAt(commonPrefix) === finalAns.charCodeAt(commonPrefix)) {
          commonPrefix++
        }
      }
      const out = emitCustomString(finalAns, commonPrefix)
      closed = true
      return out
    },
    /**
     * The call the model wrote as text, once the stream is over: an error string
     * when there was one, "" when the reply was an answer. Read after `finish()`,
     * so the answer up to the call has already gone out and nothing of the call
     * itself has.
     */
    textCall() {
      if (callAt >= 0) return TEXT_CALL
      return toolEnvelope ? TOOL_ENVELOPE : ""
    },
    /** The calls for the agent's tools taken out of the reply, read after `finish()`. */
    calls() {
      return spec ? scanCalls : []
    },
    /** `"cut"` or `"unreadable"` when the reply meant a call that couldn't be read, read after `finish()`. */
    broken() {
      return spec && !scanCalls.length ? scanBroken : null
    },
    /** The envelope-unwrapped reply before call stripping, for the retry turn. */
    rawAnswer() {
      return finalAnswer
    },
  }
}

/** Whether `s` (all of it, now that nothing more will arrive) is an envelope. */
function isEnvelope(s) {
  const t = s
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim()
  if (!t.startsWith("{")) return false
  try {
    const o = JSON.parse(t)
    return isActionEnvelope(o)
  } catch {
    return false
  }
}


/**
 * The answer of an envelope that is not JSON, or null when `s` (all of it)
 * isn't one.
 *
 * The assistant writes the envelope itself, and a long Markdown answer comes
 * with its line breaks written as they are and its quotes left bare (#564):
 *
 *   {"action": "completion", "ph_1": "--", "taskCompletion": "## 结论
 *
 *   把 "案例模块" 改成…"}
 *
 * `JSON.parse` refuses that, and the whole object went out as the reply. The
 * shape is still unmistakable: it opens with the action key, it carries
 * `taskCompletion`, and nothing follows its closing brace. So the answer is
 * everything from the field's opening quote to the last quote before that
 * brace (after any short fields written after it, such as `"ph_2": "--"`),
 * with the escapes that are there decoded and everything else kept.
 */
function looseEnvelopeAnswer(s) {
  const t = String(s ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim()
  if (!/^\{\s*"action"\s*:\s*"[A-Za-z_]+"\s*,/i.test(t)) return null
  const field = answerField(t)
  const start = answerStart(t, field)
  if (start < 0) return null
  let body = t.slice(start)
  const close = /\s*\}$/.exec(body)
  if (!close) return null
  body = body.slice(0, close.index)
  // Fields written after the answer are not part of it: a short "ph_2": "--",
  // and behind an ask's question the "options": [...] when the question was
  // written with its bare line breaks and its string never closed.
  const after = /\s*,\s*"[A-Za-z_]\w*"\s*:\s*(?:"[^"\n\\]*"|[-\w.]+|\[[^\[\]]*\]|\{[^{}]*\})\s*$/
  for (let m; (m = after.exec(body)); ) body = body.slice(0, m.index)
  if (!body.endsWith('"')) return null
  const answer = decodeLooseString(body.slice(0, -1))
  if (field !== "question") return answer
  // The choices are behind the question, still as written: read them when the
  // array parses, and answer with both as usual.
  const opts = /\s*"options"\s*:\s*(\[[^\[\]]*\])\s*\}/i.exec(t)
  let choices = []
  if (opts) {
    try {
      choices = JSON.parse(opts[1])
    } catch {
      choices = []
    }
  }
  return askAnswer({ question: answer, options: choices })
}

/** A JSON string's body as written by hand: escapes decoded, a bare quote or line break kept. */
function decodeLooseString(s) {
  let out = ""
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const next = s[i + 1]
    if (ch !== "\\" || next === undefined) {
      out += ch
      continue
    }
    if (next === "u" && /^[0-9a-f]{4}$/i.test(s.slice(i + 2, i + 6))) {
      out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16))
      i += 5
      continue
    }
    // an escape JSON doesn't have (a Windows path's `\U`) stays as written
    out += JSON_ESCAPES[next] ?? ch + next
    i += 1
  }
  return out
}

/** The answer in a whole reply: the envelope's, or the reply itself when it is prose. */
function answerOf(text) {
  return answerAndCall(text).text
}

/**
 * The answer in a whole reply, and whether a call written as text was cut out of
 * it.
 *
 * The call has to come from the extractor that did the cutting: answerOf returns
 * the prose in front of the block, so scanning that output again for a tag
 * always says no. A call carried only as thinking was then handed over as a
 * normal answer with a 200, which is the harm this reading exists to stop
 * (found in review).
 */
function answerAndCall(text, spec = null) {
  const ex = createAnswerExtractor(spec)
  const body = ex.push(String(text ?? "")) + ex.finish()
  return { text: body, call: ex.textCall(), calls: ex.calls(), broken: ex.broken() }
}

/**
 * Upstream error codes → the status we answer magpie with.
 *
 * Measured (2026-10-27): OrcaTerm's AI gateway reports a failure as
 * `[ERROR]: …` inside the SSE — exhausted quota, rate limiting and an
 * unavailable model alike — while the HTTP status stays 200. Handed back to the
 * client as body text, magpie would take it for a normal answer: it would not
 * fail over to the next account, nor let this account rest — so it has to
 * become an error status.
 */
const ERROR_MAP = [
  // monthly quota gone: another account is worth trying, so mark it 429 and
  // magpie moves to the next one
  { re: /quota|额度|次数已用完|余额不足|allowance|insufficient/i, status: 429, type: "rate_limit_error" },
  // rate limited: the same, but it has to wait a while
  { re: /rate.?limit|too many|频繁|限流/i, status: 429, type: "rate_limit_error" },
  // sign-in problem: mark the account as needing to sign in again
  { re: /NEED_UIN_AND_SKEY|VERIFY_SKEY_UIN_FAILED|VERIFY_LOGIN_FAILED|VERIFY_USER_FAILED|unauthorized|登录/i, status: 401, type: "authentication_error" },
]

/** Which status to answer with, judged from upstream's error text. */
function errorStatus(text, pacer) {
  const t = String(text ?? "")
  for (const m of ERROR_MAP) {
    if (m.re.test(t)) {
      // A rate limit is the one error the plugin can act on: hold this account's
      // next requests back instead of walking straight into the same wall.
      if (m.status === 429) pacer?.penalize()
      return m
    }
  }
  // every other upstream error (model unavailable, internal error) counts as a
  // server fault, so magpie fails over
  return { status: 502, type: "upstream_error" }
}

/** At most this much of the stream head is read: enough to see whether the first frame is an answer or an error. */
const SSE_PEEK_LIMIT = 8 * 1024

/** Cancel without waiting for a peer that may keep its socket open. */
function releaseReader(reader) {
  if (!reader) return
  try {
    void reader.cancel().catch(() => {})
  } catch {
    /* already released */
  }
  try {
    reader.releaseLock()
  } catch {
    /* a pending read owns the lock until cancellation completes */
  }
}

/**
 * Read the stream head until it's clear whether this is an answer or an error —
 * following packages/codearts' peekAnswer.
 *
 * Returns { verdict, code, chunks, reader, text }:
 *   verdict is "answer" or "error"; chunks are the raw bytes already read, and
 *   they must be replayed, or the opening text is lost.
 */
async function peekAnswer(body) {
  const head = { verdict: "", code: "", chunks: [], reader: null, text: "", decoder: new TextDecoder() }
  if (!body) return head
  head.reader = body.getReader()
  let done = false
  try {
    for (;;) {
      const v = classifyHead(head.text, done)
      if (v) {
        head.verdict = v
        break
      }
      if (head.text.length >= SSE_PEEK_LIMIT) break
      const r = await head.reader.read()
      if (r.done) {
        done = true
        continue
      }
      head.chunks.push(r.value)
      head.text += head.decoder.decode(r.value, { stream: true })
    }
  } catch (err) {
    releaseReader(head.reader)
    throw err
  }
  if (head.verdict === "error") {
    // an error stream is dropped outright; cancel isn't awaited, it can hang on
    // a live stream
    releaseReader(head.reader)
  }
  return head
}

/**
 * Look for an error frame among the head bytes read so far.
 * When `done` is true and no error has shown up, the stream is a normal answer
 * (or an empty one).
 */
function classifyHead(text, done) {
  const [lines, rest] = takeSseLines(text)
  if (done && rest.trim()) lines.push(rest)
  for (const line of lines) {
    const ev = parseSseLine(line)
    if (!ev) continue
    if (ev.error) return "error"
    // text means it's an answer; no need to wait for more
    if (ev.content || ev.reasoning || typeof ev.full === "string") return "answer"
  }
  if (done) return "answer"
  return ""
}

/** Pull upstream's error text out of the stream head already read. */
function errorCodeFromHead(text) {
  const [lines, rest] = takeSseLines(text)
  if (rest.trim()) lines.push(rest)
  for (const line of lines) {
    const ev = parseSseLine(line)
    if (ev?.error) return ev.error
  }
  return "the upstream returned an error"
}

/** Splice the bytes peek read back into the stream, then read the rest. */
function replayBody(head) {
  let i = 0
  return new ReadableStream({
    async pull(controller) {
      if (i < head.chunks.length) {
        controller.enqueue(head.chunks[i++])
        return
      }
      try {
        const r = await head.reader.read()
        if (r.done) {
          releaseReader(head.reader)
          controller.close()
          return
        }
        controller.enqueue(r.value)
      } catch (err) {
        releaseReader(head.reader)
        controller.error(err)
      }
    },
    cancel(reason) {
      releaseReader(head.reader)
    },
  })
}

/**
 * Turn the upstream SSE byte stream into an OpenAI chat.completion.chunk stream.
 * Upstream sends increments (content is what this frame adds), so the delta goes
 * out as is; when a frame turns out to carry the cumulative value (longer than
 * what was sent and starting with it), it is converted to an increment.
 */
function upstreamToOpenAI(upstreamBody, { model, pacer, tools = null, retry = null, retryText = null }) {
  const encoder = new TextEncoder()
  const id = uid("chatcmpl-")
  const created = Math.floor(Date.now() / 1000)
  let emitText = 0
  let emitNonWs = 0
  let closed = false
  let currentBody = upstreamBody
  let reader = null

  // Upstream has to be closed when the client disconnects or cancels, or the
  // connection leaks.
  //
  // reader only: once getReader() has been called the body is locked, and
  // currentBody.cancel() then throws "Cannot cancel a locked ReadableStream".
  // reader.cancel() returns a promise, and it isn't awaited — it can hang on a
  // live stream.
  const releaseUpstream = () => {
    if (!reader) {
      try {
        currentBody?.cancel?.()?.catch?.(() => {})
      } catch {
        /* ignore */
      }
      return
    }
    releaseReader(reader)
    reader = null
  }

  const chunk = (delta, finish = null, extra = {}) =>
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finish, logprobs: null }],
      ...extra,
    })}\n\n`

  const stream = new ReadableStream({
    async start(controller) {
      const push = (s) => controller.enqueue(encoder.encode(s))
      // first chunk: carries the role, which is how the client builds the message
      push(chunk({ role: "assistant", content: "" }))

      let retried = false
      try {
        for (;;) {
          const answer = createAnswerExtractor(tools)
          const dsml = tools ? createDsmlCallFilter(tools) : null
          let sentContent = ""
          let sentReasoning = ""
          let buf = ""
          let attemptDone = false
          reader = currentBody.getReader()
          const decoder = new TextDecoder()

          // A final line without a newline follows exactly the same path as every
          // complete line, including error classification and account cool-down.
          const absorb = (line) => {
            const ev = parseSseLine(line)
            if (!ev) return
            if (ev.done) {
              attemptDone = true
              return
            }
            if (ev.error) {
              closed = true
              const m = errorStatus(ev.error, pacer)
              controller.error(Object.assign(new Error(`OrcaTerm: ${ev.error}`), { statusCode: m.status }))
              return
            }
            const textDelta = typeof ev.full === "string" ? fullToDelta(ev.full, sentContent) : (ev.content ?? "")
            if (textDelta) {
              sentContent += textDelta
              const cleaned = dsml ? dsml.push(textDelta) : textDelta
              if (cleaned) {
                const visible = answer.push(cleaned)
                if (visible) {
                  emitText += visible.length

                  if (/\S/.test(visible)) emitNonWs += 1
                  push(chunk({ content: visible }))
                }
              }
            }
            const reasonDelta = ev.reasoning ?? ""
            if (reasonDelta) {
              sentReasoning += reasonDelta
              push(chunk({ reasoning_content: reasonDelta }))
            }
          }

          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            const [lines, rest] = takeSseLines(buf)
            buf = rest
            for (const line of lines) {
              absorb(line)
              if (closed) return
              if (attemptDone) break
            }
            if (attemptDone) break
          }
          if (!attemptDone) {
            const [tailLines, tailRest] = takeSseLines(buf)
            const pending = tailRest.trim() ? [...tailLines, tailRest] : tailLines
            for (const line of pending) {
              absorb(line)
              if (closed) return
              if (attemptDone) break
            }
          }

          if (closed) return
          // Whatever the extractor is still holding belongs to the answer, and it
          // has to go out before the "thinking but no text" fallback decides there
          // was no text at all.
          if (dsml) {
            const flushed = dsml.finish()
            if (flushed) {
              const visible = answer.push(flushed)
              if (visible) {
                emitText += visible.length

                if (/\S/.test(visible)) emitNonWs += 1
                push(chunk({ content: visible }))
              }
            }
          }
          const held = answer.finish()
          let written = answer.textCall()
          let calls = dsml && dsml.calls().length ? [...dsml.calls(), ...answer.calls()] : answer.calls()
          let broken = answer.broken()
          let tail = held
          let failedReply = answer.rawAnswer()
          // Upstream sent thinking but no text: turn the thinking into text
          // before closing, so the client doesn't show a blank answer.
          // Thinking can be the envelope too (#564): its answer is the text, and
          // it can carry the call as well, so it passes the same guard.
          if (emitText === 0 && !written && !tail && !calls.length && !broken && sentReasoning) {
            const ans = answerAndCall(sentReasoning, tools)
            if (ans.call) {
              tail = ans.text
              written = ans.call
            } else if (ans.calls.length) {
              tail = ans.text
              calls = ans.calls
            } else if (ans.broken) {
              tail = ans.text
              broken = ans.broken
              failedReply = sentReasoning
            } else {
              tail = ans.text || sentReasoning
            }
          }

          // A reply meant as a call that still can't be read, and nothing has
          // gone out to the client yet: ask once more, unseen, with the failed
          // reply and a short correction (catpaw 0.2.10, plugins#2788). Prose
          // already on the wire can't be asked again here; the gateway retries.
          if (!written && !calls.length && broken && emitText === 0 && !retried && retry) {
            retried = true
            releaseUpstream()
            const next = await retry(failedReply)
            if (closed) {
              try {
                next?.body?.cancel?.()?.catch?.(() => {})
              } catch {
                /* ignore */
              }
              return
            }
            if (next?.errorResponse) {
              closed = true
              controller.error(
                Object.assign(new Error(next.message || "OrcaTerm retry failed"), { statusCode: next.status || 502 }),
              )
              return
            }
            currentBody = next.body
            continue
          }

          if (written && !calls.length && emitNonWs === 0 && !retried && retryText) {
            retried = true
            releaseUpstream()
            const next = await retryText()
            if (closed) {
              try {
                next?.body?.cancel?.()?.catch?.(() => {})
              } catch {
                /* ignore */
              }
              return
            }
            if (next?.errorResponse) {
              closed = true
              controller.error(
                Object.assign(new Error(next.message || "OrcaTerm retry failed"), { statusCode: next.status || 502 }),
              )
              return
            }
            currentBody = next.body
            continue
          }

          if (tail) {
            push(chunk({ content: tail }))
            emitText += tail.length
            if (/\S/.test(tail)) emitNonWs += 1
          }
          if (written || (!calls.length && broken)) {
            closed = true
            const message = written ? `OrcaTerm: ${written}` : brokenCallMessage(broken)
            push(`data: ${JSON.stringify({ error: { message, type: "api_error", code: "text_tool_call" } })}\n\n`)
            controller.close()
            return
          }
          closed = true
          let reason = "stop"
          // The agent's calls, taken out of the text: the turn ends on them, so
          // the agent runs them instead of reading the turn as finished.
          if (calls.length) {
            push(chunk({ tool_calls: calls.map((c, index) => ({ index, ...c })) }))
            reason = "tool_calls"
          }
          push(chunk({}, reason))
          // No usage is reported: upstream returns no token counts, and the
          // character count here is only an estimate. Reported to magpie as real
          // usage it would make both cost and context statistics wrong; better to
          // report nothing and let the client know there is no such number.
          push("data: [DONE]\n\n")
          controller.close()
          return
        }
      } catch (err) {
        // Interrupted while reading (abort / connection reset): this stream has
        // to end with an error. Earlier a "connection lost" text was sent here
        // and the stream stopped normally, so the client took it for an answer
        // and magpie didn't fail over.
        if (!closed) {
          closed = true
          controller.error(
            Object.assign(new Error(`OrcaTerm connection broke: ${err?.message ?? err}`), {
              statusCode: err?.name === "AbortError" ? 499 : 502,
            }),
          )
        }
      } finally {
        releaseUpstream()
      }
    },
    // cut upstream off the moment the client disconnects (the agent gave up),
    // so the connection doesn't leak
    cancel() {
      closed = true
      releaseUpstream()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
    },
  })
}

async function upstreamToJSON(upstreamBody, { model, pacer, tools = null, retry = null, retryText = null }) {
  const readOnce = async (body) => {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    let content = ""
    let reasoning = ""
    let upstreamError = ""
    let sawDone = false

    const absorb = (line) => {
      if (sawDone || upstreamError) return
      const ev = parseSseLine(line)
      if (!ev) return
      if (ev.done) {
        sawDone = true
        return
      }
      if (ev.error) {
        upstreamError = ev.error
        return
      }
      // same rule as the streaming path: content is an increment, only fullContent
      // needs converting
      if (typeof ev.full === "string") {
        const d = fullToDelta(ev.full, content)
        content += d
      } else if (ev.content) {
        content += ev.content
      }
      if (ev.reasoning) {
        reasoning += ev.reasoning
      }
    }

    try {
      for (;;) {
        let chunkRead
        try {
          chunkRead = await reader.read()
        } catch (err) {
          // Client abort / connection lost: answer with a real error status; it
          // must not be dressed up as an answer. Earlier this returned 200 plus a
          // "connection lost" text, magpie took it as success, and failover stopped.
          const aborted = err?.name === "AbortError"
          return { response: openaiError(aborted ? 499 : 502, `OrcaTerm connection broke: ${err?.message ?? err}`) }
        }
        const { done, value } = chunkRead
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const [lines, rest] = takeSseLines(buf)
        buf = rest
        for (const line of lines) absorb(line)
        if (sawDone || upstreamError) {
          buf = ""
          break
        }
      }
    } finally {
      releaseReader(reader)
    }
    if (buf.trim() && !sawDone) absorb(buf)

    // upstream ended with an error (quota, rate limit, sign-in) → answer with the
    // real error status
    if (upstreamError) {
      const m = errorStatus(upstreamError, pacer)
      // the upstream's own code is the useful thing here, not our error class:
      // pass the class as `type` and leave `code` to say what the upstream said.
      return { response: openaiError(m.status, `OrcaTerm: ${upstreamError}`, upstreamError, m.type) }
    }

    // The text is the assistant's action envelope, not plain prose: it is decoded
    // by the same extractor the streaming path uses, so the two can't drift apart.
    const dsml = content && tools ? createDsmlCallFilter(tools) : null
    const cleanContent = dsml ? dsml.push(content) + dsml.finish() : content
    const dsmlCalls = dsml ? dsml.calls() : []
    const extractor = createAnswerExtractor(tools)
    const visible = extractor.push(cleanContent) + extractor.finish()
    let written = extractor.textCall()
    let finalContent = visible.trimEnd()
    let calls = dsmlCalls.length ? [...dsmlCalls, ...extractor.calls()] : extractor.calls()
    let broken = extractor.broken()
    let failedReply = extractor.rawAnswer()
    if (!written && !finalContent && !calls.length && !broken && reasoning) {
      const ans = answerAndCall(reasoning, tools)
      if (ans.call) written = ans.call
      else if (ans.calls.length) {
        calls = ans.calls
        finalContent = ans.text.trimEnd()
      } else if (ans.broken) {
        broken = ans.broken
        finalContent = ans.text.trimEnd()
        failedReply = reasoning
      } else {
        finalContent = (ans.text || reasoning).trimEnd()
      }
    }
    return { written, finalContent, calls, broken, failedReply, reasoning }
  }

  let out = await readOnce(upstreamBody)
  if (out.response) return out.response
  if (!out.written && !out.calls.length && out.broken && retry) {
    const next = await retry(out.failedReply)
    if (next?.errorResponse) return next.errorResponse
    out = await readOnce(next.body)
    if (out.response) return out.response
  }
  if (out.written && !out.calls.length && !out.finalContent && retryText) {
    const next = await retryText()
    if (next?.errorResponse) return next.errorResponse
    out = await readOnce(next.body)
    if (out.response) return out.response
  }
  // A tool call the model wrote as text, the same as in the streamed path: a 502
  // magpie asks again on, not a 200 whose answer is the raw protocol.
  if (out.written) return openaiError(502, `OrcaTerm: ${out.written}`, "text_tool_call")
  if (!out.calls.length && out.broken) return openaiError(502, brokenCallMessage(out.broken), "text_tool_call", "api_error")
  let { finalContent, calls, reasoning } = out
  if (!finalContent && !calls.length) finalContent = "(OrcaTerm returned an empty reply)"
  // the agent's calls, as calls: a turn that brings none back ends its task
  const message = { role: "assistant", content: finalContent || null }
  if (calls.length) message.tool_calls = calls
  if (reasoning) message.reasoning_content = reasoning
  return new Response(
    JSON.stringify({
      id: uid("chatcmpl-"),
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : "stop", logprobs: null }],
    }),
    { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
  )
}

/**
 * An error message can carry a full URL (with csrfCode — a djb2 derived from the
 * skey). The query string is wiped before anything reaches a log or the UI, so
 * the derived credential doesn't leak out.
 */
function redactUrl(text) {
  return String(text ?? "").replace(/https?:\/\/[^\s"'）)]+/g, (m) => {
    const q = m.indexOf("?")
    return q < 0 ? m : `${m.slice(0, q)}?…`
  })
}

/**
 * An OpenAI-shaped error response.
 * `code` is upstream's own error code or classification; `type` is OpenAI's
 * error category, honoured when it is passed (errorStatus gives a more accurate
 * one than the status code alone).
 */
function openaiError(status, message, code = "upstream_error", type) {
  const kind = type ?? (status === 401 ? "authentication_error" : status === 429 ? "rate_limit_error" : "upstream_error")
  return new Response(JSON.stringify({ error: { message, type: kind, code } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

// ---- upstream call: one assistant/chat (streaming), failures readable -------
async function callAssistant({ auth, upstream, model, assistant, mode, signal }) {
  const bearer = bearerOf(auth)
  const skey = auth?.ticket?.skey
  // A Bearer token needs no csrfCode — that is derived from a skey this kind of
  // account does not have.
  const csrf = bearer ? "" : csrfCode(skey)
  const url = `${ASSISTANT_BASE}/chat?name=${encodeURIComponent(assistant)}&mode=${mode}${csrf ? `&csrfCode=${csrf}` : ""}`
  const body = structuredClone(upstream)
  body.user.setting.model = model

  const headers = baseHeaders({
    // x-seqid is this request's id, not the conversation's: the web page makes a
    // new one for every send, and reusing a fixed value could make upstream take
    // several requests for one.
    "x-seqid": body.input.id,
    ...(bearer
      ? { authorization: `Bearer ${bearer}`, "x-product": "orcaterm" }
      : { cookie: cookieHeader(auth) }),
  })

  return fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  })
}

/** Read human-readable text out of an upstream error response + decide whether a new sign-in is needed */
async function classifyUpstreamError(res) {
  let text = ""
  try {
    text = await res.text()
  } catch {
    /* ignore */
  }
  let code = ""
  let message = text.slice(0, 500)
  try {
    const j = JSON.parse(text)
    code = j?.error?.name ?? j?.message ?? j?.code ?? ""
    message = j?.error?.message ?? j?.message ?? message
  } catch {
    /* not JSON: as is */
  }
  const signIn =
    /NEED_UIN_AND_SKEY|VERIFY_SKEY_UIN_FAILED|VERIFY_USER_FAILED|VERIFY_LOGIN_FAILED|NOT_LOGIN|UNAUTHORIZED|LOGIN_EXPIRED/i.test(`${code} ${message}`)
  return {
    code: String(code || `${res.status}`),
    message: String(message || `OrcaTerm answered ${res.status}`),
    signIn: signIn ? "expired" : undefined,
    status: res.status,
  }
}

/**
 * Check the credential right at sign-in, so the user doesn't store a broken one.
 *
 * The evidence (measured 2026-10):
 *   - skey alone / p_uin+p_skey alone → NEED_UIN_AND_SKEY (the cookie was never
 *     accepted at all)
 *   - uin + skey but a fake skey      → VERIFY_SKEY_UIN_FAILED (it got into the
 *     verify layer)
 *   - uin + skey and real             → SSE frames start coming right away
 * So "a non-auth error came back" means the credential is valid.
 */
async function capiRequest(auth, action, data = {}) {
  const bearer = bearerOf(auth)
  const t = auth?.ticket ?? {}
  const seq = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  // OrcaTerm's AuthStore.syncCookie writes this access token as ot_session.
  // Its product API reads that cookie; an Authorization header is not enough.
  const url = `${bearer ? `${OAUTH_BASE}/cgi/api` : CAPI_URL}?action=${encodeURIComponent(action)}&t=${seq}`
  const res = await fetch(url, {
    method: "POST",
    headers: baseHeaders({
      accept: "application/json",
      "content-type": "application/json",
      "x-seqid": seq,
      ...(bearer ? {
        origin: OAUTH_BASE,
        referer: `${OAUTH_BASE}/terminal`,
        "x-referer": `${OAUTH_BASE}/terminal`,
        cookie: `ot_session=${bearer}`,
      } : {
        "x-referer": WEB_TERMINAL,
        "x-csrfcode": csrfCode(t.skey),
        cookie: cookieHeader(auth),
      }),
    }),
    // Measured: upstream validates the data field strictly, and an extra sig
    // comes back as "property feature should not exist". Sending {action, data}
    // as it is works.
    body: JSON.stringify({ action, data }),
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  })
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text }
  }
}

// How long before a WeChat token expires magpie renews it (auth.refreshLead).
const REFRESH_LEAD = 90 * 60 * 1000

// ---- the plugin itself ------------------------------------------------------
// The named OrcaTermAuthPlugin export is the plugin entry; _internal below is an
// object for tests, so magpie does not call it as a second plugin.
export const OrcaTermAuthPlugin = async ({ client } = {}) => {
  const log = (level, message) => {
    try {
      // magpie: client.app.log; OpenCode has the same signature
      client?.app?.log?.({ body: { service: "orcaterm", level, message } })
    } catch {
      /* no client: stay quiet */
    }
  }

  /**
   * Each account's own state: the user id each session asks as.
   * Keyed by the sign-in fingerprint rather than the provider — with several
   * accounts on magpie, none of them gets in another's way.
   */
  const sessions = new Map()
  /**
   * Session key = account fingerprint + magpie session id, for the user id
   * only. There is a cap, so signing in over and over doesn't pile up without
   * limit.
   *
   * The conversation id is new on every request (#564). OrcaTerm keeps a
   * conversation's turns by its id, and this plugin already sends the whole
   * transcript each time, so an id used twice made upstream put its own copy
   * of the earlier turns in front: the assistant's output protocol and its
   * JSON envelopes. And the id was shared more widely than one chat: every
   * request with no session id fell on "default", and magpie's conversation
   * id is a hash of the first user turn, so two sessions that open the same
   * way (or a title request beside its chat) shared one upstream
   * conversation, and one session's protocol turns ended up at the end of
   * another's.
   *
   * It is built the way the web client builds one (`generateConversationId`,
   * module 72535): `cid-<uuid>` plus `-<assistant>` for any assistant that
   * isn't lighthouse, plus `-<mode>` for any mode that isn't RE_ACT. This
   * plugin always asks as orcaterm in RE_ACT, so no mode suffix.
   */
  const sessionFor = (auth, sid) => {
    const fp = `${fingerprint(auth)}:${sid || "default"}`
    let userId = sessions.get(fp)
    if (!userId) {
      if (sessions.size > 64) sessions.clear()
      userId = uid("u-")
      sessions.set(fp, userId)
    }
    return { conversationId: `cid-${randomUUID()}-${ASSISTANT.orcaterm}`, userId }
  }

  /**
   * There is deliberately no `POST /conversation` here.
   *
   * The web client registers a conversation once and lets upstream keep the
   * thread. This plugin cannot do the same: `sessionFor` mints a new
   * conversation id per request (#564), and
   * registering each one filled the user's OrcaTerm history with an entry per
   * request — visible to them, and pointless, because the id is never reused.
   *
   * Context comes from the transcript in `input.input` instead (see
   * `toUpstreamBody`), and upstream answers without a registered conversation:
   * measured 2026-10-27, a chat with no `/conversation` call returns a normal
   * answer, and a two-turn exchange still carries the name from turn 1 through
   * the transcript.
   */

  const modelsBlock = Object.fromEntries(
    MODEL_SPECS.filter((spec) => spec.listed !== false).map((spec) => [
      spec.id,
      {
        name: spec.name,
        id: spec.id,
        limit: { context: spec.context, output: spec.output },
        reasoning: spec.reasoning,
        // Upstream answers with text only and never produces tool_calls;
        // declaring true would leave the agent waiting for a call it never gets
        // and spinning up to its step cap
        tool_call: false,
        modalities: { input: ["text"] },
        // metered by quota, not billed, so cost is all 0 — magpie then doesn't
        // price it as a paid model
        cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
      },
    ]),
  )

  async function identifyAccount(auth, bearer) {
    const userId = readTokenClaims(bearer).userId
    // The SDK writes only the account whose loader or usage hook is running.
    if (userId && (!auth?.accountId || !auth?.uid) && client?.auth?.set) {
      await client.auth.set({ path: { id: PROVIDER }, body: {
        ...auth, accountId: auth?.accountId || userId,
        uid: auth?.uid || userId, userId,
      } })
    }
  }

  return {
    // ---- provider declaration -----------------------------------------------
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "OrcaTerm",
        npm: "@ai-sdk/openai-compatible", // chat completions: the gateway converts each vendor's protocol into it
        api: `${ASSISTANT_BASE}/chat`,
        models: modelsBlock,
      }
    },

    auth: {
      provider: PROVIDER,
      // Also declared on the hook, not only in package.json: siblings that get
      // this right (codearts, zcode) do both, and this is what the README's
      // "maxConcurrency is 1" describes. OrcaTerm's budget is per account and
      // shared with its own desktop client, so one in flight.
      maxConcurrency: 1,

      /**
       * How long before `expires` magpie renews the WeChat token (#675).
       * OrcaTerm drops the OAuth session together with an expired access
       * token: `OAuthRefreshToken` then answers SESSION_EXPIRED for good, and
       * only a new scan helps. magpie renews when something uses the account
       * (a request, a usage read) once the token is within this lead of
       * expiring; the default five minutes left a 2h token renewed only by a
       * request in its last five minutes, so an account idle past that was
       * signed out. 90 minutes (orinsid's patch, 40+ hours with no expiry)
       * makes anything in the last hour and a half renew it.
       */
      refreshLead: REFRESH_LEAD,

      methods: [
        {
          type: "oauth",
          label: "WeChat QR sign-in (recommended: smallest credential, renewed every two hours)",
          /**
           * OrcaTerm's own WeChat OAuth, rather than the console session cookie.
           *
           * A one-off page is served locally (default http://127.0.0.1:4080/login)
           * and embeds WeChat's qrconnect widget with `self_redirect: true`, so
           * the return lands in the widget's own iframe and OrcaTerm's bridge page
           * can postMessage the code back to our page. The user only scans; no
           * URL has to be copied, which also closes the window where another tab
           * could consume the state first.
           *
           * Behind a remote deploy the page listens on the server's loopback and
           * the browser cannot reach it: `ssh -L 4080:127.0.0.1:4080 <server>`,
           * then open the address. ORCATERM_CAPTURE_PORT / _HOST / _BASE override it.
           */
          async authorize() {
            let started
            try {
              started = await startWechatLogin()
            } catch (err) {
              return {
                type: "failed",
                error: `Could not read the WeChat sign-in configuration: ${err?.message ?? err}. You can paste the cookie pair instead.`,
              }
            }

            const cap = createLocalCapture({
              appid: started.appid,
              redirectUri: started.redirectUri,
              state: started.state,
            })
            // `ready` rejects on a bind error, so a failure here becomes a failed
            // sign-in with a reason instead of a hang.
            let pageUrl
            try {
              pageUrl = await cap.ready
            } catch (err) {
              cap.close()
              return {
                type: "failed",
                error: `Could not start the local sign-in page (${err?.code ?? err?.message ?? err}). You can paste the cookie pair instead.`,
              }
            }

            return {
              url: pageUrl,
              instructions:
                "Scan the QR code in the page that opens; it carries on by itself, nothing to copy.\n" +
                "(If the page did not open, visit it yourself; behind a remote install, ssh -L 4080:127.0.0.1:4080 first)",
              method: "auto",
              // No `opened: true` here on purpose: that field means "the plugin
              // already opened a browser", and nothing has opened this page yet —
              // setting it would stop magpie from opening it and leave the user
              // with nothing on screen.
              // Test/debug only: close the local page before a scan happens.
              // magpie ignores unknown fields.
              __cap: cap,
              async callback() {
                try {
                  const { code, state } = await cap.wait
                  const r = await exchangeCode({ code, state })
                  // magpie writes the credential only when a `refresh` is present
                  // (host `save()`); with just a `key` it is stored as type "api"
                  // and never renewed. The refresh token is what renews it
                  // past the access token's two hours (#675); a reply without
                  // one falls back to renewing from the access token.
                  return {
                    type: "success",
                    access: r.accessToken,
                    refresh: r.refreshToken || r.accessToken,
                    expires: r.expiresAt ?? Date.now() + 7200 * 1000,
                    // magpie deduplicates re-sign-ins by accountId, not userId.
                    accountId: r.userId,
                    uid: r.userId,
                    userId: r.userId,
                    metadata: {
                      via: "wechat-qr",
                      userId: r.userId,
                      nickname: r.nickname,
                      avatar: r.avatar,
                      expires: r.expiresAt ?? undefined,
                    },
                  }
                } catch (err) {
                  return {
                    type: "failed",
                    error: `${err?.message ?? err}\n\nYou can paste the cookie pair instead.`,
                  }
                } finally {
                  cap.close()
                }
              },
            }
          },
        },
        {
          type: "api",
          label: "Paste the OrcaTerm cookie pair (uin=…; skey=…)",
          placeholder: "uin=o1234567890; skey=AbCdEf123456...",
        },
      ],

      /**
       * Renewal. A WeChat access token lives two hours; `OAuthRefreshToken` trades
       * the refresh token kept at sign-in (or, for a sign-in from before 0.1.6,
       * the access token itself) for a fresh one of the same length.
       *
       * A console cookie has nothing to renew — it lasts until the user signs out
       * of the console.
       */
      async refresh(auth) {
        const bearer = bearerOf(auth)
        // #675: a sign-in from 0.1.6 on keeps OrcaTerm's refresh token in
        // `refresh`, which renews after the access token's session is gone,
        // as the desktop client does. One from before holds the access
        // token there and renews from it until the next scan.
        const refreshToken = looksLikeRefreshToken(auth?.refresh) ? String(auth.refresh).trim() : ""
        if (!bearer && !refreshToken) return null
        try {
          const r = await refreshAccessToken(bearer, { refreshToken })
          const userId = readTokenClaims(bearer).userId || auth?.userId || auth?.metadata?.userId
          return {
            key: r.accessToken,
            access: r.accessToken,
            refresh: r.refreshToken || r.accessToken,
            expires: r.expiresAt ?? undefined,
            ...(userId ? { accountId: auth?.accountId || String(userId), uid: auth?.uid || String(userId), userId: String(userId) } : {}),
            metadata: { ...(auth?.metadata ?? {}), via: "wechat-qr", expires: r.expiresAt ?? undefined },
          }
        } catch (err) {
          if (/expired|invalid|失效|过期/i.test(String(err?.message ?? ""))) {
            // A refused renewal is not a signed-out account while the token
            // it would replace still works: the access token drives the chat
            // by itself until its own exp (#675: SESSION_EXPIRED came 30
            // minutes into a two-hour token). Fail without `signIn`, so
            // magpie keeps the sign-in and tries again; a request or a 401
            // after the real expiry still marks it.
            const exp = Math.max(readTokenClaims(bearer).exp * 1000, Number(auth?.expires) || 0)
            if (exp > Date.now() + 60e3) {
              throw new Error(`OrcaTerm renewal refused, the token still has life: ${err?.message ?? err}`)
            }
            throw Object.assign(new Error(`OrcaTerm sign-in expired, scan again: ${err?.message ?? err}`), {
              signIn: "expired",
            })
          }
          return null
        }
      },

      /**
       * The exit for every request. magpie's gateway has already turned the
       * agent's protocol into Chat Completions; what's left here is:
       * OpenAI body → OrcaTerm body → upstream SSE → OpenAI SSE.
       */
      async loader(getAuth) {
        const auth = await getAuth()
        // Two ways to be signed in, decided by the shape of the stored key: a
        // WeChat access token (JWT) becomes a Bearer credential, anything else is
        // taken as the console cookie pair.
        const bearer = bearerOf(auth)
        let bound
        if (bearer) {
          const claims = readTokenClaims(bearer)
          await identifyAccount(auth, bearer)
          if (claims.exp && claims.exp * 1000 < Date.now()) {
            throw Object.assign(new Error("OrcaTerm sign-in expired, scan again"), { signIn: "expired" })
          }
          bound = { ...auth, bearer, ticket: null }
        } else {
          const ticket = parseTicket(auth?.key ?? auth?.ticket?.skey ?? auth?.access ?? "")
          // Not signed in: an empty object from the loader is the OpenCode
          // convention (it means "not configured yet"), and the account shows as
          // signed out
          if (!ticket) return {}
          // Measured: upstream wants uin and skey as a pair, and either one
          // missing is a flat NEED_UIN_AND_SKEY. Throwing an error with signIn set
          // makes magpie mark the account "needs a new sign-in", instead of
          // falling back to an address that is bound to 404.
          if (!ticket.uin) {
            throw Object.assign(
              new Error("OrcaTerm needs uin and skey together: copy uin alongside skey from F12 → Cookies"),
              { signIn: "expired" },
            )
          }
          bound = { ...auth, ticket }
        }

        return {
          baseURL: ASSISTANT_BASE,
          apiKey: "orcaterm", // magpie fills Authorization with it; upstream doesn't look, but don't leave it empty

          async fetch(input, init) {
            const url = typeof input === "string" ? input : input?.url ?? String(input)
            // Take the headers the gateway and chat.headers added (the docs'
            // 4-layer override order), especially the session id chat.headers
            // writes, which is what splits conversations upstream.
            const inHeaders = new Headers(init?.headers ?? {})
            const sessionId = inHeaders.get("x-orcaterm-session") || ""
            let openaiBody
            try {
              openaiBody = JSON.parse(bodyToText(init?.body) || "{}")
            } catch {
              return openaiError(400, "The request body is not valid JSON")
            }

            const requested = openaiBody?.model
            const model = resolveModel(requested)
            const stream = openaiBody?.stream !== false

            // One pacer per account: the limit is per account upstream, and a
            // shared one would let one account's cool-down stall the others.
            const pacer = pacerFor(bound)

            const openAttempt = async (bodyForTurn) => {
              const session = sessionFor(bound, sessionId)
              const upstream = toUpstreamBody(bodyForTurn, session)
              // Upstream allows about ten chats a minute per account and answers a
              // burst with HTTP 200 + `{"code":429,…}` — not an SSE error. Other
              // clients on the same account are invisible from here, so this paces
              // itself and leaves the rest of the budget alone.
              await pacer.wait(init?.signal)
              if (init?.signal?.aborted) {
                const message = "the client cancelled the request"
                return { errorResponse: openaiError(499, message), status: 499, message }
              }
              const res = await callAssistant({
                auth: bound,
                upstream,
                model,
                assistant: ASSISTANT.orcaterm,
                mode: MODE.react,
                signal: init?.signal,
              })
              if (!res.ok) {
                const info = await classifyUpstreamError(res)
                // A limit reported by the status line rather than inside the body
                // has to cool this account's pacer down as well, or the next
                // request walks straight back into it.
                if (info.status === 429 || res.status === 429) pacer.penalize()
                // Only a confirmed sign-in problem answers 401 (magpie marks the
                // account and stops dispatching on a 401 by default); quota gone /
                // risk control / 5xx all answer 502, so magpie fails over instead
                // of mistaking it for a new sign-in.
                const status = info.signIn ? 401 : info.status >= 400 ? info.status : 502
                const message = `OrcaTerm: ${info.message}`
                const e = openaiError(status, message, info.code)
                if (info.signIn) e.headers.set("x-magpie-sign-in", info.signIn)
                return { errorResponse: e, status, message }
              }

              // Upstream can answer 200 with something that isn't SSE at all: a
              // JSON error, an HTML sign-in page, a plain-text risk-control
              // notice. Anything whose content-type isn't event-stream is treated
              // as an error — otherwise the SSE parser swallows it silently and
              // the client sees an empty 200 answer, which is painful to diagnose.
              const ctype = res.headers.get("content-type") ?? ""
              const looksSSE = ctype.includes("event-stream")
              const looksHTML = ctype.includes("html") || ctype.includes("xml")
              if (!looksSSE) {
                const text = await res.text()
                let msg = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300)
                let json = null
                try {
                  json = JSON.parse(text)
                  msg = json?.error?.message ?? json?.message ?? msg
                } catch {
                  /* HTML / plain text: use the tag-stripped text */
                }
                // Classify by the upstream's own words — including the JSON body it
                // sends for a rate limit, `{"code":429,"message":"Rate limit
                // exceeded: chat-rpm"}`. Answering 502 for that made magpie treat a
                // limit as a server fault: no account switch, and the pacer never
                // cooled down, so the next request walked into the same wall.
                const m = Number(json?.code) === 429
                  ? errorStatus("rate limit", pacer)
                  : errorStatus(`${json?.code ?? ""} ${msg} ${text}`, pacer)
                const signIn = /NEED_UIN_AND_SKEY|VERIFY_SKEY_UIN_FAILED|VERIFY_LOGIN_FAILED|VERIFY_USER_FAILED/i.test(msg)
                  ? "expired"
                  : undefined
                const status = signIn ? 401 : m.status
                const message = `OrcaTerm${looksHTML ? " returned a non-SSE response (a gateway or sign-in page may have intercepted it)" : ""}: ${msg || "empty response"}`
                const e = openaiError(
                  status,
                  message,
                  json?.code ?? "upstream_error",
                  signIn ? undefined : m.type,
                )
                if (signIn) e.headers.set("x-magpie-sign-in", signIn)
                return { errorResponse: e, status, message }
              }
              // a missing content-type needs its fallback too: no body is a
              // straight error, not a silent empty answer
              if (!res.body) {
                const message = "OrcaTerm returned an empty response"
                return { errorResponse: openaiError(502, message), status: 502, message }
              }

              // Upstream reports a failure as `data: [ERROR]: …` while the HTTP
              // status stays 200. The head is read first to tell an answer from an
              // error: quota gone has to be 429 so magpie switches accounts, and a
              // dead sign-in has to be 401 to mark the account — otherwise the
              // failure is taken for a normal answer.
              const head = await peekAnswer(res.body)
              if (head.verdict === "error") {
                const code = errorCodeFromHead(head.text)
                const m = errorStatus(code, pacer)
                const message = `OrcaTerm: ${code}`
                const e = openaiError(m.status, message, code, m.type)
                if (m.status === 401) e.headers.set("x-magpie-sign-in", "expired")
                return { errorResponse: e, status: m.status, message }
              }

              // The stream head has already been read; splice it back in before
              // handing the stream to the converters, or the opening text is lost
              return { body: replayBody(head) }
            }

            try {
              const first = await openAttempt(openaiBody)
              if (first.errorResponse) return first.errorResponse

              const tools = toolsOf(openaiBody)
              const retry = tools
                ? async (failedReply) => {
                    const retryBody = {
                      ...openaiBody,
                      messages: [
                        ...(Array.isArray(openaiBody?.messages) ? openaiBody.messages : []),
                        ...(failedReply ? [{ role: "assistant", content: failedReply, _raw: true }] : []),
                        { role: "user", content: brokenToolRetryMessage(tools.toolChoice) },
                      ],
                    }
                    return await openAttempt(retryBody)
                  }
                : null

              const retryText = async () => {
                const messages = Array.isArray(openaiBody?.messages) ? openaiBody.messages : []
                const nudge = tools
                  ? '不要调用任何内置工具、搜索或终端，也不要使用 DSML 标记或 action/review envelope；请只使用上面列出的调用方工具，以一行 JSON 输出：{"tool_calls":[{"name":"…","arguments":{…}}]}。'
                  : "请只用文字回答上面的问题，不要调用任何内置工具、搜索或终端。"
                let lastUser = -1
                for (let i = messages.length - 1; i >= 0; i--) {
                  if (messages[i]?.role === "user") {
                    lastUser = i
                    break
                  }
                }
                const retryMessages = messages.map((m, i) => {
                  if (i !== lastUser) return m
                  if (typeof m.content === "string") return { ...m, content: `${nudge}\n\n${m.content}` }
                  if (Array.isArray(m.content)) return { ...m, content: [{ type: "text", text: nudge }, ...m.content] }
                  return { ...m, content: nudge }
                })
                if (lastUser < 0) retryMessages.push({ role: "user", content: nudge })
                return await openAttempt({ ...openaiBody, messages: retryMessages })
              }

              if (stream) return upstreamToOpenAI(first.body, { model, pacer, tools, retry, retryText })
              return await upstreamToJSON(first.body, { model, pacer, tools, retry, retryText })
            } catch (err) {
              if (err?.name === "AbortError" || init?.signal?.aborted) {
                return openaiError(499, "the client cancelled the request")
              }
              return openaiError(502, `cannot read OrcaTerm response: ${redactUrl(err?.message ?? err)}`)
            }
          },
        }
      },

      /** magpie's own hook: show OrcaTerm's Q&A quota on the account card */
      async usage(getAuth) {
        const auth = await getAuth()
        const bearer = bearerOf(auth)
        let bound = auth
        if (!bearer) {
          const ticket = parseTicket(auth?.key ?? "")
          if (!ticket) return { error: "not signed in", windows: [] }
          if (!ticket.uin) return { error: "the credential is missing uin; paste uin and skey again", windows: [] }
          bound = { ...auth, ticket }
        }

        // A throw in usage puts an error on the account card, so everything is
        // caught here; the worst case is just "can't read the quota"
        try {
          // Measured (2026-10-27): the real quota is in DescribeUserBillingStatus'
          // usageStats[], not in DescribeUserUsageStats (whose feature only knows
          // hunyuan_ai/session_share/secret).
          if (bearer) await identifyAccount(auth, bearer)
          const billing = await capiRequest(bound, "DescribeUserBillingStatus", {})
          const resp = billing?.data?.Response ?? billing?.Response
          if (resp?.Error) {
            const code = resp.Error.Code ?? ""
            if (/VERIFY_SKEY_UIN_FAILED|VERIFY_USER_FAILED|VERIFY_LOGIN_FAILED|NOT_LOGIN/i.test(code)) {
              return { error: `OrcaTerm refused the sign-in (${code}); sign in again`, windows: [], signIn: "expired" }
            }
            return { error: `OrcaTerm could not read the allowance: ${code || resp.Error.Message}`, windows: [] }
          }

          const stats = Array.isArray(resp?.usageStats) ? resp.usageStats : []
          // ai_credits = the monthly AI credit allowance shown in OrcaTerm's
          // member center since the 2026-12-09 credit system. Fall back to the
          // legacy hunyuan_ai row for older accounts that only expose that one.
          const credits = stats.find((st) => st?.feature === "ai_credits")
          const legacy = stats.find((st) => st?.feature === "hunyuan_ai")
          const stat = credits ?? legacy
          // ai_credits' quotaEndDate is unset upstream (same as start), so take
          // the reset window from hunyuan_ai when it has a real start/end span.
          const dated =
            [stat, legacy].find((st) => {
              if (!st?.quotaStartDate || !st?.quotaEndDate) return false
              return Date.parse(st.quotaEndDate) > Date.parse(st.quotaStartDate)
            }) ?? stat
          const windows = []
          if (stat) {
            const limit = Number(stat.quotaLimit)
            const used = Number(stat.quotaUsed)
            if (Number.isFinite(limit) && limit >= 0) {
              windows.push({
                name: credits ? "AI 积分" : "AI Q&A",
                used: limit > 0 ? Math.min(999, Math.round((used / limit) * 100)) : 0,
                display: `${used} / ${limit}`,
                amount: used,
                limit,
                unit: credits ? "积分/月" : "questions",
                ...(dated?.quotaEndDate ? { resetsAt: toIso(dated.quotaEndDate) } : {}),
                ...(dated?.quotaStartDate && dated?.quotaEndDate
                  ? {
                      span: Math.max(
                        1,
                        Math.round((Date.parse(dated.quotaEndDate) - Date.parse(dated.quotaStartDate)) / 1000),
                      ),
                    }
                  : {}),
              })
            }
          }

          // also pick up the account name, so the account card reads clearly
          let user = bearer ? readTokenClaims(bearer).nickname || undefined : undefined
          try {
            const info = await capiRequest(bound, "GetUserInfo", {})
            const ir = info?.data?.Response ?? info?.Response
            user = ir?.nickName ?? ir?.username ?? ir?.uin ?? user
          } catch {
            /* fine if it can't be read */
          }

          if (!windows.length) {
            return {
              user,
              plan: resp?.roleType ? `OrcaTerm ${resp.roleType}` : undefined,
              windows: [],
              error: "OrcaTerm returned no AI question allowance field",
            }
          }
          return {
            user,
            plan: resp?.roleType ? `OrcaTerm ${resp.roleType}` : undefined,
            windows,
          }
        } catch (err) {
          return { error: `could not read the allowance: ${redactUrl(err?.message ?? err)}`, windows: [] }
        }
      },

    },

    // ---- session header: carry magpie's session id to fetch ----------------
    // It picks the user id a session's requests go up under. It no longer
    // picks the upstream conversation: that is new on every request, since
    // the transcript carries the thread (#564). Only this provider's requests
    // get it; nothing is added to any other provider's.
    "chat.headers": async (input, output) => {
      if (input?.model?.providerID !== PROVIDER) return
      try {
        output.headers["x-orcaterm-session"] = input.sessionID || "default"
      } catch {
        /* ignore */
      }
    },
  }
}

function toIso(v) {
  if (v === undefined || v === null || v === "") return undefined
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString()
  const t = Date.parse(String(v))
  return Number.isNaN(t) ? undefined : new Date(t).toISOString()
}

// ---- test exit (magpie calls only exported functions as plugins; _internal is
// an object, never called) ----------------------------------------------------
// Everything the tests reach for, as the other packages do: nothing here is
// part of the provider contract.
export const _internal = {
  PROVIDER,
  MODEL_SPECS,
  ALIAS_TO_ID,
  ASSISTANT,
  ASSISTANT_BASE,
  CAPI_URL,
  WEB_TERMINAL,
  uid,
  inputId,
  createPacer,
  pacerFor,
  createLocalCapture,
  isEnvelope,
  isActionEnvelope,
  appendedEnvelopeAt,
  unwrapAnswer,
  looseEnvelopeAnswer,
  answerOf,
  stripTrailingEnvelope,
  createAnswerExtractor,
  textCallAt,
  textCallHold,
  textCallIn,
  quoted,
  toolsOf,
  repairJson,
  callsOfBody,
  brokenToolRetryMessage,
  createCallScanner,
  TEXT_CALL,
  TOOL_ENVELOPE,
  CUT_SHORT,
  UNREADABLE,
  isToolActionEnvelope,
  toolEnvelopeAt,
  csrfCode,
  parseTicket,
  cookieHeader,
  fingerprint,
  baseHeaders,
  bodyToText,
  resolveModel,
  toUpstreamBody,
  takeSseLines,
  parseSseLine,
  fullToDelta,
  errorStatus,
  peekAnswer,
  classifyHead,
  errorCodeFromHead,
  replayBody,
  upstreamToOpenAI,
  upstreamToJSON,
  redactUrl,
  openaiError,
  callAssistant,
  classifyUpstreamError,
  capiRequest,
  toIso,
}


