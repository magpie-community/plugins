import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import { startAutoQueue, autoProgressFor } from "./task-auto.mjs"
import { pickTaskMode } from "./task-send.mjs"
import { QwenWorkAuthPlugin } from "./index.mjs"

const tpl = (id, name, prompt) => ({
  task_id: id, name, prompt, task_type: "EXECUTION", task_status: "ENABLED",
  can_execute: true, sold_out: false, latest_execution_status: null, session_id: null,
})

function fixture() {
  const uid = randomUUID(), posts = [], order = []
  const tasks = [tpl("t1", "定时刷热点资讯", "并设置定时任务，统计资讯。"), tpl("t2", "做一份PPT", "生成PPT内容。"), tpl("t3", "整理成Word", "写一份文档。")]
  const state = { uid, posts, order, tasks, used: 0, limit: 3, inflight: 0, maxInflight: 0, business: false }
  const request = async (url, init = {}) => {
    const path = new URL(url).pathname
    if (path.includes("account-context")) return Response.json({ data: { user: { id: uid, is_biz: state.business }, plan: { name: "Member" }, quota: { remaining: 10 } } })
    if (path.endsWith("/wallets")) return Response.json({})
    if (path.endsWith("/tasks")) return Response.json({ viewer_user_id: uid, tasks })
    if (path.endsWith("/task-rules")) return Response.json({ items: [{ rule_type: "OFFICE_DAILY_PER_USER", rule_id: "r1" }] })
    if (path.endsWith("/task-rules/r1")) return Response.json({ rule_type: "OFFICE_DAILY_PER_USER", rule_id: "r1", enabled: true, scope_mode: "SELECTED", task_ids: tasks.map(t => t.task_id).reverse(), progress: { used: state.used }, params: { limit: state.limit } })
    if (path.includes("/marketing/tasks/")) return Response.json(tasks.find(t => path.endsWith("/" + t.task_id)))
    const sm = path.match(/\/chat-sessions\/(sess-\w+)$/)
    if (sm && (init.method ?? "GET") === "GET") {
      const sid = sm[1], t = tasks.find(x => x.session_id === sid)
      return Response.json({ id: sid, session_status: "idle", marketing_task_id: t.task_id, mode: "flash",
        extra_data: { prompts: [{ sessionId: sid, meta: { userId: uid, isSessionFirstPrompt: true }, prompt: [{ text: t.prompt + "\n\n无需询问，按照你推荐的来。" }] }] } })
    }
    expect(path).toBe("/api/chat-sessions")
    expect(init.method).toBe("POST")
    state.inflight++; state.maxInflight = Math.max(state.maxInflight, state.inflight)
    const body = JSON.parse(init.body)
    expect(tasks.every(x => !x.session_id || x.latest_execution_status === "COMPLETED")).toBe(true)
    posts.push(body)
    const t = tasks.find(x => x.task_id === body.task_id)
    const sid = "sess-" + t.task_id
    t.session_id = sid; t.status = "COMPLETED"; t.latest_execution_status = "COMPLETED"; t.can_execute = false
    state.used++
    order.push(t.task_id)
    state.inflight--
    return Response.json({ id: sid, mode: body.mode }, { status: 201 })
  }
  return { state, request, uid }
}

const modelsList = [
  { key: "pro", free: false, rate: 1, config: { enable: true } },
  { key: "qwen4-max", free: false, rate: 1.6, config: { enable: true } },
  { key: "flash", free: true, rate: 0, config: { enable: true } },
]

test("pickTaskMode prefers free, then lowest rate", () => {
  expect(pickTaskMode(modelsList).key).toBe("flash")
  expect(pickTaskMode(modelsList.filter(m => !m.free)).key).toBe("pro")
  expect(pickTaskMode([])).toBeUndefined()
  expect(pickTaskMode([{ ...modelsList[2], config: { enable: false } }])).toBeUndefined()
})

