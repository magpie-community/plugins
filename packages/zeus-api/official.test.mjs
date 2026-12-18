import { test, expect, afterEach } from "bun:test"
import { EventEmitter } from "node:events"
import { accountButtons, addOfficial, launchTerminal, terminalPlan } from "./official.mjs"
import { ZeusAuthPlugin } from "./opencode.mjs"

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })
const vendors = ["codex", "claude", "gemini", "copilot"]
const cardHost = () => ZeusAuthPlugin({ magpie: { cardActions: true } })
const auth = async () => ({ type: "api", key: "fixture-zeus-only" })

test("four native sign-ins require the card action feature and explicit confirmation", async () => {
  let calls = 0
  globalThis.fetch = async url => {
    expect(url).toBe("https://zeusnorun.com/v1/usage")
    calls++
    return Response.json({ remaining: 1 })
  }
  const hooks = await cardHost()
  expect(calls).toBe(0)
  const card = await hooks.auth.usage(auth)
  expect(calls).toBe(1)
  expect(card.actions.map(item => item.id)).toEqual(vendors.map(v => "add-" + v))
  for (const item of card.actions) {
    expect(item.confirm.length).toBeGreaterThan(15)
    expect(item.confirms.zh).toContain("授权")
  }
  expect(JSON.stringify(card.actions)).not.toContain("fixture-zeus-only")
  const old = await ZeusAuthPlugin()
  expect(old.auth.action).toBeUndefined()
  expect((await old.auth.usage(auth)).actions).toBeUndefined()
  expect((await hooks.auth.usage(async () => null)).actions).toBeUndefined()
  globalThis.fetch = async () => Response.json({}, { status: 401 })
  expect((await hooks.auth.usage(auth)).actions).toBeUndefined()
})

test("rejects unknown and cancelled actions before touching account or terminal", async () => {
  const hooks = await cardHost()
  const never = () => { throw Error("should not run") }
  for (const id of ["add-xai", "add-codex && echo bad", "add-zeus-api", "constructor", null]) {
    await expect(hooks.auth.action(never, {}, { id })).rejects.toThrow("未知")
  }
  const controller = new AbortController()
  controller.abort()
  await expect(addOfficial({ id: "add-claude", signal: controller.signal }, never)).rejects.toThrow("已取消")
})

for (const vendor of vendors) {
  test("delegates " + vendor + " to the native CLI, with no account data or output capture", async () => {
    const id = "add-" + vendor
    const expected = "magpie accounts add " + vendor
    const win = terminalPlan(id, "win32", { SystemRoot: "C:/Windows" })
    expect(win.command).toBe(expected)
    expect(win.args.at(-1)).toContain("'accounts','add','" + vendor + "'")
    expect(terminalPlan(id, "darwin", {}).args.join(" ")).toContain(expected)
    const linux = terminalPlan(id, "linux", { DISPLAY: ":0" })
    expect(linux.args).toEqual(["-e", "magpie", "accounts", "add", vendor])
    expect(terminalPlan(id, "linux", {}).file).toBeUndefined()
    for (const plan of [win, linux]) {
      let opts
      const ok = await launchTerminal(plan, undefined, (_exe, _args, options) => {
        opts = options
        const child = new EventEmitter()
        child.unref = () => {}
        queueMicrotask(() => child.emit(plan.detached ? "spawn" : "exit", 0))
        return child
      })
      expect(ok).toBe(true)
      expect(opts.shell).toBe(false)
      expect(opts.stdio).toBe("ignore")
    }
    const result = await addOfficial({ id }, async plan => plan.command === expected)
    expect(result.messages.zh).toContain("已请求打开")
    expect(result.messages.zh).not.toContain("登录成功")
    expect(result.url).toBeUndefined()
    expect((await addOfficial({ id }, async () => false)).messages.zh).toContain(expected)
  })
}

test("missing terminal, failed startup and nonzero exit fall back without exposing stderr", async () => {
  expect(await launchTerminal({})).toBe(false)
  expect(await launchTerminal({ file: "dummy" }, null, () => { throw Error("private") })).toBe(false)
  const mock = (event, value) => () => {
    const child = new EventEmitter()
    queueMicrotask(() => child.emit(event, value))
    return child
  }
  expect(await launchTerminal({ file: "dummy" }, null, mock("exit", 1))).toBe(false)
  expect(await launchTerminal({ file: "dummy" }, null, mock("error", new Error("private")))).toBe(false)
  expect(accountButtons().length).toBe(4)
})
