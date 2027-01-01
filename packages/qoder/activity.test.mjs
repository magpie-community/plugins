import { expect, test } from "bun:test"
import { eligible, taskCardFor, taskSnapshot, taskResult } from "./activity.mjs"
import { QwenWorkAuthPlugin, QoderAuthPlugin } from "./index.mjs"

const client = { app: { log: async () => {} }, auth: { set: async () => {} }, config: { get: async () => ({ data: {} }) } }
const ctx = { client, directory: process.cwd(), worktree: process.cwd(), $: undefined, project: {} }
const rule = { rule_type: "OFFICE_DAILY_PER_USER", rule_id: "daily", enabled: true, params: { limit: 3 }, progress: { used: 3 }, task_ids: ["t1", "t2"] }
test("midnight refresh supersedes yesterday even if yesterday finishes last", async () => {
  const saved = globalThis.fetch, uid = "midnight-user"
  const t = Date.parse("2027-01-01T15:59:59Z")
  let release, calls = 0
  const wait = new Promise(resolve => { release = resolve })
  globalThis.fetch = async url => {
    if (url.endsWith("/tasks")) {
      if (++calls === 1) await wait
      return Response.json({ viewer_user_id: uid, tasks: [] })
    }
    return Response.json(url.endsWith("/daily") ? rule : { items: [rule] })
  }
  try {
    const old = taskCardFor(uid, "mock", t).catch(e => e.message)
    const current = taskCardFor(uid, "mock", t + 2000, true)
    expect(calls).toBe(2)
    const card = await current
    release()
    expect(await old).toBe("task day changed")
    expect(await taskCardFor(uid, "mock", t + 3000)).toBe(card)
  } finally { release(); globalThis.fetch = saved }
})

const marketing = (urls) => async (url, init) => {
  urls.push(String(url))
  expect(init.redirect).toBe("error")
  expect(init.method ?? "GET").toBe("GET")
  expect(String(url).startsWith("https://qwenwork.cn/api/marketing/v1/campaigns/task-center/")).toBe(true)
  const body = { tasks: { viewer_user_id: "u", tasks: [] }, "task-rules": { items: [rule] }, daily: rule }
  return Response.json(body[String(url).split("/").at(-1)])
}

test("task checks are off by default, localized, and limited to QwenWork", async () => {
  const opt = (await QwenWorkAuthPlugin(ctx)).auth.options[0]
  expect(opt.key).toBe("task_center")
  expect(opt.default).toBe(false)
  expect(opt.labels.zh).toBeTruthy()
  expect(opt.descriptions.zh).toBeTruthy()
  expect((await QoderAuthPlugin(ctx)).auth.options?.some(o => o.key === "task_center")).not.toBe(true)
})

test("read only the current account and authoritative rule, not cumulative totals", async () => {
  const urls = []
  const request = marketing(urls)
  expect(await taskSnapshot("u", "mock", request)).toMatchObject({ used: 3, limit: 3 })
  await expect(taskSnapshot("other", "mock", request)).rejects.toThrow("account mismatch")
  const saved = rule.progress.used
  rule.progress.used = null
  await expect(taskSnapshot("u", "mock", request)).rejects.toThrow("invalid rule")
  rule.progress.used = saved
})

test("rule IDs are encoded as one URL segment and reject dot segments or non-strings", async () => {
  const seen = []
  const respond = id => async (url, init) => {
    const u = String(url)
    if (u.endsWith("/tasks")) return Response.json({ viewer_user_id: "u", tasks: [] })
    if (u.endsWith("/task-rules")) return Response.json({ items: [{ ...rule, rule_id: id }] })
    seen.push(u)
    return Response.json({ ...rule, rule_id: id })
  }
  const special = "rule/一 +%?#"
  expect(await taskSnapshot("u", "mock", respond(special))).toMatchObject({ used: 3, limit: 3 })
  expect(seen).toEqual(["https://qwenwork.cn/api/marketing/v1/campaigns/task-center/task-rules/" + encodeURIComponent(special)])
  for (const bad of [".", "..", "", null, undefined, 123]) {
    await expect(taskSnapshot("u", "mock", respond(bad))).rejects.toThrow("unknown rule")
  }
})

