export const activityOption = {
  key: "task_center", label: "Show daily task progress", default: false,
  labels: { zh: "显示任务中心每日进度" },
  description: "Show daily task progress from qwenwork.cn as a quota window on usage refreshes, using the signed-in personal account.",
  descriptions: { zh: "额度刷新时查询千问官网任务中心每日进度并显示为额度窗口。" },
}
const last = new Map()
const inflight = new Map()
const DAY = 86400000
export const chinaDay = time => Math.floor((time + 28800000) / DAY)
export function invalidateTasks(uid) { last.delete(uid); inflight.delete(uid) }
const fresh = (prev, now) => now - prev.at < 1800000 && chinaDay(now) === chinaDay(prev.at)

function taskReader(token, request, parent) {
  const timeout = AbortSignal.timeout(12000)
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout
  async function read(path) {
    const res = await request("https://qwenwork.cn/api/marketing/v1/campaigns/task-center/" + path, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal, redirect: "error",
    })
    if (!res.ok) throw Error("task center unavailable")
    return res.json()
  }
  return read
}

async function taskList(uid, read) {
  const list = await read("tasks")
  if (!uid || String(list.viewer_user_id) !== String(uid)) throw Error("account mismatch")
  if (!Array.isArray(list.tasks)) throw Error("invalid task list")
  return list.tasks
}

export async function taskSnapshot(uid, token, request, signal) {
  const read = taskReader(token, request, signal)
  const tasks = await taskList(uid, read)
  const type = "OFFICE_DAILY_PER_USER"
  const rules = (await read("task-rules")).items.filter(r => r.rule_type === type)
  const ruleId = rules[0]?.rule_id
  if (rules.length !== 1 || typeof ruleId !== "string" || !ruleId || ruleId === "." || ruleId === "..") throw Error("unknown rule")
  const rule = await read("task-rules/" + encodeURIComponent(ruleId))
  const used = rule.progress?.used, limit = rule.params?.limit
  if (!rule.enabled || rule.rule_type !== type || rule.rule_id !== ruleId ||
      !Number.isSafeInteger(used) || !Number.isSafeInteger(limit) || used < 0 || limit < 1) throw Error("invalid rule")
  const taskIds = new Set(rule.task_ids)
  return { used, limit, tasks, taskIds }
}

export function eligible({ tasks, taskIds }) {
  return tasks.filter(t => t?.task_type === "EXECUTION" && t.task_status === "ENABLED" &&
    taskIds.has(t.task_id) &&
    t.can_execute === true && t.sold_out === false &&
    t.latest_execution_status == null && t.status !== "COMPLETED" && !t.session_id &&
    typeof t.task_id === "string" && t.task_id.trim() && typeof t.prompt === "string" && t.prompt.trim()
  ).map(({ task_id, name, prompt }) => ({ task_id, name, prompt }))
}

// A change in the daily total alone cannot identify which session completed.
export async function taskResult(uid, token, taskID, sessionID, request = fetch, signal) {
  const tasks = await taskList(uid, taskReader(token, request, signal))
  const task = tasks.find(t => t?.task_id === taskID)
  const completed = task?.session_id === sessionID && task.latest_execution_status === "COMPLETED" && task.status === "COMPLETED"
  return { completed }
}

// Cache only successful reads. A failed refresh retries on the next usage call.
export async function taskCardFor(uid, token, now = Date.now(), asked = false) {
  const prev = last.get(uid)
  if (asked) last.delete(uid)
  else if (prev && fresh(prev, now)) return prev.card
  const day = chinaDay(now), pending = inflight.get(uid)
  if (pending?.day === day) return pending.promise
  const started = Date.now()
  const p = taskSnapshot(uid, token, fetch).then(({ used, limit }) => {
    // Never publish a previous day’s response or evict a newer request.
    if (inflight.get(uid)?.promise !== p || chinaDay(now + (Date.now() - started)) !== day) throw Error("task day changed")
    const window = {
      name: "Daily tasks", used: Math.min(100, (100 * used) / limit),
      display: `${used} / ${limit} tasks`, amount: used, limit, unit: "tasks", aside: true,
    }
    const card = { window, remaining: Math.max(0, limit - used) }
    last.set(uid, { at: now, card })
    return card
  }).finally(() => {
    if (inflight.get(uid)?.promise === p) inflight.delete(uid)
  })
  inflight.set(uid, { day, promise: p })
  return p
}
