// Command Code refuses a Go key from a CLI older than 1.96.0: 403
// upgrade_required "This version of Command Code is no longer supported".
// The plugin speaks for the CLI, so every /v1/generate request carries a
// current x-command-code-version and x-cli-surface, as command-code 1.100.3
// sends them, and asks /v1/generate rather than /alpha/generate.
import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
})

const finish = JSON.stringify({ type: "finish", finishReason: "stop", totalUsage: { inputTokens: 3, outputTokens: 1 } })

function record() {
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
    sent.push({ url, path: new URL(url).pathname, headers })
    if (new URL(url).pathname === "/v1/generate")
      return new Response(JSON.stringify({ type: "text-delta", text: "hi" }) + "\n" + finish + "\n")
    return new Response("", { status: 404 })
  }
  return sent
}

test("Go requests use /v1/generate with a supported CLI version and surface", async () => {
  const sent = record()
  const hooks = await CommandCodePlugin({ client: { auth: { set: async () => {} } } })
  const opts = await hooks.auth.loader(async () => ({ type: "api", key: "k", metadata: { plan: "Go" } }))
  const res = await opts.fetch("https://api.commandcode.ai/provider/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
  })
  await res.text()
  const go = sent.find((s) => s.path === "/v1/generate")
  expect(go).toBeDefined()
  const version = go.headers.get("x-command-code-version")
  expect(version).toMatch(/^\d+\.\d+\.\d+$/)
  const [major, minor] = version.split(".").map(Number)
  expect(major > 1 || (major === 1 && minor >= 96)).toBe(true)
  expect(go.headers.get("x-cli-surface")).toBe("cli")
  expect(go.headers.get("x-cli-environment")).toBe("production")
  expect(go.headers.get("user-agent")).toBe("cli")
  expect(sent.some((s) => s.path.startsWith("/alpha/"))).toBe(false)
  expect(_internal.WEB_SEARCH).toBe("https://api.commandcode.ai/v1/web-search")
})
