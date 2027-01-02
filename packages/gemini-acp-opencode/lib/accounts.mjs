import { AsyncLocalStorage } from "node:async_hooks"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const accountScope = new AsyncLocalStorage()

const PROFILE_ID_RE = /^[a-z0-9]{8,32}$/
const KEPT_PROFILE_ID_RE = /^kept[0-9a-f]{16}$/
export const GOOGLE_PLAN_INTEGRATION_ID = "google-ai-plan"
export const GOOGLE_PLAN_OAUTH_METHOD_ID = "google"

export const OAUTH_START_TIMEOUT_MS = 20_000
export const OAUTH_INTEGRATION_WAIT_MS = 15_000
export const OAUTH_POLL_INTERVAL_MS = 1_000
export const OAUTH_MAX_WAIT_MS = 10 * 60 * 1000

let activeLoginCleanup = null

export function isValidProfileId(id) {
  return typeof id === "string" && PROFILE_ID_RE.test(id)
}

export function isKeptProfileId(id) {
  return typeof id === "string" && KEPT_PROFILE_ID_RE.test(id)
}

export function keptProfileIdFor(identity) {
  const normalized = typeof identity === "string" ? identity.trim().toLowerCase() : ""
  if (!normalized) return ""
  return "kept" + createHash("sha256").update(normalized).digest("hex").slice(0, 16)
}

export function accountsDir(env = process.env) {
  if (env.OPENCODE_ACP_ACCOUNTS_DIR) {
    return path.resolve(env.OPENCODE_ACP_ACCOUNTS_DIR)
  }
  const base = env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state")
  return path.join(base, "magpie-google-ai-plan", "accounts")
}

export function profileDirOf(profileId, env = process.env) {
  if (!isValidProfileId(profileId)) return null
  return path.join(accountsDir(env), profileId)
}

export function profileIdOfAuth(auth) {
  const id = auth?.metadata?.profileId ?? auth?.profileId
  return isValidProfileId(id) ? id : ""
}

export function emailOfAuth(auth) {
  const candidates = [auth?.metadata?.email, auth?.accountId, auth?.email]
  for (const raw of candidates) {
    if (typeof raw === "string" && raw.trim()) return raw.trim()
  }
  return ""
}

export function subOfAuth(auth) {
  const raw = auth?.metadata?.sub ?? auth?.sub
  return typeof raw === "string" ? raw.trim() : ""
}

export function credentialIdOfAuth(auth) {
  const raw = auth?.metadata?.credentialId ?? auth?.credentialId
  return typeof raw === "string" ? raw.trim() : ""
}

export function newProfile(env = process.env) {
  const id = randomBytes(8).toString("hex")
  return ensureProfileDir(id, env)
}

export function ensureProfileDir(id, env = process.env) {
  const dir = profileDirOf(id, env)
  if (!dir) throw new Error(`Invalid profile id: ${id}`)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const sub of ["data", "config", "state", "cache"]) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 })
  }
  return { id, dir }
}

export function profileMetaPath(profileDir) {
  return path.join(profileDir, "profile.json")
}

export function writeProfileMeta(profileDir, { email = "", sub = "", credentialId = "" } = {}) {
  if (!profileDir) return
  const payload = {
    ...(email ? { email: String(email).trim() } : {}),
    ...(sub ? { sub: String(sub).trim() } : {}),
    ...(credentialId ? { credentialId: String(credentialId).trim() } : {}),
    updatedAt: Date.now(),
  }
  try {
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(profileMetaPath(profileDir), JSON.stringify(payload, null, 2), { mode: 0o600 })
  } catch {}
}

export function readProfileMeta(profileDir) {
  if (!profileDir) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(profileMetaPath(profileDir), "utf8"))
    if (parsed && typeof parsed === "object") {
      const email = typeof parsed.email === "string" ? parsed.email.trim() : ""
      const sub = typeof parsed.sub === "string" ? parsed.sub.trim() : ""
      const credentialId = typeof parsed.credentialId === "string" ? parsed.credentialId.trim() : ""
      const updatedAt = typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0
      if (email || sub || credentialId) return { email, sub, credentialId, updatedAt }
    }
  } catch {}
  try {
    const cached = JSON.parse(fs.readFileSync(path.join(profileDir, "catalog.json"), "utf8"))
    const email = typeof cached?.email === "string" ? cached.email.trim() : ""
    const updatedAt = typeof cached?.fetchedAt === "number" && Number.isFinite(cached.fetchedAt) ? cached.fetchedAt : 0
    if (email) return { email, sub: "", credentialId: "", updatedAt }
  } catch {}
  return null
}