test("background queue runs serially in cloud order with suffix and free model, no regex filtering", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-bg-"))
  try {
    const { state, request, uid } = fixture()
    const file = join(dir, "acct")
    const job = startAutoQueue({ uid, token: "tok", file, enabled: () => true, onModels: async () => modelsList, request, pollMs: 20 })
    expect(job.started).toBe(true)
    await job.run
    expect(state.order).toEqual(["t1", "t2", "t3"])
    expect(state.maxInflight).toBe(1) // strictly serial
    expect(state.posts.every(p => p.mode === "flash" && p.initial_prompt.text.endsWith("无需询问，按照你推荐的来。"))).toBe(true)
    const st = autoProgressFor(uid, file)
    expect(st.status).toBe("done")
    expect(st.done).toBe(3)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("check-in returns before a blocked first task; subsequent work stays serial", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-hk-"))
  const savedFetch = globalThis.fetch, oldData = process.env.XDG_DATA_HOME
  try {
    process.env.XDG_DATA_HOME = dir
    const { state, request, uid } = fixture()
    const gate = Promise.withResolvers()
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/marketing/tasks/t1")) await gate.promise
      if (String(url).includes("/model/list")) return Response.json({ qwork: [{ key: "flash", display_name: "标准", price_factor: 0, enable: true, max_input_tokens: 1000000 }] })
      return request(url, init)
    }
    const magpie = { cardActions: true, option: (_id, key) => key === "task_auto" }
    const { auth } = await QwenWorkAuthPlugin({ magpie })
    const get = async () => ({ type: "oauth", uid, access: "a", refresh: "r", machineId: "m-test", expires: Date.now() + 3600000, deviceToken: "dt" })
    try {
      const c = await auth.checkin(get)
      expect(c.outcome).toBe("done")
      expect(c.message).toContain("已启动")
      expect(state.posts).toHaveLength(0)
      expect((await auth.checkin(get)).message).toContain("正在后台")
      const card = await auth.usage(get)
      expect(card.actions.map(a => a.id)).toEqual(["task_auto_stop"])
      expect(card.windows.some(w => w.name === "Auto tasks")).toBe(true)
    } finally { gate.resolve() }
    while (autoProgressFor(uid)?.status === "running") await new Promise(r => setImmediate(r))
    expect(state.order).toEqual(["t1", "t2", "t3"])
    expect((await auth.usage(get)).actions).toBeUndefined()
  } finally {
    globalThis.fetch = savedFetch
    if (oldData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = oldData
    rmSync(dir, { recursive: true, force: true })
  }
})

test("failed task is not retried after another task succeeds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-skip-"))
  try {
    const { state, request, uid } = fixture()
    state.limit = 2
    let failAttempts = 0
    const wrapped = async (url, init = {}) => {
      const path = new URL(url).pathname
      if (path === "/api/chat-sessions" && JSON.parse(init.body).task_id === "t1") {
        failAttempts++
        return Response.json({ message: "boom" }, { status: 500 })
      }
      return request(url, init)
    }
    const job = startAutoQueue({ uid, token: "tok", file: join(dir, "acct"), enabled: () => true, onModels: async () => modelsList, request: wrapped, pollMs: 10 })
    await job.run
    expect(failAttempts).toBe(1)
    expect(state.order).toEqual(["t2", "t3"])
    expect(state.posts.length).toBe(2)
    const st = autoProgressFor(uid, join(dir, "acct"))
    expect(st.status).toBe("done")
    expect(st.failed).toBe(1)
    expect(st.done).toBe(2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("a missing creation receipt is verified through the linked task without reposting", async () => {
  const { state, request, uid } = fixture()
  state.limit = 1
  const noReceipt = async (url, init) => {
    const response = await request(url, init)
    return init.method === "POST" ? new Response(null, { status: 201 }) : response
  }
  await startAutoQueue({ uid, token: "mock", enabled: () => true, onModels: () => modelsList, request: noReceipt }).run
  expect(state.posts).toHaveLength(1)
  expect(autoProgressFor(uid).done).toBe(1)
})

test("a running session waits for idle without polling reward rules", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-idle-"))
  try {
    const { state, request, uid } = fixture()
    state.limit = 1
    let sessionPolls = 0, idleSeen = false, settledBeforeIdle = false, ruleDetailCalls = 0
    const wrapped = async (url, init = {}) => {
      const path = new URL(url).pathname
      if (path.endsWith("/task-rules/r1")) ruleDetailCalls++
      const res = await request(url, init)
      if (path === "/api/chat-sessions/sess-t1" && (init.method ?? "GET") === "GET") {
        sessionPolls++
        if (sessionPolls <= 3) {
          const body = await res.json()
          body.session_status = "running"
          return Response.json(body)
        }
        idleSeen = true
      }
      return res
    }
    const job = startAutoQueue({ uid, token: "tok", file: join(dir, "acct"), enabled: () => true, onModels: async () => modelsList, request: wrapped, pollMs: 20 })
    job.run.then(() => { if (!idleSeen) settledBeforeIdle = true })
    await job.run
    expect(settledBeforeIdle).toBe(false)
    expect(sessionPolls).toBeGreaterThan(3)
    expect(idleSeen).toBe(true)
    expect(ruleDetailCalls).toBe(2)
    expect(state.posts.length).toBe(1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("duplicate start returns synchronously with started:false and does not replace running queue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-dup-"))
  try {
    const { state, request, uid } = fixture()
    const opts = { uid, token: "tok", file: join(dir, "acct"), enabled: () => true, onModels: async () => modelsList, request, pollMs: 10 }
    const first = startAutoQueue(opts)
    expect(first.started).toBe(true)
    const runningState = autoProgressFor(uid, opts.file)
    expect(runningState.status).toBe("running")
    const second = startAutoQueue(opts)
    expect(typeof second?.then).not.toBe("function")
    expect(second.started).toBe(false)
    expect(second.run).toBeUndefined()
    expect(autoProgressFor(uid, opts.file)).toBe(runningState)
    expect(state.posts).toHaveLength(0)
    await first.run
    expect(state.posts.length).toBe(3)
    expect(state.order).toEqual(["t1", "t2", "t3"])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("check-in does not send tasks when account-context fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-acct-fail-"))
  const savedFetch = globalThis.fetch, oldData = process.env.XDG_DATA_HOME
  try {
    process.env.XDG_DATA_HOME = dir
    const { state, request, uid } = fixture()
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("account-context")) return Response.json({ message: "unavailable" }, { status: 503 })
      if (String(url).includes("/model/list")) return Response.json({ qwork: [{ key: "flash", display_name: "标准", price_factor: 0, enable: true }] })
      return request(url, init)
    }
    const magpie = { cardActions: true, option: (_id, key) => key === "task_auto" }
    const { auth } = await QwenWorkAuthPlugin({ magpie })
    const get = async () => ({ type: "oauth", uid, access: "a", refresh: "r", machineId: "m-test", expires: Date.now() + 3600000, deviceToken: "dt" })
    const c = await auth.checkin(get)
    expect(c.outcome).toBe("failed")
    expect(state.posts.length).toBe(0)
    expect(autoProgressFor(uid)?.status).not.toBe("running")
  } finally {
    globalThis.fetch = savedFetch
    if (oldData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = oldData
    rmSync(dir, { recursive: true, force: true })
  }
})

test("duplicate card start preserves stop control with task_center off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-acct-fail-"))
  const savedFetch = globalThis.fetch, oldData = process.env.XDG_DATA_HOME
  try {
    process.env.XDG_DATA_HOME = dir
    const { state, request, uid } = fixture()
    const entered = Promise.withResolvers(), resume = Promise.withResolvers()
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/marketing/tasks/t1")) {
        entered.resolve()
        await resume.promise
      }
      if (String(url).includes("/model/list")) return Response.json({ qwork: [{ key: "flash", display_name: "标准", price_factor: 0, enable: true }] })
      return request(url, init)
    }
    const magpie = { cardActions: true, option: (_id, key) => key === "task_auto" }
    const { auth } = await QwenWorkAuthPlugin({ magpie })
    const get = async () => ({ type: "oauth", uid, access: "a", refresh: "r", machineId: "m-test", expires: Date.now() + 3600000, deviceToken: "dt" })
    const fill = () => auth.action(get, {}, { id: "task_auto_fill" })
    expect((await fill()).message).toContain("已启动")
    await entered.promise
    try {
      expect((await fill()).message).toContain("正在后台")
      await auth.action(get, {}, { id: "task_auto_stop" })
    } finally { resume.resolve() }
    while (autoProgressFor(uid)?.status === "running") await new Promise(r => setImmediate(r))
    expect(autoProgressFor(uid).status).toBe("stopped")
    expect(state.posts).toHaveLength(0)
  } finally {
    globalThis.fetch = savedFetch
    if (oldData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = oldData
    rmSync(dir, { recursive: true, force: true })
  }
})

