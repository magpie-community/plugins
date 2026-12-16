import { DEFAULT_BASE_URL, DEFAULT_USER_AGENT } from "./constants.mjs"
import { fetchWithCloudflareFallback, isCloudflareChallenge, redactSecrets } from "./http.mjs"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COOKIE_PAIR_RE = /(?:^|[;\s])sakana-chat=([^;\s"']+)/i

export function extractSakanaCookie(rawInput) {
  if (typeof rawInput !== "string") return ""
  const trimmed = rawInput.trim()
  if (!trimmed) return ""

  if (UUID_RE.test(trimmed)) return trimmed

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      const list = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of list) {
        if (!item || typeof item !== "object") continue
        if (String(item.name || "").toLowerCase() === "sakana-chat" && typeof item.value === "string") {
          const val = item.value.trim()
          if (val) return val
        }
        if (typeof item.cookie === "string") {
          const nested = extractSakanaCookie(item.cookie)
          if (nested) return nested
        }
        if (typeof item.access === "string") {
          const nested = extractSakanaCookie(item.access)
          if (nested) return nested
        }
      }
    } catch {
      // fall through to regex
    }
  }

  const pairMatch = COOKIE_PAIR_RE.exec(trimmed)
  if (pairMatch?.[1]) {
    return pairMatch[1].trim()
  }

  if (/^[A-Za-z0-9._-]{16,256}$/.test(trimmed)) {
    return trimmed
  }

  return ""
}

export function buildCookieHeader(cookieValue) {
  const val = extractSakanaCookie(cookieValue)
  if (!val) return ""
  return `sakana-chat=${val}`
}

export async function getUserInfo(cookieValue, { fetchImpl = globalThis.fetch, baseUrl = DEFAULT_BASE_URL, signal } = {}) {
  const cookieHeader = buildCookieHeader(cookieValue)
  if (!cookieHeader) {
    const err = new Error("Missing or invalid sakana-chat cookie")
    err.status = 401
    err.signIn = "expired"
    throw err
  }

  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "")
  const res = await fetchWithCloudflareFallback(
    `${root}/api/user`,
    {
      method: "GET",
      headers: {
        Cookie: cookieHeader,
        Accept: "application/json",
        Origin: root,
        Referer: `${root}/`,
        "User-Agent": DEFAULT_USER_AGENT,
      },
      signal: signal || AbortSignal.timeout(20_000),
    },
    { fetchImpl },
  )

  const ct = res.headers.get("content-type") || ""
  const text = await res.text().catch(() => "")

  if (isCloudflareChallenge(res.status, ct, text)) {
    const err = new Error("Sakana Chat returned a Cloudflare challenge (403). Check your network/proxy and retry.")
    err.status = 403
    throw err
  }

  if (res.status === 401 || res.status === 403) {
    const err = new Error("sakana-chat cookie is invalid or expired. Please sign in to chat.sakana.ai and paste a fresh cookie.")
    err.status = res.status
    err.signIn = "expired"
    throw err
  }

  if (!res.ok) {
    const err = new Error(`Sakana /api/user failed (${res.status}): ${redactSecrets(text.slice(0, 200), [cookieValue])}`)
    err.status = res.status
    throw err
  }

  let data
  try {
    data = JSON.parse(text)
  } catch {
    const err = new Error("Unexpected non-JSON response from Sakana /api/user")
    err.status = 502
    throw err
  }

  return {
    id: String(data?.id || data?._id || ""),
    username: typeof data?.username === "string" ? data.username : "",
    email: typeof data?.email === "string" ? data.email : "",
    isAnonymous: Boolean(data?.isAnonymous),
    raw: data,
  }
}

export function manualSignIn({ fetchImpl = globalThis.fetch, baseUrl = DEFAULT_BASE_URL } = {}) {
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "")
  return {
    url: `${root}/`,
    method: "code",
    instructions: [
      `1. 在浏览器打开 ${root}/ 并登录 Sakana AI 账号（邮箱或 Google）。`,
      "2. 打开开发者工具 (F12) → Application → Cookies → https://chat.sakana.ai，复制 sakana-chat 的值（支持直接粘贴 UUID、完整 Cookie 头，或浏览器扩展导出的 JSON）。",
      "3. 粘贴到下方输入框并提交（将自动调用 /api/user 校验登录态）。",
    ].join("\n"),
    async callback(codeInput) {
      try {
        const raw = typeof codeInput === "string" ? codeInput : String(codeInput?.code ?? "")
        const cookieVal = extractSakanaCookie(raw)
        if (!cookieVal) {
          return {
            type: "failed",
            error: "未识别到有效的 sakana-chat Cookie，请粘贴 UUID、sakana-chat=... 或 Cookie JSON。",
          }
        }

        const user = await getUserInfo(cookieVal, { fetchImpl, baseUrl: root })
        if (user.isAnonymous) {
          return {
            type: "failed",
            error: "该 Cookie 为匿名会话，请先在 chat.sakana.ai 完成账号登录（Fugu Max 需要登录态）后再复制 sakana-chat。",
          }
        }

        const accountLabel = user.email || user.username || user.id || "sakana-user"
        return {
          type: "success",
          access: cookieVal,
          refresh: "",
          expires: Date.now() + 30 * 24 * 60 * 60 * 1000,
          accountId: accountLabel,
          ...(user.email ? { email: user.email } : {}),
          ...(user.username ? { username: user.username } : {}),
        }
      } catch (err) {
        return {
          type: "failed",
          error: redactSecrets(err?.message || String(err || "Sakana sign-in failed")),
        }
      }
    },
  }
}
