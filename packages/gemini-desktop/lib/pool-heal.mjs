import { execFileSync } from "node:child_process"
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { ensureMountUnderLimit, isSubpath, normPathKey } from "./cache-guard.mjs"
import { callHelperJson } from "./helper-rpc.mjs"

const IS_WIN = process.platform === "win32"
const PAUSE_COOLDOWN_SEC = 600
export const MAX_TURNS_PER_CONV = 1
export const TARGET_FRESH_SLOTS_PER_MOUNT = 3
export const MAX_RETIRED_HISTORY = 5
export const IDLE_REFILL_MIN_USER_IDLE_SEC = 15

export function pidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch (err) {
    return err?.code === "EPERM"
  }
}

export function isGeminiAppRunning() {
  try {
    if (IS_WIN) {
      const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq Gemini.exe", "/FO", "CSV", "/NH"], {
        encoding: "utf8",
        timeout: 3000,
        windowsHide: true,
      })
      return String(out || "").toLowerCase().includes("gemini.exe")
    }
    execFileSync("pgrep", ["-x", "Gemini"], { stdio: "ignore", timeout: 2000 })
    return true
  } catch {
    return false
  }
}

function sleepSync(ms) {
  try {
    const sab = new SharedArrayBuffer(4)
    Atomics.wait(new Int32Array(sab), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {}
  }
}

function renameWithRetrySync(src, dst) {
  let lastErr = null
  for (let i = 0; i < 6; i += 1) {
    try {
      renameSync(src, dst)
      return
    } catch (err) {
      lastErr = err
      if (IS_WIN && (err?.code === "EPERM" || err?.code === "EBUSY" || err?.code === "EACCES")) {
        sleepSync(20 * (i + 1))
        continue
      }
      throw err
    }
  }
  throw lastErr
}

export function withPoolLockSync(stateDir, fn) {
  mkdirSync(stateDir, { recursive: true })
  const lockPath = path.join(stateDir, "conv_pool.node.lock")
  const deadline = Date.now() + 5000
  let fd = null
  while (Date.now() < deadline) {
    try {
      fd = openSync(lockPath, "wx")
      break
    } catch (err) {
      if (err?.code === "EEXIST") {
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > 15000) unlinkSync(lockPath)
        } catch {}
        sleepSync(15)
        continue
      }
      throw err
    }
  }
  try {
    return fn()
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {}
      try {
        unlinkSync(lockPath)
      } catch {}
    }
  }
}

export function loadPool(stateDir) {
  const poolFile = path.join(stateDir, "conv_pool.json")
  if (!existsSync(poolFile)) return { conversations: {} }
  try {
    const data = JSON.parse(readFileSync(poolFile, "utf8"))
    if (data && typeof data === "object" && data.conversations && typeof data.conversations === "object") {
      return data
    }
  } catch {}
  return { conversations: {} }
}

export function savePool(stateDir, pool) {
  mkdirSync(stateDir, { recursive: true })
  const poolFile = path.join(stateDir, "conv_pool.json")
  const tmp = `${poolFile}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(pool, null, 2)}\n`, "utf8")
  renameWithRetrySync(tmp, poolFile)
}

export function reapDeadPoolLeases(pool, nowSec = Date.now() / 1000) {
  const convs = pool.conversations || {}
  let reaped = 0
  let clearedAttn = 0
  const mounts = new Set()

  for (const entry of Object.values(convs)) {
    if (!entry || typeof entry !== "object") continue
    const mdir = String(entry.mount_dir || "").trim()
    if (mdir && mdir !== "*") mounts.add(mdir)
    let isBusy = entry.status === "busy"
    if (isBusy && !pidAlive(entry.busy_pid)) {
      const turns = Number(entry.turns || 0)
      if (turns >= MAX_TURNS_PER_CONV) {
        entry.status = "retired"
        if (!entry.retired_at) entry.retired_at = nowSec
      } else {
        entry.status = "idle"
      }
      entry.busy_pid = 0
      entry.task_id = ""
      if (entry.last_outcome === "running") entry.last_outcome = ""
      isBusy = false
      reaped += 1
    }
    if (!isBusy && entry.last_outcome === "needs_attention") {
      const lastUsed = Number(entry.last_used_ts || 0)
      if (nowSec - lastUsed >= 60) {
        entry.last_outcome = ""
        if (entry.last_done === false) entry.last_done = null
        clearedAttn += 1
      }
    }
  }
  return { dirty: reaped > 0 || clearedAttn > 0, reaped, clearedAttn, mounts: [...mounts].sort() }
}

