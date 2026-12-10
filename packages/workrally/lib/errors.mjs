// Telling WorkRally's answers apart.
//
// The gateway decides what to do with a failed call from the status and the
// `X-Magpie-Sign-In` header:
//   expired  the sign-in was refused: stop using the account until it signs in
//   kept     this 401 is about something else (e.g. the model)
//   (absent) the usual handling: 401 marks the account, everything else fails
//            over to another account or model
//
// WorkRally is not consistent: it answers 401 for an expired session on the LLM
// proxy but 403 in some places, and it returns 401 for "model not available"
// too. So decide from the body as well as the status.

const AUTH_WORDS =
  /login|log in|sign in|signin|unauthori[sz]ed|unauthenticated|authenticat|credential|token|session (?:has |is )?(?:expired|invalid)|expired|forbidden|permission|登录|登陆|未授权|鉴权|认证|凭证|会话|过期|失效|权限/i

const MODEL_WORDS = /model[ _-]?(?:not[ _-]?(?:found|available|supported)|_not_found)|no such model|unknown model|模型(?:不存在|不可用|不支持|未找到)/i

const TRANSIENT = /rate ?limit|too many requests|overloaded|temporarily|try again|限流|繁忙|稍后/i

/** Read the first error-ish string out of an error body. */
export function errorTextOf(payload) {
  if (payload == null) return ""
  if (typeof payload === "string") return payload
  if (typeof payload !== "object") return String(payload)
  const candidates = [
    payload.error?.message,
    payload.error?.msg,
    payload.error?.error_msg,
    payload.message,
    payload.msg,
    payload.error_description,
    typeof payload.error === "string" ? payload.error : undefined,
    payload.retMsg,
    payload.data?.message,
  ]
  for (const c of candidates) if (typeof c === "string" && c.trim()) return c.trim()
  const code = payload.code ?? payload.error?.code ?? payload.retCode
  if (typeof code === "number" || typeof code === "string") return `code ${code}`
  return ""
}

/**
 * Classify a non-2xx answer.
 * → { verdict: "expired" | "kept" | "none", reason }
 */
export function classifyFailure(status, text) {
  const body = String(text ?? "")
  const auth = AUTH_WORDS.test(body)
  const model = MODEL_WORDS.test(body)

  if (status === 401 || status === 403) {
    if (auth) return { verdict: "expired", reason: "WorkRally 登录已失效" }
    if (model) return { verdict: "kept", reason: "账号可用，但这个模型不能选" }
    // A bare 401/403 from the proxy is almost always the session.
    return status === 401 ? { verdict: "expired", reason: "WorkRally 登录已失效" } : { verdict: "expired", reason: "WorkRally 拒绝了这个账号" }
  }
  return { verdict: "none", reason: "" }
}

export function isTransientStatus(status) {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500
}

export function looksTransient(text) {
  return TRANSIENT.test(String(text ?? ""))
}

/** An OpenAI-shaped error body, which every agent already knows how to show. */
export function openAiErrorBody(status, message, type = "workrally_error") {
  return JSON.stringify({
    error: { message: String(message ?? "WorkRally 请求失败"), type, code: String(status) },
  })
}

/** The header value magpie reads, or undefined to leave the answer alone. */
export function signInHeaderFor(verdict) {
  return verdict === "expired" || verdict === "kept" ? verdict : undefined
}