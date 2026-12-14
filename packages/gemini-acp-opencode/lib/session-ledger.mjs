import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

import { readFileSync } from "node:fs"

const errCode = (error) => (error && typeof error === "object" ? error.code : undefined)

function validPid(pid) {
  return Number.isSafeInteger(pid) && pid > 0
}

export function processZombie(pid, {
  procRoot = "/proc",
  readFile = (file) => readFileSync(file, "utf8"),
} = {}) {
  if (!validPid(pid)) return false
  let stat
  try {
    stat = readFile(path.join(procRoot, String(pid), "stat"))
  } catch {
    return false
  }
  const commEnd = typeof stat === "string" ? stat.lastIndexOf(")") : -1
  if (commEnd < 0) return false
  const state = stat.slice(commEnd + 1).trim()[0]
  return state === "Z" || state === "X"
}

export function processAlive(pid, deps = {}) {
  const state = processStatus(pid, deps).state
  return state === "alive" || state === "permission"
}

export function processExists(pid, deps = {}) {
  const state = processStatus(pid, deps).state
  return state !== "dead" && state !== "invalid"
}

export function processStatus(pid, deps = {}) {
  const kill = deps.kill ?? ((target, signal) => process.kill(target, signal))
  if (!validPid(pid)) return { state: "invalid" }
  let permission = false
  try {
    kill(pid, 0)
  } catch (error) {
    const code = errCode(error)
    if (code === "ESRCH") return { state: "dead" }
    if (code !== "EPERM") return { state: "unknown", error }
    permission = true
  }
  if ((deps.platform ?? process.platform) !== "linux") {
    return permission ? { state: "permission" } : { state: "alive" }
  }
  if (processZombie(pid, deps)) return { state: "dead" }
  return permission ? { state: "permission" } : { state: "alive" }
}

const cmdMeta = /([()\][%!^"`<>&|;, *?])/g

function cmdArgument(value, doubleEscape) {
  let argument = String(value)
  if (/[\0\r\n]/.test(argument)) throw new Error("a Windows command argument contains a line break or NUL")
  argument = argument.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
  argument = argument.replace(/(?=(\\+?)?)\1$/, "$1$1")
  argument = `"${argument}"`.replace(cmdMeta, "^$1")
  // npm's cmd-shim adds a second cmd expansion pass when forwarding %*.
  return doubleEscape ? argument.replace(cmdMeta, "^$1") : argument
}

export function winCmdSpawnSpec(file, args, platform = process.platform, env = process.env) {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(file)) return { file, args, options: {} }
  if (/[\0\r\n]/.test(file)) throw new Error("a Windows command path contains a line break or NUL")
  const doubleEscape = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file)
  const command = [path.win32.normalize(file).replace(cmdMeta, "^$1"), ...args.map(arg => cmdArgument(arg, doubleEscape))].join(" ")
  return {
    file: env.ComSpec || env.COMSPEC || env.comspec || "cmd.exe",
    args: ["/d", "/v:off", "/s", "/c", `"${command}"`],
    options: { windowsVerbatimArguments: true, windowsHide: true },
  }
}

export function windowsTreeKill(pids) {
  const live = [...new Set(pids)].filter(pid => Number.isInteger(pid) && pid > 0)
  if (!live.length) return null
  return { file: "taskkill", args: ["/T", "/F", ...live.flatMap(pid => ["/PID", String(pid)])] }
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const DEAD_OWNER_GRACE_MS = 60 * 1000
const PRUNE_INTERVAL_MS = 60 * 60 * 1000
let pruneTimer
let prunePromise
let pruneController
let prunedAt = 0

export function ledgerPathOf(env = process.env) {
  if (env.OPENCODE_ACP_STATE_DIR) return path.join(path.resolve(env.OPENCODE_ACP_STATE_DIR), "made-sessions.json")
  if (env.OPENCODE_ACP_ACCOUNTS_DIR) return path.join(path.resolve(env.OPENCODE_ACP_ACCOUNTS_DIR), ".made-sessions.json")
  return path.join(env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "magpie-google-ai-plan", "made-sessions.json")
}

function historyTtl(env) {
  const raw = env.OPENCODE_ACP_HISTORY_TTL_MS
  const parsed = Number(raw)
  return raw?.trim() && Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_TTL_MS
}

const localLocks = new Map()

async function withLedgerLock(file, fn, signal) {
  const previous = localLocks.get(file) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(() => acquireLedgerLock(file, fn, signal))
  localLocks.set(file, next)
  try {
    return await next
  } finally {
    if (localLocks.get(file) === next) localLocks.delete(file)
  }
}

async function acquireLedgerLock(file, fn, signal) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const lock = file + ".lock"
  let handle
  for (let attempt = 0; attempt < 50; attempt++) {
    signal?.throwIfAborted()
    try {
      handle = await fs.open(lock, "wx", 0o600)
      break
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      try {
        const pid = Number((await fs.readFile(lock, "utf8")).trim())
        if ((pid > 0 && !processExists(pid)) || (!(pid > 0) && Date.now() - (await fs.stat(lock)).mtimeMs > 30_000)) {
          await fs.unlink(lock)
          continue
        }
      } catch (error) {
        if (!["ENOENT", "EPERM", "EBUSY"].includes(error.code)) throw error
      }
      await delay(20, undefined, { signal })
    }
  }
  if (!handle) throw new Error("OpenCode session ledger is locked")
  try {
    await handle.writeFile(String(process.pid))
    return await fn()
  } finally {
    await handle.close().catch(() => {})
    await fs.unlink(lock).catch(() => {})
  }
}

