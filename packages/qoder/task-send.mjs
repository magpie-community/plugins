import { setTimeout as delay } from "node:timers/promises"
import { taskResult } from "./activity.mjs"

// Pick from magpie's model listing (modelInfo entries: {key, free, rate, config}):
// prefer a model carrying the free flag; otherwise the cheapest rate. Skips entries the listing has off.
export function pickTaskMode(models) {
  const usable = models.filter(m => m.config.enable !== false)
  return usable.find(m => m.free) || usable.sort((a, b) => a.rate - b.rate)[0]
}

async function linkedSession(uid, task, text, get, mode) {
  const detail = await get("marketing/tasks/" + encodeURIComponent(task.task_id))
  if (detail.task_id !== task.task_id || !detail.session_id) return
  const s = await get("chat-sessions/" + encodeURIComponent(detail.session_id))
  const first = s.extra_data?.prompts?.find(p => p.meta?.isSessionFirstPrompt === true)
  if (s.id !== detail.session_id || s.marketing_task_id !== task.task_id || s.mode !== mode ||
      first?.sessionId !== s.id || String(first?.meta?.userId) !== String(uid) ||
      first?.prompt?.length !== 1 || first.prompt[0]?.text !== text) return
  return s.id
}

// Submit once. Poll pending results, but surface failed reads to the queue.
export async function submitOneTask({ uid, token, task, mode, canSend, signal, request = fetch, timeoutMs = 15 * 60 * 1000, pollMs = 5000 }) {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" }
  const deadline = AbortSignal.timeout(timeoutMs)
  const abort = signal ? AbortSignal.any([deadline, signal]) : deadline
  const api = (path, init = {}) => request("https://qwenwork.cn/api/" + path, {
    ...init, headers: { ...headers, ...init.headers }, redirect: "error", signal: AbortSignal.any([abort, AbortSignal.timeout(20000)]),
  })
  async function get(path) {
    const res = await api(path)
    if (!res.ok) throw Error(`HTTP ${res.status}`)
    return res.json()
  }
  try {
    const detail = await get("marketing/tasks/" + encodeURIComponent(task.task_id))
    if (detail?.task_id !== task.task_id || detail.session_id || detail.can_execute !== true || detail.status === "COMPLETED")
      return { ok: false, message: "任务当前不可执行或已完成" }
    abort.throwIfAborted()
    if (!canSend()) return { stopped: true }
    const text = task.prompt + "\n\n无需询问，按照你推荐的来。"
    const response = await api("chat-sessions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: "7270e986-63e5-3c79-aeca-ffbd92bdef83", task_id: task.task_id,
        initial_prompt: { text }, mode, extra_data: { user_language: "zh-CN" }, channel: "qwenwork_web" }),
    })
    if (response.status !== 201) return { ok: false, message: `创建会话 HTTP ${response.status}` }
    // A created session with no readable receipt can be verified via its task.
    const session = await response.json().catch(() => null)
    let sessionID = session?.id
    while (true) {
      abort.throwIfAborted()
      sessionID ||= await linkedSession(uid, task, text, get, mode)
      if (sessionID && (await taskResult(uid, token, task.task_id, sessionID, request, abort)).completed) {
        const d = await get("chat-sessions/" + encodeURIComponent(sessionID))
        if (d.id === sessionID && d.marketing_task_id === task.task_id && d.session_status === "idle") return { ok: true }
      }
      await delay(pollMs, undefined, { signal: abort })
    }
  } catch (e) {
    return { ok: false, message: e?.message || String(e) }
  }
}