export function findMatchingProfiles(identity, { env = process.env, excludeProfileId = "", includeKept = false } = {}) {
  const probe = {
    metadata: {
      ...(identity?.email ? { email: String(identity.email).trim() } : {}),
      ...(identity?.sub ? { sub: String(identity.sub).trim() } : {}),
      ...(identity?.credentialId ? { credentialId: String(identity.credentialId).trim() } : {}),
    },
  }
  if (!probe.metadata.email && !probe.metadata.sub && !probe.metadata.credentialId) return []
  const root = accountsDir(env)
  let entries
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const matches = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidProfileId(entry.name)) continue
    if (excludeProfileId && entry.name === excludeProfileId) continue
    if (!includeKept && isKeptProfileId(entry.name)) continue
    const dir = path.join(root, entry.name)
    const meta = readProfileMeta(dir)
    if (!meta) continue
    if (sameAccount({ metadata: meta }, probe) === true) {
      matches.push({ id: entry.name, dir, meta })
    }
  }
  matches.sort((a, b) => (b.meta.updatedAt || 0) - (a.meta.updatedAt || 0))
  return matches
}

export function withSelectAccountPrompt(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return rawUrl
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === "https:" && parsed.hostname === "accounts.google.com" && !parsed.searchParams.has("prompt")) {
      parsed.searchParams.set("prompt", "select_account")
      return parsed.toString()
    }
  } catch {}
  return rawUrl
}

export function dropProfile(dir) {
  if (!dir) return
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 })
  } catch {}
}

export function isExistingProfileDir(dir) {
  try { return fs.statSync(dir).isDirectory() } catch { return false }
}

function readEnv(parent, name, platform) {
  if (!parent) return undefined
  if (platform !== "win32") return parent[name]
  const target = name.toUpperCase()
  let found
  for (const [key, value] of Object.entries(parent)) {
    if (key.toUpperCase() === target) found = value
  }
  return found
}

function copyEnv(parent, platform) {
  const src = parent ?? process.env
  if (platform !== "win32") return { ...src }
  const out = {}
  const seen = new Map()
  for (const [key, value] of Object.entries(src)) {
    const upper = key.toUpperCase()
    const prev = seen.get(upper)
    if (prev && prev !== key) delete out[prev]
    seen.set(upper, key)
    out[key] = value
  }
  return out
}

export function toolHomes(parent = process.env, platform = process.platform) {
  const root = readEnv(parent, "HOME", platform) || readEnv(parent, "USERPROFILE", platform) || os.homedir()
  return {
    MISE_CONFIG_DIR: readEnv(parent, "MISE_CONFIG_DIR", platform) ?? path.join(readEnv(parent, "XDG_CONFIG_HOME", platform) || path.join(root, ".config"), "mise"),
    MISE_STATE_DIR: readEnv(parent, "MISE_STATE_DIR", platform) ?? path.join(readEnv(parent, "XDG_STATE_HOME", platform) || path.join(root, ".local", "state"), "mise"),
    MISE_DATA_DIR: readEnv(parent, "MISE_DATA_DIR", platform) ?? path.join(readEnv(parent, "XDG_DATA_HOME", platform) || path.join(root, ".local", "share"), "mise"),
    MISE_CACHE_DIR: readEnv(parent, "MISE_CACHE_DIR", platform) ?? path.join(readEnv(parent, "XDG_CACHE_HOME", platform) || path.join(root, ".cache"), "mise"),
  }
}

export function accountEnv(profileDir, parentEnv = process.env, platform = process.platform) {
  const base = copyEnv(parentEnv ?? process.env, platform)
  if (!profileDir) return base
  const overrides = {
    ...toolHomes(base, platform),
    XDG_DATA_HOME: path.join(profileDir, "data"),
    XDG_CONFIG_HOME: path.join(profileDir, "config"),
    XDG_STATE_HOME: path.join(profileDir, "state"),
    XDG_CACHE_HOME: path.join(profileDir, "cache"),
  }
  if (platform === "win32") {
    const managed = new Set(Object.keys(overrides).map((key) => key.toUpperCase()))
    for (const key of Object.keys(base)) {
      if (managed.has(key.toUpperCase())) delete base[key]
    }
  }
  return { ...base, ...overrides }
}

export function currentAccount() {
  return accountScope.getStore() ?? { profileId: "", dir: null, email: "", sub: "", credentialId: "" }
}

