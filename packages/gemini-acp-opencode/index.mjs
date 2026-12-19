import { AGENT_SUMMARY_SCOPE, agentSummaryAsk, canonicalBody, historyRows, movedOnVerdict, namedWorkDirectory, outputFormatReminder, promptSuggestionAsk, replayHistoryProblem, requestSessionScope } from "./lib/history.mjs"
import { createHash } from "node:crypto"
import {
  accountKeyOf,
  cancelPendingOAuthLogin,
  credentialIdOfAuth,
  currentAccount,
  isExistingProfileDir,
  isKeptProfileId,
  dropProfile,
  emailOfAuth,
  ensureProfileDir,
  findMatchingProfiles,
  inAccount,
  keptProfileIdFor,
  newProfile,
  parseExportedCredentials,
  profileDirOf,
  profileIdOfAuth,
  sameAccount,
  startOAuthLogin,
  subOfAuth,
  writeProfileMeta,
} from "./lib/accounts.mjs"
import {
  blockToAcpParts,
  BridgeError,
  estimateInputTokens,
  extractInstructions,
  formatConversationReplay,
  jsonError,
  jsonResponseFromStream,
  makeAnthropicSseController,
  messageDigest,
  normalizeToolCatalog,
  toolChoiceDirective,
  requestedEffort,
  sanitizeInputSchema,
  trailingMessages,
  validateBody,
} from "./lib/anthropic.mjs"
import {
  countAllStandby,
  countStandbyForAccount,
  isStandbyEnabled,
  OpencodeAcpSession,
  reapAllSessionsSync,
  standbyPool,
  stopAllStandby,
  stopAllWorkers,
  stopStandbyForAccount,
  takeEvictableStandby,
  warmStandby,
} from "./lib/acp-session.mjs"
import {
  exportGoogleCredentials,
  FALLBACK_MODELS,
  findOpencodeCli,
  GOOGLE_PLAN_PREFIX,
  importCredentials,
  invalidateOpencodeCliCache,
  killProcessTree,
  probeAcpCatalog,
  probeAuth,
  readCachedCatalog,
  listCachedAccountCatalogs,
  CATALOG_CACHE_TTL_MS,
  spawnOpencode,
  warmWinSystemProxy,
  writeCachedCatalog,
} from "./lib/opencode-cli.mjs"
import { installOpencode, OPENCODE_MANUAL } from "./lib/install.mjs"

// opencodeOrInstall is the opencode to run. On a machine with none (magpie
// in Docker, tmr11235 on X) it installs OpenCode first, into the plugin's
// own folder (lib/install.mjs), as magpie's sign-in does through auth.cli:
// a sign-in from OpenCode or an older magpie, an import, and an account
// synced or imported to such a machine get it too. Calls that meet none at
// once share one install. { cliPath: null, why } when it couldn't.
export async function opencodeOrInstall({ signal } = {}) {
  const found = findOpencodeCli()
  if (found) return { cliPath: found, why: "" }
  try {
    await installOpencode({ signal })
  } catch (error) {
    return { cliPath: null, why: `opencode CLI not found on this machine, and installing it failed (${error?.message || error}). Install OpenCode yourself: ${OPENCODE_MANUAL}` }
  }
  invalidateOpencodeCliCache()
  const cliPath = findOpencodeCli()
  return { cliPath, why: cliPath ? "" : `OpenCode was installed, but the plugin can't find it. Install OpenCode yourself: ${OPENCODE_MANUAL}` }
}

export const PROVIDER_ID = "google-ai-plan"
export const PROVIDER_NAME = "Google AI Ultra (OpenCode)"
const NPM_ANTHROPIC = "@ai-sdk/anthropic"
const DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000
function idleTtlMs() {
  const raw = process.env.OPENCODE_ACP_IDLE_TTL_MS
  if (raw === undefined || raw === "") return DEFAULT_IDLE_TTL_MS
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IDLE_TTL_MS
}
function positiveProcessLimit(value, fallback) {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}
const maxPoolSize = () => positiveProcessLimit(process.env.OPENCODE_ACP_MAX_PROCS, 3)
const maxTotalPoolSize = () => Math.max(maxPoolSize(), positiveProcessLimit(process.env.OPENCODE_ACP_MAX_TOTAL_PROCS, 6))
const DEFAULT_AUTH_CACHE_MS = 5 * 60 * 1000
function defaultAuthCacheMs() {
  const raw = process.env.OPENCODE_ACP_AUTH_CACHE_MS
  if (raw === undefined || raw === "") return DEFAULT_AUTH_CACHE_MS
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_AUTH_CACHE_MS
}

const sessionPool = new Map()
const startingSlots = new Map()
const pendingStops = new Set()
const convLocks = new Map()
const catalogStates = new Map()
const defaultAccountSeen = new Set()
let defaultAuthCache = { cliPath: "", checkedAt: 0, promise: null, controller: null, value: null }
let idleReapTimer = null
let poolGeneration = 0

function getCatalogState(accountKey = accountKeyOf()) {
  let state = catalogStates.get(accountKey)
  if (!state) {
    state = { cachedCatalog: null, warmingPromise: null, lastCatalogError: "" }
    catalogStates.set(accountKey, state)
  }
  return state
}

function identityKeyOf(email, sub, credentialId) {
  if (sub) return `sub:${sub}`
  if (email) return `email:${email.toLowerCase()}`
  if (credentialId) return `cred:${credentialId}`
  return "unnamed"
}

function hasOtherDefaultAccount(email, sub, credentialId) {
  const mine = identityKeyOf(email, sub, credentialId)
  for (const seen of defaultAccountSeen) {
    if (seen !== mine) return true
  }
  return false
}

async function accountOfAuth(getAuth) {
  let auth = null
  try {
    auth = typeof getAuth === "function" ? await getAuth() : (getAuth ?? null)
  } catch {}
  const rawProfileId = auth?.metadata?.profileId ?? auth?.profileId
  const hasProfileField = typeof rawProfileId === "string" && rawProfileId.trim().length > 0
  const profileId = profileIdOfAuth(auth)
  const dir = profileId ? profileDirOf(profileId) : null
  const missingProfile = hasProfileField && (!profileId || !dir || !isExistingProfileDir(dir))
  const email = emailOfAuth(auth)
  const sub = subOfAuth(auth)
  const credentialId = credentialIdOfAuth(auth)
  if (!hasProfileField && auth) {
    defaultAccountSeen.add(identityKeyOf(email, sub, credentialId))
  }
  return {
    profileId,
    dir,
    missingProfile,
    email,
    sub,
    credentialId,
    given: Boolean(auth),
  }
}

async function resolveProfileAccountInfo(cliPath, { standalone = true, signal } = {}) {
  const authInfo = await probeAuth(cliPath, { standalone, signal })
  let activeCred = null
  let exportedCreds = []
  if (authInfo.signedIn && !signal?.aborted) {
    const exp = await exportGoogleCredentials(cliPath, { standalone, signal })
    if (exp.ok && exp.credentials.length > 0) {
      exportedCreds = exp.credentials
      activeCred = exp.credentials.find(c => c.active) || exp.credentials[0] || null
    }
  }
  const email = activeCred?.email || authInfo.email || ""
  const sub = activeCred?.sub || ""
  const credentialId = activeCred?.id || authInfo.credentialId || ""
  return {
    signedIn: authInfo.signedIn || exportedCreds.length > 0,
    email,
    sub,
    credentialId,
    activeCred,
    exportedCreds,
    error: authInfo.error || "",
  }
}

function invalidateDefaultAuthCache() {
  defaultAuthCache.controller?.abort()
  defaultAuthCache = { cliPath: "", checkedAt: 0, promise: null, controller: null, value: null }
}

function seedDefaultAuthCache(cliPath, info) {
  if (!cliPath || !info) return
  defaultAuthCache.controller?.abort()
  defaultAuthCache = {
    cliPath,
    checkedAt: Date.now(),
    promise: null,
    controller: null,
    value: {
      signedIn: Boolean(info.signedIn),
      email: info.email || "",
      sub: info.sub || "",
      credentialId: info.credentialId || "",
      error: info.error || "",
    },
  }
}