export function selectPoolCandidates(pool, mountDir, activeUserAlias = "", maxTurns = MAX_TURNS_PER_CONV) {
  const mountCanon = mountDir ? normPathKey(mountDir) : ""
  const nowSec = Date.now() / 1000
  const preferredUnreserved = []
  const preferredReserved = []
  const excluded = []

  const convs = pool.conversations || {}
  for (const [cid, entry] of Object.entries(convs)) {
    if (!entry || typeof entry !== "object") continue
    const entryAlias = String(entry.user_alias || "").trim()
    if (activeUserAlias && entryAlias && entryAlias !== activeUserAlias) continue

    const emount = entry.mount_dir ? normPathKey(entry.mount_dir) : ""
    if (entry.status === "busy" && pidAlive(entry.busy_pid)) {
      excluded.push(cid)
      continue
    }
    // 1-Task-1-Blank-Sheet: never reuse retired or already-used (>= maxTurns) conversations for independent tasks
    if (entry.status === "retired" || Number(entry.turns || 0) >= maxTurns) {
      excluded.push(cid)
      continue
    }
    const lastOutcome = String(entry.last_outcome || "")
    if (entry.last_done === false || (lastOutcome && lastOutcome !== "done")) {
      excluded.push(cid)
      continue
    }
    if (mountCanon && emount === mountCanon) {
      const item = { turns: Number(entry.turns || 0), lastUsed: Number(entry.last_used_ts || 0), cid }
      if (Number(entry.reserved_until || 0) > nowSec) {
        preferredReserved.push(item)
      } else {
        preferredUnreserved.push(item)
      }
    } else if (emount && mountCanon && emount !== mountCanon) {
      excluded.push(cid)
    }
  }

  const cmp = (a, b) => a.turns - b.turns || a.lastUsed - b.lastUsed || a.cid.localeCompare(b.cid)
  preferredUnreserved.sort(cmp)
  preferredReserved.sort(cmp)
  return {
    preferred: [...preferredUnreserved.map((x) => x.cid), ...preferredReserved.map((x) => x.cid)],
    excluded: [...new Set(excluded)].sort(),
  }
}

export function selectRetiredToDelete(pool, maxKeep = MAX_RETIRED_HISTORY) {
  const convs = pool?.conversations || {}
  const retired = []
  for (const [cid, entry] of Object.entries(convs)) {
    if (!entry || typeof entry !== "object") continue
    if (entry.status !== "retired") continue
    if (entry.owned_by_pool !== true) continue
    if (entry.busy_pid && pidAlive(entry.busy_pid)) continue
    const ts = Number(entry.retired_at || entry.last_used_ts || 0)
    retired.push({ ts, cid })
  }
  retired.sort((a, b) => a.ts - b.ts || a.cid.localeCompare(b.cid))
  const keep = Math.max(0, Number(maxKeep) || 0)
  if (retired.length <= keep) return []
  return retired.slice(0, retired.length - keep).map((x) => x.cid)
}

export function evictGhostPoolSlots(stateDir, liveSidebarIds, activeUserAlias = "") {
  if (!Array.isArray(liveSidebarIds) || liveSidebarIds.length === 0) return { evicted: 0 }
  const liveSet = new Set(liveSidebarIds)
  return withPoolLockSync(stateDir, () => {
    const pool = loadPool(stateDir)
    const convs = pool.conversations || {}
    let evicted = 0
    for (const [cid, entry] of Object.entries(convs)) {
      if (!entry || typeof entry !== "object") {
        delete convs[cid]
        evicted += 1
        continue
      }
      if (entry.status === "busy" && pidAlive(entry.busy_pid)) continue
      const entryAlias = String(entry.user_alias || "").trim()
      if ((!activeUserAlias || !entryAlias || entryAlias === activeUserAlias) && !liveSet.has(cid)) {
        delete convs[cid]
        evicted += 1
      }
    }
    if (evicted > 0) savePool(stateDir, pool)
    return { evicted }
  })
}

