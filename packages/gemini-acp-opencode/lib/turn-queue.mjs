import { BridgeError } from "./anthropic.mjs"

function limit(value, fallback, min = 1) {
  const n = Number(value)
  return value?.trim() && Number.isSafeInteger(n) && n >= min ? n : fallback
}

export const maxPoolSize = () => limit(process.env.OPENCODE_ACP_MAX_PROCS, 3)
export const maxTotalPoolSize = () => limit(process.env.OPENCODE_ACP_MAX_TOTAL_PROCS, Math.max(6, maxPoolSize()))

export function abortedRequest() {
  return new BridgeError(499, "google-ai-plan: request aborted", "request_aborted", { noRetry: true })
}

function overloaded(code, reason) {
  return new BridgeError(503, "google-ai-plan: " + reason, code, { retryAfter: 1 })
}

// A slot belongs to an ACP turn, including startup and any tool round trips.
// A single ordered list lets other accounts pass an account at its own limit.
export class TurnQueue {
  #active = new Set()
  #waiting = new Set()

  #hasRoom(accountKey) {
    if (this.#active.size >= maxTotalPoolSize()) return false
    let own = 0
    for (const slot of this.#active) if (slot.accountKey === accountKey) own++
    return own < maxPoolSize()
  }

  #claim(slot) {
    this.#active.add(slot)
    return () => {
      if (!this.#active.delete(slot)) return
      for (const entry of this.#waiting) {
        if (this.#hasRoom(entry.slot.accountKey)) entry.grant()
      }
    }
  }

  // Reserve the slot before waking a waiter so another caller cannot take it first.
  acquire(accountKey, convKey, modelKey, signal) {
    if (signal?.aborted) throw abortedRequest()
    const slot = { accountKey, convKey, modelKey }
    let queued = 0
    for (const entry of this.#waiting) {
      if (entry.slot.accountKey !== accountKey) continue
      queued++
      if (entry.slot.convKey === convKey && entry.slot.modelKey === modelKey) {
        throw new BridgeError(503, "google-ai-plan: this conversation is already queued", "busy")
      }
    }
    if (this.#hasRoom(accountKey)) return { release: this.#claim(slot) }
    if (queued >= limit(process.env.OPENCODE_ACP_MAX_QUEUE, 16, 0)
      || this.#waiting.size >= limit(process.env.OPENCODE_ACP_MAX_TOTAL_QUEUE, 64, 0)) {
      throw overloaded("queue_full", "request queue is full")
    }
    const timeout = Math.min(limit(process.env.OPENCODE_ACP_QUEUE_TIMEOUT_MS, 30_000), 0x7fffffff)
    const wait = new Promise((resolve, reject) => {
      const remove = () => {
        this.#waiting.delete(entry)
        signal?.removeEventListener("abort", onAbort)
        clearTimeout(timer)
      }
      const entry = {
        slot,
        grant: () => { remove(); resolve(this.#claim(slot)) },
        cancel: error => { remove(); reject(error) },
      }
      const onAbort = () => entry.cancel(abortedRequest())
      const timer = setTimeout(() => entry.cancel(overloaded("queue_timeout", "request timed out in queue")), timeout)
      this.#waiting.add(entry)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
    return { wait }
  }

  cancel(accountKey) {
    for (const entry of this.#waiting) {
      if (accountKey !== undefined && entry.slot.accountKey !== accountKey) continue
      entry.cancel(new BridgeError(503, "google-ai-plan: queued request cancelled", "startup_cancelled", { noRetry: true }))
    }
  }
}