export function accountKeyOf(account = currentAccount()) {
  return account?.profileId ? `profile:${account.profileId}` : "default"
}

export function currentAccountEnv(baseEnv = process.env) {
  const acct = currentAccount()
  if (!acct?.dir) return baseEnv
  return accountEnv(acct.dir, baseEnv)
}

export function inAccount(account, fn) {
  const normalized = account && typeof account === "object"
    ? {
        profileId: isValidProfileId(account.profileId) ? account.profileId : "",
        dir: account.dir || null,
        email: typeof account.email === "string" ? account.email.trim() : "",
        sub: typeof account.sub === "string" ? account.sub.trim() : "",
        credentialId: typeof account.credentialId === "string" ? account.credentialId.trim() : "",
      }
    : { profileId: "", dir: null, email: "", sub: "", credentialId: "" }
  return accountScope.run(normalized, fn)
}

export function sameAccount(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return undefined
  const subA = subOfAuth(a)
  const subB = subOfAuth(b)
  if (subA && subB) return subA === subB

  const emailA = emailOfAuth(a).toLowerCase()
  const emailB = emailOfAuth(b).toLowerCase()
  if (emailA && emailB) return emailA === emailB

  const profA = profileIdOfAuth(a)
  const profB = profileIdOfAuth(b)
  if (profA && profB) return profA === profB

  return undefined
}

export function parseExportedCredentials(raw) {
  let parsed = raw
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return []
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return []
    }
  }
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.credentials)
      ? parsed.credentials
      : Array.isArray(parsed?.data)
        ? parsed.data
        : (parsed && typeof parsed === "object" ? [parsed] : [])

  const out = []
  for (const item of list) {
    if (!item || typeof item !== "object") continue
    const integrationID = String(item.integrationID || item.integrationId || item.provider || "").trim()
    if (integrationID && integrationID !== GOOGLE_PLAN_INTEGRATION_ID) continue
    if (!item.value || typeof item.value !== "object") continue
    const meta = item.value.metadata && typeof item.value.metadata === "object" ? item.value.metadata : {}
    const email = String(meta.email || item.label || "").trim()
    const sub = String(meta.sub || "").trim()
    const id = String(item.id || "").trim()
    out.push({
      id,
      integrationID: GOOGLE_PLAN_INTEGRATION_ID,
      label: String(item.label || email || id).trim(),
      active: item.active === true,
      email,
      sub,
      raw: {
        ...item,
        integrationID: GOOGLE_PLAN_INTEGRATION_ID,
        active: true,
      },
    })
  }
  return out
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Sign-in cancelled"))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error("Sign-in cancelled"))
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
  })
}

function signalWithTimeout(ms, signal) {
  if (signal?.aborted) return signal
  const timeout = AbortSignal.timeout(ms)
  if (!signal) return timeout
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout])
  // Early Node 20 has AbortSignal.timeout but no AbortSignal.any.
  const combined = new AbortController()
  const abort = event => {
    signal.removeEventListener("abort", abort)
    timeout.removeEventListener("abort", abort)
    combined.abort(event.target.reason)
  }
  signal.addEventListener("abort", abort, { once: true })
  timeout.addEventListener("abort", abort, { once: true })
  return combined.signal
}

export async function cancelPendingOAuthLogin() {
  const cleanup = activeLoginCleanup
  activeLoginCleanup = null
  if (cleanup) {
    await cleanup().catch(() => {})
  }
}