export function tryRestartCorruptedMacGeminiApp(stateDir) {
  if (IS_WIN || !isGeminiAppRunning()) return false
  const pool = loadPool(stateDir)
  for (const entry of Object.values(pool.conversations || {})) {
    if (entry && entry.status === "busy" && pidAlive(entry.busy_pid)) return false
  }
  try {
    execFileSync("osascript", ["-e", 'tell application "Gemini" to quit'], { stdio: "ignore", timeout: 5000 })
  } catch {}
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && isGeminiAppRunning()) sleepSync(200)
  if (isGeminiAppRunning()) {
    try {
      execFileSync("pkill", ["-x", "Gemini"], { stdio: "ignore", timeout: 3000 })
      sleepSync(600)
    } catch {}
  }
  try {
    execFileSync("open", ["-g", "-a", "/Applications/Gemini.app"], { stdio: "ignore", timeout: 5000 })
  } catch {
    return false
  }
  const d2 = Date.now() + 8000
  while (Date.now() < d2) {
    if (isGeminiAppRunning()) {
      sleepSync(1200)
      return true
    }
    sleepSync(250)
  }
  return false
}

export async function runNativeAutoHeal({
  dir = "",
  reason = "magpie",
  forceCache = false,
  unpause = false,
  stateDir,
  helperBin,
  prepareSlotFn = null,
} = {}) {
  const t0 = Date.now()
  const actions = []

  const poolRes = withPoolLockSync(stateDir, () => {
    const pool = loadPool(stateDir)
    const r = reapDeadPoolLeases(pool)
    if (r.dirty) savePool(stateDir, pool)
    return r
  })
  if (poolRes.reaped > 0) actions.push(`reaped_dead_leases:${poolRes.reaped}`)
  if (poolRes.clearedAttn > 0) actions.push(`cleared_needs_attention:${poolRes.clearedAttn}`)

  // Clear stale pause circuit breaker
  const pauseFile = path.join(stateDir, "gemini-app-paused")
  if (existsSync(pauseFile)) {
    try {
      const ageSec = (Date.now() - statSync(pauseFile).mtimeMs) / 1000
      if (unpause || (ageSec >= PAUSE_COOLDOWN_SEC && isGeminiAppRunning())) {
        unlinkSync(pauseFile)
        actions.push("cleared_stale_pause")
      }
    } catch {}
  }

  let backupDismissed = false
  if (isGeminiAppRunning() && helperBin) {
    const dis = await callHelperJson("dismiss-backup-prompt", [], { helperBin, stateDir, timeoutMs: 6000 })
    if (dis.code === 0 && dis.data?.backup_skipped) {
      backupDismissed = true
      actions.push("dismissed_backup_limit_card")
    }
  }

  let evictedGhosts = 0
  let preparedSlot = false
  let screenLocked = false
  if (isGeminiAppRunning() && helperBin) {
    let snap = await callHelperJson("list-sidebar", [], { helperBin, stateDir, timeoutMs: 5000 })
    screenLocked = Boolean(snap.data?.screen_locked)
    const axCorrupted = Boolean(snap.data?.ax_corrupted) && !screenLocked
    if (!IS_WIN && !screenLocked && (axCorrupted || String(reason).startsWith("retry_code11"))) {
      if (tryRestartCorruptedMacGeminiApp(stateDir)) {
        actions.push("restarted_corrupted_gemini_app")
        snap = await callHelperJson("list-sidebar", [], { helperBin, stateDir, timeoutMs: 5000 })
      }
    }
    if (snap.code === 0 && snap.data?.ok) {
      const liveIds = Array.isArray(snap.data.sidebar_ids) ? snap.data.sidebar_ids : []
      const activeAlias = String(snap.data.active_user_alias || "")
      const connected = Array.isArray(snap.data.connected_folders) ? snap.data.connected_folders : []
      if (liveIds.length > 0) {
        const ev = evictGhostPoolSlots(stateDir, liveIds, activeAlias)
        evictedGhosts = ev.evicted
        if (evictedGhosts > 0) actions.push(`evicted_ghost_slots:${evictedGhosts}`)
      }
      // Retired-5 oldest-first sidebar GC (only when screen unlocked & user idle >= 15s)
      if (!screenLocked) {
        const toDelete = withPoolLockSync(stateDir, () => selectRetiredToDelete(loadPool(stateDir), MAX_RETIRED_HISTORY))
        if (toDelete.length > 0) {
          const idleProbe = await callHelperJson("user-idle-sec", [], { helperBin, stateDir, timeoutMs: 2500 }).catch(() => ({ code: 1 }))
          const rawIdle = idleProbe.data?.idle_sec ?? idleProbe.data?.user_idle_sec
          const idleSec = idleProbe.code === 0 && idleProbe.data?.ok && !idleProbe.data?.screen_locked ? Number(rawIdle || 0) : 0
          if (idleSec >= IDLE_REFILL_MIN_USER_IDLE_SEC) {
            let deletedRetired = 0
            for (const cid of toDelete.slice(0, 2)) {
              const del = await callHelperJson("delete-conv", ["--conv-id", cid], {
                helperBin,
                stateDir,
                timeoutMs: 12000,
              }).catch(() => ({ code: 1 }))
              if (del.code === 0 && del.data?.ok) {
                withPoolLockSync(stateDir, () => {
                  const p = loadPool(stateDir)
                  if (p.conversations?.[cid]) {
                    delete p.conversations[cid]
                    savePool(stateDir, p)
                  }
                })
                deletedRetired += 1
              }
            }
            if (deletedRetired > 0) actions.push(`gc_retired_sidebar:${deletedRetired}`)
          }
        }
      }
      if (
        (String(reason).startsWith("retry_code13") || actions.includes("restarted_corrupted_gemini_app")) &&
        dir &&
        connected.length > 0 &&
        typeof prepareSlotFn === "function"
      ) {
        const bestMount = [...connected]
          .sort((a, b) => b.length - a.length)
          .find((root) => isSubpath(dir, root))
        if (bestMount) {
          const prep = await prepareSlotFn(bestMount)
          if (prep?.ok) {
            preparedSlot = true
            actions.push(`prepared_pool_slot:${path.basename(bestMount)}`)
          }
        }
      }
    }
  }

  const dirsToCheck = []
  if (dir && existsSync(dir)) dirsToCheck.push(dir)
  for (const m of poolRes.mounts) {
    if (!dirsToCheck.includes(m) && existsSync(m)) dirsToCheck.push(m)
  }

  const cacheChecks = []
  const seenMounts = new Set()
  for (const d of dirsToCheck) {
    const cres = ensureMountUnderLimit(d, {
      activeDir: dir || "",
      mounts: poolRes.mounts.length ? poolRes.mounts : null,
      forceScan: forceCache || backupDismissed,
      stateDir,
    })
    const mdir = String(cres.mount_dir || "")
    if (mdir && seenMounts.has(mdir)) continue
    if (mdir) seenMounts.add(mdir)
    cacheChecks.push({
      mount_dir: mdir,
      action: cres.action,
      before_files: cres.before_files || 0,
      after_files: cres.after_files || 0,
      files_freed: cres.files_freed || 0,
    })
    if (Number(cres.files_freed || 0) > 0) {
      actions.push(`pruned_old_caches:${cres.files_freed}_files`)
    }
  }

  const record = {
    ts: Number((Date.now() / 1000).toFixed(2)),
    iso: new Date().toISOString().slice(0, 19),
    reason,
    duration_ms: Number((Date.now() - t0).toFixed(1)),
    app_running: isGeminiAppRunning(),
    actions,
    reaped_leases: poolRes.reaped,
    evicted_ghosts: evictedGhosts,
    prepared_slot: preparedSlot,
    screen_locked: screenLocked,
    backup_dismissed: backupDismissed,
    cache_checks: cacheChecks,
  }

  try {
    mkdirSync(stateDir, { recursive: true })
    appendFileSync(path.join(stateDir, "auto_heal.jsonl"), `${JSON.stringify(record)}\n`, "utf8")
  } catch {}
  return record
}