function startDefaultAuthProbe(cliPath) {
  const controller = new AbortController()
  const { signal } = controller
  const req = inAccount(null, async () => {
    const authInfo = await probeAuth(cliPath, { standalone: true, signal })
    let email = authInfo.email || ""
    let sub = ""
    let credentialId = authInfo.credentialId || ""
    if (authInfo.signedIn && !signal.aborted && (authInfo.accounts?.length || 0) > 1) {
      const exp = await exportGoogleCredentials(cliPath, { standalone: true, signal })
      if (exp.ok && exp.credentials.length > 0) {
        const active = exp.credentials.find(c => c.active) || exp.credentials[0]
        if (active) {
          email = active.email || email
          sub = active.sub || ""
          credentialId = active.id || credentialId
        }
      }
    }
    return {
      signedIn: authInfo.signedIn,
      email,
      sub,
      credentialId,
      error: authInfo.error || "",
    }
  })
  defaultAuthCache.controller?.abort()
  defaultAuthCache = {
    cliPath,
    checkedAt: defaultAuthCache.cliPath === cliPath ? defaultAuthCache.checkedAt : 0,
    promise: req,
    controller,
    value: defaultAuthCache.cliPath === cliPath ? defaultAuthCache.value : null,
  }
  return req.then(result => {
    if (defaultAuthCache.promise === req) {
      defaultAuthCache = {
        cliPath,
        checkedAt: signal.aborted ? defaultAuthCache.checkedAt : Date.now(),
        promise: null,
        controller: null,
        value: signal.aborted ? defaultAuthCache.value : result,
      }
    }
    return result
  })
}

async function probeDefaultAuthCached(cliPath, { fresh = false, allowStale = false } = {}) {
  const now = Date.now()
  if (!fresh && defaultAuthCache.cliPath === cliPath && defaultAuthCache.value) {
    if (now - defaultAuthCache.checkedAt < defaultAuthCacheMs()) {
      return defaultAuthCache.value
    }
    if (allowStale && defaultAuthCache.value.signedIn) {
      if (!defaultAuthCache.promise) {
        void startDefaultAuthProbe(cliPath).catch(() => {})
      }
      return defaultAuthCache.value
    }
  }
  if (!fresh && defaultAuthCache.cliPath === cliPath && defaultAuthCache.promise) {
    return defaultAuthCache.promise
  }
  return startDefaultAuthProbe(cliPath)
}

async function verifyDefaultAccountMatch(cliPath, account, { allowStale = false } = {}) {
  if (account.profileId) return { ok: true }
  const unnamed = !account.email && !account.sub && !account.credentialId
  const clash = hasOtherDefaultAccount(account.email, account.sub, account.credentialId)
  const ownerUnknown = { ok: false, error: "The local OpenCode sign-in cannot be attributed to this account. Use an isolated browser sign-in." }
  if (unnamed) return clash ? ownerUnknown : { ok: true }
  const live = await probeDefaultAuthCached(cliPath, { allowStale })
  if (live.error) return { ok: true }
  if (!live.signedIn) {
    return {
      ok: false,
      error: "Local OpenCode Google AI plan is not signed in. Sign in again in Magpie or run `opencode auth login`.",
    }
  }
  if (clash && !live.email && !live.sub && !live.credentialId) return ownerUnknown
  if (account.sub && live.sub && account.sub !== live.sub) {
    return {
      ok: false,
      error: `Local OpenCode CLI is currently signed in as ${live.email || live.sub}, not ${account.email || account.sub}. Switch back with \`opencode auth switch\` or add this account via browser sign-in.`,
    }
  }
  if (account.email && live.email && account.email.toLowerCase() !== live.email.toLowerCase()) {
    return {
      ok: false,
      error: `Local OpenCode CLI is currently signed in as ${live.email}, not ${account.email}. Switch back with \`opencode auth switch\` or add this account via browser sign-in.`,
    }
  }
  return { ok: true }
}

function findKeptBackupAccount(account) {
  if (!account || account.profileId) return null
  const candidates = [account.sub, account.email?.toLowerCase(), account.credentialId].filter(Boolean)
  for (const key of candidates) {
    const id = keptProfileIdFor(key)
    const dir = id ? profileDirOf(id) : null
    if (dir && isExistingProfileDir(dir)) {
      return { ...account, profileId: id, dir, missingProfile: false, keptFallback: true }
    }
  }
  const matched = findMatchingProfiles(account, { includeKept: true }).find(p => isKeptProfileId(p.id))
  if (matched && isExistingProfileDir(matched.dir)) {
    return { ...account, profileId: matched.id, dir: matched.dir, missingProfile: false, keptFallback: true }
  }
  return null
}

async function keepDefaultAccountBackup(cliPath, info, { signal } = {}) {
  if (!cliPath || !info?.activeCred?.raw || signal?.aborted) return null
  const primaryKey = info.sub || info.email?.toLowerCase() || info.credentialId || ""
  const keptId = keptProfileIdFor(primaryKey)
  if (!keptId) return null
  const existingDir = profileDirOf(keptId)
  const existedBefore = Boolean(existingDir && isExistingProfileDir(existingDir))
  let profile = null
  try {
    profile = ensureProfileDir(keptId)
    const keptAccount = {
      profileId: profile.id,
      dir: profile.dir,
      email: info.email || "",
      sub: info.sub || "",
      credentialId: info.credentialId || "",
    }
    const res = await inAccount(keptAccount, () =>
      importCredentials(cliPath, [info.activeCred.raw], { standalone: true, signal }),
    )
    if (!res.ok) {
      if (!existedBefore) dropProfile(profile.dir)
      return null
    }
    writeProfileMeta(profile.dir, {
      email: info.email || "",
      sub: info.sub || "",
      credentialId: info.credentialId || "",
    })
    if (existedBefore) closeAccountSessions(`profile:${profile.id}`)
    return profile
  } catch {
    if (profile && !existedBefore) dropProfile(profile.dir)
    return null
  }
}

async function resolveEffectiveAccount(cliPath, account, { allowStale = true } = {}) {
  if (account.missingProfile || (account.profileId && (!account.dir || !isExistingProfileDir(account.dir)))) {
    return {
      ok: false,
      error: "google-ai-plan: isolated OpenCode account profile is missing; sign in again in Magpie.",
    }
  }
  if (account.profileId) return { ok: true, account }
  const kept = findKeptBackupAccount(account)
  if (kept) return { ok: true, account: kept }
  const match = await verifyDefaultAccountMatch(cliPath, account, { allowStale })
  if (match.ok) return { ok: true, account }
  return { ok: false, error: match.error }
}

function closeAccountSessions(accountKey) {
  for (const [slotKey, proc] of [...sessionPool]) {
    if ((proc.accountKey || "default") === accountKey) {
      sessionPool.delete(slotKey)
      stopSessionInBackground(proc)
    }
  }
  const stopStandby = stopStandbyForAccount(accountKey).catch(() => {})
  pendingStops.add(stopStandby)
  stopStandby.finally(() => pendingStops.delete(stopStandby))
  scheduleIdleReap()
}

function retireSupersededProfiles(identity, keepProfileId) {
  const superseded = findMatchingProfiles(identity, { excludeProfileId: keepProfileId, includeKept: false })
  for (const old of superseded) {
    const oldAccountKey = `profile:${old.id}`
    closeAccountSessions(oldAccountKey)
    catalogStates.delete(oldAccountKey)
    dropProfile(old.dir)
  }
}

function requestHeader(fetchInput, init, name) {
  const target = name.toLowerCase()
  const scan = headers => {
    if (!headers) return ""
    if (typeof headers.get === "function") return headers.get(name) || headers.get(target) || ""
    if (Array.isArray(headers)) {
      for (const [k, v] of headers) {
        if (String(k).toLowerCase() === target) return String(v ?? "")
      }
      return ""
    }
    if (typeof headers === "object") {
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === target) return String(v ?? "")
      }
    }
    return ""
  }
  return scan(init?.headers) || scan(fetchInput?.headers) || ""
}

async function readBodyText(fetchInput, init) {
  if (init?.body != null) {
    if (typeof init.body === "string") return init.body
    if (init.body instanceof Uint8Array || Buffer.isBuffer(init.body)) {
      return new TextDecoder().decode(init.body)
    }
    if (typeof init.body.text === "function") return await init.body.text()
    return String(init.body)
  }
  if (typeof fetchInput?.text === "function") return await fetchInput.text()
  return ""
}

