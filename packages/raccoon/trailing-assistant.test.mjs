import { describe, expect, test } from "bun:test"
import {
  CONTINUE,
  isRaccoonSensenovaFlashLite68,
  repairTrailingAssistant,
} from "./lib/trailing-assistant.mjs"

const MODEL = "sn-sensenova-6-8-flash-lite"

const base = (tail) => ({
  model: MODEL,
  messages: [{ role: "user", content: "What is 3+5?" }, ...tail],
})

describe("raccoon trailing-assistant repair", () => {
  test("model filter matches only the measured flash-lite id", () => {
    expect(isRaccoonSensenovaFlashLite68(MODEL)).toBe(true)
    expect(isRaccoonSensenovaFlashLite68("raccoon/sn-sensenova-6-8-flash-lite")).toBe(true)
    // the non-lite flash answers this shape normally: left alone
    expect(isRaccoonSensenovaFlashLite68("sn-sensenova-6-8-flash")).toBe(false)
    // ids a parts-based matcher would wrongly include (yetone, #2366 review)
    expect(isRaccoonSensenovaFlashLite68("sn-sensenova-6-8-flash-lite-p")).toBe(false)
    expect(isRaccoonSensenovaFlashLite68("sensenova-v6-flash-lite-8k")).toBe(false)
    expect(isRaccoonSensenovaFlashLite68("sn-kimi-k3")).toBe(false)
    expect(isRaccoonSensenovaFlashLite68("sn-deepseek-v4-flash")).toBe(false)
  })

  test("a non-lite flash request is left byte-for-byte unchanged", () => {
    const body = base([{ role: "assistant", content: "4" }])
    body.model = "sn-sensenova-6-8-flash"
    const before = JSON.stringify(body)
    expect(repairTrailingAssistant(body, { modelId: body.model })).toBe(false)
    expect(JSON.stringify(body)).toBe(before)
  })

  test("a trailing assistant without tool_calls gets a continuation user turn", () => {
    const body = base([{ role: "assistant", content: "4" }])
    expect(repairTrailingAssistant(body, { modelId: MODEL })).toBe(true)
    expect(body.messages.at(-1)).toEqual({ role: "user", content: CONTINUE })
  })

  test("a trailing assistant with tool_calls is untouched", () => {
    const body = base([{ role: "assistant", content: null, tool_calls: [{ id: "c1" }] }])
    expect(repairTrailingAssistant(body, { modelId: MODEL })).toBe(false)
    expect(body.messages.at(-1).role).toBe("assistant")
  })

  test("a request already ending in user is untouched", () => {
    const body = base([{ role: "assistant", content: "4" }, { role: "user", content: "Again" }])
    const before = JSON.stringify(body)
    expect(repairTrailingAssistant(body, { modelId: MODEL })).toBe(false)
    expect(JSON.stringify(body)).toBe(before)
  })

  test("disabled path and malformed input are no-ops", () => {
    const body = base([{ role: "assistant", content: "4" }])
    expect(repairTrailingAssistant(body, { modelId: MODEL, enabled: false })).toBe(false)
    expect(body.messages.at(-1).role).toBe("assistant")
    expect(repairTrailingAssistant({}, { modelId: MODEL })).toBe(false)
    expect(repairTrailingAssistant({ messages: [] }, { modelId: MODEL })).toBe(false)
    expect(repairTrailingAssistant({ messages: [null] }, { modelId: MODEL })).toBe(false)
  })

  test("revert-fix: with the repair disabled the empty-reply shape survives", () => {
    // The switch is the function's own `enabled` option, so a broken
    // production branch is what this exercises, not a hand-copied stand-in.
    const body = base([{ role: "assistant", content: "4" }])
    expect(repairTrailingAssistant(body, { modelId: MODEL, enabled: false })).toBe(false)
    expect(body.messages.at(-1).role).toBe("assistant")

    const fixed = base([{ role: "assistant", content: "4" }])
    expect(repairTrailingAssistant(fixed, { modelId: MODEL, enabled: true })).toBe(true)
    expect(fixed.messages.at(-1).role).toBe("user")
  })
})

// The repair must fire on the real request path, not just in the helper: send
// a trailing-assistant chat through the loader and read what the upstream got.
test("loader appends the continuation turn for flash-lite, and only for it", async () => {
  const { RaccoonAuthPlugin } = await import("./index.mjs")
  const seen = []
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.text()
      seen.push({ path: new URL(req.url).pathname, body, method: req.method })
      return Response.json({ code: 0, data: { choices: [{ message: { content: "8" } }] } })
    },
  })
  const prevSite = process.env.RACCOON_MAIN_SITE_URL
  process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`
  try {
    const tok = (() => {
      const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
      const p = Buffer.from(JSON.stringify({ iss: "74350b", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")
      return `${h}.${p}.sig`
    })()
    const hooks = await RaccoonAuthPlugin({ client: {} })
    const loaded = await hooks.auth.loader(async () => ({ type: "oauth", access: tok, expires: Date.now() + 3600_000 }))
    const trailing = [{ role: "user", content: "What is 3+5?" }, { role: "assistant", content: "4" }]

    await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "sn-sensenova-6-8-flash-lite", messages: trailing }),
    })
    await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "sn-sensenova-6-8-flash", messages: trailing }),
    })

    const chat = seen.filter((x) => x.path.endsWith("/chat/completions") && x.body)
    const lite = JSON.parse(chat[0].body)
    const nonLite = JSON.parse(chat[1].body)
    expect(lite.messages.length).toBe(3)
    expect(lite.messages.at(-1)).toEqual({ role: "user", content: CONTINUE })
    // the non-lite flash request arrives exactly as sent
    expect(nonLite.messages.length).toBe(2)
    expect(nonLite.messages.at(-1).role).toBe("assistant")
  } finally {
    server.stop(true)
    if (prevSite === undefined) delete process.env.RACCOON_MAIN_SITE_URL
    else process.env.RACCOON_MAIN_SITE_URL = prevSite
  }
})