async function readLedger(file) {
  try {
    const entries = JSON.parse(await fs.readFile(file, "utf8"))
    return Array.isArray(entries) ? entries : []
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return []
    throw error
  }
}

async function writeLedger(file, entries) {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temp, JSON.stringify(entries), { mode: 0o600 })
    await fs.rename(temp, file)
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}

const entryKey = (entry) => JSON.stringify([entry.profileId ?? "", entry.accountDir ?? "", entry.sessionId])

export async function recordMadeSession(entry, { env = process.env } = {}) {
  if (!entry?.sessionId) return
  const file = ledgerPathOf(env)
  const note = {
    sessionId: entry.sessionId,
    profileId: entry.profileId || "",
    accountDir: entry.accountDir || null,
    pid: entry.pid ?? process.pid,
    createdAt: entry.createdAt ?? Date.now(),
  }
  await withLedgerLock(file, async () => {
    const entries = await readLedger(file)
    await writeLedger(file, [...entries.filter((item) => entryKey(item) !== entryKey(note)), note])
  })
}

export async function forgetMadeSession(entry, { env = process.env } = {}) {
  const file = ledgerPathOf(env)
  await withLedgerLock(file, async () => {
    const entries = await readLedger(file)
    const retained = entries.filter((item) => typeof entry === "string" ? item.sessionId !== entry : entryKey(item) !== entryKey(entry))
    if (retained.length !== entries.length) await writeLedger(file, retained)
  })
}

export async function pruneOrphanSessions({
  env = process.env, ttlMs = historyTtl(env), now = Date.now(), held = () => false,
  deleteSession, signal, graceMs = 0, exists = processExists,
} = {}) {
  if (ttlMs === 0 || typeof deleteSession !== "function" || signal?.aborted) return 0
  const file = ledgerPathOf(env)
  const entries = await readLedger(file)
  if (!entries.length) return 0
  const isHeld = (entry) => typeof held === "function" ? held(entry) : held.has(entry.sessionId)
  let removed = 0
  for (const entry of entries) {
    if (signal?.aborted) break
    const age = now - entry.createdAt
    if (!entry.sessionId || !Number.isFinite(age) || isHeld(entry) ||
        !(age >= ttlMs || (age >= graceMs && !exists(entry.pid)))) continue
    const deleted = await deleteSession(entry, signal)
    if (!deleted) continue
    await withLedgerLock(file, async () => {
      const current = await readLedger(file)
      const retained = current.filter((item) => entryKey(item) !== entryKey(entry) ||
        item.pid !== entry.pid || item.createdAt !== entry.createdAt)
      if (retained.length !== current.length) await writeLedger(file, retained)
    })
    removed++
  }
  return removed
}

export function scheduleOrphanPrune(options) {
  if (pruneTimer || prunePromise || historyTtl(options?.env ?? process.env) === 0 ||
      (prunedAt && Date.now() - prunedAt < PRUNE_INTERVAL_MS)) return
  pruneTimer = setTimeout(() => {
    pruneTimer = null
    prunedAt = Date.now()
    pruneController = new AbortController()
    prunePromise = pruneOrphanSessions({
      ...options,
      signal: pruneController.signal,
      graceMs: DEAD_OWNER_GRACE_MS,
    }).catch(() => {}).finally(() => {
      prunePromise = null
      pruneController = null
    })
  }, 1000)
  pruneTimer.unref()
}

export async function resetSessionLedgerForTests() {
  clearTimeout(pruneTimer)
  pruneTimer = null
  pruneController?.abort()
  await prunePromise
  prunedAt = 0
}
