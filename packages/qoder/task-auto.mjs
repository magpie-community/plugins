import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { createHash } from "node:crypto"
import { chinaDay, eligible, invalidateTasks, taskSnapshot } from "./activity.mjs"
import { pickTaskMode, submitOneTask } from "./task-send.mjs"

export const autoOption = {
  key: "task_auto", default: false, label: "Auto daily tasks on check-in",
  labels: { zh: "签到时自动完成每日任务" },
  description: "Triggers a background run that works through today's reward tasks in cloud order (one at a time, after each reply finishes) using a free model (or the cheapest). May consume credits. Progress is shown on the account card.",
  descriptions: { zh: "签到（或点卡片按钮）仅触发一次后台串行任务队列：按云端顺序发送，前一个回复完成后才发下一个，自动选用免费模型（无免费则选最低倍率）。可能消耗积分，进度在卡片上查看。" },
}

const hash = v => createHash("sha256").update(String(v)).digest("hex").slice(0, 24)

// Keep live controls and running progress in memory; only final progress is persisted.
const states = new Map()

function stateFile(file, uid) {
  return `${file}.auto-state-${hash(uid)}.json`
}

function readState(file, uid) {
  if (states.has(uid)) return states.get(uid).state
  if (!file) return
  try {
    return JSON.parse(readFileSync(stateFile(file, uid), "utf8"))
  } catch (e) { if (e.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e }
}

function saveState(file, uid, state) {
  if (!file) return
  const p = stateFile(file, uid)
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
  writeFileSync(p + ".tmp", JSON.stringify(state), { mode: 0o600 })
  renameSync(p + ".tmp", p)
}

export function autoProgressFor(uid, file, now = Date.now()) {
  const s = readState(file, uid)
  if (!s || s.day !== chinaDay(now)) return
  return s
}

export function stopAutoQueue(uid) {
  const job = states.get(uid)
  if (!job?.controller) return "当前没有可停止的队列"
  job.controller.abort()
  return "已请求停止自动任务队列"
}

// The host only waits for dispatch. Completion is reported on the card.
export function startAutoQueue({ uid, token, file, enabled, onModels, request = fetch, pollMs = 5000 }) {
  if (!enabled()) return { started: false, message: "未开启 task_auto" }
  if (states.get(uid)?.controller) return { started: false, message: "队列正在后台执行中" }

  const day = chinaDay(Date.now())
  const st = { day, status: "running", current: "", done: 0, failed: 0, log: [] }
  const controller = new AbortController()
  const { signal } = controller
  states.set(uid, { state: st, controller })
  const exclude = new Set()
  const canSend = () => enabled() && !signal.aborted && chinaDay(Date.now()) === day
  const run = (async () => {
    try {
      const model = pickTaskMode(await onModels())
      if (!model) throw Error("没有可用模型")
      const mode = model.key
      let maxSuccesses
      while (canSend()) {
        const snapshot = await taskSnapshot(uid, token, request, signal)
        const remaining = snapshot.limit - snapshot.used
        maxSuccesses ??= remaining
        if (remaining <= 0) {
          st.status = "done"
          st.log.push(`今日名额已全部用完 (${snapshot.used}/${snapshot.limit})`)
          return
        }
        if (st.done >= maxSuccesses) {
          st.status = "done"
          st.log.push(`本轮已完成启动时剩余的 ${maxSuccesses} 项`)
          return
        }
        const pick = eligible(snapshot).find(t => !exclude.has(t.task_id))
        if (!pick) {
          st.status = "done"
          st.log.push(`剩余 ${remaining} 次，本轮可尝试的任务均已处理`)
          return
        }
        st.current = pick.name
        const res = await submitOneTask({
          uid, token, task: pick, mode, request, signal, pollMs, canSend,
        })
        invalidateTasks(uid)
        if (signal.aborted || res.stopped) break
        exclude.add(pick.task_id)
        if (res.ok) {
          st.done++
          st.log.push(`✓ ${pick.name}`)
        } else {
          st.failed++
          st.log.push(`✗ ${pick.name}：${res.message}`)
        }
      }
      st.status = "stopped"
      st.log.push("已停止（开关关闭、手动停止或跨日）")
    } catch (e) {
      st.status = "stopped"
      st.log.push(signal.aborted ? "已停止" : "异常停止：" + (e?.message || e))
    } finally {
      states.set(uid, { state: st })
      try {
        saveState(file, uid, st)
      } catch (e) {
        st.log.push("进度保存失败：" + (e?.message || e))
      }
      invalidateTasks(uid)
    }
  })()
  return { started: true, message: "自动任务队列已启动，执行结果请查看账号卡片", run }
}