export function conversationKey(body, sessionScope, workDir, instructions = "") {
  const firstUser = Array.isArray(body?.messages)
    ? body.messages.find(m => m?.role === "user")
    : null
  const systemHash = instructions
    ? createHash("sha256").update(instructions).digest("hex").slice(0, 16)
    : ""
  const seed = JSON.stringify({
    scope: sessionScope || "",
    workDir: workDir || "",
    system: systemHash,
    first: firstUser ? messageDigest(firstUser) : "",
  })
  return createHash("sha256").update(seed).digest("hex").slice(0, 24)
}

async function withConvLock(convKey, fn) {
  const prev = convLocks.get(convKey) || Promise.resolve()
  let release
  const next = new Promise(resolve => { release = resolve })
  const queued = prev.then(() => next, () => next)
  convLocks.set(convKey, queued)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (convLocks.get(convKey) === queued) convLocks.delete(convKey)
  }
}

function stopSessionInBackground(proc) {
  if (!proc) return
  const stopTask = proc.stop().catch(() => {})
  pendingStops.add(stopTask)
  stopTask.finally(() => pendingStops.delete(stopTask))
}

function clearIdleReapTimer() {
  if (idleReapTimer) {
    clearTimeout(idleReapTimer)
    idleReapTimer = null
  }
}

function scheduleIdleReap() {
  clearIdleReapTimer()
  const ttl = idleTtlMs()
  let earliestExpiry = Infinity
  for (const proc of sessionPool.values()) {
    if (proc.dead || proc.turn) continue
    const expiry = proc.lastUsedAt + ttl
    if (expiry < earliestExpiry) earliestExpiry = expiry
  }
  if (!Number.isFinite(earliestExpiry)) return
  const delay = Math.min(Math.max(1, earliestExpiry - Date.now()), 0x7fffffff)
  idleReapTimer = setTimeout(() => {
    idleReapTimer = null
    pruneIdleSessions()
  }, delay)
  idleReapTimer.unref?.()
}

function pruneIdleSessions() {
  const now = Date.now()
  const ttl = idleTtlMs()
  for (const [key, proc] of [...sessionPool]) {
    if (proc.dead) {
      sessionPool.delete(key)
      continue
    }
    if (!proc.turn && now - proc.lastUsedAt >= ttl) {
      sessionPool.delete(key)
      stopSessionInBackground(proc)
    }
  }
  scheduleIdleReap()
}

function sessionsForBase(baseConvKey) {
  const out = []
  const primary = sessionPool.get(baseConvKey)
  if (primary && !primary.dead && (primary.baseConvKey || baseConvKey) === baseConvKey) {
    out.push([baseConvKey, primary])
  }
  for (const [slotKey, proc] of sessionPool) {
    if (slotKey === baseConvKey) continue
    if (!proc.dead && proc.baseConvKey === baseConvKey) {
      out.push([slotKey, proc])
    }
  }
  return out
}

function startsForBase(baseConvKey) {
  const out = []
  for (const [slotKey, entry] of startingSlots) {
    if (entry.baseConvKey === baseConvKey) {
      out.push([slotKey, entry])
    }
  }
  return out
}

function isActiveStream(proc) {
  return Boolean(
    proc
    && !proc.dead
    && proc.turn
    && !proc.turn.done
    && !proc.turn.waitingCalls.size
    && !proc.turn.cancelRequested
  )
}

function isOccupiedTurn(proc) {
  return Boolean(
    proc
    && !proc.dead
    && proc.turn
    && !proc.turn.done
    && !proc.turn.cancelRequested
  )
}

function countStartingForAccount(accountKey) {
  let count = 0
  for (const entry of startingSlots.values()) {
    if ((entry.accountKey || "default") === accountKey) count++
  }
  return count
}

function countPoolForAccount(accountKey) {
  let count = 0
  for (const proc of sessionPool.values()) {
    if ((proc.accountKey || "default") === accountKey) count++
  }
  return count + countStartingForAccount(accountKey) + countStandbyForAccount(accountKey)
}

function totalPoolCount() {
  return sessionPool.size + startingSlots.size + countAllStandby()
}

function activePoolAccounts(extraAccountKey = null) {
  const accounts = new Set()
  if (extraAccountKey) accounts.add(extraAccountKey)
  for (const proc of sessionPool.values()) accounts.add(proc.accountKey || "default")
  for (const entry of startingSlots.values()) accounts.add(entry.accountKey || "default")
  for (const entry of standbyPool.values()) {
    if (!entry.dead && !entry.claimed) accounts.add(entry.accountKey || "default")
  }
  return accounts
}

function cappedTotalPoolCount(spawningAccountKey = null, claimableOwn = 0) {
  const perAcctCap = maxPoolSize()
  let total = 0
  for (const key of activePoolAccounts(spawningAccountKey)) {
    if (spawningAccountKey && key === spawningAccountKey) {
      const ownEffective = Math.max(0, countPoolForAccount(key) - claimableOwn)
      total += Math.min(ownEffective, perAcctCap - 1)
    } else {
      total += Math.min(countPoolForAccount(key), perAcctCap)
    }
  }
  return total
}

function findOldestIdleKey(accountKey = null) {
  let oldestKey = null
  let oldestTime = Infinity
  for (const [key, proc] of sessionPool) {
    if (accountKey && (proc.accountKey || "default") !== accountKey) continue
    if (!proc.turn && proc.lastUsedAt < oldestTime) {
      oldestTime = proc.lastUsedAt
      oldestKey = key
    }
  }
  return oldestKey
}

function collectEvictionsForSpawn(toStop, accountKey = "default", cliPath = null) {
  const standbyEnabled = Boolean(cliPath && isStandbyEnabled(cliPath))
  const claimableOwnStandby = () => (
    standbyEnabled
      ? Math.min(countStandbyForAccount(accountKey, cliPath), countStartingForAccount(accountKey) + 1)
      : 0
  )
  const perAcctCap = maxPoolSize()
  for (const otherKey of activePoolAccounts()) {
    if (otherKey === accountKey) continue
    while (countPoolForAccount(otherKey) > perAcctCap) {
      const standbyVictim = takeEvictableStandby({ accountKey: otherKey })
      if (standbyVictim) {
        toStop.push(standbyVictim)
        continue
      }
      const oldestKey = findOldestIdleKey(otherKey)
      if (!oldestKey) break
      const victim = sessionPool.get(oldestKey)
      sessionPool.delete(oldestKey)
      if (victim) toStop.push(victim)
    }
  }
  while (countPoolForAccount(accountKey) - claimableOwnStandby() >= perAcctCap) {
    if (!standbyEnabled) {
      const standbyVictim = takeEvictableStandby({ accountKey })
      if (standbyVictim) {
        toStop.push(standbyVictim)
        continue
      }
    }
    const oldestKey = findOldestIdleKey(accountKey)
    if (!oldestKey) break
    const victim = sessionPool.get(oldestKey)
    sessionPool.delete(oldestKey)
    if (victim) toStop.push(victim)
  }
  while (cappedTotalPoolCount(accountKey, claimableOwnStandby()) >= maxTotalPoolSize()) {
    const standbyVictim = takeEvictableStandby({
      excludeAccountKey: standbyEnabled ? accountKey : null,
    })
    if (standbyVictim) {
      toStop.push(standbyVictim)
      continue
    }
    const oldestKey = findOldestIdleKey(accountKey) || findOldestIdleKey(null)
    if (!oldestKey) break
    const victim = sessionPool.get(oldestKey)
    sessionPool.delete(oldestKey)
    if (victim) toStop.push(victim)
  }
}