test("initial snapshot remaining caps this round's successes without claiming server quota exhausted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-cap-"))
  try {
    const { state, request, uid } = fixture()
    state.used = 1
    state.limit = 3 // initial server remaining = 2
    // Hold the snapshot constant to isolate the local success budget.
    const wrapped = async (url, init = {}) => {
      const res = await request(url, init)
      if (new URL(url).pathname.endsWith("/task-rules/r1")) {
        const body = await res.json()
        body.progress.used = 1
        return Response.json(body)
      }
      return res
    }
    const file = join(dir, "acct")
    const job = startAutoQueue({ uid, token: "tok", file, enabled: () => true, onModels: async () => modelsList, request: wrapped, pollMs: 10 })
    await job.run
    expect(state.order).toEqual(["t1", "t2"])
    expect(state.posts).toHaveLength(2)
    const st = autoProgressFor(uid, file)
    expect(st.status).toBe("done")
    expect(st.done).toBe(2)
    expect(st.log.join("\n")).not.toContain("今日名额已全部用完")
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("disabling mid-request stops via canSend without submitting another task or counting failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qw-midoff-"))
  try {
    const { state, request, uid } = fixture()
    let on = true
    const gate = Promise.withResolvers(), entered = Promise.withResolvers()
    const wrapped = async (url, init = {}) => {
      if (new URL(url).pathname.endsWith("/marketing/tasks/t1")) {
        entered.resolve()
        await gate.promise
      }
      return request(url, init)
    }
    const file = join(dir, "acct")
    const job = startAutoQueue({ uid, token: "tok", file, enabled: () => on, onModels: async () => modelsList, request: wrapped, pollMs: 10 })
    await entered.promise
    on = false
    gate.resolve()
    await job.run
    expect(state.posts).toHaveLength(0)
    const st = autoProgressFor(uid, file)
    expect(st.status).toBe("stopped")
    expect(st.done).toBe(0)
    expect(st.failed).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
