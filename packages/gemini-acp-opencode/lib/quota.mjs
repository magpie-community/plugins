import fs from "node:fs"
import path from "node:path"
import { BridgeError } from "./anthropic.mjs"
import { ledgerPathOf } from "./session-ledger.mjs"

const MAX_SECONDS = 31 * 86400
// Retain this observation for display only. It is never a retry deadline.
const UNKNOWN = Symbol("monthly reset unknown")
const OBSERVATION_TTL = 24 * 3600 * 1000
const MODEL_ID = /^[a-zA-Z0-9._:-]{1,96}$/

function quotaDir(account) {
  // Unidentified CLI logins must not inherit another login's persisted limits.
  if (!/^[a-f0-9]{64}$/.test(account)) return null
  return path.join(path.dirname(ledgerPathOf()), "quota", account)
}

// Immutable empty files: exclusive creation publishes the entire record atomically.
// Encoding the deadline in the name keeps concurrent updates and expiry independent.
function saveLimit(account, scope, until) {
  const dir = quotaDir(account)
  if (!dir || (typeof scope === "string" && !MODEL_ID.test(scope))) return
  const tag = scope === UNKNOWN ? "observed" : scope === null ? "monthly" : Buffer.from(scope).toString("hex")
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, `${until}-${tag}.limit`), "", { flag: "wx", mode: 0o600 })
    return true
  } catch (err) { return err.code === "EEXIST" }
}

// Account digest -> model ID (null for monthly allowance) -> UTC deadline.
// Never retain error text, credentials or conversation content.
export class QuotaCooldowns {
  #accounts = new Map()
  #memoryOnly = new Set()

  #active(account, now) {
    const limits = this.#accounts.get(account)
    if (!limits) return
    for (const [model, until] of limits) {
      if (until <= now) limits.delete(model)
    }
    if (!limits.has(UNKNOWN)) this.#memoryOnly.delete(account)
    if (limits.size) return limits
    this.#accounts.delete(account)
  }

  refresh(account, now = Date.now()) {
    const dir = quotaDir(account)
    if (!dir || !fs.existsSync(dir)) return
    let files
    try { files = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    const limits = this.#active(account, now) ?? new Map()
    if (!this.#memoryOnly.has(account)) limits.delete(UNKNOWN)
    for (const file of files) {
      if (!file.isFile()) continue
      const observation = /^(\d{1,15})-observed\.limit$/.exec(file.name)
      if (observation) {
        const expiry = Number(observation[1])
        if (expiry <= now) {
          try { fs.unlinkSync(path.join(dir, file.name)) } catch {}
        } else if (expiry <= now + OBSERVATION_TTL) {
          limits.set(UNKNOWN, Math.max(limits.get(UNKNOWN) ?? 0, expiry))
        }
        continue
      }
      const match = /^(\d{1,15})-(monthly|(?:[a-f0-9]{2}){1,96})\.limit$/.exec(file.name)
      if (!match) continue
      const until = Number(match[1])
      const scope = match[2] === "monthly" ? null : Buffer.from(match[2], "hex").toString()
      if (scope !== null && !MODEL_ID.test(scope)) continue
      if (until <= now) {
        try { fs.unlinkSync(path.join(dir, file.name)) } catch { /* another reader may have pruned it */ }
      } else if (until <= now + MAX_SECONDS * 1000) {
        limits.set(scope, Math.max(limits.get(scope) ?? 0, until))
      }
    }
    if (limits.size) this.#accounts.set(account, limits)
  }

  // Clear only observations predating the successful request, not concurrent failures.
  clearObservation(account, startedAt) {
    const limits = this.#accounts.get(account)
    const cutoff = startedAt + OBSERVATION_TTL
    if (limits?.get(UNKNOWN) <= cutoff) {
      limits.delete(UNKNOWN)
      this.#memoryOnly.delete(account)
    }
    const dir = quotaDir(account)
    if (!dir || !fs.existsSync(dir)) return
    try {
      for (const name of fs.readdirSync(dir)) {
        const match = /^(\d{1,15})-observed\.limit$/.exec(name)
        if (match && Number(match[1]) <= cutoff) {
          try { fs.unlinkSync(path.join(dir, name)) } catch {}
        }
      }
    } catch { /* inaccessible state directory */ }
  }

  record(account, model, error, now = Date.now()) {
    if (error?.statusCode !== 429) return
    const seconds = error.retryAfter
    for (const id of this.#accounts.keys()) this.#active(id, now)
    // Another host may have reported a reliable reset while this prompt
    // was still running. Its deadline supersedes a display-only observation.
    if (error.monthly) this.refresh(account, now)
    const limits = this.#accounts.get(account) ?? new Map()
    if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > MAX_SECONDS) {
      if (!error.monthly || limits.has(null)) return
      if (limits.has(UNKNOWN)) this.clearObservation(account, now)
      const expiry = now + OBSERVATION_TTL
      limits.set(UNKNOWN, expiry)
      this.#accounts.set(account, limits)
      if (saveLimit(account, UNKNOWN, expiry)) this.#memoryOnly.delete(account)
      else this.#memoryOnly.add(account)
      return
    }
    if (error.monthly) this.clearObservation(account, now)
    const scope = error.monthly ? null : model
    // Concurrent failures may arrive out of order.
    const until = now + seconds * 1000
    if ((limits.get(scope) ?? 0) >= until) return
    limits.set(scope, until)
    this.#accounts.set(account, limits)
    saveLimit(account, scope, until)
  }

  usage(account, now = Date.now()) {
    this.refresh(account, now)
    const limits = this.#active(account, now)
    const monthly = limits?.get(null)
    // Magpie translates exact window names and text values in the reader's
    // language. Leave out used on text rows, even for an unknown reset.
    const windows = []
    if (monthly) {
      windows.push({ name: "Monthly", used: 100, resetsAt: new Date(monthly).toISOString() })
    } else if (limits?.has(UNKNOWN)) {
      windows.push({ name: "Monthly", display: "Used up", aside: true })
      windows.push({ name: "Reset time", display: "Unknown", aside: true })
    } else {
      windows.push({ name: "Monthly", display: "No allowance reported", aside: true })
    }
    for (const [model, until] of limits ?? []) {
      if (model === null || model === UNKNOWN) continue
      // A temporary 429 does not tell us the percentage consumed.
      windows.push({ name: model, models: [model], display: "Rate limit", resetsAt: new Date(until).toISOString() })
    }
    return { windows }
  }

  check(account, model, now = Date.now()) {
    const limits = this.#active(account, now)
    if (!limits) return
    for (const scope of [null, model]) {
      const until = limits.get(scope)
      if (until === undefined) continue
      const reason = scope === null ? "monthly account allowance exhausted" : "model rate limit reached"
      throw new BridgeError(429, `google-ai-plan: ${reason}; retry after ${new Date(until).toISOString()}`, "rate_limit_error", {
        retryAfter: Math.ceil((until - now) / 1000),
      })
    }
  }
}
