import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from "node:fs"
import path from "node:path"
import { callHelperJson } from "./helper-rpc.mjs"
import {
  loadPool,
  MAX_RETIRED_HISTORY,
  MAX_TURNS_PER_CONV,
  reapDeadPoolLeases,
  savePool,
  selectPoolCandidates,
  selectRetiredToDelete,
  withPoolLockSync,
} from "./pool-heal.mjs"

function formatTaskStamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0")
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

function checkResultDone(resultPath) {
  if (!existsSync(resultPath)) return { done: false, text: "" }
  try {
    const text = readFileSync(resultPath, "utf8")
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    if (!lines.length) return { done: false, text }
    const last = lines[lines.length - 1].replace(/[`*_ \t\r]/g, "")
    return { done: last === "DONE", text }
  } catch {
    return { done: false, text: "" }
  }
}

function waitForFileEvent(watchDir, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let settled = false
    let watcher = null
    const done = (fired) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        watcher?.close()
      } catch {}
      resolve(fired)
    }
    const timer = setTimeout(() => done(false), Math.max(50, timeoutMs))
    try {
      watcher = watch(watchDir, { persistent: false }, () => done(true))
      watcher.on("error", () => done(false))
    } catch {
      // Fallback: let timer elapse
    }
  })
}

function buildHandoffPrompt({ projectDir, mountDir, taskId, folderMode }) {
  const relProj = mountDir ? path.relative(mountDir, projectDir) || "." : "."
  const relPrefix = relProj === "." ? "" : `${relProj.replace(/\\/g, "/")}/`
  const briefRel = `${relPrefix}.gemini-task/${taskId}/brief.md`
  const resultRel = `${relPrefix}.gemini-task/${taskId}/result.md`
  if (folderMode === "bridge") {
    return (
      `项目工作目录是 ${path.basename(projectDir)}（绝对路径 ${projectDir}）。` +
      `请严格按以下任务书执行并直接在你的最终回复中输出完整结果，最后一行单独写 DONE：\n\n`
    )
  }
  return (
    `项目工作目录是 ${relProj}（绝对路径 ${projectDir}），仅在该目录内读写。` +
    `读 ${briefRel} 照做，分批写同目录 ${resultRel}，每做完一项追加，全部做完最后一行写 DONE；` +
    `回合要结束前先写当前进度（未全部完成不要写 DONE）。` +
    `（独立新任务：忽略本对话此前所有历史消息，仅按本次 brief.md 执行）`
  )
}

export async function getPoolStatusNative({ stateDir }) {
  return withPoolLockSync(stateDir, () => {
    const pool = loadPool(stateDir)
    const r = reapDeadPoolLeases(pool)
    if (r.dirty) savePool(stateDir, pool)
    const convs = pool.conversations || {}
    const entries = Object.values(convs).filter((e) => e && typeof e === "object")
    const busyCount = entries.filter((e) => e.status === "busy").length
    const retiredCount = entries.filter((e) => e.status === "retired" || (e.status !== "busy" && Number(e.turns || 0) >= MAX_TURNS_PER_CONV)).length
    const freshCount = entries.filter((e) => (e.status || "idle") === "idle" && Number(e.turns || 0) < MAX_TURNS_PER_CONV).length
    const mounts = [...new Set(entries.map((e) => String(e.mount_dir || "").trim()).filter(Boolean))].sort()
    return {
      ok: true,
      count: entries.length,
      fresh_count: freshCount,
      idle_count: freshCount,
      busy_count: busyCount,
      retired_count: retiredCount,
      mounts,
      conversations: convs,
    }
  })
}

export async function preparePoolSlotsNative({ dir, count = 1, stateDir, helperBin }) {
  const target = path.resolve(dir)
  if (!existsSync(target)) return { ok: false, code: 2, error: `Directory does not exist: ${target}` }
  const total = Math.max(1, Number(count) || 1)
  const created = []

  for (let i = 0; i < total; i += 1) {
    const res = await callHelperJson("prepare-pool-slot", ["--dir", target], {
      helperBin,
      stateDir,
      timeoutMs: 30000,
    })
    if (res.code !== 0 || !res.data?.ok) {
      return {
        ok: false,
        code: res.code || 13,
        error: res.data?.error || `prepare-pool-slot failed (exit ${res.code})`,
        created,
      }
    }
    const cid = String(res.data.conv_id || "")
    const mountDir = path.resolve(String(res.data.mount_dir || target))
    const userAlias = String(res.data.active_user_alias || "")
    if (cid) {
      withPoolLockSync(stateDir, () => {
        const pool = loadPool(stateDir)
        reapDeadPoolLeases(pool)
        pool.conversations[cid] = {
          mount_dir: mountDir,
          user_alias: userAlias,
          owned_by_pool: true,
          status: "idle",
          busy_pid: 0,
          task_id: "",
          turns: 0,
          last_used_ts: Date.now() / 1000,
          last_done: true,
          last_outcome: "done",
        }
        savePool(stateDir, pool)
      })
    }
    created.push({ conv_id: cid, mount_dir: mountDir, user_alias: userAlias })
  }
  return { ok: true, code: 0, created }
}

export async function connectFolderNative({ dir, stateDir, helperBin }) {
  const target = path.resolve(dir)
  const res = await callHelperJson("connect-folder", ["--dir", target], {
    helperBin,
    stateDir,
    timeoutMs: 30000,
  })
  return { ok: res.code === 0 && Boolean(res.data?.ok), code: res.code, ...res.data }
}

export async function runGeminiTaskNative({
  dir,
  briefText,
  convId = "",
  timeoutMin = 15,
  allowFolderMenu = false,
  stateDir,
  helperBin,
}) {
  const projectDir = path.resolve(dir)
  if (!existsSync(projectDir)) {
    return { ok: false, exit_code: 2, error: `Target directory does not exist: ${projectDir}` }
  }

  const startedMs = Date.now()
  const taskId = formatTaskStamp()
  const taskDir = path.join(projectDir, ".gemini-task", taskId)
  const briefPath = path.join(taskDir, "brief.md")
  const resultPath = path.join(taskDir, "result.md")
  mkdirSync(taskDir, { recursive: true })
  writeFileSync(briefPath, String(briefText || ""), "utf8")

  // 1. Resolve mount root & active user alias
  const rm = await callHelperJson("resolve-mount", ["--dir", projectDir], {
    helperBin,
    stateDir,
    timeoutMs: 15000,
  })
  if (rm.code !== 0 || !rm.data?.ok) {
    return {
      ok: false,
      exit_code: rm.code || 11,
      task_id: taskId,
      result_path: resultPath,
      error: rm.data?.error || `resolve-mount failed (exit ${rm.code})`,
    }
  }
  const folderMode = String(rm.data.folder_mode || "unconnected")
  const mountDir = String(rm.data.mount_dir || "")
  const activeUserAlias = String(rm.data.active_user_alias || "")
  if (folderMode === "unconnected" || (!mountDir && folderMode !== "bridge")) {
    return {
      ok: false,
      exit_code: 13,
      task_id: taskId,
      result_path: resultPath,
      error: `目标目录 ${projectDir} 不在任何已连接父目录内（当前已连接 ${(rm.data.connected_folders || []).length} 个）。请先在 Gemini 桌面端「设置 -> 已连接的文件夹」添加父目录，或运行 magpie-gemini-desktop setup。`,
    }
  }

  const actualMount = mountDir ? path.resolve(mountDir) : projectDir
  const prompt =
    folderMode === "bridge"
      ? `${buildHandoffPrompt({ projectDir, mountDir: actualMount, taskId, folderMode })}${String(briefText || "")}`
      : buildHandoffPrompt({ projectDir, mountDir: actualMount, taskId, folderMode })

  // 2. Select preferred/excluded pool slots (account-scoped + soft reservation)
  const { preferred, excluded } = withPoolLockSync(stateDir, () => {
    const pool = loadPool(stateDir)
    const r = reapDeadPoolLeases(pool)
    if (r.dirty) savePool(stateDir, pool)
    return selectPoolCandidates(pool, actualMount, activeUserAlias)
  })

  // 3. Dispatch (or continue-conv)
  let dispatchRes
  if (convId) {
    dispatchRes = await callHelperJson(
      "continue-conv",
      ["--conv-id", String(convId), "--mount-dir", actualMount, "--prompt", prompt],
      { helperBin, stateDir, timeoutMs: 45000 }
    )
  } else {
    const dArgs = [
      "--dir",
      projectDir,
      "--mount-dir",
      actualMount,
      "--prompt",
      prompt,
      "--skip-post-wait",
      "--skip-backup-wait",
    ]
    for (const cid of preferred) dArgs.push("--preferred-conv", cid)
    for (const cid of excluded) dArgs.push("--exclude-conv", cid)
    // 1-Task-1-Blank-Sheet: if no 0-turn blank sheet is ready, force-create a clean new chat automatically
    if (allowFolderMenu || preferred.length === 0) dArgs.push("--allow-folder-menu")
    if (preferred.length === 0) dArgs.push("--force-new")
    dispatchRes = await callHelperJson("dispatch", dArgs, {
      helperBin,
      stateDir,
      timeoutMs: 45000,
    })
  }

  // Evict detached/stale ghost slots reported by helper
  const staleIds = Array.isArray(dispatchRes?.data?.stale_conv_ids) ? dispatchRes.data.stale_conv_ids : []
  if (staleIds.length > 0) {
    withPoolLockSync(stateDir, () => {
      const pool = loadPool(stateDir)
      let changed = false
      for (const sid of staleIds) {
        if (pool.conversations?.[sid]) {
          delete pool.conversations[sid]
          changed = true
        }
      }
      if (changed) savePool(stateDir, pool)
    })
  }

  if (dispatchRes.code !== 0 || !dispatchRes.data?.ok) {
    return {
      ok: false,
      exit_code: dispatchRes.code || 13,
      task_id: taskId,
      conv_id: String(dispatchRes.data?.conv_id || convId || ""),
      mount_dir: actualMount,
      result_path: resultPath,
      elapsed_sec: Number(((Date.now() - startedMs) / 1000).toFixed(2)),
      error: dispatchRes.data?.error || `派发失败（退出码 ${dispatchRes.code}）`,
    }
  }

  const activeConvId = String(dispatchRes.data.conv_id || convId || "")
  const effectiveAlias = String(dispatchRes.data.active_user_alias || activeUserAlias || "")
  const bridgeBaseline = String(dispatchRes.data.prev_response_text || "").trim()

  // 4. Lease conv_id in conv_pool.json
  if (activeConvId) {
    withPoolLockSync(stateDir, () => {
      const pool = loadPool(stateDir)
      const prev = pool.conversations[activeConvId] || {}
      pool.conversations[activeConvId] = {
        mount_dir: actualMount,
        user_alias: effectiveAlias || String(prev.user_alias || ""),
        owned_by_pool: prev.owned_by_pool !== false,
        status: "busy",
        busy_pid: process.pid,
        task_id: taskId,
        turns: Number(prev.turns || 0) + 1,
        last_used_ts: Date.now() / 1000,
        last_done: false,
        last_outcome: "running",
      }
      savePool(stateDir, pool)
    })
  }

  let lastDone = false
  let lastOutcome = "failed"
  try {
    const deadlineMs = startedMs + Math.max(1, Number(timeoutMin) || 15) * 60 * 1000
    let lastBackupCheckMs = Date.now()
    let lastBridgePollMs = 0
    let bridgePrev = ""
    let bridgeStableHits = 0

    while (Date.now() < deadlineMs) {
      // Event-driven fast check
      const chk = checkResultDone(resultPath)
      if (chk.done) {
        await new Promise((r) => setTimeout(r, 150))
        const chk2 = checkResultDone(resultPath)
        if (chk2.done) {
          lastDone = true
          lastOutcome = "done"
          return {
            ok: true,
            exit_code: 0,
            task_id: taskId,
            conv_id: activeConvId,
            mount_dir: actualMount,
            result_path: resultPath,
            elapsed_sec: Number(((Date.now() - startedMs) / 1000).toFixed(2)),
          }
        }
      }

      const now = Date.now()
      // Windows W1-Bridge mode: poll read-response and flush to result.md
      if (folderMode === "bridge" && activeConvId && now - lastBridgePollMs >= 2500) {
        lastBridgePollMs = now
        const rr = await callHelperJson("read-response", ["--conv-id", activeConvId], {
          helperBin,
          stateDir,
          timeoutMs: 20000,
        })
        const respTxt = String(rr.data?.response_text || "").trim()
        const inProg = Boolean(rr.data?.in_progress)
        if (!inProg && respTxt && respTxt !== bridgeBaseline) {
          if (respTxt === bridgePrev) bridgeStableHits += 1
          else {
            bridgePrev = respTxt
            bridgeStableHits = 1
          }
          if (respTxt.endsWith("DONE") || bridgeStableHits >= 2) {
            const outTxt = respTxt.endsWith("DONE") ? `${respTxt}\n` : `${respTxt}\n\nDONE\n`
            const tmp = `${resultPath}.${process.pid}.tmp`
            writeFileSync(tmp, outTxt, "utf8")
            renameSync(tmp, resultPath)
            continue
          }
        }
      }

      // Periodic non-intrusive backup-limit card auto-dismiss (30s backoff when mount < 70k files)
      let backupIntervalMs = 30000
      try {
        const fcPath = path.join(stateDir, "mount_file_counts.json")
        if (existsSync(fcPath)) {
          const fcData = JSON.parse(readFileSync(fcPath, "utf8"))
          const rec = fcData?.[actualMount]
          if (rec && Number(rec.files || 0) >= 70000) backupIntervalMs = 12000
        }
      } catch {}
      if (now - lastBackupCheckMs >= backupIntervalMs) {
        lastBackupCheckMs = now
        await callHelperJson("dismiss-backup-prompt", [], { helperBin, stateDir, timeoutMs: 4000 }).catch(() => {})
      }

      const remainMs = Math.max(50, deadlineMs - Date.now())
      await waitForFileEvent(taskDir, Math.min(2000, remainMs))
    }

    lastOutcome = "timeout"
    return {
      ok: false,
      exit_code: 124,
      task_id: taskId,
      conv_id: activeConvId,
      mount_dir: actualMount,
      result_path: resultPath,
      elapsed_sec: Number(((Date.now() - startedMs) / 1000).toFixed(2)),
      error: `等待 result.md 超时（超过 ${timeoutMin} 分钟）`,
    }
  } finally {
    if (activeConvId) {
      withPoolLockSync(stateDir, () => {
        const pool = loadPool(stateDir)
        const entry = pool.conversations[activeConvId]
        if (entry && entry.busy_pid === process.pid) {
          const nowSec = Date.now() / 1000
          const turns = Number(entry.turns || 0)
          entry.status = turns >= MAX_TURNS_PER_CONV ? "retired" : "idle"
          if (entry.status === "retired" && !entry.retired_at) entry.retired_at = nowSec
          entry.busy_pid = 0
          entry.task_id = ""
          entry.last_used_ts = nowSec
          entry.last_done = lastDone
          entry.last_outcome = lastOutcome
          if (lastDone) entry.reserved_until = nowSec + 7200
          savePool(stateDir, pool)
        }
      })
    }
  }
}
