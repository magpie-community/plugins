import { test, expect } from "bun:test"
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
