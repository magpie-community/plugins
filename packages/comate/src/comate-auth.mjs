import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DEFAULT_HOST, createClient, redact, trimHost } from "./comate-client.mjs"

export const REQUIRED_COOKIES = ["BDUSS"]
const LOGIN_PAGE_PATH = "/zh/login"
const USER_PAGE_PATH = "/zh/user"

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function deviceLabel(platform = process.platform) {
  if (platform === "darwin") return "Magpie Comate (macOS)"
  if (platform === "win32") return "Magpie Comate (Windows)"
  return "Magpie Comate (Linux)"
}

export function parseCookieString(raw) {
  const cleaned = String(raw ?? "").trim().replace(/^["']|["']$/g, "")
  if (!cleaned) return []
  return cleaned
    .split(/;\s*/)
    .flatMap((part) => {
      const idx = part.indexOf("=")
      if (idx <= 0) return []
      const name = part.slice(0, idx).trim()
      const value = part.slice(idx + 1).trim().replace(/^["']|["']$/g, "")
      if (!name || !value) return []
      return [{ name, value, domain: ".baidu.com" }]
    })
}

export function buildCookieHeader(cookies) {
  if (!Array.isArray(cookies)) return ""
  return cookies
    .filter((c) => c && typeof c.name === "string" && c.name && c.value != null && String(c.value) !== "")
    .map((c) => `${c.name}=${String(c.value)}`)
    .join("; ")
}

export function missingCookies(cookies, required = REQUIRED_COOKIES) {
  const present = new Set(
    (Array.isArray(cookies) ? cookies : [])
      .filter((c) => c && c.value != null && String(c.value).trim() !== "")
      .map((c) => c.name),
  )
  return required.filter((name) => !present.has(name))
}

export function extractLicenseFromAuth(auth) {
  if (!auth || typeof auth !== "object") return ""
  const candidates = [auth.license, auth.key, auth.access]
  for (const raw of candidates) {
    if (typeof raw !== "string") continue
    const val = raw.trim()
    if (!val || val.startsWith("cookie:")) continue
    return val
  }
  return ""
}

export async function fetchComateWebJson(path, cookieHeader, { host = DEFAULT_HOST, fetchImpl, signal } = {}) {
  const f = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const base = trimHost(host)
  const res = await f(`${base}${path}`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Cookie: cookieHeader,
      Referer: `${base}/zh/user`,
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    redirect: "manual",
    signal,
  })
  if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
    const err = new Error("Comate 网页登录态已失效，请重新登录")
    err.signIn = "expired"
    err.status = 401
    throw err
  }
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Comate 接口 HTTP ${res.status}: ${redact(text.slice(0, 200), cookieHeader)}`)
  }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error("Comate 返回了非 JSON 数据（可能触发登录跳转或限流）")
  }
  if (json?.status === "FORBIDDEN" || json?.code === 401) {
    const err = new Error("Comate 网页登录态已失效，请重新登录")
    err.signIn = "expired"
    err.status = 401
    throw err
  }
  return json?.data ?? json
}

export async function verifyCookies(cookies, { host = DEFAULT_HOST, fetchImpl, signal } = {}) {
  const header = buildCookieHeader(cookies)
  if (!header) throw new Error("Cookie 为空")
  let info = null
  try {
    info = await fetchComateWebJson("/api/user", header, { host, fetchImpl, signal })
  } catch (err) {
    if (err?.signIn === "expired") throw err
  }
  if (info && (info.license || info.username || info.displayName)) {
    return {
      license: String(info.license ?? "").trim(),
      username: String(info.username ?? "").trim(),
      displayName: String(info.displayName ?? info.username ?? "").trim(),
    }
  }
  const bal = await fetchComateWebJson("/api/user/agent/balance", header, { host, fetchImpl, signal })
  if (!bal) throw new Error("Cookie 未换到有效 Comate 账号信息")
  return { license: "", username: "", displayName: "" }
}

/**
 * Official Comate SaaS device authorization (same endpoints as @comate/zulu):
 * 1. Open https://comate.baidu.com/zh/login?track=COMATE_CLI&clientId=<uuid>&device=<label>
 * 2. Poll GET /api/client/generate/token?clientId=<uuid> until status=OK
 * 3. Exchange GET /api/client/key?clientId=<uuid> with header `token` -> { key, displayName }
 */
export function createDeviceLogin({
  host = DEFAULT_HOST,
  fetchImpl,
  sleep = wait,
  timeoutMs = 180_000,
  pollMs = 2_000,
  platform = process.platform,
} = {}) {
  const base = trimHost(host)
  const f = fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const clientId = randomUUID()
  const url = new URL(LOGIN_PAGE_PATH, base)
  url.searchParams.set("track", "COMATE_CLI")
  url.searchParams.set("clientId", clientId)
  url.searchParams.set("device", deviceLabel(platform))

  return {
    url: url.toString(),
    instructions:
      "在打开的百度文心快码页面登录并点击确认授权这台设备，Magpie 会自动取得 License 并完成登录（无需复制 Cookie，最长等待 3 分钟）。",
    method: "auto",
    async callback(_code, { signal } = {}) {
      const deadline = AbortSignal.timeout(timeoutMs)
      const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
      try {
        for (;;) {
          combined.throwIfAborted()
          const tokenUrl = new URL("/api/client/generate/token", base)
          tokenUrl.searchParams.set("clientId", clientId)
          const tokenRes = await f(tokenUrl.toString(), {
            headers: { Accept: "application/json" },
            signal: combined,
            redirect: "error",
          })
          if (![200, 400, 401].includes(tokenRes.status)) {
            throw new Error(`设备授权轮询返回 HTTP ${tokenRes.status}，请重试`)
          }
          const tokenJson = tokenRes.status === 200 ? await tokenRes.json().catch(() => null) : null
          if (tokenJson?.status === "OK" && typeof tokenJson.data === "string" && tokenJson.data) {
            const keyUrl = new URL("/api/client/key", base)
            keyUrl.searchParams.set("clientId", clientId)
            const keyRes = await f(keyUrl.toString(), {
              headers: { Accept: "application/json", token: tokenJson.data },
              signal: combined,
              redirect: "error",
            })
            if (!keyRes.ok) {
              throw new Error(`获取 Comate License 返回 HTTP ${keyRes.status}，请重试`)
            }
            const keyJson = await keyRes.json().catch(() => null)
            const license = String(keyJson?.data?.key ?? "").trim()
            if (keyJson?.status !== "OK" || !license) {
              throw new Error("网页授权已完成，但未返回有效 License，请重试")
            }
            const displayName = String(keyJson.data.displayName || keyJson.data.username || "Comate").trim()
            return {
              type: "success",
              access: license,
              refresh: "",
              expires: 0,
              key: license,
              license,
              source: "device",
              accountId: displayName,
              name: displayName,
            }
          }
          await sleep(pollMs, combined)
        }
      } catch (err) {
        if (signal?.aborted) return { type: "failed", error: "已取消设备授权登录" }
        if (deadline.aborted) return { type: "failed", error: "设备授权超时（3 分钟），请重新点击登录并在网页确认" }
        return { type: "failed", error: err?.message || "设备授权失败，请重试" }
      }
    },
  }
}

function stripJsonc(source) {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
  let out = ""
  let inStr = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const next = text[i + 1]
    if (inStr) {
      out += c
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') {
      inStr = true
      out += c
      continue
    }
    if (c === "/" && next === "/") {
      while (i + 1 < text.length && text[i + 1] !== "\n" && text[i + 1] !== "\r") i++
      continue
    }
    if (c === "/" && next === "*") {
      i++
      while (i + 1 < text.length) {
        i++
        if (text[i] === "*" && text[i + 1] === "/") {
          i++
          break
        }
      }
      continue
    }
    out += c
  }
  return out.replace(/,\s*([}\]])/g, "$1")
}

export function readLocalComateLicense({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const candidates = []
  if (env.COMATE_LICENSE && String(env.COMATE_LICENSE).trim()) {
    return { license: String(env.COMATE_LICENSE).trim(), source: "env" }
  }
  if (env.COMATE_SETTINGS_PATH) candidates.push(String(env.COMATE_SETTINGS_PATH).trim())
  if (platform === "darwin") {
    candidates.push(join(home, "Library", "Application Support", "Comate", "User", "settings.json"))
    candidates.push(join(home, "Library", "Application Support", "Code", "User", "settings.json"))
  } else if (platform === "win32") {
    const appData = env.APPDATA || join(home, "AppData", "Roaming")
    candidates.push(join(appData, "Comate", "User", "settings.json"))
    candidates.push(join(appData, "Code", "User", "settings.json"))
  } else {
    const cfg = env.XDG_CONFIG_HOME || join(home, ".config")
    candidates.push(join(cfg, "Comate", "User", "settings.json"))
    candidates.push(join(cfg, "Code", "User", "settings.json"))
  }
  candidates.push(join(home, ".comate", "config.json"))

  for (const filePath of candidates) {
    try {
      const parsed = JSON.parse(stripJsonc(readFileSync(filePath, "utf8")))
      const lic =
        parsed?.["baidu.comate.license"] ??
        parsed?.["Comate.license"] ??
        parsed?.["comate.license"]
      if (typeof lic === "string" && lic.trim()) {
        return { license: lic.trim(), source: filePath }
      }
    } catch {}
  }
  return null
}

export async function verifyAndBuildLicenseAuth(rawLicense, { host = DEFAULT_HOST, fetchImpl, signal } = {}) {
  const license = String(rawLicense ?? "").trim().replace(/^["']|["']$/g, "")
  if (!license) return { type: "failed", error: "请粘贴有效的 Comate License" }
  try {
    const client = createClient({ license, options: { host }, fetchImpl })
    const valid = await client.validate(signal)
    if (!valid) {
      return { type: "failed", error: "License 无效或已过期，请检查后重试" }
    }
    return {
      type: "success",
      access: license,
      refresh: "",
      expires: 0,
      key: license,
      license,
      source: "license",
      accountId: `comate-${license.slice(0, 8)}`,
      name: "Comate License",
    }
  } catch (err) {
    return { type: "failed", error: redact(err?.message || "License 校验失败", license) }
  }
}

export function licensePageUrl(host = DEFAULT_HOST) {
  return new URL(USER_PAGE_PATH, trimHost(host)).toString()
}
