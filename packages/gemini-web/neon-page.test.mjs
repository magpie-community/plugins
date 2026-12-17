import { test, expect, jest } from "bun:test"
import { runInNewContext } from "node:vm"
import { MAX_PROMPT } from "./gemini.mjs"
import { verifiedAnswer, neonPage } from "./neon-page.mjs"
test("verified response details allow Neon", () => {
  for (const label of ["使用「4 Neon」", "Used 4 Neon"]) expect(verifiedAnswer({ label, text: "43" }).text).toBe("43")
})
test("Hydrogen or missing details cannot be overridden by reply text", () => {
  for (const label of ["使用「4 Hydrogen High」", "", "Not Neon", undefined])
    expect(() => verifiedAnswer({ label, text: "使用「4 Neon」" })).toThrow("did not confirm")
})
test("reject empty or canned answers", () => {
  for (const text of ["", "I encountered an error doing what you asked. Could you try again?"])
    expect(() => verifiedAnswer({ label: "Used 4 Neon", text })).toThrow("no usable")
})
test("missing account and cancellation fail before browser access", async () => {
  await expect(neonPage("ping", "", {})).rejects.toThrow("identity")
  await expect(neonPage("ping", "test@example.invalid", { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" })
})

test("only explicit loopback ports can reach the browser", async () => {
  for (const endpoint of [
    "http://example.org:9223",
    "http://127.0.0.1:99999",
    "http://user@127.0.0.1:9223",
    "http://127.0.0.1:9223/path",
    "ws://127.0.0.1:9223",
  ]) {
    await expect(neonPage("ping", "a@example.org", { endpoint })).rejects.toThrow("loopback")
  }
})

for (const scenario of ["success", "wrong model", "wrong account", "abort"]) {
  test("dedicated Neon tab cleanup and delivery – " + scenario, async () => {
    const controller = new AbortController()
    const events = []
    const connect = async () => ({
      async send(method, params) {
        if (method === "Target.createTarget") return { targetId: "ours" }
        if (method === "Target.attachToTarget") return { sessionId: "session" }
        if (method === "Target.closeTarget") events.push(params.targetId)
        if (method === "Input.insertText") events.push(params.text)
        if (method !== "Runtime.evaluate") return {}
        const { action } = JSON.parse(params.expression.slice(params.expression.lastIndexOf('({"action"') + 1, -1))
        if (scenario === "wrong account" && action === "start") return { result: { value: false } }
        if (scenario === "abort" && action === "focus") controller.abort()
        return {
          result: {
            value: action === "answer" ? { label: scenario === "wrong model" ? "Used Hydrogen" : "Used 4 Neon", text: "43" } : true,
          },
        }
      },
      async close() {
        events.push("closed")
      },
    })
    const result = neonPage("ping", "a@example.org", {
      endpoint: "http://127.0.0.1:9223",
      connect,
      signal: controller.signal,
      wait: async () => {
        if (scenario === "wrong account") controller.abort()
      },
      onUpdate: (r) => events.push(r.text),
    })
    if (scenario === "success") await expect(result).resolves.toMatchObject({ text: "43" })
    else await expect(result).rejects.toThrow()
    expect(events).toEqual([
      ...(["success", "wrong model"].includes(scenario) ? ["ping"] : []),
      ...(scenario === "success" ? ["43"] : []),
      "ours",
      "closed",
    ])
  })
}

const endpoint = "http://127.0.0.1:9223"
const request = (connect, options = {}) => neonPage("ping", "a@example.org", { endpoint, connect, ...options })

test("oversized browser prompts return 413", async () => {
  await expect(neonPage("x".repeat(MAX_PROMPT + 1), "a@example.org", {})).rejects.toMatchObject({
    code: "context_length_exceeded", status: 413,
  })
})
test("CDP connection failures preserve the upstream code", async () => {
  const connect = async () => { throw Object.assign(new Error("offline"), { code: "cdp_unreachable" }) }
  await expect(request(connect)).rejects.toMatchObject({ code: "cdp_unreachable", status: 502 })
})
test("browser uses the normalized CDP address and close failures preserve the original error", async () => {
  let address
  const result = request(async (url) => {
    address = url
    return {
      async send() { throw new Error("broken") },
      async close() { throw new Error("close failed") },
    }
  })
  await expect(result).rejects.toMatchObject({ code: "gemini_browser", status: 502 })
  expect(address).toBe(endpoint + "/")
})

for (const method of ["Target.createTarget", "Target.attachToTarget", "Runtime.evaluate", "Input.insertText", "Target.closeTarget"]) {
  test("bounded CDP call – " + method, async () => {
    jest.useFakeTimers()
    try {
      const controller = new AbortController()
      const reached = Promise.withResolvers()
      let closed = false
      const result = request(async () => ({
        async send(name) {
          if (name === method) {
            reached.resolve()
            return new Promise(() => {})
          }
          if (name === "Target.attachToTarget" && method === "Target.closeTarget") throw new Error("attach failed")
          return { targetId: "ours", sessionId: "session", result: { value: true } }
        },
        async close() { closed = true },
      }), { signal: controller.signal, wait: async () => {} }).catch((e) => e)
      await reached.promise
      const cancel = method === "Runtime.evaluate" || method === "Input.insertText"
      if (cancel) controller.abort()
      else jest.advanceTimersByTime(5001)
      const error = await Promise.race([result, new Promise(resolve => setImmediate(resolve))])
      expect(error?.name).toBe(cancel ? "AbortError" : "GeminiError")
      expect(closed).toBe(true)
    } finally { jest.useRealTimers() }
  })
}

test("the next profile request waits for cleanup and queued cancellation never connects", async () => {
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const events = []
  const first = request(async () => ({
    async send() { throw new Error() },
    async close() { started.resolve(); await release.promise; events.push("closed") },
  })).catch(() => {})
  await started.promise
  const controller = new AbortController()
  const queued = request(async () => { events.push("cancelled") }, { signal: controller.signal }).catch(e => e)
  const next = request(async () => { events.push("next"); throw new Error() }).catch(() => {})
  controller.abort()
  release.resolve()
  await Promise.all([first, next])
  expect((await queued).name).toBe("AbortError")
  expect(events).toEqual(["closed", "next"])
})

for (const chinese of [false, true]) {
  test("page UI uses the response menu overlay and verifies details in " + (chinese ? "Simplified Chinese" : "English"), async () => {
    const clicks = []
    const element = (innerText, ariaLabel = "") => ({
      innerText, ariaLabel, offsetWidth: 1, closest: () => null,
      click() { clicks.push(innerText || ariaLabel) },
      focus() { document.activeElement = this },
    })
    const details = chinese ? "查看回复详情" : "View response details"
    const more = chinese ? "更多选项" : "More options"
    const submit = chinese ? "发送消息" : "Submit"
    const elements = {
      "a[aria-label],button[aria-label]": [element("", "Account (a@example.org)")],
      button: [element("", chinese ? "关闭临时对话" : "Close temporary chat"), element("", submit)],
      '[data-test-id="bard-mode-menu-button"]': [element("4 Neon")],
      "[contenteditable=true]": [element("")],
      "model-response button": [element("", more)],
      '[role=menu] [role=menuitem]': [element(details)],
      div: [element(chinese ? "回复详情" : "Response details")],
      span: [element(chinese ? "使用了 4 Neon" : "Used 4 Neon")],
      "model-response message-content": [element("43")],
    }
    const document = {
      querySelectorAll(selector) { return elements[selector] ?? selector.split(",").flatMap(s => elements[s.trim()] ?? []) },
      querySelector(selector) { return this.querySelectorAll(selector)[0] },
    }
    const answer = await request(async () => ({
      async send(method, params) {
        if (method !== "Runtime.evaluate") return { targetId: "ours", sessionId: "session" }
        const value = runInNewContext(params.expression, { document, location: { origin: "https://gemini.google.com" } })
        if (!value) throw new Error("UI action failed")
        return { result: { value } }
      },
      async close() {},
    }), { wait: async () => {} })
    expect(answer.text).toBe("43")
    expect(clicks).toEqual([submit, more, details])
  })
}

test("cancellation waits for bounded tab cleanup before disconnecting", async () => {
  const controller = new AbortController(), events = []
  const result = request(async () => ({
    async send(method, params, session) {
      if (method === "Target.createTarget") return { targetId: "ours" }
      if (method === "Target.attachToTarget") { controller.abort(); throw controller.signal.reason }
      if (method === "Target.closeTarget") {
        await new Promise(resolve => setImmediate(resolve))
        events.push([params.targetId, session])
      }
    },
    async close() { events.push("closed") },
  }), { signal: controller.signal })
  await expect(result).rejects.toMatchObject({ name: "AbortError" })
  expect(events).toEqual([["ours", undefined], "closed"])
})