function trimIdleOverflow(accountKey = null) {
  for (const [key, proc] of [...sessionPool]) {
    if (proc.dead) sessionPool.delete(key)
  }
  const perAcctCap = maxPoolSize()
  for (const key of activePoolAccounts(accountKey)) {
    while (countPoolForAccount(key) > perAcctCap) {
      const standbyVictim = takeEvictableStandby({ accountKey: key })
      if (standbyVictim) {
        stopSessionInBackground(standbyVictim)
        continue
      }
      const oldestKey = findOldestIdleKey(key)
      if (!oldestKey) break
      const victim = sessionPool.get(oldestKey)
      sessionPool.delete(oldestKey)
      stopSessionInBackground(victim)
    }
  }
  while (cappedTotalPoolCount() > maxTotalPoolSize()) {
    const standbyVictim = takeEvictableStandby()
    if (standbyVictim) {
      stopSessionInBackground(standbyVictim)
      continue
    }
    const oldestKey = findOldestIdleKey(null)
    if (!oldestKey) break
    const victim = sessionPool.get(oldestKey)
    sessionPool.delete(oldestKey)
    stopSessionInBackground(victim)
  }
  scheduleIdleReap()
}

function startCatalogWarm(cliPath, account = currentAccount()) {
  if (!cliPath) return null
  const key = accountKeyOf(account)
  const state = getCatalogState(key)
  if (state.warmingPromise) return state.warmingPromise
  state.warmingPromise = inAccount(account, async () => {
    try {
      const models = await probeAcpCatalog(cliPath)
      if (models.length > 0) {
        state.cachedCatalog = { models, isFallback: false, fetchedAt: Date.now() }
        state.lastCatalogError = ""
        writeCachedCatalog(models, account?.email || "", account?.dir || null)
      }
    } catch (err) {
      state.lastCatalogError = err?.message || "Failed to probe opencode acp models"
    } finally {
      state.warmingPromise = null
    }
  })
  return state.warmingPromise
}

async function loadModelCatalog(cliPath, { refresh = false, account = currentAccount() } = {}) {
  const key = accountKeyOf(account)
  const state = getCatalogState(key)
  if (refresh && cliPath) {
    try {
      const models = await inAccount(account, () => probeAcpCatalog(cliPath))
      if (models.length > 0) {
        state.cachedCatalog = { models, isFallback: false, fetchedAt: Date.now() }
        state.lastCatalogError = ""
        writeCachedCatalog(models, account?.email || "", account?.dir || null)
        return state.cachedCatalog
      }
    } catch (err) {
      state.lastCatalogError = err?.message || "Failed to refresh opencode acp models"
    }
  }

  if (freshCatalog(state.cachedCatalog)) return state.cachedCatalog

  const disk = readCachedCatalog(account?.dir || null)
  if (disk && disk.models?.length > 0) {
    state.cachedCatalog = { models: disk.models, isFallback: false, fetchedAt: disk.fetchedAt || Date.now() }
    return state.cachedCatalog
  }

  if (cliPath) startCatalogWarm(cliPath, account)
  state.cachedCatalog = { models: FALLBACK_MODELS, isFallback: true, fetchedAt: 0 }
  return state.cachedCatalog
}

function freshCatalog(catalog) {
  return !!catalog && !catalog.isFallback && Date.now() - catalog.fetchedAt <= CATALOG_CACHE_TTL_MS
}

function catalogLists(catalog, requestedModel) {
  const id = requestedModel.trim().split("/").at(-1).replace(/\[1m\]$/i, "")
  const base = id.replace(/-(?:minimal|low|medium|high|xhigh|max)$/i, "")
  return catalog.models.some((model) => model.id === id || model.id === base)
}

function anotherAccountLists(currentKey, requestedModel) {
  const catalogs = listCachedAccountCatalogs()
  for (const [key, state] of catalogStates) {
    if (freshCatalog(state.cachedCatalog)) catalogs.set(key, state.cachedCatalog)
  }
  const currentIsKept = currentKey.startsWith("profile:") && isKeptProfileId(currentKey.slice("profile:".length))
  return [...catalogs].some(([key, catalog]) => {
    if (key === currentKey) return false
    if (currentIsKept && key === "default") return false
    if (currentKey === "default" && key.startsWith("profile:") && isKeptProfileId(key.slice("profile:".length))) return false
    return catalogLists(catalog, requestedModel)
  })
}

export function resolveModelSpec(catalog, rawModel) {
  let id = String(rawModel || "").trim()
  if (id.includes("/")) id = id.split("/").pop()
  id = id.replace(/\[1m\]$/i, "")

  const models = catalog?.models || FALLBACK_MODELS
  let match = models.find(m => m.id === id)
  let suffixEffort = ""

  if (!match) {
    const suffixMatch = /^(.+)-(minimal|low|medium|high|xhigh|max)$/i.exec(id)
    if (suffixMatch) {
      const base = suffixMatch[1]
      const candidate = models.find(m => m.id === base)
      if (candidate) {
        match = candidate
        suffixEffort = suffixMatch[2].toLowerCase()
      }
    }
  }

  if (!match && id) {
    match = {
      id,
      acpId: `${GOOGLE_PLAN_PREFIX}${id}`,
      name: id,
      efforts: ["low", "medium", "high", "xhigh"],
    }
  }
  if (!match) match = models[0]
  return { model: match, suffixEffort }
}

function streamResponse(sse, body, rawModel) {
  if (body.stream === false && typeof sse.toJsonResponse === "function") {
    return sse.toJsonResponse(rawModel)
  }
  const headers = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
  }
  const resp = new Response(sse.stream, { status: 200, headers })
  if (body.stream === false) {
    return jsonResponseFromStream(resp, rawModel)
  }
  return resp
}

export async function resetBridgeStateForTests() {
  poolGeneration++
  clearIdleReapTimer()
  await cancelPendingOAuthLogin()
  const activeWarmups = [...catalogStates.values()].map(s => s.warmingPromise).filter(Boolean)
  if (activeWarmups.length > 0) {
    await Promise.allSettled(activeWarmups)
  }
  const procs = new Set([
    ...sessionPool.values(),
    ...[...startingSlots.values()].map(entry => entry.proc).filter(Boolean),
  ])
  sessionPool.clear()
  startingSlots.clear()
  for (const proc of procs) {
    await proc.stop().catch(() => {})
  }
  await stopAllStandby().catch(() => {})
  if (pendingStops.size > 0) {
    await Promise.allSettled([...pendingStops])
  }
  clearIdleReapTimer()
  convLocks.clear()
  catalogStates.clear()
  defaultAccountSeen.clear()
  const pendingAuthProbe = defaultAuthCache.promise
  invalidateDefaultAuthCache()
  if (pendingAuthProbe) {
    await pendingAuthProbe.catch(() => {})
  }
  await stopAllStandby().catch(() => {})
  await stopAllWorkers().catch(() => {})
  invalidateOpencodeCliCache()
}

const IMPORT_FROM_EN = "Choose or paste JSON exported by `opencode auth export google-ai-plan` (or `opencode auth export`). Each Google AI plan account is imported into its own isolated OpenCode profile."
const IMPORT_FROM_LOCALES = {
  zh: "选择或粘贴由 `opencode auth export google-ai-plan`（或 `opencode auth export`）导出的 JSON。每个 Google AI 订阅账号都会导入到独立的隔离 OpenCode 目录中。",
  "zh-TW": "選擇或貼上由 `opencode auth export google-ai-plan`（或 `opencode auth export`）匯出的 JSON。每個 Google AI 訂閱帳號都會匯入至獨立的隔離 OpenCode 目錄中。",
  ja: "`opencode auth export google-ai-plan`（または `opencode auth export`）で出力した JSON を選択または貼り付けてください。各 Google AI プランアカウントは独立した OpenCode プロファイルに取り込まれます。",
}