export async function startOAuthLogin(cliPath, profileDir, {
  spawnOpencode,
  killProcessTree,
  fetchImpl = fetch,
  startTimeoutMs = OAUTH_START_TIMEOUT_MS,
  integrationWaitMs = OAUTH_INTEGRATION_WAIT_MS,
  pollIntervalMs = OAUTH_POLL_INTERVAL_MS,
  maxWaitMs = OAUTH_MAX_WAIT_MS,
  integrationId = GOOGLE_PLAN_INTEGRATION_ID,
  methodId = GOOGLE_PLAN_OAUTH_METHOD_ID,
  selectAccount = true,
  signal = null,
  onAbandon = null,
} = {}) {
  if (signal?.aborted) {
    return { error: "Sign-in cancelled." }
  }
  await cancelPendingOAuthLogin()
  if (signal?.aborted) {
    return { error: "Sign-in cancelled." }
  }

  const password = randomBytes(16).toString("hex")
  const authHeader = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  const headers = {
    Authorization: authHeader,
    "Content-Type": "application/json",
  }

  const env = {
    ...(profileDir ? accountEnv(profileDir, process.env) : process.env),
    OPENCODE_SERVER_PASSWORD: password,
  }

  let child
  try {
    child = spawnOpencode(cliPath, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: profileDir || os.tmpdir(),
      env,
      accountEnv: false,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (err) {
    return { error: `Failed to start opencode server: ${err.message}` }
  }

  let cleanupPromise = null
  let exited = false
  let exitCode = null
  const closed = new Promise(resolve => child.once("close", resolve))
  let attemptId = ""
  let baseUrl = ""
  let idleTimer = null

  let abandonCleanup = null
  const cleanup = ({ cancelAttempt = true, abandoned = false } = {}) => cleanupPromise ??= (async () => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (activeLoginCleanup === abandonCleanup) activeLoginCleanup = null
    if (cancelAttempt && baseUrl && attemptId) {
      try {
        await fetchImpl(
          `${baseUrl}/api/integration/${encodeURIComponent(integrationId)}/connect/oauth/${encodeURIComponent(attemptId)}`,
          { method: "DELETE", headers, signal: AbortSignal.timeout(2000) },
        )
      } catch {}
    }
    if (!exited) await killProcessTree(child.pid)
    // On Windows taskkill may return while the child's cwd is still locked.
    // Wait for the actual child, with a bound for broken launchers.
    if (child.pid && !exited) {
      let timer
      try {
        await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, 1500) })])
      } finally {
        clearTimeout(timer)
      }
    }
    if (abandoned && typeof onAbandon === "function") {
      try { onAbandon() } catch {}
    }
  })()
  abandonCleanup = () => cleanup({ cancelAttempt: true, abandoned: true })
  activeLoginCleanup = abandonCleanup

  let output = ""
  let onStartupAbort = null
  const serverReady = new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Sign-in cancelled."))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", abortStart)
      reject(new Error(`opencode serve did not start within ${Math.round(startTimeoutMs / 1000)}s`))
    }, startTimeoutMs)
    timer.unref?.()
    const abortStart = () => {
      clearTimeout(timer)
      reject(new Error("Sign-in cancelled."))
    }
    onStartupAbort = abortStart
    signal?.addEventListener?.("abort", abortStart, { once: true })
    const onChunk = chunk => {
      output = (output + chunk.toString("utf8")).slice(-16_384)
      const match = /https?:\/\/127\.0\.0\.1:\d+/.exec(output)
      if (match) {
        clearTimeout(timer)
        signal?.removeEventListener?.("abort", abortStart)
        resolve(match[0])
      }
    }
    child.stdout?.on("data", onChunk)
    child.stderr?.on("data", onChunk)
    child.on("error", err => {
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", abortStart)
      reject(err)
    })
    child.on("close", code => {
      exited = true
      exitCode = code
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", abortStart)
      const tail = output.trim().split(/\r?\n/).filter(Boolean).at(-1) || ""
      reject(new Error(`opencode serve exited (${code})${tail ? `: ${tail}` : ""}`))
    })
  })

  try {
    baseUrl = await serverReady
    if (signal?.aborted) throw new Error("Sign-in cancelled.")

    const intDeadline = Date.now() + integrationWaitMs
    let integrationReady = false
    while (Date.now() < intDeadline) {
      if (signal?.aborted) throw new Error("Sign-in cancelled.")
      if (exited) throw new Error(`opencode serve exited (${exitCode}) while loading integrations`)
      try {
        const res = await fetchImpl(`${baseUrl}/api/integration`, {
          headers,
          signal: signalWithTimeout(3000, signal),
        })
        if (res.ok) {
          const json = await res.json()
          const list = Array.isArray(json?.data) ? json.data : []
          if (list.some(item => item?.id === integrationId)) {
            integrationReady = true
            break
          }
        }
      } catch {
        if (signal?.aborted) throw new Error("Sign-in cancelled.")
      }
      await sleep(150, signal)
    }
    if (!integrationReady) {
      throw new Error(`OpenCode integration "${integrationId}" did not become available within ${Math.round(integrationWaitMs / 1000)}s`)
    }
    if (signal?.aborted) throw new Error("Sign-in cancelled.")

    const startRes = await fetchImpl(
      `${baseUrl}/api/integration/${encodeURIComponent(integrationId)}/connect/oauth`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ methodID: methodId }),
        signal: signalWithTimeout(10_000, signal),
      },
    )
    if (!startRes.ok) {
      const bodyText = await startRes.text().catch(() => "")
      throw new Error(`OpenCode OAuth connect failed (${startRes.status})${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`)
    }
    const startJson = await startRes.json()
    const attempt = startJson?.data || startJson
    attemptId = String(attempt?.attemptID || "").trim()
    const rawUrl = String(attempt?.url || "").trim()
    const url = selectAccount ? withSelectAccountPrompt(rawUrl) : rawUrl
    const mode = attempt?.mode === "code" ? "code" : "auto"
    const instructions = String(attempt?.instructions || "").trim()
    if (!attemptId || !url) {
      throw new Error("OpenCode OAuth connect did not return an attemptID and authorization URL")
    }
    if (signal?.aborted) throw new Error("Sign-in cancelled.")

    const expiresAt = typeof attempt?.time?.expires === "number" && Number.isFinite(attempt.time.expires)
      ? attempt.time.expires
      : Date.now() + maxWaitMs
    const deadline = Math.min(Date.now() + maxWaitMs, expiresAt)

    idleTimer = setTimeout(() => {
      void cleanup({ cancelAttempt: true, abandoned: true })
    }, Math.max(5_000, deadline - Date.now() + 5_000))
    idleTimer.unref?.()

    const finish = async (code = "", { signal } = {}) => {
      try {
        const trimmedCode = typeof code === "string" ? code.trim() : ""
        if (mode === "code" || trimmedCode) {
          if (!trimmedCode) {
            return { ok: false, error: "Authorization code is required to complete sign-in." }
          }
          const compRes = await fetchImpl(
            `${baseUrl}/api/integration/${encodeURIComponent(integrationId)}/connect/oauth/${encodeURIComponent(attemptId)}/complete`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({ code: trimmedCode }),
              signal: signalWithTimeout(30_000, signal),
            },
          )
          if (!compRes.ok) {
            const text = await compRes.text().catch(() => "")
            return { ok: false, error: `OpenCode OAuth completion failed (${compRes.status})${text ? `: ${text.slice(0, 200)}` : ""}` }
          }
          await cleanup({ cancelAttempt: false })
          return { ok: true }
        }

        while (Date.now() < deadline) {
          if (signal?.aborted) {
            await cleanup({ cancelAttempt: true })
            return { ok: false, error: "Sign-in cancelled." }
          }
          if (exited || cleanupPromise) {
            return { ok: false, error: "OpenCode sign-in session ended before completion. Start sign-in again." }
          }
          try {
            const statusRes = await fetchImpl(
              `${baseUrl}/api/integration/${encodeURIComponent(integrationId)}/connect/oauth/${encodeURIComponent(attemptId)}`,
              {
                headers,
                signal: signalWithTimeout(5000, signal),
              },
            )
            if (statusRes.ok) {
              const statusJson = await statusRes.json()
              const state = statusJson?.data || statusJson
              if (state?.status === "complete") {
                await cleanup({ cancelAttempt: false })
                return { ok: true }
              }
              if (state?.status === "failed") {
                await cleanup({ cancelAttempt: false })
                return { ok: false, error: state.message || "Google sign-in failed." }
              }
              if (state?.status === "expired") {
                await cleanup({ cancelAttempt: false })
                return { ok: false, error: "Google sign-in expired before completion. Start sign-in again." }
              }
            }
          } catch (err) {
            if (signal?.aborted) {
              await cleanup({ cancelAttempt: true })
              return { ok: false, error: "Sign-in cancelled." }
            }
          }
          try {
            await sleep(pollIntervalMs, signal)
          } catch {
            await cleanup({ cancelAttempt: true })
            return { ok: false, error: "Sign-in cancelled." }
          }
        }

        await cleanup({ cancelAttempt: true })
        return { ok: false, error: "Google sign-in timed out before completion. Start sign-in again." }
      } catch (err) {
        await cleanup({ cancelAttempt: true })
        return { ok: false, error: signal?.aborted ? "Sign-in cancelled." : (err?.message || "Google sign-in failed.") }
      }
    }

    return {
      url,
      mode,
      instructions: instructions || "Complete Google sign-in in your browser; this finishes automatically.",
      attemptId,
      finish,
      cancel: () => cleanup({ cancelAttempt: true }),
    }
  } catch (err) {
    if (onStartupAbort) signal?.removeEventListener?.("abort", onStartupAbort)
    const aborted = Boolean(signal?.aborted)
    await cleanup({ cancelAttempt: true, abandoned: aborted })
    return { error: aborted ? "Sign-in cancelled." : (err?.message || "Failed to start Google OAuth sign-in.") }
  }
}