test("eligible templates follow rule.task_ids and cloud order, excluding unavailable or completed tasks", async () => {
  const template = (task_id, name) => ({ task_id, name, prompt: `  ${name}【原文】\n`,
    task_type: "EXECUTION", task_status: "ENABLED", can_execute: true, sold_out: false, latest_execution_status: null })
  const repeat = { ...template("t2", "重复任务"), allow_repeat_execution: true }
  const item = template("t1", "翻译")
  const outside = template("t3", "范围外")
  const blocked = [{ can_execute: false }, { sold_out: true }, { status: "COMPLETED" }, { latest_execution_status: "RUNNING" },
    { session_id: "existing" }, { prompt: " " }, { task_status: "DISABLED" }].map(patch => ({ ...item, ...patch }))
  const scopedRule = { ...rule, task_ids: ["t2", "t1", "missing"] }
  const request = async (url, init) => {
    expect(init.method ?? "GET").toBe("GET")
    if (url.endsWith("/tasks")) return Response.json({ viewer_user_id: "u", tasks: [item, outside, ...blocked, repeat] })
    if (url.endsWith("/daily")) return Response.json(scopedRule)
    return marketing([])(url, init)
  }
  const snapshot = await taskSnapshot("u", "mock", request)
  expect(eligible(snapshot)).toEqual([
    { task_id: "t1", name: "翻译", prompt: item.prompt },
    { task_id: "t2", name: "重复任务", prompt: repeat.prompt },
  ])
  // Quota exhaustion is enforced by the queue, not by eligible().
  expect(snapshot.used).toBe(3)
  expect(eligible({ ...snapshot, taskIds: new Set() })).toEqual([])
  await expect(taskSnapshot("other", "mock", request)).rejects.toThrow("account mismatch")
})

test("completion belongs to the exact task and session, not just a full counter", async () => {
  const task = { task_id: "a", session_id: "s", status: "COMPLETED", latest_execution_status: "COMPLETED" }
  const request = async (url, init) => url.endsWith("/tasks") ? Response.json({ viewer_user_id: "u", tasks: [task] }) : marketing([])(url, init)
  const result = (id, sid) => taskResult("u", "mock", id, sid, request)
  expect(await result("a", "s")).toEqual({ completed: true })
  expect((await result("a", "different")).completed).toBe(false)
  expect((await result("other", "s")).completed).toBe(false)
  task.latest_execution_status = "RUNNING"
  expect((await result("a", "s")).completed).toBe(false)
})

test("usage returns a native aside window, caches only success, and retries failures immediately", async () => {
  const pub = await QwenWorkAuthPlugin({ ...ctx, magpie: { cardActions: true, option: (id, key) => id === "qwenwork" && key === "task_center" } })
  const savedFetch = globalThis.fetch
  const savedInfo = console.info, savedWarn = console.warn
  const logs = []
  console.info = (...a) => logs.push(a); console.warn = (...a) => logs.push(a)
  const cred = () => ({ type: "oauth", uid: "task-win-u", access: "a", refresh: "r", expires: Date.now() + 3600000, deviceToken: "dt" })
  let fail = true, taskCalls = 0, used = 1, business = true
  globalThis.fetch = async (url) => {
    url = String(url)
    if (url.includes("qwenwork.cn/api/marketing/")) {
      taskCalls++
      if (fail) return new Response("oops", { status: 500 })
      const body = { tasks: { viewer_user_id: "task-win-u", tasks: [] }, "task-rules": { items: [{ ...rule, progress: { used } }] }, daily: { ...rule, progress: { used } } }
      return Response.json(body[url.split("/").at(-1)])
    }
    if (url.includes("/account-context")) return Response.json({ data: { user: { id: "task-win-u", is_biz: business }, plan: { name: "Free" }, quota: { remaining: 10, total: null, used: null } } })
    return Response.json({})
  }
  try {
    await pub.auth.usage(async () => cred())
    expect((await pub.auth.usage(cred)).actions).toBeUndefined()
    await expect(pub.auth.action(cred, {}, { id: "task_auto_fill" })).rejects.toThrow("disabled")
    expect(taskCalls).toBe(0)
    business = false
    // failing checks produce no window, no log output, and do not start the cooldown
    const failed = await pub.auth.usage(async () => cred())
    expect(failed.windows.some(w => w.name === "Daily tasks")).toBe(false)
    expect(taskCalls).toBeGreaterThan(0)
    const firstTries = taskCalls
    fail = false
    const ok = await pub.auth.usage(async () => cred())
    expect(taskCalls).toBeGreaterThan(firstTries)
    const w = ok.windows.find(w => w.name === "Daily tasks")
    expect(w).toMatchObject({ used: 100 / 3, display: "1 / 3 tasks", amount: 1, limit: 3, unit: "tasks", aside: true })
    expect(logs).toEqual([])
    // a successful check is reused within half an hour without new requests
    used = 2
    const again = await pub.auth.usage(async () => cred())
    expect(again.windows.find(w => w.name === "Daily tasks")).toEqual(w)
    expect(again.windows.length).toBe(ok.windows.length)
    const refresh = await pub.auth.usage(async () => cred(), {}, { asked: true })
    expect(refresh.windows.find(w => w.name === "Daily tasks").amount).toBe(2)
    const refreshedCalls = taskCalls
    await pub.auth.usage(async () => cred())
    expect(taskCalls).toBe(refreshedCalls)
  } finally {
    globalThis.fetch = savedFetch
    console.info = savedInfo; console.warn = savedWarn
  }
})