function buildAuthSuccess(info, profileId = "") {
  const metadata = {
    ...(info.email ? { email: info.email } : {}),
    ...(info.sub ? { sub: info.sub } : {}),
    ...(info.credentialId ? { credentialId: info.credentialId } : {}),
    ...(profileId ? { profileId } : {}),
  }
  return {
    type: "success",
    key: profileId ? `google-ai-plan:${profileId}` : "google-ai-plan",
    ...(info.email ? { accountId: info.email } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  }
}

async function importExportedAccounts(texts, { signal } = {}) {
  if (signal?.aborted) {
    return { type: "failed", error: "Import cancelled." }
  }
  const rawTexts = Array.isArray(texts) ? texts : [texts]
  const creds = []
  const seen = new Set()
  for (const text of rawTexts) {
    for (const cred of parseExportedCredentials(text)) {
      const dedupKey = identityKeyOf(cred.email, cred.sub, cred.id)
      if (dedupKey !== "unnamed" && seen.has(dedupKey)) continue
      if (dedupKey !== "unnamed") seen.add(dedupKey)
      creds.push(cred)
    }
  }
  if (creds.length === 0) {
    return {
      type: "failed",
      error: "No Google AI plan credentials found. Run `opencode auth export google-ai-plan` to export valid JSON.",
    }
  }
  const { cliPath, why: noCli } = await opencodeOrInstall({ signal })
  if (!cliPath) {
    return {
      type: "failed",
      error: noCli,
    }
  }

  const results = []
  for (const cred of creds) {
    if (signal?.aborted) {
      return { type: "failed", error: "Import cancelled." }
    }
    let profile = null
    let reusedExisting = false
    try {
      const existing = findMatchingProfiles({ email: cred.email, sub: cred.sub, credentialId: cred.id })[0]
      if (existing) {
        profile = ensureProfileDir(existing.id)
        reusedExisting = true
      } else {
        profile = newProfile()
      }
      const account = {
        profileId: profile.id,
        dir: profile.dir,
        email: cred.email,
        sub: cred.sub,
        credentialId: cred.id,
      }
      const res = await inAccount(account, async () => {
        const imported = await importCredentials(cliPath, [cred.raw], { standalone: true, signal })
        if (!imported.ok) {
          return {
            type: "failed",
            error: signal?.aborted
              ? "Import cancelled."
              : `Failed to import ${cred.email || cred.label || "account"}: ${imported.error}`,
            ...(cred.email ? { accountId: cred.email } : {}),
          }
        }
        if (signal?.aborted) {
          return { type: "failed", error: "Import cancelled." }
        }
        const info = await resolveProfileAccountInfo(cliPath, { standalone: true, signal })
        let models = []
        try {
          models = await probeAcpCatalog(cliPath, { signal })
        } catch {}
        if (signal?.aborted) {
          return { type: "failed", error: "Import cancelled." }
        }
        if (!info.signedIn && models.length === 0) {
          return {
            type: "failed",
            error: info.error || `Imported credential for ${cred.email || cred.label || "account"} could not be verified.`,
            ...(cred.email ? { accountId: cred.email } : {}),
          }
        }
        const mergedInfo = {
          email: info.email || cred.email,
          sub: info.sub || cred.sub,
          credentialId: info.credentialId || cred.id,
        }
        writeProfileMeta(profile.dir, mergedInfo)
        retireSupersededProfiles(mergedInfo, profile.id)
        if (reusedExisting) closeAccountSessions(accountKeyOf(account))
        if (models.length > 0) {
          const state = getCatalogState(accountKeyOf(account))
          state.cachedCatalog = { models, isFallback: false, fetchedAt: Date.now() }
          state.lastCatalogError = ""
          writeCachedCatalog(models, mergedInfo.email, profile.dir)
        }
        return buildAuthSuccess(mergedInfo, profile.id)
      })
      if (res.type !== "success" && !reusedExisting) dropProfile(profile.dir)
      if (signal?.aborted) return { type: "failed", error: "Import cancelled." }
      results.push(res)
    } catch (err) {
      if (profile && !reusedExisting) dropProfile(profile.dir)
      if (signal?.aborted) return { type: "failed", error: "Import cancelled." }
      results.push({
        type: "failed",
        error: err?.message || `Failed to import ${cred.email || cred.label || "account"}`,
        ...(cred.email ? { accountId: cred.email } : {}),
      })
    }
  }
  return results
}

function failAutoLogin(error) {
  return {
    url: "",
    instructions: error,
    method: "auto",
    callback: async () => ({
      type: "failed",
      error,
    }),
  }
}

async function startBrowserOAuthFlow(cliPath, { isolate = true, selectAccount = true, signal = null } = {}) {
  if (signal?.aborted) {
    return failAutoLogin("Sign-in cancelled.")
  }
  let profile = null
  if (isolate) {
    try {
      profile = newProfile()
    } catch (err) {
      return failAutoLogin(`Could not create isolated profile folder: ${err.message}`)
    }
  }

  const login = await startOAuthLogin(cliPath, profile?.dir ?? null, {
    spawnOpencode,
    killProcessTree,
    selectAccount,
    signal,
    onAbandon: profile ? () => dropProfile(profile.dir) : null,
  })
  if (login.error) {
    if (profile) dropProfile(profile.dir)
    return failAutoLogin(login.error)
  }

  return {
    url: login.url,
    instructions: login.instructions,
    method: login.mode,
    callback: async (code, opts = {}) => {
      const cbSignal = opts?.signal
      const done = await login.finish(code, { signal: cbSignal })
      if (!done.ok) {
        if (profile) dropProfile(profile.dir)
        return { type: "failed", error: done.error || "Google sign-in failed." }
      }
      const account = profile
        ? {
            profileId: profile.id,
            dir: profile.dir,
            email: "",
            sub: "",
            credentialId: "",
          }
        : null
      return inAccount(account, async () => {
        if (!profile) invalidateDefaultAuthCache()
        const info = await resolveProfileAccountInfo(cliPath, { standalone: true, signal: cbSignal })
        let models = []
        try {
          models = await probeAcpCatalog(cliPath, { signal: cbSignal })
        } catch {}
        if (cbSignal?.aborted) {
          if (profile) dropProfile(profile.dir)
          return { type: "failed", error: "Sign-in cancelled." }
        }
        if (!info.signedIn && models.length === 0) {
          if (profile) dropProfile(profile.dir)
          return {
            type: "failed",
            error: info.error || "Google sign-in completed, but no Google AI plan credentials were saved.",
          }
        }
        if (profile) {
          writeProfileMeta(profile.dir, info)
          retireSupersededProfiles(info, profile.id)
          if (models.length > 0) {
            const state = getCatalogState(accountKeyOf(account))
            state.cachedCatalog = { models, isFallback: false, fetchedAt: Date.now() }
            state.lastCatalogError = ""
            writeCachedCatalog(models, info.email, profile.dir)
          }
          return buildAuthSuccess(info, profile.id)
        }
        seedDefaultAuthCache(cliPath, info)
        const kept = await keepDefaultAccountBackup(cliPath, info, { signal: cbSignal })
        if (cbSignal?.aborted) {
          return { type: "failed", error: "Sign-in cancelled." }
        }
        defaultAccountSeen.add(identityKeyOf(info.email, info.sub, info.credentialId))
        if (models.length > 0) {
          const catalogKey = kept ? `profile:${kept.id}` : "default"
          const state = getCatalogState(catalogKey)
          state.cachedCatalog = { models, isFallback: false, fetchedAt: Date.now() }
          state.lastCatalogError = ""
          writeCachedCatalog(models, info.email, kept ? kept.dir : null)
        }
        return buildAuthSuccess(info, "")
      })
    },
  }
}

export async function OpencodeAcpBridgePlugin() {
  return {
    auth: {
      provider: PROVIDER_ID,
      same: sameAccount,
      importFrom: IMPORT_FROM_EN,
      importFroms: IMPORT_FROM_LOCALES,
      import: (texts, opts = {}) => importExportedAccounts(texts, { signal: opts?.signal }),
      // Magpie's hook for the CLI a plugin runs through (OpenCode ignores
      // it): a sign-in on a machine without opencode (magpie in Docker,
      // tmr11235 on X) installs it first, into the plugin's own folder
      // (lib/install.mjs), and the sign-in shows it installing.
      cli: {
        name: "OpenCode",
        manual: OPENCODE_MANUAL,
        installed: () => !!findOpencodeCli(),
        install: async ({ signal, progress } = {}) => {
          if (findOpencodeCli()) return
          await installOpencode({ signal, progress })
          invalidateOpencodeCliCache()
          if (!findOpencodeCli()) throw new Error("OpenCode was installed, but the plugin can't find it")
        },
      },
      methods: [
        {
          type: "oauth",
          label: "Sign in with Google (use local OpenCode or browser)",
          labels: {
            zh: "使用 Google 登录（优先复用本地 OpenCode）",
            "zh-TW": "使用 Google 登入（優先沿用本機 OpenCode）",
            ja: "Google でサインイン（ローカル OpenCode を優先）",
          },
          authorize: async (_inputs, opts = {}) => {
            const signal = opts?.signal
            if (signal?.aborted) {
              return failAutoLogin("Sign-in cancelled.")
            }

            const { cliPath, why } = await opencodeOrInstall({ signal })
            if (!cliPath) {
              return failAutoLogin(why)
            }
            return inAccount(null, async () => {
              invalidateDefaultAuthCache()
              const info = await resolveProfileAccountInfo(cliPath, { standalone: true, signal })
              if (signal?.aborted) {
                return failAutoLogin("Sign-in cancelled.")
              }
              if (!info.error) {
                seedDefaultAuthCache(cliPath, info)
              }
              let models = []
              if (info.signedIn || !info.error) {
                try {
                  models = await probeAcpCatalog(cliPath, { signal })
                } catch {}
              }
              if (signal?.aborted) {
                return failAutoLogin("Sign-in cancelled.")
              }

              if (!info.signedIn && models.length === 0) {
                if (info.error) {
                  return failAutoLogin(
                    `OpenCode is not signed in (${info.error}). Run \`opencode auth login\` first, or choose "Add another Google AI plan account (browser)".`,
                  )
                }
                return startBrowserOAuthFlow(cliPath, {
                  isolate: defaultAccountSeen.size > 0,
                  selectAccount: true,
                  signal,
                })
              }

              if (hasOtherDefaultAccount(info.email, info.sub, info.credentialId)) {
                if (!info.activeCred) {
                  return failAutoLogin(
                    `Another account already uses the default local OpenCode sign-in. Add ${info.email || "this account"} with "Add another Google AI plan account (browser)" so each account stays isolated.`,
                  )
                }
                let profile = null
                let reusedExisting = false
                try {
                  const existing = findMatchingProfiles(info)[0]
                  if (existing) {
                    profile = ensureProfileDir(existing.id)
                    reusedExisting = true
                  } else {
                    profile = newProfile()
                  }
                  const isolatedAccount = {
                    profileId: profile.id,
                    dir: profile.dir,
                    email: info.email,
                    sub: info.sub,
                    credentialId: info.credentialId,
                  }
                  const imported = await inAccount(isolatedAccount, () =>
                    importCredentials(cliPath, [info.activeCred.raw], { standalone: true, signal }),
                  )
                  if (!imported.ok) {
                    if (!reusedExisting) dropProfile(profile.dir)
                    return failAutoLogin(
                      signal?.aborted
                        ? "Sign-in cancelled."
                        : `Could not isolate local OpenCode account (${imported.error}). Use "Add another Google AI plan account (browser)" instead.`,
                    )
                  }
                  if (signal?.aborted) {
                    if (!reusedExisting) dropProfile(profile.dir)
                    return failAutoLogin("Sign-in cancelled.")
                  }
                  writeProfileMeta(profile.dir, info)
                  retireSupersededProfiles(info, profile.id)
                  if (reusedExisting) closeAccountSessions(accountKeyOf(isolatedAccount))
                  if (models.length > 0) {
                    const state = getCatalogState(accountKeyOf(isolatedAccount))
                    state.cachedCatalog = { models, isFallback: false, fetchedAt: Date.now() }
                    state.lastCatalogError = ""
                    writeCachedCatalog(models, info.email, profile.dir)
                  }
                  return {
                    url: "",
                    instructions: "",
                    method: "auto",
                    callback: async () => buildAuthSuccess(info, profile.id),
                  }
                } catch (err) {
                  if (profile && !reusedExisting) dropProfile(profile.dir)
                  return failAutoLogin(`Could not isolate local OpenCode account: ${err.message}`)
                }
              }

              const kept = await keepDefaultAccountBackup(cliPath, info, { signal })
              if (signal?.aborted) {
                return failAutoLogin("Sign-in cancelled.")
              }
              defaultAccountSeen.add(identityKeyOf(info.email, info.sub, info.credentialId))
              if (models.length > 0) {
                const catalogKey = kept ? `profile:${kept.id}` : "default"
                const state = getCatalogState(catalogKey)
                state.cachedCatalog = { models, isFallback: false, fetchedAt: Date.now() }
                state.lastCatalogError = ""
                writeCachedCatalog(models, info.email, kept ? kept.dir : null)
              }

              return {
                url: "",
                instructions: "",
                method: "auto",
                callback: async () => buildAuthSuccess(info, ""),
              }
            })
          },
        },
        {
          type: "oauth",
          label: "Add another Google AI plan account (browser)",
          labels: {
            zh: "浏览器登录添加 Google AI 订阅账号",
            "zh-TW": "瀏覽器登入新增 Google AI 訂閱帳號",
            ja: "ブラウザで別の Google AI プランアカウントを追加",
          },
          authorize: async (_inputs, opts = {}) => {
            const { cliPath, why } = await opencodeOrInstall({ signal: opts?.signal })
            if (!cliPath) {
              return failAutoLogin(why)
            }
            return startBrowserOAuthFlow(cliPath, {
              isolate: true,
              selectAccount: true,
              signal: opts?.signal,
            })
          },
        },
      ],
      loader: async getAuth => {
        const savedAccount = await accountOfAuth(getAuth)
        warmWinSystemProxy()
        return {
          baseURL: "google-ai-plan://local",
          apiKey: savedAccount.profileId ? `google-ai-plan:${savedAccount.profileId}` : "google-ai-plan",
          fetch: async (fetchInput, init = {}) => {
            const requestUrl = typeof fetchInput === "string"
              ? fetchInput
              : fetchInput instanceof URL
                ? fetchInput.href
                : fetchInput?.url || ""

            if (/\/count[_-]tokens(?:$|[/?#])/i.test(requestUrl)) {
              try {
                const raw = await readBodyText(fetchInput, init)
                const parsed = JSON.parse(raw)
                if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.messages)) {
                  return jsonError(400, "invalid count_tokens request")
                }
                return new Response(JSON.stringify({ input_tokens: estimateInputTokens(parsed) }), {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                })
              } catch (error) {
                return jsonError(400, error.message)
              }
            }

            const { cliPath, why } = await opencodeOrInstall({ signal: init?.signal })
            if (!cliPath) {
              return jsonError(503, why, "cli_not_found")
            }
            const resolved = await resolveEffectiveAccount(cliPath, savedAccount, { allowStale: true })
            if (!resolved.ok) {
              return jsonError(401, resolved.error, "auth_expired", {
                headers: { "X-Magpie-Sign-In": "expired" },
              })
            }
            const account = resolved.account
            const accountKey = accountKeyOf(account)
           return inAccount(account, async () => {

            let body
            try {
              const raw = await readBodyText(fetchInput, init)
              body = JSON.parse(raw)
              validateBody(body)
              body = canonicalBody(body)
            } catch (error) {
              return jsonError(error.statusCode ?? 400, error.message, error.code, { noRetry: error.noRetry })
            }

            const rawModel = String(body.model || "")
            const responseMode = body.stream === false ? "json" : "sse"
            if (promptSuggestionAsk(body)) {
              const sse = makeAnthropicSseController({ model: rawModel, inputTokens: estimateInputTokens(body), mode: responseMode })
              sse.finish({ stopReason: "end_turn" })
              return streamResponse(sse, body, rawModel)
            }
            const catalog = await loadModelCatalog(cliPath, { account })
            if (rawModel && freshCatalog(catalog) && !catalogLists(catalog, rawModel) && anotherAccountLists(accountKey, rawModel)) {
              return jsonError(400, "google-ai-plan: model " + rawModel + " is unavailable to this account; another signed-in account lists it", "model_unavailable")
            }
            const { model, suffixEffort } = resolveModelSpec(catalog, rawModel)
            const effortHeader = requestHeader(fetchInput, init, "x-magpie-effort")
            const { thinkingEnabled, effort } = requestedEffort(body, effortHeader, suffixEffort)

            const instructions = extractInstructions(body)
            const subagent = requestHeader(fetchInput, init, "x-magpie-subagent")
            const workDir = namedWorkDirectory(body, requestHeader(fetchInput, init, "x-magpie-work-dir"), instructions)
            let sessionScope = requestSessionScope(fetchInput, init, body)
            if (subagent && agentSummaryAsk(body)) sessionScope += AGENT_SUMMARY_SCOPE
            const baseConvKey = conversationKey(body, sessionScope, workDir, instructions)
            const convKey = account.profileId ? `acct:${account.profileId}:${baseConvKey}` : baseConvKey

            const inputTokens = estimateInputTokens(body)
            const { history, toolResults, nonToolBlocks, lastBlocks, isUserLast } = trailingMessages(body.messages)
            const historyKey = historyRows(history)
            const effectiveModelId = rawModel || model.id
            const signal = init.signal ?? fetchInput?.signal
            const requestModelKey = suffixEffort ? `${model.acpId}#${suffixEffort}` : model.acpId
            const forkedSlotKey = `${convKey}#m:${requestModelKey}`
            const isFreshOpening = history.length === 0 && isUserLast && toolResults.length === 0

            try {
              const tools = normalizeToolCatalog(body.tools, body.tool_choice)
              const directive = toolChoiceDirective(body.tool_choice, tools)
              const reminders = outputFormatReminder(body)
              if (directive) reminders.push({ type: "text", text: directive })
              const lockKey = JSON.stringify([accountKey, sessionScope, workDir, instructions])
              const step = await withConvLock(lockKey, async () => {
                pruneIdleSessions()
                const local = sessionsForBase(convKey)
                const liveSessions = [...local]
                for (const [slotKey, proc] of sessionPool) {
                  if (proc.baseConvKey === convKey || proc.accountKey !== accountKey || proc.sessionScope !== sessionScope ||
                      proc.instructions !== instructions || proc.workDir !== workDir) continue
                  if (proc.matchesHistoryPrefix(historyKey) || proc.matchRenamedToolResults(history, toolResults) ||
                      (proc.turn?.waitingCalls.size && movedOnVerdict(proc.turn.waitingCalls.keys(), body.messages)) ||
                      toolResults.some((block) => proc.turn?.waitingCalls.has(block.tool_use_id))) liveSessions.push([slotKey, proc])
                }

                // 1. Continue an active tool_use turn waiting for tool_result blocks.
                if (toolResults.length > 0) {
                  const owners = [...sessionPool.values()].filter((proc) =>
                    toolResults.some((block) => proc.turn?.waitingCalls.has(block.tool_use_id)))
                  const matches = liveSessions.flatMap(([slotKey, proc]) => {
                    if (!proc.turn || proc.workDir !== workDir || proc.instructions !== instructions) return []
                    const selected = proc.matchesWaitingToolResults(toolResults) ? toolResults :
                      owners.length === 0 ? proc.matchRenamedToolResults(history, toolResults) : null
                    return selected ? [{ slotKey, proc, selected }] : []
                  })
                  if ((owners.length > 0 && (owners.length !== 1 || matches.length !== 1)) || matches.length > 1) {
                    throw new BridgeError(409, "google-ai-plan: tool results do not match a single waiting turn", "tool_result_mismatch")
                  }
                  if (matches.length === 1) {
                    const { slotKey, proc, selected } = matches[0]
                    const turn = proc.turn
                    await proc.updateTools(tools)
                    const sse = makeAnthropicSseController({
                      model: effectiveModelId,
                      inputTokens,
                      mode: responseMode,
                      onCancel: () => void proc.cancelTurn(turn),
                      onFirstEvent: () => proc.notifyStreamStarted(turn),
                    })
                    proc.attachTurnStream(turn, sse, { thinkingEnabled, signal })
                    const continuationExtras = reminders.length ? [...nonToolBlocks, ...reminders] : nonToolBlocks
                    if (proc.continueWith(turn, selected, continuationExtras, body.messages) > 0) {
                      return { kind: "ready", slotKey, proc, sse, stepReady: turn.stepReady }
                    }
                  }
                  const problem = replayHistoryProblem(body, toolResults)
                  if (problem) {
                    throw new BridgeError(400, `google-ai-plan: incomplete tool history (${problem})`, "tool_history_incomplete", { noRetry: true })
                  }
                }

                // 2. Reuse idle session if prefix history, instructions, and workDir match.
                if (isUserLast && toolResults.length === 0 && history.length > 0) {
                  const idleCandidates = liveSessions.filter(([, proc]) =>
                    !proc.turn
                    && proc.workDir === workDir
                    && proc.instructions === instructions
                    && (tools.length === 0 || proc.mcpEnabled)
                    && proc.matchesIdlePrefix(historyKey)
                  )
                  const chosen = idleCandidates.find(([, proc]) => proc.activeModelKey === requestModelKey)
                    || idleCandidates[0]
                  if (chosen) {
                    const [slotKey, proc] = chosen
                    await proc.updateTools(tools)
                    await proc.configureModelAndEffort(model.acpId, { thinkingEnabled, effort })
                    proc.activeModelKey = requestModelKey
                    let turn = null
                    const sse = makeAnthropicSseController({
                      model: effectiveModelId,
                      inputTokens,
                      mode: responseMode,
                      onCancel: () => void proc.cancelTurn(turn || undefined),
                      onFirstEvent: () => proc.notifyStreamStarted(turn || undefined),
                    })
                    const parts = [...blockToAcpParts(lastBlocks), ...reminders]
                    turn = proc.startTurn(
                      parts.length ? parts : [{ type: "text", text: "" }],
                      body.messages,
                      sse,
                      { thinkingEnabled, signal },
                    )
                    turn.promptPromise?.finally(() => trimIdleOverflow(accountKey))
                    return { kind: "ready", slotKey, proc, sse, stepReady: turn.stepReady }
                  }
                }

                // 3. Guard against concurrent active turns, pick slot, and reserve spawn outside the lock.
                if (signal?.aborted) {
                  throw new BridgeError(499, "google-ai-plan: request aborted", "request_aborted", { noRetry: true })
                }

                const toStop = []
                for (const [key, proc] of liveSessions) {
                  if (
                    proc.turn?.cancelRequested
                    || (tools.length > 0 && !proc.turn && !proc.mcpEnabled && proc.matchesIdlePrefix(historyKey))
                    || (toolResults.length && !isActiveStream(proc) &&
                      proc.turn?.waitingCalls.size && movedOnVerdict(proc.turn.waitingCalls.keys(), body.messages))
                  ) {
                    if (sessionPool.get(key) === proc) sessionPool.delete(key)
                    toStop.push(proc)
                  }
                }
                const primary = sessionPool.get(convKey)
                let slotKey = convKey

                if (isFreshOpening) {
                  if (
                    startsForBase(convKey).some(([, entry]) => entry.modelKey === requestModelKey)
                    || liveSessions.some(([, proc]) => isActiveStream(proc) && proc.activeModelKey === requestModelKey)
                  ) {
                    throw new BridgeError(503, "google-ai-plan: this conversation already has an active response", "busy")
                  }
                  const primaryBusyWithOtherModel =
                    startingSlots.has(convKey)
                    || (isOccupiedTurn(primary) && primary.activeModelKey !== requestModelKey)
                  slotKey = primaryBusyWithOtherModel ? forkedSlotKey : convKey
                } else {
                  if (
                    startingSlots.has(convKey)
                    || isActiveStream(primary)
                    || liveSessions.some(([key, proc]) => key !== convKey && key !== forkedSlotKey && isActiveStream(proc) && proc.matchesHistoryPrefix(historyKey))
                    || startingSlots.has(forkedSlotKey)
                    || isActiveStream(sessionPool.get(forkedSlotKey))
                  ) {
                    throw new BridgeError(503, "google-ai-plan: this conversation already has an active response", "busy")
                  }
                  const forked = forkedSlotKey !== convKey ? sessionPool.get(forkedSlotKey) : null
                  if (forked && isOccupiedTurn(primary) && primary.activeModelKey !== requestModelKey) {
                    slotKey = forkedSlotKey
                  }
                }

                if (startingSlots.has(slotKey)) {
                  throw new BridgeError(503, "google-ai-plan: this conversation already has an active response", "busy")
                }

                const replaced = sessionPool.get(slotKey)
                if (replaced) {
                  sessionPool.delete(slotKey)
                  toStop.push(replaced)
                }

                if (slotKey === convKey && forkedSlotKey !== convKey) {
                  const staleForked = sessionPool.get(forkedSlotKey)
                  if (staleForked && (staleForked.dead || !staleForked.turn)) {
                    sessionPool.delete(forkedSlotKey)
                    toStop.push(staleForked)
                  }
                }

                collectEvictionsForSpawn(toStop, accountKey, cliPath)

                const reservation = {
                  baseConvKey: convKey,
                  modelKey: requestModelKey,
                  accountKey,
                  proc: null,
                  generation: poolGeneration,
                }
                startingSlots.set(slotKey, reservation)
                return { kind: "spawn", slotKey, reservation, toStop }
              })

              if (step.kind === "spawn") {
                const { slotKey, reservation, toStop } = step
                const ensureReservationActive = () => {
                  if (signal?.aborted) {
                    throw new BridgeError(499, "google-ai-plan: request aborted", "request_aborted", { noRetry: true })
                  }
                  if (poolGeneration !== reservation.generation || startingSlots.get(slotKey) !== reservation) {
                    throw new BridgeError(503, "google-ai-plan: session startup cancelled", "startup_cancelled", { noRetry: true })
                  }
                }

                let proc = null
                let onAbortDuringStart = null
                const stopTasks = toStop.map(p => {
                  const task = p.stop().catch(() => {})
                  pendingStops.add(task)
                  task.finally(() => pendingStops.delete(task))
                  return task
                })
                step.stopTasks = stopTasks
                try {
                  ensureReservationActive()

                  proc = new OpencodeAcpSession({
                    cliPath,
                    convKey: slotKey,
                    workDir,
                    instructions,
                    tools,
                    initialModel: model.acpId,
                  })
                  proc.baseConvKey = convKey
                  proc.activeModelKey = requestModelKey
                  proc.accountKey = accountKey
                  proc.sessionScope = sessionScope
                  proc.onCancelled = () => {
                    if (proc.historyInvalid && !proc.turn && sessionPool.get(slotKey) === proc) {
                      sessionPool.delete(slotKey)
                      stopSessionInBackground(proc)
                    }
                    scheduleIdleReap()
                  }
                  reservation.proc = proc

                  if (signal) {
                    onAbortDuringStart = () => {
                      void proc.stop().catch(() => {})
                    }
                    signal.addEventListener("abort", onAbortDuringStart, { once: true })
                  }

                  await proc.start()
                  ensureReservationActive()

                  await proc.configureModelAndEffort(model.acpId, { thinkingEnabled, effort })
                  ensureReservationActive()

                  if (onAbortDuringStart && signal) {
                    signal.removeEventListener("abort", onAbortDuringStart)
                    onAbortDuringStart = null
                  }

                  let turn = null
                  const sse = makeAnthropicSseController({
                    model: effectiveModelId,
                    inputTokens,
                    mode: responseMode,
                    onCancel: () => void proc.cancelTurn(turn || undefined),
                    onFirstEvent: () => proc.notifyStreamStarted(turn || undefined),
                  })
                  const replayParts = [...formatConversationReplay(body.messages), ...reminders]
                  turn = proc.startTurn(replayParts, body.messages, sse, {
                    thinkingEnabled,
                    signal,
                  })
                  turn.promptPromise?.finally(() => trimIdleOverflow(accountKey))

                  startingSlots.delete(slotKey)
                  sessionPool.set(slotKey, proc)
                  trimIdleOverflow(accountKey)
                  if (
                    poolGeneration === reservation.generation
                    && isStandbyEnabled(cliPath)
                    && countPoolForAccount(accountKey) < maxPoolSize()
                    && totalPoolCount() < maxTotalPoolSize()
                  ) {
                    warmStandby(cliPath, account, {
                      instructions,
                      workDir,
                      model: model.acpId,
                      effort,
                      thinkingEnabled,
                      mcpEnabled: tools.length > 0,
                      tools,
                    })
                  }
                  step.proc = proc
                  step.sse = sse
                  step.stepReady = turn.stepReady
                } catch (err) {
                  if (onAbortDuringStart && signal) {
                    signal.removeEventListener("abort", onAbortDuringStart)
                    onAbortDuringStart = null
                  }
                  if (startingSlots.get(slotKey) === reservation) {
                    startingSlots.delete(slotKey)
                  }
                  if (proc) {
                    await proc.stop().catch(() => {})
                  }
                  if (stopTasks.length > 0) {
                    await Promise.all(stopTasks)
                  }
                  if (signal?.aborted && !(err instanceof BridgeError && err.statusCode === 499)) {
                    throw new BridgeError(499, "google-ai-plan: request aborted", "request_aborted", { noRetry: true })
                  }
                  throw err
                }
              }

              const ready = await step.stepReady
              if (step.stopTasks?.length > 0 && body.stream === false) {
                await Promise.all(step.stopTasks)
              }
              if (!ready.ok) {
                if (step.proc?.dead && sessionPool.get(step.slotKey) === step.proc) {
                  sessionPool.delete(step.slotKey)
                }
                if (ready.error?.statusCode === 401 && !savedAccount.profileId) {
                  invalidateDefaultAuthCache()
                }
                throw ready.error
              }

              return streamResponse(step.sse, body, effectiveModelId)
            } catch (error) {
              if (error?.statusCode === 401 && !savedAccount.profileId) {
                invalidateDefaultAuthCache()
              }
              return jsonError(error.statusCode ?? 502, error.message, error.code, {
                noRetry: error.noRetry,
                retryAfter: error.retryAfter,
                headers: error.headers,
              })
            }
           })
          },
        }
      },
    },
    config: async cfg => {
      cfg.provider ??= {}
      const was = cfg.provider[PROVIDER_ID] ?? {}
      cfg.provider[PROVIDER_ID] = {
        npm: NPM_ANTHROPIC,
        ...was,
        name: was.name || PROVIDER_NAME,
      }
    },
    provider: {
      id: PROVIDER_ID,
      npm: NPM_ANTHROPIC,
      warming: () => {
        const active = [...catalogStates.values()].map(s => s.warmingPromise).filter(Boolean)
        if (active.length === 0) return null
        return active.length === 1 ? active[0] : Promise.allSettled(active)
      },
      models: async (_given, ctx) => {
        const savedAccount = await accountOfAuth(ctx?.auth)
        if (savedAccount.missingProfile || (savedAccount.profileId && (!savedAccount.dir || !isExistingProfileDir(savedAccount.dir)))) {
          throw new Error("Isolated OpenCode account profile directory is missing; sign in again in Magpie.")
        }
        const cliPath = findOpencodeCli()
        let account = savedAccount
        if (cliPath && !savedAccount.profileId && ctx?.auth) {
          const resolved = await resolveEffectiveAccount(cliPath, savedAccount, { allowStale: ctx?.refresh !== true })
          if (!resolved.ok) throw new Error(resolved.error)
          account = resolved.account
        }
        return inAccount(account, async () => {
        const state = getCatalogState(accountKeyOf(account))
        const catalog = await loadModelCatalog(cliPath, { refresh: ctx?.refresh === true, account })
        const out = {}
        if (!cliPath || catalog.isFallback) {
          out[Symbol.for("magpie.fellBack")] = true
          out[Symbol.for("magpie.fellBackWhy")] = !cliPath
            ? "opencode CLI not found on this machine; the next sign-in or request installs it"
            : (state.lastCatalogError || "discovering Google AI plan models from opencode acp")
        }
        for (const model of catalog.models) {
          const efforts = Array.isArray(model.efforts) ? model.efforts : []
          out[model.id] = {
            id: model.id,
            name: model.name || model.id,
            npm: NPM_ANTHROPIC,
            limit: { context: 1048576, output: 65536 },
            api: { id: model.id, url: "google-ai-plan://local", npm: NPM_ANTHROPIC },
            capabilities: {
              attachment: true,
              input: { text: true, image: true },
              output: { text: true },
              ...(efforts.length ? { reasoning: true } : {}),
            },
            ...(efforts.length ? {
              reasoning: true,
              variants: Object.fromEntries(efforts.map(e => [e, {}])),
            } : {}),
          }
        }
        return out
        })
      },
    },
  }
}

process.once("exit", reapAllSessionsSync)

export { sanitizeInputSchema }
export default { id: PROVIDER_ID, server: OpencodeAcpBridgePlugin }
