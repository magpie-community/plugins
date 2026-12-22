import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { deflateSync } from "node:zlib"
import { spawn } from "node:child_process"
import { CatPawAuthPlugin, _internal as I, nativeFallbackBudgets } from "./index.mjs"
import { buildNativeRound, prepareNativeImages, prepareNativeRoundInput, NativeConversation, nativeContextBudget, NativeSummaryStream } from "./native_proto.mjs"
import { compressNativeImageDataUrl, clearNativeImageCompressionCache, nativeImageCompressionCacheStats, OFFICIAL_IMAGE_TARGET_BYTES, OFFICIAL_IMAGE_HARD_BYTES, INLINE_IMAGE_TARGET_BYTES } from "./native_image_codec.mjs"
import { fakeCatPaw } from "./fake.mjs"
import { createNativeSessionPersistence } from "./native_session_persistence.mjs"

// Isolated acceptance tests for capabilities layered onto the reviewed
// community plugin. No production process/files are involved and no real token
// is read: every request goes to the local fake upstream.

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0 }
  return t
})()
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const pngChunk = (type, data) => { const t = Buffer.from(type, "ascii"), out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); t.copy(out, 4); data.copy(out, 8); out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length); return out }
function makePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) { raw[y * (width * 4 + 1)] = 0; for (let x = 0; x < width; x++) { const i = y * (width * 4 + 1) + 1 + x * 4, p = rgba(x, y); raw[i] = p[0]; raw[i + 1] = p[1]; raw[i + 2] = p[2]; raw[i + 3] = p[3] } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw, { level: 6 })), pngChunk("IEND", Buffer.alloc(0))])
}
const pngDataUrl = (buf) => "data:image/png;base64," + buf.toString("base64")
let fake
let realFetch
let tmp
const getAuth = async () => ({ type: "oauth", access: fake.state.token, expires: 0, source: "manual", accountId: "local-rewrite-test" })
const nativeTools = [
  { type: "function", function: { name: "pwsh", description: "run shell", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } },
  { type: "function", function: { name: "read", description: "read file", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } } },
]
const nativeFrame = (message, extra = {}) => ({ message, ...extra })
const text = (value, reasoningContent) => ({ type: "text", text: value, ...(reasoningContent === undefined ? {} : { reasoningContent }) })
const use = (toolCallId, toolName, toolParams) => ({ type: "tool_use", toolCallId, toolName, toolParams })

beforeAll(() => {
  fake = fakeCatPaw()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "catpaw-local-rewrite-"))
  realFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const patched = url.replace("https://ai.catpaw.meituan.com", fake.url).replace("https://catx.nocode.cn", fake.url)
    return realFetch(input instanceof Request ? new Request(patched, input) : patched, init)
  }
})
afterAll(() => {
  try { fake.server.stop(true) } finally { globalThis.fetch = realFetch; fs.rmSync(tmp, { recursive: true, force: true }) }
})
beforeEach(() => fake.state.reset())
const loaderFor = async (options = { nativeTools: true }) => (await CatPawAuthPlugin({ client: {} }, options)).auth.loader(getAuth)
const chat = (loader, body) => loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "longcat-2.0", stream: false, ...body }) })

describe("local rewrite: native vision capability advertisement", () => {
  test("default plugin still declares text only for every model", async () => {
    const plugin = await CatPawAuthPlugin({ client: {} })
    const cfg = {}
    await plugin.config(cfg)
    for (const m of Object.values(cfg.provider.catpaw.models)) expect(m.modalities).toEqual({ input: ["text"], output: ["text"] })
  })

  test("nativeTools advertises image input only for vendor image models", async () => {
    const plugin = await CatPawAuthPlugin({ client: {} }, { nativeTools: true })
    const cfg = {}
    await plugin.config(cfg)
    expect(cfg.provider.catpaw.models["longcat-2.0"].modalities.input).toEqual(["text", "image"])
    expect(cfg.provider.catpaw.models["kimi-k3"].modalities.input).toEqual(["text", "image"])
    expect(cfg.provider.catpaw.models["glm-5.3"].modalities.input).toEqual(["text"])
    expect(cfg.provider.catpaw.models["deepseek-v4-pro"].modalities.input).toEqual(["text"])
  })

})

describe("local rewrite: gateway session identity (official stateful thread)", () => {
  const chatOn = (loader, body, sessionKey) => loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
    method: "POST",
    headers: sessionKey ? { "x-magpie-session": sessionKey } : {},
    body: JSON.stringify({ model: "longcat-2.0", stream: false, ...body }),
  })

  test("several queued user messages after a final answer are sent as one delta batch on the SAME conversation", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "sess-1", finished: true, content: [text("ANSWER-ONE")] })],
      [nativeFrame({ id: "sess-2", finished: true, content: [text("ANSWER-TWO")] })],
    ]
    const first = await chatOn(loader, { tools: nativeTools, messages: [{ role: "user", content: "task one" }] }, "gw-sess-1")
    expect((await first.json()).choices[0].message.content).toBe("ANSWER-ONE")
    const second = await chatOn(loader, {
      tools: nativeTools,
      messages: [
        { role: "user", content: "task one" }, { role: "assistant", content: "ANSWER-ONE" },
        { role: "user", content: "goal round" }, { role: "user", content: "system reminder A" }, { role: "user", content: "system reminder B" },
      ],
    }, "gw-sess-1")
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("ANSWER-TWO")
    // One delta round on the SAME conversation carrying only the three queued
    // user messages: no history re-upload, no second conversation.
    expect(fake.state.roundBodies).toHaveLength(2)
    const delta = fake.state.roundBodies[1]
    expect(delta.conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(delta.messages.map((m) => m.type)).toEqual(["user", "user", "user"])
    expect(delta.messages.map((m) => m.content[0].text)).toEqual(["goal round", "system reminder A", "system reminder B"])
    expect(JSON.stringify(delta)).not.toContain("task one")
    const lastTurn = fake.state.turnBodies.at(-1)
    expect(lastTurn.conversationId).toBe(delta.conversationId)
    expect(lastTurn.message.content[0].text).toBe("system reminder B")
  })

  test("a bound session adopts a new modelType on a pending tool continuation instead of dropping the thread", () => {
    const store = I.createNativeSessionStore()
    const conv = new NativeConversation({})
    conv.beginRound({ messages: [{ role: "user", content: "model switch task" }], tools: nativeTools, modelType: 77 })
    conv.observeSnapshot({ id: "ms-1", finished: true, content: [use("ms-call", "pwsh", '{"command":"pwd"}')] })
    const settled = conv.settleTurn({ doneObserved: true, eofObserved: true })
    const session = store.create(conv, "token-A", "tool-hash", "gw-sess-model")
    store.settle({ session, state: conv }, settled)
    const history = [
      { role: "user", content: "model switch task" },
      { role: "assistant", content: null, tool_calls: [{ id: "ms-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "ms-call", name: "pwsh", content: "/work" },
    ]
    const identity = { tokenHash: "token-A", modelType: 107, toolNames: ["pwsh", "read"], toolHash: "tool-hash" }
    // Without a bound gateway session identity the old strict model scope holds.
    expect(store.claim(history, identity)).toBeNull()
    const claimed = store.claim(history, { ...identity, sessionKey: "gw-sess-model" })
    expect(claimed?.state).toBe(conv)
    expect(conv.modelType).toBe(107)
  })

  test("a completed conversation accepts a multi-user queued batch from the same session", async () => {
    const store = I.createNativeSessionStore()
    const conv = new NativeConversation({})
    conv.beginRound({ messages: [{ role: "user", content: "multi user task" }], tools: nativeTools, modelType: 77 })
    conv.observeSnapshot({ id: "mu-1", finished: true, content: [text("DONE-ONE")] })
    const settled = conv.settleTurn({ doneObserved: true, eofObserved: true })
    const session = store.create(conv, "token-A", "tool-hash", "gw-sess-multi")
    const rawSha = async (value) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))))].map((b) => b.toString(16).padStart(2, "0")).join("")
    store.settle({ session, state: conv, clientHash: await rawSha([{ role: "user", content: "multi user task" }]), clientLength: 1 }, { ...settled, calls: [] })
    const claimed = await store.claimNextUser([
      { role: "user", content: "multi user task" },
      { role: "assistant", content: "DONE-ONE" },
      { role: "user", content: "queued A" },
      { role: "user", content: "queued B" },
    ], { tokenHash: "token-A", modelType: 77, toolNames: ["pwsh", "read"], toolHash: "tool-hash" })
    expect(claimed?.users?.map((m) => m.content)).toEqual(["queued A", "queued B"])
    expect(claimed?.message).toBeUndefined()
  })

  test("beginRound really applies the latency-safe budgets to the built round", () => {
    const msgs = []
    for (let i = 0; i < 40; i++) {
      msgs.push({ role: "user", content: `task ${i} ` + "x".repeat(4000) })
      msgs.push({ role: "assistant", content: `ack ${i} ` + "y".repeat(4000) })
    }
    msgs.push({ role: "user", content: "final task" })
    const plain = new NativeConversation({})
    const plainEnv = plain.beginRound({ messages: msgs, tools: nativeTools, modelType: 77 })
    expect(Buffer.byteLength(JSON.stringify(plainEnv.roundBody))).toBeGreaterThan(260_000)
    const bounded = new NativeConversation({ historyTargetBytes: 180_000, bodyBudget: 260_000 })
    const env = bounded.beginRound({ messages: msgs, tools: nativeTools, modelType: 77 })
    const bytes = Buffer.byteLength(JSON.stringify(env.roundBody))
    expect(bytes).toBeLessThanOrEqual(260_000)
    expect(env.roundBody.messages.length).toBeLessThan(plainEnv.roundBody.messages.length)
    expect(JSON.stringify(env.roundBody)).toContain("final task")
  })

  test("a bound session whose replayed prefix was rewritten catches up on the SAME conversation with only the trailing users", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "cu-1", finished: true, content: [text("ORIGINAL-ANSWER")] })],
      [nativeFrame({ id: "cu-2", finished: true, content: [text("CATCHUP-ANSWER")] })],
    ]
    const first = await chatOn(loader, { tools: nativeTools, messages: [{ role: "user", content: "original task" }] }, "gw-sess-catchup")
    expect((await first.json()).choices[0].message.content).toBe("ORIGINAL-ANSWER")
    const cid = fake.state.roundBodies[0].conversationId
    // A client-side compaction rewrote the prefix (a checkpoint summary replaces
    // the old transcript). The normal fingerprint claim cannot match; the
    // bound session must still deliver only the new trailing user messages.
    const second = await chatOn(loader, {
      tools: nativeTools,
      messages: [
        { role: "user", content: "A condensed checkpoint of earlier work" },
        { role: "assistant", content: "ack" },
        { role: "user", content: "next request A" },
        { role: "user", content: "system reminder note" },
      ],
    }, "gw-sess-catchup")
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("CATCHUP-ANSWER")
    expect(fake.state.roundBodies).toHaveLength(2)
    const delta = fake.state.roundBodies[1]
    expect(delta.conversationId).toBe(cid)
    expect(delta.messages.map((m) => m.content[0].text)).toEqual(["next request A", "system reminder note"])
    expect(JSON.stringify(delta)).not.toContain("checkpoint")
    expect(JSON.stringify(delta)).not.toContain("original task")
    expect(fake.state.turnBodies.at(-1).conversationId).toBe(cid)
  })

  test("native diagnostics never write a hidden audit file into the user's directory by default", async () => {
    const dir = path.join(tmp, "audit-default-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
    const loader = await plugin.auth.loader(getAuth)
    fake.state.turnFramesQueue = [[nativeFrame({ id: "audit-1", finished: true, content: [text("AUDIT-OK")] })]]
    const big = [{ role: "user", content: "a".repeat(320_000) }]
    const res = await chat(loader, { tools: nativeTools, messages: big })
    expect(res.status).toBe(200)
    expect(fs.existsSync(path.join(dir, ".catpaw-native-audit.jsonl"))).toBe(false)
    plugin.closeNativeSessions()
  })

  test("CATPAW_NATIVE_AUDIT_LOG opts in to the audit trail at an explicit path", async () => {
    const dir = path.join(tmp, "audit-optin-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const auditPath = path.join(dir, "explicit-audit.log")
    const previous = process.env.CATPAW_NATIVE_AUDIT_LOG
    process.env.CATPAW_NATIVE_AUDIT_LOG = auditPath
    let plugin
    try {
      plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
      const loader = await plugin.auth.loader(getAuth)
      fake.state.turnFramesQueue = [[nativeFrame({ id: "audit-2", finished: true, content: [text("AUDIT-OK")] })]]
      const res = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "b".repeat(320_000) }] })
      expect(res.status).toBe(200)
    } finally {
      if (previous === undefined) delete process.env.CATPAW_NATIVE_AUDIT_LOG
      else process.env.CATPAW_NATIVE_AUDIT_LOG = previous
      plugin?.closeNativeSessions()
    }
    expect(fs.existsSync(auditPath)).toBe(true)
    expect(fs.readFileSync(auditPath, "utf8")).toContain('"step":"round"')
  })
})

describe("local rewrite: native image requests", () => {
  test("image-only request uses native imageUrl block and returns final text", async () => {
    fake.state.turnFramesQueue = [[nativeFrame({ id: "vision-m1", finished: true, content: [text("VISION-OK", "looked")] })]]
    const loader = await loaderFor()
    const res = await chat(loader, { messages: [{ role: "user", content: [{ type: "text", text: "read the screenshot" }, { type: "image_url", image_url: { url: PNG, detail: "high" } }] }] })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.choices[0].message.content).toBe("VISION-OK")
    expect(body.choices[0].message.reasoning_content).toBe("looked")
    expect(fake.state.rounds).toBe(1)
    const sent = fake.state.roundBodies[0].messages[0].content
    expect(sent).toEqual([{ type: "text", text: "read the screenshot" }, { type: "image_url", imageUrl: { url: PNG, detail: "high" } }])
  })

  test("image plus tools is native and sends both toolConfigs and image block", async () => {
    fake.state.turnFramesQueue = [[nativeFrame({ id: "vision-m2", finished: true, content: [use("vision-c1", "read", '{"file_path":"preview.png"}')] })]]
    const loader = await loaderFor()
    const res = await chat(loader, { messages: [{ role: "user", content: [{ type: "text", text: "inspect" }, { type: "image_url", image_url: { url: PNG, detail: "auto" } }] }], tools: nativeTools })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(body.choices[0].message.content).toBeNull()
    expect(body.choices[0].message.tool_calls[0].function.name).toBe("read")
    expect(fake.state.turnBodies[0].toolConfigs).toHaveLength(2)
    expect(fake.state.roundBodies[0].messages[0].content[1]).toEqual({ type: "image_url", imageUrl: { url: PNG, detail: "auto" } })
  })

  test("disabled native or non-image model still refuses images explicitly, with no upstream call", async () => {
    const off = await loaderFor({})
    let res = await chat(off, { messages: [{ role: "user", content: [{ type: "image_url", image_url: PNG }] }] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("text-only conversation prompt")
    expect(fake.state.rounds).toBe(0)

    const native = await loaderFor()
    res = await chat(native, { model: "glm-5.3", messages: [{ role: "user", content: [{ type: "image_url", image_url: PNG }] }] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("does not support image input")
    expect(fake.state.rounds).toBe(0)
  })

  test("malformed data URL is refused, never forwarded or silently dropped", async () => {
    const loader = await loaderFor()
    const res = await chat(loader, { messages: [{ role: "user", content: [{ type: "image_url", image_url: "data:image/svg+xml;base64,PHN2Zz4=" }] }] })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("text-only conversation prompt")
    expect(fake.state.rounds).toBe(0)
  })
})

describe("local rewrite: native image history budget", () => {
  const bigUrl = (n) => `data:image/png;base64,${String.fromCharCode(65 + n).repeat(260_000)}`
  test("four screenshots compact oldest first while keeping newest, tool history and transcript text", () => {
    const urls = [bigUrl(0), bigUrl(1), bigUrl(2), bigUrl(3)]
    const built = buildNativeRound({ conversationId: "conv-img", turnRequestId: "turn-img", tools: nativeTools, toolChoice: "auto", modelType: 77, messages: [
      { role: "user", content: [{ type: "text", text: "first screenshot" }, { type: "image_url", image_url: { url: urls[0], detail: "high" } }] },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"file_path":"a"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "file text" },
      { role: "user", content: [{ type: "image_url", image_url: urls[1] }] },
      { role: "user", content: [{ type: "image_url", image_url: urls[2] }] },
      { role: "user", content: [{ type: "text", text: "latest" }, { type: "image_url", image_url: { url: urls[3], detail: "high" } }] },
    ] })
    const images = built.messages.flatMap((m) => m.content).filter((b) => b.type === "image_url")
    expect(images.length).toBeLessThan(4)
    expect(images.at(-1).imageUrl.url).toBe(urls[3])
    expect(images.some((b) => b.imageUrl.url === urls[0])).toBe(false)
    expect(built.omittedImages).toBe(4 - images.length)
    expect(JSON.stringify(built.messages)).toContain("Earlier image omitted")
    expect(JSON.stringify(built.messages)).toContain("file text")
    expect(Buffer.byteLength(JSON.stringify(built.roundBody))).toBeLessThanOrEqual(1_000_000)
    expect(Buffer.byteLength(JSON.stringify(built.turnBody))).toBeLessThanOrEqual(1_000_000)
  })

  test("only the newest image is never dropped to satisfy the budget", () => {
    expect(() => buildNativeRound({ conversationId: "conv-img", turnRequestId: "turn-img", tools: [], toolChoice: "auto", modelType: 77, messages: [
      { role: "user", content: [{ type: "image_url", image_url: "data:image/png;base64," + "A".repeat(1_100_000) }] },
    ] })).toThrow("only its newest image")
  })
})

describe("local rewrite: official-style inline image compression", () => {
  test("constants mirror the vendor CLI ladder", async () => {
    expect(OFFICIAL_IMAGE_TARGET_BYTES).toBe(1_048_576)
    expect(OFFICIAL_IMAGE_HARD_BYTES).toBe(3_145_728)
    await expect(compressNativeImageDataUrl(PNG, { dimensionSteps: [] })).rejects.toThrow("dimension ladder")
    await expect(compressNativeImageDataUrl(PNG, { qualitySteps: [101] })).rejects.toThrow("quality ladder")
  })

  test("already-small image passes through byte-for-byte", async () => {
    clearNativeImageCompressionCache()
    const png = makePng(320, 180, (x, y) => [x & 255, y & 255, (x + y) & 255, 255])
    const url = pngDataUrl(png)
    const got = await compressNativeImageDataUrl(url)
    expect(got.compressed).toBe(false)
    expect(got.url).toBe(url)
    expect(got.originalBytes).toBe(png.length)
  })

  test("oversized dimensions use vendor resize steps and JPEG output", async () => {
    clearNativeImageCompressionCache()
    const png = makePng(2200, 60, (x, y) => [x & 255, (x * 3 + y) & 255, 130, 255])
    const got = await compressNativeImageDataUrl(pngDataUrl(png))
    expect(got.compressed).toBe(true)
    expect(got.url.startsWith("data:image/jpeg;base64,")).toBe(true)
    const meta = await new Bun.Image(Buffer.from(got.url.split(",")[1], "base64")).metadata()
    expect(meta.format).toBe("jpeg")
    expect(meta.width).toBe(2000)
    expect(meta.height).toBe(54)
    expect(got.bytes).toBeLessThanOrEqual(OFFICIAL_IMAGE_TARGET_BYTES)
  })

  test("large noisy PNG is compressed below the official target, original chat is not mutated", async () => {
    clearNativeImageCompressionCache()
    let seed = 0x1234abcd
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24)
    const png = makePng(900, 700, () => [rnd(), rnd(), rnd(), 255])
    expect(png.length).toBeGreaterThan(OFFICIAL_IMAGE_TARGET_BYTES)
    const url = pngDataUrl(png)
    const messages = [{ role: "user", content: [{ type: "text", text: "inspect" }, { type: "image_url", image_url: { url, detail: "high" } }] }]
    const prepared = await prepareNativeImages(messages)
    expect(prepared.stats.images).toBe(1)
    expect(prepared.stats.compressed).toBe(1)
    expect(prepared.stats.finalBytes).toBeLessThanOrEqual(OFFICIAL_IMAGE_TARGET_BYTES)
    const block = prepared.messages[0].content[1]
    expect(block.imageUrl.detail).toBe("high")
    expect(block.imageUrl.url.startsWith("data:image/jpeg;base64,")).toBe(true)
    expect(block.imageUrl.url).toBe(prepared.messages[0].content[1].imageUrl.url)
    // The caller's history still holds the original PNG URL.
    expect(messages[0].content[1].image_url.url).toBe(url)
    // Same screenshot on a following turn reuses the cached compressed URL.
    const again = await compressNativeImageDataUrl(url)
    expect(again.url).toBe(block.imageUrl.url)
    expect(again.compressed).toBe(true)
  })

  test("unsatisfiable hard limit is rejected rather than silently dropped", async () => {
    clearNativeImageCompressionCache()
    let seed = 777
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24)
    const png = makePng(200, 200, () => [rnd(), rnd(), rnd(), 255])
    await expect(compressNativeImageDataUrl(pngDataUrl(png), { targetBytes: 100, hardMaxBytes: 200 })).rejects.toThrow("hard limit")
  })

  test("large compressible PNG over the old 8MiB URL bound is downscaled inline to fit the 1MB body", async () => {
    clearNativeImageCompressionCache()
    let seed = 0x13579bdf
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24)
    const png = makePng(1800, 1400, () => [rnd(), rnd(), rnd(), 255])
    const url = pngDataUrl(png)
    expect(Buffer.byteLength(url)).toBeGreaterThan(8 * 1024 * 1024)
    const messages = [{ role: "user", content: [{ type: "text", text: "read large image" }, { type: "image_url", image_url: { url, detail: "high" } }] }]
    const prepared = await prepareNativeImages(messages)
    expect(prepared.stats.compressed).toBe(1)
    expect(prepared.stats.finalBytes).toBeLessThanOrEqual(INLINE_IMAGE_TARGET_BYTES)
    const cacheStats = nativeImageCompressionCacheStats()
    expect(cacheStats.entries).toBe(1)
    expect(cacheStats.keyChars).toBeLessThan(512) // SHA-256 key, never the 10MB source data URL
    expect(cacheStats.valueUrlChars).toBeLessThan(1_000_000)
    const block = prepared.messages[0].content[1]
    expect(block.imageUrl.url.startsWith("data:image/jpeg;base64,")).toBe(true)
    expect(Buffer.byteLength(block.imageUrl.url)).toBeLessThan(1_000_000)
    const built = buildNativeRound({ conversationId: crypto.randomUUID(), turnRequestId: crypto.randomUUID(), messages: prepared.messages, tools: [], modelType: 77 })
    expect(Buffer.byteLength(JSON.stringify(built.roundBody))).toBeLessThanOrEqual(1_000_000)
    expect(messages[0].content[1].image_url.url).toBe(url)
    // A large text/system load leaves too little room under the 640 KiB target.
    // The budget-aware preparation retries lower image targets instead of
    // returning HTTP 400 for an otherwise valid picture+prompt.
    const heavyText = "contextual instructions and notes ".repeat(7000) // ~245 KB
    const heavyMessages = [{ ...prepared.messages[0], content: [{ type: "text", text: heavyText }, prepared.messages[0].content[1]] }]
    let firstTryOverflowed = false
    try { buildNativeRound({ conversationId: crypto.randomUUID(), turnRequestId: crypto.randomUUID(), messages: heavyMessages, tools: nativeTools, modelType: 77 }) } catch (e) { firstTryOverflowed = e.message.includes("newest image") }
    expect(firstTryOverflowed).toBe(true)
    const adjusted = await prepareNativeRoundInput(heavyMessages, nativeTools, 77)
    expect(adjusted.stats.finalBytes).toBeLessThanOrEqual(INLINE_IMAGE_TARGET_BYTES)
    expect(adjusted.stats.finalBytes).toBeLessThan(prepared.stats.finalBytes)
    const fitted = buildNativeRound({ conversationId: crypto.randomUUID(), turnRequestId: crypto.randomUUID(), messages: adjusted.messages, tools: nativeTools, modelType: 77 })
    expect(Buffer.byteLength(JSON.stringify(fitted.roundBody))).toBeLessThanOrEqual(1_000_000)
    expect(messages[0].content[1].image_url.url).toBe(url)
    // Lower targets must apply only to the newest image. An older image whose
    // quality floor is >512 KiB will be omitted by the round compactor; it must
    // not throw during the retry before that omission can happen.
    let seed2 = 0x2468ace0
    const rnd2 = () => ((seed2 = (Math.imul(seed2, 1664525) + 1013904223) >>> 0) >>> 24)
    const newerPng = makePng(900, 700, () => [rnd2(), rnd2(), rnd2(), 255])
    const newerMessages = [
      { role: "user", content: [{ type: "text", text: "old screenshot" }, { type: "image_url", image_url: { url, detail: "high" } }] },
      { role: "assistant", content: "old answer" },
      { role: "user", content: [{ type: "text", text: "latest instructions and notes ".repeat(12000) }, { type: "image_url", image_url: { url: pngDataUrl(newerPng), detail: "high" } }] },
    ]
    const twoImageAdjusted = await prepareNativeRoundInput(newerMessages, nativeTools, 77)
    const twoImageBuilt = buildNativeRound({ conversationId: crypto.randomUUID(), turnRequestId: crypto.randomUUID(), messages: twoImageAdjusted.messages, tools: nativeTools, modelType: 77 })
    expect(Buffer.byteLength(JSON.stringify(twoImageBuilt.roundBody))).toBeLessThanOrEqual(1_000_000)
    expect(twoImageBuilt.omittedImages).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(twoImageBuilt.roundBody)).toContain("latest instructions and notes")
  })

  test("pipeline sends compressed JPEG native imageUrl and keeps original successful answer text", async () => {
    clearNativeImageCompressionCache()
    let seed = 0x55aa1234
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24)
    const png = makePng(900, 700, () => [rnd(), rnd(), rnd(), 255])
    expect(png.length).toBeGreaterThan(OFFICIAL_IMAGE_TARGET_BYTES)
    fake.state.turnFramesQueue = [[nativeFrame({ id: "vision-compressed", finished: true, content: [text("COMPRESSED-VISION-OK", "looked")] })]]
    const loader = await loaderFor()
    const res = await chat(loader, { stream: false, messages: [{ role: "user", content: [{ type: "text", text: "inspect" }, { type: "image_url", image_url: { url: pngDataUrl(png), detail: "high" } }] }] })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("COMPRESSED-VISION-OK")
    const sent = fake.state.roundBodies[0].messages[0].content[1].imageUrl
    expect(sent.url.startsWith("data:image/jpeg;base64,")).toBe(true)
    expect(sent.detail).toBe("high")
    expect(Buffer.byteLength(sent.url)).toBeLessThan(Buffer.byteLength(pngDataUrl(png)))
    expect(Buffer.byteLength(JSON.stringify(fake.state.roundBodies[0]))).toBeLessThanOrEqual(1_000_000)
  })
})

describe("local rewrite: native-first long-history compaction", () => {
  const group = (i, size = 200_000) => [
    { role: "user", content: `TASK-${i} ` + "u".repeat(size) },
    { role: "assistant", content: "", tool_calls: [{ id: `group-call-${i}`, type: "function", function: { name: "read", arguments: JSON.stringify({ file_path: `f${i}` }) } }] },
    { role: "tool", tool_call_id: `group-call-${i}`, name: "read", content: `RESULT-${i} ` + "r".repeat(1000) },
  ]

  test("text-only history above the old 700 KB native limit is pruned by whole task groups to the steady target", () => {
    const built = buildNativeRound({ conversationId: "conv-prune", turnRequestId: "turn-prune", tools: nativeTools, toolChoice: "auto", modelType: 77, messages: [...group(0), ...group(1), ...group(2), ...group(3)] })
    expect(built.omittedGroups).toBeGreaterThan(0)
    expect(built.omittedImages).toBe(0)
    const roundBytes = Buffer.byteLength(JSON.stringify(built.roundBody))
    expect(roundBytes).toBeLessThanOrEqual(650_000)
    expect(built.messages[0].content[0]).toEqual({ type: "text", text: expect.stringContaining("Earlier conversation history omitted") })
    const serialized = JSON.stringify(built.messages)
    expect(serialized).not.toContain("TASK-0")
    expect(serialized).not.toContain("group-call-0")
    expect(serialized).not.toContain("RESULT-0")
    expect(serialized).toContain("TASK-3")
    expect(serialized).toContain("RESULT-3")
    // Every retained tool_use still has its own immediately following tool_result.
    const uses = [], results = []
    built.messages.forEach((m, i) => {
      for (const b of m.content) {
        if (b.type === "tool_use") uses.push({ id: b.toolCallId, next: built.messages[i + 1] })
        if (b.type === "tool_result") results.push(b.toolCallId)
      }
    })
    expect(uses.length).toBeGreaterThan(0)
    for (const use of uses) {
      expect(use.next.type).toBe("tool")
      expect(use.next.content.some((b) => b.type === "tool_result" && b.toolCallId === use.id)).toBe(true)
    }
    expect(results.sort()).toEqual(uses.map((u) => u.id).sort())
  })

  test("pipeline: a 760 KB real-style history enters native (not text fallback), keeps latest tool result pair and marks omission", async () => {
    const oldUser = "OLD_TASK " + "x".repeat(760_000)
    const messages = [
      { role: "user", content: oldUser },
      { role: "assistant", content: "", tool_calls: [{ id: "old-call", type: "function", function: { name: "read", arguments: '{"file_path":"old.txt"}' } }] },
      { role: "tool", tool_call_id: "old-call", name: "read", content: "OLD_RESULT" },
      { role: "user", content: "CURRENT_TASK " + "y".repeat(1000) },
      { role: "assistant", content: "", tool_calls: [{ id: "current-call", type: "function", function: { name: "read", arguments: '{"file_path":"now.txt"}' } }] },
      { role: "tool", tool_call_id: "current-call", name: "read", content: "CURRENT_RESULT" },
    ]
    expect(Buffer.byteLength(JSON.stringify(messages))).toBeGreaterThan(700_000)
    fake.state.turnFramesQueue = [[nativeFrame({ id: "prune-final", finished: true, content: [text("NATIVE-FIRST-OK", "done")] })]]
    const loader = await loaderFor()
    const res = await chat(loader, { stream: false, messages, tools: nativeTools })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("NATIVE-FIRST-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.roundBodies).toHaveLength(1)
    const round = fake.state.roundBodies[0]
    expect(round.messages.map((m) => m.type)).toEqual(["user", "assistant", "tool", "user"])
    const serialized = JSON.stringify(round)
    expect(serialized).toContain("Earlier conversation history omitted")
    expect(serialized).toContain("CURRENT_TASK")
    expect(serialized).toContain("CURRENT_RESULT")
    expect(serialized).not.toContain("OLD_TASK")
    expect(serialized).not.toContain("OLD_RESULT")
    expect(serialized).not.toContain("old-call")
    expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(650_000)
    expect(fake.state.turnBodies[0].toolConfigs).toHaveLength(2)
  })
})



describe("local rewrite: official-style stateful native continuation", () => {
  test("streaming tool call → next HTTP request with its result sends only /turn on the same conversation", async () => {
    const nativePlugin = await CatPawAuthPlugin({ client: {} }, { nativeTools: true })
    const loader = await nativePlugin.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "cont-turn-1", finished: true, content: [use("cont-call-1", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "cont-turn-2", finished: true, content: [text("CONTINUED-OK", "done")] })],
    ]
    const first = await chat(loader, { stream: true, tools: nativeTools, messages: [{ role: "user", content: "where am I?" }] })
    expect(first.status).toBe(200)
    expect(await first.text()).toContain("cont-call-1")
    // Magpie asks the plugin for a loader on each HTTP request. Continuity is
    // shared by the plugin instance, not tied to one returned loader object.
    const loaderAgain = await nativePlugin.auth.loader(getAuth)
    const second = await chat(loaderAgain, { stream: true, tools: nativeTools, messages: [
      { role: "user", content: "where am I?" },
      { role: "assistant", content: null, tool_calls: [{ id: "cont-call-1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "cont-call-1", name: "pwsh", content: "/work" },
    ] })
    expect(second.status).toBe(200)
    const raw = await second.text()
    expect(raw).toContain("CONTINUED-OK")
    expect(raw).toContain('"finish_reason":"stop"')
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.roundBodies).toHaveLength(1)
    expect(fake.state.conversations).toHaveLength(1)
    const nextTurn = fake.state.turnBodies[1]
    expect(nextTurn.conversationId).toBe(fake.state.turnBodies[0].conversationId)
    expect(nextTurn.turnRequestId).not.toBe(fake.state.turnBodies[0].turnRequestId)
    expect(nextTurn.message).toEqual({ type: "tool", messageId: expect.any(String), finished: true, content: [{ type: "tool_result", toolCallId: "cont-call-1", toolName: "pwsh", toolResult: "/work" }] })
    expect(nextTurn.messages).toBeUndefined()
    expect(JSON.stringify(nextTurn)).not.toContain("where am I")
    expect(nextTurn.toolConfigs).toHaveLength(2)
  })

  test("parallel calls with results returned in reverse order continue once and send results in native call order", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "par-1", finished: true, content: [use("par-c1", "pwsh", '{"command":"echo one"}'), use("par-c2", "read", '{"file_path":"two.txt"}')] })],
      [nativeFrame({ id: "par-2", finished: true, content: [text("PARALLEL-DONE")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "both" }] })
    expect(first.status).toBe(200)
    const result = await first.json()
    expect(result.choices[0].message.tool_calls.map((c) => c.id)).toEqual(["par-c1", "par-c2"])
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "both" },
      { role: "assistant", content: null, tool_calls: result.choices[0].message.tool_calls },
      { role: "tool", tool_call_id: "par-c2", name: "read", content: "TWO-RESULT" },
      { role: "tool", tool_call_id: "par-c1", name: "pwsh", content: "ONE-RESULT" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("PARALLEL-DONE")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.turnBodies[1].message.content).toEqual([
      { type: "tool_result", toolCallId: "par-c1", toolName: "pwsh", toolResult: "ONE-RESULT" },
      { type: "tool_result", toolCallId: "par-c2", toolName: "read", toolResult: "TWO-RESULT" },
    ])
  })

  test("a continuation that itself returns another tool call re-arms the same conversation for a third request", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "multi-1", finished: true, content: [use("multi-c1", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "multi-2", finished: true, content: [use("multi-c2", "read", '{"file_path":"/now"}')] })],
      [nativeFrame({ id: "multi-3", finished: true, content: [text("MULTI-STEP-OK")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "two steps" }] })
    expect((await first.json()).choices[0].message.tool_calls[0].id).toBe("multi-c1")
    const history = [
      { role: "user", content: "two steps" },
      { role: "assistant", content: null, tool_calls: [{ id: "multi-c1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "multi-c1", name: "pwsh", content: "/now" },
    ]
    const second = await chat(loader, { tools: nativeTools, messages: history })
    const secondBody = await second.json()
    expect(secondBody.choices[0].finish_reason).toBe("tool_calls")
    expect(secondBody.choices[0].message.tool_calls[0].id).toBe("multi-c2")
    history.push({ role: "assistant", content: null, tool_calls: secondBody.choices[0].message.tool_calls })
    history.push({ role: "tool", tool_call_id: "multi-c2", name: "read", content: "FILE-CONTENT" })
    const third = await chat(loader, { tools: nativeTools, messages: history })
    expect(third.status).toBe(200)
    expect((await third.json()).choices[0].message.content).toBe("MULTI-STEP-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.turns).toBe(3)
    expect(fake.state.roundBodies).toHaveLength(1)
    const continuationTurns = fake.state.turnBodies.slice(1)
    expect(continuationTurns.map((t) => t.message.content[0].toolCallId)).toEqual(["multi-c1", "multi-c2"])
    expect(continuationTurns.every((t) => t.conversationId === fake.state.turnBodies[0].conversationId)).toBe(true)
    expect(new Set(fake.state.turnBodies.map((t) => t.turnRequestId)).size).toBe(3)
  })

  test("missing pending state after restart safely starts a fresh native round with full history", async () => {
    fake.state.turnFramesQueue = [[nativeFrame({ id: "orphan-final", finished: true, content: [text("FRESH-ROUND-OK")] })]]
    const freshPlugin = await loaderFor()
    const res = await chat(freshPlugin, { tools: nativeTools, messages: [
      { role: "user", content: "old task" },
      { role: "assistant", content: null, tool_calls: [{ id: "orphan-call", type: "function", function: { name: "read", arguments: '{"file_path":"old.txt"}' } }] },
      { role: "tool", tool_call_id: "orphan-call", name: "read", content: "OLD-RESULT" },
    ] })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("FRESH-ROUND-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(1)
    expect(fake.state.roundBodies[0].messages.map((m) => m.type)).toEqual(["user", "assistant", "tool", "user"])
    const round = JSON.stringify(fake.state.roundBodies[0])
    expect(round).toContain("orphan-call")
    expect(round).toContain("OLD-RESULT")
    expect(round).toContain("real results")
  })

  test("an HTTP refusal on continuation discards pending state; the client's retry safely starts a fresh round", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [[nativeFrame({ id: "retry-first", finished: true, content: [use("retry-c1", "pwsh", '{"command":"pwd"}')] })]]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "pwd" }] })
    expect(first.status).toBe(200)
    const history = [
      { role: "user", content: "pwd" },
      { role: "assistant", content: null, tool_calls: [{ id: "retry-c1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "retry-c1", name: "pwsh", content: "/now" },
    ]
    fake.state.turnStatus = 429
    const failed = await chat(loader, { tools: nativeTools, messages: history })
    expect(failed.status).toBe(429)
    expect(failed.headers.get("retry-after")).toBe("45")
    expect(fake.state.rounds).toBe(1)
    // Reset simulates the upstream refusing and the client retrying later;
    // the revoked pending mapping must not be reused.
    fake.state.reset()
    fake.state.turnFramesQueue = [[nativeFrame({ id: "retry-fresh", finished: true, content: [text("RETRY-FRESH-OK")] })]]
    const retried = await chat(loader, { tools: nativeTools, messages: history })
    expect(retried.status).toBe(200)
    expect((await retried.json()).choices[0].message.content).toBe("RETRY-FRESH-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.roundBodies[0].messages.map((m) => m.type)).toEqual(["user", "assistant", "tool", "user"])
  })

  test("a clean final answer arms the next new user task for the SAME conversation with only /turn", async () => {
    const nativePlugin = await CatPawAuthPlugin({ client: {} }, { nativeTools: true })
    const loader = await nativePlugin.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "follow-1", finished: true, content: [text("FIRST-ANSWER")] })],
      [nativeFrame({ id: "follow-2", finished: true, content: [text("SECOND-ANSWER")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "first question" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.content).toBe("FIRST-ANSWER")
    const secondHistory = [
      { role: "user", content: "first question" },
      { role: "assistant", content: "FIRST-ANSWER", reasoning_content: "private thought not hashed" },
      { role: "user", content: "second question" },
    ]
    const loaderAgain = await nativePlugin.auth.loader(getAuth)
    const second = await chat(loaderAgain, { tools: nativeTools, messages: secondHistory })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("SECOND-ANSWER")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.roundBodies).toHaveLength(1)
    const followTurn = fake.state.turnBodies[1]
    expect(followTurn.conversationId).toBe(fake.state.turnBodies[0].conversationId)
    expect(followTurn.turnRequestId).not.toBe(fake.state.turnBodies[0].turnRequestId)
    expect(followTurn.message.type).toBe("user")
    expect(followTurn.message.content).toEqual([{ type: "text", text: "second question" }])
    expect(followTurn.messages).toBeUndefined()
    expect(JSON.stringify(followTurn)).not.toContain("first question")
    expect(followTurn.toolConfigs).toHaveLength(2)
  })

  test("a new user task after a final answer may carry an image and still continues only /turn on the same conversation", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "follow-image-1", finished: true, content: [text("READY-FOR-IMAGE")] })],
      [nativeFrame({ id: "follow-image-2", finished: true, content: [text("I SEE THE BLUE TEST IMAGE")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "first answer please" }] })
    expect((await first.json()).choices[0].message.content).toBe("READY-FOR-IMAGE")
    const image = pngDataUrl(makePng(320, 180, () => [20, 80, 220, 255]))
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "first answer please" },
      { role: "assistant", content: "READY-FOR-IMAGE" },
      { role: "user", content: [{ type: "text", text: "what color is this?" }, { type: "image_url", image_url: { url: image, detail: "high" } }] },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("I SEE THE BLUE TEST IMAGE")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    const followTurn = fake.state.turnBodies[1]
    expect(followTurn.conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(followTurn.message.type).toBe("user")
    expect(followTurn.message.content[0]).toEqual({ type: "text", text: "what color is this?" })
    expect(followTurn.message.content[1]).toEqual({ type: "image_url", imageUrl: { url: image, detail: "high" } })
    expect(followTurn.messages).toBeUndefined()
  })

  test("changed prior assistant text does not reuse the completed conversation; falls back to a fresh round", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "changed-1", finished: true, content: [text("ORIGINAL-ANSWER")] })],
      [nativeFrame({ id: "changed-2", finished: true, content: [text("SAFE-NEW-ROUND")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "first" }] })
    expect((await first.json()).choices[0].message.content).toBe("ORIGINAL-ANSWER")
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "first" },
      { role: "assistant", content: "EDITED-OR-STALE-ANSWER" },
      { role: "user", content: "second" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("SAFE-NEW-ROUND")
    expect(fake.state.rounds).toBe(2)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.roundBodies).toHaveLength(2)
    expect(fake.state.roundBodies[1].conversationId).not.toBe(fake.state.roundBodies[0].conversationId)
    expect(fake.state.roundBodies[1].messages.map((m) => m.type)).toEqual(["user", "assistant", "user"])
  })

  test("two concurrent copies of the next user task cannot both claim the completed conversation", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "race-base", finished: true, content: [text("RACE-BASE")] })],
      [nativeFrame({ id: "race-same-turn", finished: true, content: [text("SAME-TURN-OK")] })],
      [nativeFrame({ id: "race-new-round", finished: true, content: [text("NEW-ROUND-OK")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "race first" }] })
    expect((await first.json()).choices[0].message.content).toBe("RACE-BASE")
    const nextHistory = [
      { role: "user", content: "race first" },
      { role: "assistant", content: "RACE-BASE" },
      { role: "user", content: "same concurrent follow-up" },
    ]
    const results = await Promise.all([
      chat(loader, { tools: nativeTools, messages: nextHistory }),
      chat(loader, { tools: nativeTools, messages: nextHistory }),
    ])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    const texts = (await Promise.all(results.map((r) => r.json()))).map((b) => b.choices[0].message.content).sort()
    expect(texts).toEqual(["NEW-ROUND-OK", "SAME-TURN-OK"].sort())
    // Exactly one request continues the original conversation with /turn;
    // the other safely starts one fresh round instead of double-continuing.
    expect(fake.state.rounds).toBe(2)
    expect(fake.state.events).toBe(2)
    expect(fake.state.turns).toBe(3)
    expect(fake.state.roundBodies).toHaveLength(2)
    const original = fake.state.roundBodies[0].conversationId
    const fresh = fake.state.roundBodies[1].conversationId
    expect(fresh).not.toBe(original)
    expect(fake.state.turnBodies.filter((b) => b.conversationId === original)).toHaveLength(2)
    expect(fake.state.turnBodies.filter((b) => b.conversationId === fresh)).toHaveLength(1)
    expect(fake.state.turnBodies.filter((b) => b.message?.content?.[0]?.text === "same concurrent follow-up")).toHaveLength(2)
  })

  test("equivalent JSON whitespace/key order in replayed tool arguments still continues the pending call", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "args-format-original", finished: true, content: [use("args-format-call", "pwsh", '{"command":"pwd","timeout":123}')] })],
      [nativeFrame({ id: "args-format-final", finished: true, content: [text("FORMATTED-ARGS-CONTINUATION-OK")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "formatted replay" }] })
    expect((await first.json()).choices[0].message.tool_calls[0].id).toBe("args-format-call")
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "formatted replay" },
      { role: "assistant", content: null, tool_calls: [{ id: "args-format-call", type: "function", function: { name: "pwsh", arguments: '{\n  "timeout": 123,\n  "command": "pwd"\n}' } }] },
      { role: "tool", tool_call_id: "args-format-call", name: "pwsh", content: "/work" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("FORMATTED-ARGS-CONTINUATION-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.turnBodies[1].message.type).toBe("tool")
    expect(fake.state.turnBodies[1].conversationId).toBe(fake.state.roundBodies[0].conversationId)
  })

  test("pending continuation is rejected if the assistant replay changes original tool-call arguments", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "args-orig", finished: true, content: [use("args-call", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "args-fallback", finished: true, content: [text("FRESH-AFTER-ARG-TAMPER")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "no tamper" }] })
    expect((await first.json()).choices[0].message.tool_calls[0].id).toBe("args-call")
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "no tamper" },
      { role: "assistant", content: null, tool_calls: [{ id: "args-call", type: "function", function: { name: "pwsh", arguments: '{"command":"whoami"}' } }] },
      { role: "tool", tool_call_id: "args-call", name: "pwsh", content: "REAL-RESULT" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("FRESH-AFTER-ARG-TAMPER")
    expect(fake.state.rounds).toBe(2)
    expect(fake.state.turnBodies.filter((b) => b.action !== "summary_stream")).toHaveLength(2)
    expect(fake.state.roundBodies[1].messages.map((m) => m.type)).toEqual(["user", "assistant", "tool", "user"])
    expect(fake.state.roundBodies[1].messages[1].content.find((b) => b.type === "tool_use").toolParams).toBe('{"command":"whoami"}')
  })

  test("duplicate history call ids cannot bypass one-to-one pending call argument binding", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "dup-orig", finished: true, content: [use("dup-a", "pwsh", '{"command":"pwd"}'), use("dup-b", "read", '{"file_path":"b.txt"}')] })],
      [nativeFrame({ id: "dup-fallback", finished: true, content: [text("FRESH-AFTER-DUPLICATE-IDS")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "two calls" }] })
    expect((await first.json()).choices[0].message.tool_calls.map((c) => c.id)).toEqual(["dup-a", "dup-b"])
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "two calls" },
      { role: "assistant", content: null, tool_calls: [
        { id: "dup-a", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } },
        { id: "dup-a", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } },
      ] },
      { role: "tool", tool_call_id: "dup-a", name: "pwsh", content: "/a" },
      { role: "tool", tool_call_id: "dup-b", name: "read", content: "B" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("FRESH-AFTER-DUPLICATE-IDS")
    expect(fake.state.rounds).toBe(2)
    expect(fake.state.turnBodies.filter((b) => b.action !== "summary_stream")).toHaveLength(2)
  })

  test("continuation is rejected for the same tool names when their full schema changed", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "schema-orig", finished: true, content: [use("schema-call", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "schema-fallback", finished: true, content: [text("FRESH-AFTER-SCHEMA-CHANGE")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "schema one" }] })
    expect(first.status).toBe(200)
    const changedTools = nativeTools.map((t) => t.function.name === "pwsh"
      ? { ...t, function: { ...t.function, description: "changed shell semantics", parameters: { type: "object", properties: { command: { type: "string" }, timeout: { type: "number" } }, required: ["command"] } } }
      : t)
    const second = await chat(loader, { tools: changedTools, messages: [
      { role: "user", content: "schema one" },
      { role: "assistant", content: null, tool_calls: [{ id: "schema-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "schema-call", name: "pwsh", content: "/old-schema" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("FRESH-AFTER-SCHEMA-CHANGE")
    expect(fake.state.rounds).toBe(2)
    const newRound = fake.state.roundBodies[1]
    const newTurn = fake.state.turnBodies.find((b) => b.conversationId === newRound.conversationId)
    expect(newTurn.toolConfigs.find((t) => t.name === "pwsh").description).toBe("changed shell semantics")
    expect(fake.state.turnBodies.filter((b) => b.action !== "summary_stream")).toHaveLength(2)
  })

  test("cancelling a native SSE consumer aborts upstream work and discards, never settles, the session", async () => {
    const state = new NativeConversation({ idFactory: () => crypto.randomUUID() })
    state.beginRound({ messages: [{ role: "user", content: "cancel native" }], tools: nativeTools, modelType: 77 })
    let aborted = false, discarded = 0, rejectRead
    const opened = {
      state, session: { sentinel: true }, store: { discard(value) { expect(value).toBe(opened); discarded += 1 } },
      abort() { aborted = true; rejectRead(new Error("native downstream cancelled")) },
      transport: { readTurn() { return new Promise((resolve, reject) => { rejectRead = reject }) } },
    }
    const res = I.nativeToolStreamingResponse({ id: "cancel-meta", created: 1, model: "longcat-2.0" }, opened)
    const reader = res.body.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain('"role":"assistant"')
    await reader.cancel("client went away")
    expect(aborted).toBe(true)
    expect(discarded).toBeGreaterThanOrEqual(1)
    expect(state.phase).toBe("cancelled")
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(discarded).toBeGreaterThanOrEqual(1)
    expect(state.phase).toBe("cancelled")
  })

  test("official context threshold runs summary_stream, continues the SAME tool conversation, and re-arms after another tool call", async () => {
    const loader = await loaderFor()
    const nearLimit = { contextWindowTokens: 204800, maxOutputTokens: 32768, maxTokens: 184800, compactThresholdTokens: 171800, totalUsageTokens: 171800 }
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "ctx-tool-1", finished: true, content: [use("ctx-tool-call", "pwsh", '{"command":"pwd"}')] }, { contextInfo: nearLimit })],
      [nativeFrame({ id: "ctx-tool-2", finished: true, content: [use("ctx-tool-call-2", "read", '{"file_path":"/work/next.txt"}')] })],
      [nativeFrame({ id: "ctx-tool-3", finished: true, content: [text("RENEWED-AFTER-TOOL")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "old work" }] })
    expect((await first.json()).choices[0].message.tool_calls[0].id).toBe("ctx-tool-call")
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "old work" },
      { role: "assistant", content: null, tool_calls: [{ id: "ctx-tool-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "ctx-tool-call", name: "pwsh", content: "/work" },
    ] })
    expect(second.status).toBe(200)
    const secondBody = await second.json()
    expect(secondBody.choices[0].finish_reason).toBe("tool_calls")
    expect(secondBody.choices[0].message.tool_calls[0].id).toBe("ctx-tool-call-2")
    const third = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "old work" },
      { role: "assistant", content: null, tool_calls: [{ id: "ctx-tool-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "ctx-tool-call", name: "pwsh", content: "/work" },
      { role: "assistant", content: null, tool_calls: secondBody.choices[0].message.tool_calls },
      { role: "tool", tool_call_id: "ctx-tool-call-2", name: "read", content: "NEXT-FILE-CONTENT" },
    ] })
    expect(third.status).toBe(200)
    expect((await third.json()).choices[0].message.content).toBe("RENEWED-AFTER-TOOL")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.summaryCalls).toBe(1)
    expect(fake.state.turns).toBe(4) // initial + summary + continued tool turn + re-armed tool turn
    expect(fake.state.roundBodies).toHaveLength(1)
    expect(fake.state.turnBodies[1].action).toBe("summary_stream")
    expect(fake.state.turnBodies[1].conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(fake.state.turnBodies[1].message).toBeUndefined()
    expect(fake.state.turnBodies[1].toolVersion).toBe("2.0.2")
    expect(fake.state.turnBodies[2].action).toBe("turn")
    expect(fake.state.turnBodies[2].message.type).toBe("tool")
    expect(fake.state.turnBodies[2].message.content[0].toolCallId).toBe("ctx-tool-call")
    expect(fake.state.turnBodies[2].conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(fake.state.turnBodies[3].action).toBe("turn")
    expect(fake.state.turnBodies[3].message.type).toBe("tool")
    expect(fake.state.turnBodies[3].message.content[0]).toMatchObject({ toolCallId: "ctx-tool-call-2", toolName: "read", toolResult: "NEXT-FILE-CONTENT" })
    expect(fake.state.turnBodies[3].conversationId).toBe(fake.state.roundBodies[0].conversationId)
  })

  test("official context threshold summarizes before continuing SAME conversation for next new user task", async () => {
    const loader = await loaderFor()
    const nearLimit = { totalUsageTokens: 180000, contextWindowTokens: 204800, maxOutputTokens: 32768 }
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "ctx-final-1", finished: true, content: [text("FIRST-NEAR-LIMIT")] }, { contextInfo: nearLimit })],
      [nativeFrame({ id: "ctx-final-2", finished: true, content: [text("RENEWED-NEXT-USER")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "near-limit question" }] })
    expect((await first.json()).choices[0].message.content).toBe("FIRST-NEAR-LIMIT")
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "near-limit question" },
      { role: "assistant", content: "FIRST-NEAR-LIMIT" },
      { role: "user", content: "next task needs fresh context" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("RENEWED-NEXT-USER")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.summaryCalls).toBe(1)
    expect(fake.state.turns).toBe(3)
    expect(fake.state.roundBodies).toHaveLength(1)
    expect(fake.state.turnBodies[1].action).toBe("summary_stream")
    expect(fake.state.turnBodies[2].action).toBe("turn")
    expect(fake.state.turnBodies[2].message).toMatchObject({ type: "user", content: [{ type: "text", text: "next task needs fresh context" }] })
    expect(fake.state.turnBodies.every((b) => b.conversationId === fake.state.roundBodies[0].conversationId)).toBe(true)
  })

  test("summary_stream failure keeps the official same-conversation fall-through instead of replaying history", async () => {
    const loader = await loaderFor()
    const nearLimit = { contextWindowTokens: 204800, maxOutputTokens: 32768, totalUsageTokens: 180000 }
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "sumfail-1", finished: true, content: [text("FIRST")] }, { contextInfo: nearLimit })],
      [nativeFrame({ id: "sumfail-2", finished: true, content: [text("FRESH-AFTER-SUMMARY-FAIL")] })],
    ]
    fake.state.summaryResponses = [[{ error: { code: 500, message: "summary failed" } }]]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "first" }] })
    expect((await first.json()).choices[0].message.content).toBe("FIRST")
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "first" }, { role: "assistant", content: "FIRST" }, { role: "user", content: "must survive" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("FRESH-AFTER-SUMMARY-FAIL")
    expect(fake.state.summaryCalls).toBe(1)
    // Official auto-compact falls through to the next turn on the SAME
    // conversation; no fresh round and no full-history replay.
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.roundBodies).toHaveLength(1)
    expect(fake.state.turnBodies).toHaveLength(3)
    expect(fake.state.turnBodies.at(-1).action).toBe("turn")
    expect(fake.state.turnBodies.at(-1).conversationId).toBe(fake.state.roundBodies[0].conversationId)
    expect(fake.state.turnBodies.at(-1).message).toMatchObject({ type: "user", content: [{ type: "text", text: "must survive" }] })
  })

  test("a compacted conversation rebuilds a fallback round from [summary, ...tail] instead of the stale transcript", async () => {
    const loader = await loaderFor()
    const nearLimit = { contextWindowTokens: 204800, maxOutputTokens: 32768, totalUsageTokens: 180000 }
    const relaxed = { contextWindowTokens: 204800, maxOutputTokens: 32768, totalUsageTokens: 12000 }
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "compact-1", finished: true, content: [text("FIRST")] }, { contextInfo: nearLimit })],
      [nativeFrame({ id: "compact-2", finished: true, content: [text("SECOND")] }, { contextInfo: relaxed })],
      [nativeFrame({ id: "compact-3", finished: true, content: [text("THIRD")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "first task" }] })
    expect((await first.json()).choices[0].message.content).toBe("FIRST")
    const second = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "first task" }, { role: "assistant", content: "FIRST" }, { role: "user", content: "second task" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("SECOND")
    expect(fake.state.summaryCalls).toBe(1)
    expect(fake.state.rounds).toBe(1)
    // An edited replay no longer matches the completed conversation, forcing
    // the full-history fallback path. The official post-compact transcript
    // `[summaryMessage, ...retained]` must be reused instead of re-uploading
    // the stale pre-compaction history.
    const third = await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "first task" }, { role: "assistant", content: "FIRST" }, { role: "user", content: "second task" },
      { role: "assistant", content: "SECOND (edited)" }, { role: "user", content: "task after edited replay" },
    ] })
    expect(third.status).toBe(200)
    expect((await third.json()).choices[0].message.content).toBe("THIRD")
    expect(fake.state.rounds).toBe(2)
    expect(fake.state.roundBodies[1].conversationId).not.toBe(fake.state.roundBodies[0].conversationId)
    const rebuilt = fake.state.roundBodies[1].messages
    expect(rebuilt[0].type).toBe("user")
    expect(rebuilt[0].content[0].text).toBe("Compacted conversation summary")
    expect(rebuilt.map((m) => m.type)).toEqual(["user", "assistant", "user"])
    expect(JSON.stringify(rebuilt)).not.toContain("first task")
    expect(JSON.stringify(rebuilt)).not.toContain("FIRST")
  })

  test("an equivalent replay with reordered keys still continues the same conversation", async () => {
    const loader = await loaderFor()
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "fp-1", finished: true, content: [text("FINGERPRINT-ANSWER")] })],
      [nativeFrame({ id: "fp-2", finished: true, content: [text("REORDERED-NEXT")] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "fingerprint task" }] })
    expect((await first.json()).choices[0].message.content).toBe("FINGERPRINT-ANSWER")
    // Same logical history, different object key order — a client that
    // re-serializes between turns must not lose its live conversation.
    const second = await chat(loader, { tools: nativeTools, messages: [
      { content: "fingerprint task", role: "user" },
      { content: "FINGERPRINT-ANSWER", role: "assistant" },
      { content: "next task", role: "user" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("REORDERED-NEXT")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turnBodies.at(-1).message).toMatchObject({ type: "user", content: [{ type: "text", text: "next task" }] })
  })

  test("a fingerprint stored by an older worker (raw JSON hash) still matches after upgrade", async () => {
    const sha = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("")
    const store = I.createNativeSessionStore()
    const state = new NativeConversation({})
    state.beginRound({ messages: [{ role: "user", content: "legacy task" }], tools: nativeTools, modelType: 77 })
    state.observeSnapshot({ id: "legacy-a", finished: true, content: [text("LEGACY-FIRST")] })
    const settled = state.settleTurn({ doneObserved: true, eofObserved: true })
    const session = store.create(state, "token-hash", "tool-hash")
    store.settle({ session, state, clientHash: "placeholder", clientLength: 1 }, { ...settled, calls: [] })
    // State written before the canonical-fingerprint change stored the raw hash.
    session.clientLength = 1
    session.clientHash = await sha(JSON.stringify([{ role: "user", content: "legacy task" }]))
    const claimed = await store.claimNextUser([
      { role: "user", content: "legacy task" },
      { role: "assistant", content: "LEGACY-FIRST" },
      { role: "user", content: "next task" },
    ], { tokenHash: "token-hash", modelType: 77, toolNames: ["pwsh", "read"], toolHash: "tool-hash" })
    expect(claimed?.state).toBe(state)
  })

  test("client cancellation during summary_stream does not launch a fallback round for an already-gone request", async () => {
    const loader = await loaderFor()
    const nearLimit = { contextWindowTokens: 204800, maxOutputTokens: 32768, totalUsageTokens: 180000 }
    fake.state.turnFramesQueue = [[nativeFrame({ id: "abort-base", finished: true, content: [text("ABORT-BASE")] }, { contextInfo: nearLimit })]]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "abort base" }] })
    expect((await first.json()).choices[0].message.content).toBe("ABORT-BASE")
    fake.state.summaryDelayMs = 250
    const controller = new AbortController()
    const pending = loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST", signal: controller.signal,
      body: JSON.stringify({ model: "longcat-2.0", stream: false, tools: nativeTools, messages: [
        { role: "user", content: "abort base" }, { role: "assistant", content: "ABORT-BASE" }, { role: "user", content: "will cancel during summary" },
      ] }),
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    controller.abort()
    const cancelled = await pending
    expect(cancelled.status).not.toBe(200)
    // Let the fake delayed handler finish writing before the next test resets it.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(fake.state.summaryCalls).toBe(1)
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.roundBodies).toHaveLength(1)
    expect(fake.state.events).toBe(1)
  })

  test("pending tools and then a completed answer survive plugin/worker recreation through the atomic state file", async () => {
    const dir = path.join(tmp, "persisted-native-plugin")
    const file = path.join(dir, ".catpaw-native-sessions.json")
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "persist-1", finished: true, content: [use("persist-call", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "persist-2", finished: true, content: [text("RESTART-CONTINUED")] })],
      [nativeFrame({ id: "persist-3", finished: true, content: [text("RESTART-NEW-USER")] })],
    ]
    const plugin1 = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
    const first = await chat(await plugin1.auth.loader(getAuth), { tools: nativeTools, messages: [{ role: "user", content: "persistent task" }] })
    expect((await first.json()).choices[0].message.tool_calls[0].id).toBe("persist-call")
    expect(fs.existsSync(file)).toBe(true)
    const savedPending = JSON.parse(fs.readFileSync(file, "utf8"))
    expect(savedPending.version).toBe(1)
    expect(savedPending.sessions).toHaveLength(1)
    expect(savedPending.sessions[0].stateData.phase).toBe("awaiting_tools")
    expect(savedPending.sessions[0].tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(savedPending.sessions[0].tokenHash).not.toBe(fake.state.token)
    expect(JSON.stringify(savedPending)).not.toContain(fake.state.token)
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600)

    // A brand-new plugin object simulates a worker/process restart. It must
    // rehydrate the pending NativeConversation and continue without a round.
    plugin1.closeNativeSessions() // graceful previous-owner exit releases the single-writer lease
    const plugin2 = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
    const history = [
      { role: "user", content: "persistent task" },
      { role: "assistant", content: null, tool_calls: [{ id: "persist-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "persist-call", name: "pwsh", content: "/persisted" },
    ]
    const second = await chat(await plugin2.auth.loader(getAuth), { tools: nativeTools, messages: history })
    expect((await second.json()).choices[0].message.content).toBe("RESTART-CONTINUED")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.events).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.turnBodies[1].message.content[0].toolCallId).toBe("persist-call")
    expect(fake.state.turnBodies[1].conversationId).toBe(fake.state.roundBodies[0].conversationId)
    const savedComplete = JSON.parse(fs.readFileSync(file, "utf8"))
    expect(savedComplete.sessions).toHaveLength(1)
    expect(savedComplete.sessions[0].completed).toBe(true)
    expect(savedComplete.sessions[0].finalText).toBe("RESTART-CONTINUED")

    plugin2.closeNativeSessions()
    const plugin3 = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
    const third = await chat(await plugin3.auth.loader(getAuth), { tools: nativeTools, messages: [
      ...history,
      { role: "assistant", content: "RESTART-CONTINUED" },
      { role: "user", content: "new request after restart" },
    ] })
    expect((await third.json()).choices[0].message.content).toBe("RESTART-NEW-USER")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(3)
    expect(fake.state.turnBodies[2].message).toMatchObject({ type: "user", content: [{ type: "text", text: "new request after restart" }] })
    expect(fake.state.turnBodies[2].conversationId).toBe(fake.state.roundBodies[0].conversationId)
    plugin3.closeNativeSessions()
  })

  test("persistNativeSessions:false disables disk state even when a data directory is present", async () => {
    const dir = path.join(tmp, "persistence-opted-out")
    fake.state.turnFramesQueue = [[nativeFrame({ id: "optout-1", finished: true, content: [text("OPT-OUT-OK")] })]]
    const plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true, persistNativeSessions: false })
    const res = await chat(await plugin.auth.loader(getAuth), { tools: nativeTools, messages: [{ role: "user", content: "do not persist this" }] })
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("OPT-OUT-OK")
    expect(fs.existsSync(path.join(dir, ".catpaw-native-sessions.json"))).toBe(false)
  })

  test("damaged persisted state is ignored safely and expired rehydrated state is not reused", () => {
    const dir = path.join(tmp, "persisted-damaged")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, ".catpaw-native-sessions.json"), "{not valid json")
    const persistence = createNativeSessionPersistence(dir)
    expect(persistence.load()).toEqual([])
    let clock = 5000
    const store = I.createNativeSessionStore({ ttlMs: 100, now: () => clock, persistence })
    const conv = new NativeConversation({ idFactory: () => crypto.randomUUID() })
    conv.beginRound({ messages: [{ role: "user", content: "go" }], tools: nativeTools, modelType: 77 })
    conv.observeSnapshot({ id: "persist-ttl", finished: true, content: [{ type: "text", text: "" }, use("persist-ttl-call", "pwsh", '{"command":"pwd"}')] })
    conv.settleTurn({ doneObserved: true, eofObserved: true })
    const session = store.create(conv, "token-A")
    store.hydrate(NativeConversation)
    store.settle({ session, state: conv }, { calls: conv.pendingCalls.map((c) => ({ id: c.id })) })
    expect(persistence.load()).toHaveLength(1)
    clock = 5300
    const restarted = I.createNativeSessionStore({ ttlMs: 100, now: () => clock, persistence })
    expect(typeof restarted.hydrate).toBe("function")
    restarted.hydrate(NativeConversation)
    expect(restarted.state()).toEqual({ sessions: 0, pendingIds: 0 })
  })

  test("pending tool claim is removed from disk before network continuation, so a crash cannot reuse it twice", () => {
    const dir = path.join(tmp, "persisted-atomic-claim")
    const persistence = createNativeSessionPersistence(dir)
    const store = I.createNativeSessionStore({ persistence })
    store.hydrate(NativeConversation)
    const conv = new NativeConversation({ idFactory: () => crypto.randomUUID() })
    conv.beginRound({ messages: [{ role: "user", content: "claim once" }], tools: nativeTools, modelType: 77 })
    conv.observeSnapshot({ id: "once-msg", finished: true, content: [{ type: "text", text: "" }, use("once-call", "pwsh", '{"command":"pwd"}')] })
    conv.settleTurn({ doneObserved: true, eofObserved: true })
    const session = store.create(conv, "token-A")
    store.settle({ session, state: conv }, { calls: conv.pendingCalls.map((c) => ({ id: c.id })) })
    expect(persistence.load()).toHaveLength(1)
    const history = [
      { role: "user", content: "claim once" },
      { role: "assistant", content: null, tool_calls: [{ id: "once-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "once-call", name: "pwsh", content: "/once" },
    ]
    const claimed = store.claim(history, { tokenHash: "token-A", modelType: 77, toolNames: ["pwsh", "read"] })
    expect(claimed.results).toEqual([{ toolCallId: "once-call", content: "/once" }])
    // The synchronous claim already persisted an empty idle set. A worker
    // killed before the continuation response cannot replay tool results.
    expect(persistence.load()).toEqual([])
    const afterCrash = I.createNativeSessionStore({ persistence })
    afterCrash.hydrate(NativeConversation)
    expect(afterCrash.state()).toEqual({ sessions: 0, pendingIds: 0 })
    expect(afterCrash.claim(history, { tokenHash: "token-A", modelType: 77, toolNames: ["pwsh", "read"] })).toBeNull()
  })

  test("claim detects queued user messages after a pending tool result prefix", () => {
    const store = I.createNativeSessionStore({ now: () => 1000 })
    const conv = new NativeConversation({ idFactory: () => crypto.randomUUID() })
    conv.beginRound({ messages: [{ role: "user", content: "go" }], tools: nativeTools, modelType: 77 })
    conv.observeSnapshot({ id: "queue-store-msg", finished: true, content: [{ type: "text", text: "" }, use("queue-store-call", "pwsh", '{"command":"pwd"}')] })
    expect(conv.settleTurn({ doneObserved: true, eofObserved: true }).status).toBe("tool_calls")
    const session = store.create(conv, "token-A")
    store.settle({ session, state: conv }, { calls: conv.pendingCalls.map((c) => ({ id: c.id })) })
    const queuedOne = { role: "user", content: "also run it again" }
    const queuedTwo = { role: "user", content: [{ type: "text", text: "then explain" }] }
    const history = [
      { role: "user", content: "go" },
      { role: "assistant", content: "", tool_calls: [{ id: "queue-store-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "queue-store-call", name: "pwsh", content: "/w" },
      queuedOne,
      queuedTwo,
    ]
    const scope = { tokenHash: "token-A", modelType: 77, toolNames: ["pwsh", "read"], contextLength: null }
    const claimed = store.claim(history, scope)
    expect(claimed.results).toEqual([{ toolCallId: "queue-store-call", content: "/w" }])
    expect(claimed.queuedUsers).toEqual([queuedOne, queuedTwo])
    expect(store.claim(history, scope)).toBeNull()
  })

  test("context budget mirrors official modern/legacy formulas and fails safe on missing usage", () => {
    expect(nativeContextBudget({ contextWindowTokens: 204800, maxOutputTokens: 32768, totalUsageTokens: 19650 })).toEqual({ tight: false, used: 19650, threshold: 171800 })
    expect(nativeContextBudget({ contextWindowTokens: 100000, maxOutputTokens: 5000, totalUsageTokens: 82001 })).toEqual({ tight: true, used: 82001, threshold: 82000 })
    expect(nativeContextBudget({ maxTokens: 50000, totalUsageTokens: 37000 })).toEqual({ tight: true, used: 37000, threshold: 37000 })
    expect(nativeContextBudget({ compactThresholdTokens: 1000, totalUsageTokens: 999 })).toEqual({ tight: false, used: 999, threshold: 1000 })
    expect(nativeContextBudget({ contextWindowTokens: 204800, maxOutputTokens: 32768 })).toEqual({ tight: false, used: null, threshold: 171800 })
    expect(nativeContextBudget(null)).toEqual({ tight: false, used: null, threshold: null })
  })

  test("colliding pending tool-call ids in two conversations disarm both instead of cross-wiring results", () => {
    const makePending = () => {
      const conv = new NativeConversation({ idFactory: () => crypto.randomUUID() })
      conv.beginRound({ messages: [{ role: "user", content: "work" }], tools: nativeTools, modelType: 77 })
      conv.observeSnapshot({ id: `msg-${crypto.randomUUID()}`, finished: true, content: [{ type: "text", text: "" }, use("same-reused-call-id", "pwsh", '{"command":"pwd"}')] })
      expect(conv.settleTurn({ doneObserved: true, eofObserved: true }).status).toBe("tool_calls")
      return conv
    }
    const store = I.createNativeSessionStore({ now: () => 1000 })
    const convA = makePending(), convB = makePending()
    for (const conv of [convA, convB]) {
      const session = store.create(conv, "token-A")
      store.settle({ session, state: conv }, { calls: conv.pendingCalls.map((c) => ({ id: c.id })) })
    }
    expect(convA.conversationId).not.toBe(convB.conversationId)
    expect(store.state()).toEqual({ sessions: 0, pendingIds: 0 })
    const history = [
      { role: "user", content: "work" },
      { role: "assistant", content: null, tool_calls: [{ id: "same-reused-call-id", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "same-reused-call-id", name: "pwsh", content: "/result" },
    ]
    expect(store.claim(history, { tokenHash: "token-A", modelType: 77, toolNames: ["pwsh", "read"] })).toBeNull()
  })

  test("official summary_stream parser requires finished user summary, retained ids, contextInfo and DONE", () => {
    const s = new NativeSummaryStream()
    s.push(`data: ${JSON.stringify({ message: { type: "user", messageId: "sum-1", finished: false, content: [{ type: "text", text: "Com" }] } })}\n\n`)
    s.push(`data: ${JSON.stringify({ message: { type: "user", messageId: "sum-1", finished: true, content: [{ type: "text", text: "Compacted summary" }] }, retainedMessageIds: ["keep-1", "keep-2"] })}\n\n`)
    s.push(`data: ${JSON.stringify({ contextInfo: { contextWindowTokens: 204800, maxOutputTokens: 32768, totalUsageTokens: 4000 } })}\n\ndata: [DONE]\n\n`)
    const got = s.finish()
    expect(got.retainedMessageIds).toEqual(["keep-1", "keep-2"])
    expect(got.summaryMessage.finished).toBe(true)
    expect(got.summaryMessage.content[0].text).toBe("Compacted summary")
    expect(got.contextInfo).toEqual({ contextWindowTokens: 204800, maxOutputTokens: 32768, totalUsageTokens: 4000 })
    const noDone = new NativeSummaryStream()
    noDone.push(`data: ${JSON.stringify({ message: { type: "user", finished: true, content: [{ type: "text", text: "x" }] } })}\n\n`)
    expect(() => noDone.finish()).toThrow("missing DONE")
    const err = new NativeSummaryStream()
    expect(() => err.push(`data: ${JSON.stringify({ error: { code: 500, message: "summary broke" } })}\n\n`)).toThrow("summary broke")
    // Real summary_stream during an awaiting-tools turn can return null holes;
    // official schema is array(string|nullish) with non-empty strings retained.
    const holes = new NativeSummaryStream()
    holes.push(`data: ${JSON.stringify({ message: { type: "user", finished: true, content: [{ type: "text", text: "Pending-tool summary" }] }, retainedMessageIds: ["keep-1", null, "", null, "keep-2"] })}\n\ndata: ${JSON.stringify({ contextInfo: { contextWindowTokens: 204800, maxOutputTokens: 32768 } })}\n\ndata: [DONE]\n\n`)
    expect(holes.finish().retainedMessageIds).toEqual(["keep-1", "keep-2"])
    const badRetained = new NativeSummaryStream()
    expect(() => badRetained.push(`data: ${JSON.stringify({ message: { type: "user", finished: true, content: [{ type: "text", text: "x" }] }, retainedMessageIds: ["ok", 42] })}\n\n`)).toThrow("strings or nullish holes")
    const regressed = new NativeSummaryStream()
    regressed.push(`data: ${JSON.stringify({ message: { type: "user", finished: false, content: [{ type: "text", text: "FULL TEXT" }] } })}\n\n`)
    expect(() => regressed.push(`data: ${JSON.stringify({ message: { type: "user", finished: false, content: [{ type: "text", text: "FULL" }] } })}\n\n`)).toThrow("summary text regressed")
    const afterFinal = new NativeSummaryStream()
    afterFinal.push(`data: ${JSON.stringify({ message: { type: "user", finished: true, content: [{ type: "text", text: "GOOD" }] }, retainedMessageIds: ["k"] })}\n\n`)
    expect(() => afterFinal.push(`data: ${JSON.stringify({ message: { type: "user", finished: false, content: [{ type: "text", text: "GOOD more" }] } })}\n\n`)).toThrow("after the finished summary")
    const rewritten = new NativeSummaryStream()
    rewritten.push(`data: ${JSON.stringify({ message: { type: "user", messageId: "sum-same", finished: true, content: [{ type: "text", text: "RAW ANALYSIS LONG" }] } })}\n\n`)
    rewritten.push(`data: ${JSON.stringify({ message: { type: "user", messageId: "sum-same", finished: true, content: [{ type: "text", text: "Final continuation summary" }] }, retainedMessageIds: ["k"] })}\n\n`)
    rewritten.push(`data: ${JSON.stringify({ contextInfo: { contextWindowTokens: 204800, maxOutputTokens: 32768 } })}\n\ndata: [DONE]\n\n`)
    expect(rewritten.finish().summaryMessage.content[0].text).toBe("Final continuation summary")
    const noContext = new NativeSummaryStream()
    noContext.push(`data: ${JSON.stringify({ message: { type: "user", finished: true, content: [{ type: "text", text: "x" }] }, retainedMessageIds: ["k"] })}\n\ndata: [DONE]\n\n`)
    expect(() => noContext.finish()).toThrow("without final contextInfo")
    const noRetained = new NativeSummaryStream()
    noRetained.push(`data: ${JSON.stringify({ message: { type: "user", finished: true, content: [{ type: "text", text: "x" }] } })}\n\ndata: ${JSON.stringify({ contextInfo: { contextWindowTokens: 204800 } })}\n\ndata: [DONE]\n\n`)
    expect(() => noRetained.finish()).toThrow("without retainedMessageIds")
  })

  test("session store scopes by token/model/tools, consumes atomically and expires", () => {
    let clock = 1000
    const store = I.createNativeSessionStore({ ttlMs: 100, now: () => clock })
    const conv = new NativeConversation({ idFactory: () => crypto.randomUUID() })
    conv.beginRound({ messages: [{ role: "user", content: "go" }], tools: nativeTools, modelType: 77 })
    conv.observeSnapshot({ id: "scope-msg", finished: true, content: [{ type: "text", text: "" }, use("scope-c1", "pwsh", '{"command":"pwd"}')] })
    expect(conv.settleTurn({ doneObserved: true, eofObserved: true }).status).toBe("tool_calls")
    const session = store.create(conv, "token-A")
    store.settle({ session, state: conv }, { calls: conv.pendingCalls.map((c) => ({ id: c.id })) })
    const history = [
      { role: "user", content: "go" },
      { role: "assistant", content: "", tool_calls: [{ id: "scope-c1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "scope-c1", name: "pwsh", content: "/w" },
    ]
    const scope = { tokenHash: "token-A", modelType: 77, toolNames: ["pwsh", "read"] }
    expect(store.claim(history, { ...scope, tokenHash: "token-B" })).toBeNull()
    expect(store.claim(history, { ...scope, modelType: 120 })).toBeNull()
    expect(store.claim(history, { ...scope, toolNames: ["pwsh", "other"] })).toBeNull()
    expect(store.claim(history, scope).results).toEqual([{ toolCallId: "scope-c1", content: "/w" }])
    expect(store.claim(history, scope)).toBeNull() // atomic consume: concurrent second request cannot reuse it
    clock = 1200
    expect(store.state()).toEqual({ sessions: 0, pendingIds: 0 })
  })
})

describe("local rewrite: native-first pruning with many small task groups", () => {
  test("prunes thousands of old groups via bounded dry serializations, retaining newest group and marker", () => {
    const messages = []
    for (let i = 0; i < 2500; i++) {
      messages.push({ role: "user", content: `TASK-${i} ` + "u".repeat(700) })
      messages.push({ role: "assistant", content: `ANSWER-${i} ` + "a".repeat(700) })
    }
    messages.push({ role: "user", content: "LATEST-TASK-MUST-STAY" })
    const started = performance.now()
    const built = buildNativeRound({ conversationId: crypto.randomUUID(), turnRequestId: crypto.randomUUID(), messages, tools: [], modelType: 77 })
    const elapsed = performance.now() - started
    expect(built.omittedGroups).toBeGreaterThan(1000)
    const serialized = JSON.stringify(built.roundBody)
    expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(1_000_000)
    expect(serialized).toContain("LATEST-TASK-MUST-STAY")
    expect(serialized).not.toContain("TASK-0 ")
    expect(serialized).toContain("Earlier conversation history omitted")
    // Binary search should be roughly O(log n) serializations. This bound is
    // deliberately loose for slow CI but rejects the previous per-group rescan.
    expect(elapsed).toBeLessThan(5000)
  })
})

describe("local rewrite: single-writer persistence lease", () => {
  test("a live other process owning the directory disables disk persistence; dead-owner lock is recovered", async () => {
    const dir = path.join(tmp, "persistence-other-process")
    fs.mkdirSync(dir, { recursive: true })
    const lockFile = path.join(dir, ".catpaw-native-sessions.lock")
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { stdio: "ignore" })
    try {
      expect(Number.isInteger(child.pid)).toBe(true)
      fs.writeFileSync(lockFile, JSON.stringify({ pid: child.pid, token: "other-process-owner", createdAt: Date.now() }), { mode: 0o600 })
      expect(createNativeSessionPersistence(dir)).toBeNull()
      fake.state.turnFramesQueue = [[nativeFrame({ id: "locked-1", finished: true, content: [text("LOCKED-MEMORY-ONLY")] })]]
      const plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
      const res = await chat(await plugin.auth.loader(getAuth), { tools: nativeTools, messages: [{ role: "user", content: "memory only" }] })
      expect((await res.json()).choices[0].message.content).toBe("LOCKED-MEMORY-ONLY")
      expect(fs.existsSync(path.join(dir, ".catpaw-native-sessions.json"))).toBe(false)
      expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).token).toBe("other-process-owner")
      plugin.closeNativeSessions()
    } finally {
      if (child.exitCode === null) {
        await new Promise((resolve) => { child.once("exit", resolve); child.kill() })
      }
    }
    const recovered = createNativeSessionPersistence(dir)
    expect(recovered).not.toBeNull()
    expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).pid).toBe(process.pid)
    recovered.release()
    expect(fs.existsSync(lockFile)).toBe(false)
  })

  test("a second persistence owner in the same process is memory-only until the first releases", () => {
    const dir = path.join(tmp, "persistence-same-process")
    const first = createNativeSessionPersistence(dir)
    expect(first).not.toBeNull()
    if (process.platform !== "win32") expect(fs.statSync(path.join(dir, ".catpaw-native-sessions.lock")).mode & 0o777).toBe(0o600)
    expect(createNativeSessionPersistence(dir)).toBeNull()
    expect(first.release()).toBe(true)
    expect(first.save([])).toBe(false)
    expect(first.load()).toEqual([])
    expect(first.release()).toBe(false)
    const next = createNativeSessionPersistence(dir)
    expect(next).not.toBeNull()
    expect(next.release()).toBe(true)
  })

  test("recent malformed or half-written lock is never stolen; an old corrupt lock is reclaimable", () => {
    const recentDir = path.join(tmp, "persistence-corrupt-recent")
    fs.mkdirSync(recentDir, { recursive: true })
    const recentLock = path.join(recentDir, ".catpaw-native-sessions.lock")
    fs.writeFileSync(recentLock, "{half")
    expect(createNativeSessionPersistence(recentDir)).toBeNull()
    expect(fs.readFileSync(recentLock, "utf8")).toBe("{half") // a live starter may still be publishing; leave it alone
    const oldDir = path.join(tmp, "persistence-corrupt-old")
    fs.mkdirSync(oldDir, { recursive: true })
    const oldLock = path.join(oldDir, ".catpaw-native-sessions.lock")
    fs.writeFileSync(oldLock, "{half")
    const oldTime = new Date(Date.now() - 30_000)
    fs.utimesSync(oldLock, oldTime, oldTime)
    const recovered = createNativeSessionPersistence(oldDir)
    expect(recovered).not.toBeNull()
    expect(JSON.parse(fs.readFileSync(oldLock, "utf8")).pid).toBe(process.pid)
    recovered.release()
  })

  test("a reclaim guard is never stolen by age; only its owner may replace a stale lock", () => {
    const dir = path.join(tmp, "persistence-reclaim-guard")
    fs.mkdirSync(dir, { recursive: true })
    const lockFile = path.join(dir, ".catpaw-native-sessions.lock")
    const guard = path.join(dir, ".catpaw-native-sessions.reclaim.d")
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 2147483646, token: "dead-owner", createdAt: Date.now() - 1000 }))
    fs.mkdirSync(guard)
    const longAgo = new Date(Date.now() - 60_000)
    fs.utimesSync(guard, longAgo, longAgo)
    expect(createNativeSessionPersistence(dir)).toBeNull()
    expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).token).toBe("dead-owner")
    fs.rmdirSync(guard)
    const recovered = createNativeSessionPersistence(dir)
    expect(recovered).not.toBeNull()
    expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).pid).toBe(process.pid)
    recovered.release()
  })
})

describe("local rewrite: official native context length tiers", () => {
  const tier = (context) => ({ modelParams: { declarativeParams: { context } } })
  const tieredTools = nativeTools

  test("omitting the option preserves the historical wire shape without requestContext", async () => {
    const oldEnv = process.env.CATPAW_NATIVE_CONTEXT_LENGTH
    delete process.env.CATPAW_NATIVE_CONTEXT_LENGTH
    try {
      fake.state.turnFramesQueue = [[nativeFrame({ id: "tier-default", finished: true, content: [text("TIER-DEFAULT-OK")] })]]
      const loader = await loaderFor()
      const res = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "default tier" }] })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].message.content).toBe("TIER-DEFAULT-OK")
      expect(fake.state.roundBodies[0].requestContext).toBeUndefined()
      expect(fake.state.turnBodies[0].requestContext).toBeUndefined()
    } finally {
      if (oldEnv === undefined) delete process.env.CATPAW_NATIVE_CONTEXT_LENGTH
      else process.env.CATPAW_NATIVE_CONTEXT_LENGTH = oldEnv
    }
  })

  test("an explicit default/off plugin option wins over the environment override", async () => {
    const oldEnv = process.env.CATPAW_NATIVE_CONTEXT_LENGTH
    process.env.CATPAW_NATIVE_CONTEXT_LENGTH = "1M"
    try {
      fake.state.turnFramesQueue = [[nativeFrame({ id: "tier-explicit-default", finished: true, content: [text("TIER-EXPLICIT-DEFAULT-OK")] })]]
      const loader = await loaderFor({ nativeTools: true, nativeContextLength: "default" })
      const res = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "explicit default tier" }] })
      expect(res.status).toBe(200)
      expect(fake.state.roundBodies[0].requestContext).toBeUndefined()
      expect(fake.state.turnBodies[0].requestContext).toBeUndefined()
    } finally {
      if (oldEnv === undefined) delete process.env.CATPAW_NATIVE_CONTEXT_LENGTH
      else process.env.CATPAW_NATIVE_CONTEXT_LENGTH = oldEnv
    }
  })

  test("explicit 500K sends the official requestContext field on round, tool turn and all continuation turns", async () => {


    const loader = await loaderFor({ nativeTools: true, nativeContextLength: "500KB" })
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "tier-tool", finished: true, content: [use("tier-call", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "tier-final", finished: true, content: [text("TIER-500K-CONTINUED")] })],
    ]
    const first = await chat(loader, { tools: tieredTools, messages: [{ role: "user", content: "tier tool task" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.tool_calls[0].id).toBe("tier-call")
    const second = await chat(loader, { tools: tieredTools, messages: [
      { role: "user", content: "tier tool task" },
      { role: "assistant", content: null, tool_calls: [{ id: "tier-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "tier-call", name: "pwsh", content: "/work" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("TIER-500K-CONTINUED")
    expect(fake.state.roundBodies).toHaveLength(1)
    expect(fake.state.turnBodies).toHaveLength(2)
    expect(fake.state.roundBodies[0].requestContext).toEqual(tier("512000"))
    expect(fake.state.turnBodies.every((b) => JSON.stringify(b.requestContext) === JSON.stringify(tier("512000")))).toBe(true)
    expect(fake.state.roundBodies[0].messages).toHaveLength(1)
  })


  test("invalid tier names fail loudly instead of silently staying at the minimum default", async () => {
    await expect(CatPawAuthPlugin({ client: {} }, { nativeTools: true, nativeContextLength: "600K" })).rejects.toThrow(/unsupported nativeContextLength/)
    await expect(CatPawAuthPlugin({ client: {} }, { nativeTools: true, nativeContextLength: "1.5M" })).rejects.toThrow(/unsupported nativeContextLength/)
  })

  test("a live session follows an operator context-tier change instead of being discarded", () => {
    const store = I.createNativeSessionStore()
    const state = new NativeConversation({ contextLength: "512000" })
    const begun = state.beginRound({ messages: [{ role: "user", content: "tier-bound state" }], tools: nativeTools, modelType: 77 })
    state.observeSnapshot({ id: "tier-bound-a", finished: true, content: [use("tier-bound-call", "pwsh", '{"command":"pwd"}')] })
    const settled = state.settleTurn({ doneObserved: true, eofObserved: true })
    expect(settled.status).toBe("tool_calls")
    const session = store.create(state, "token-hash", "tool-hash")
    store.settle({ session, state }, settled)
    session.contextInfo = { contextWindowTokens: 512000, maxOutputTokens: 32768, totalUsageTokens: 1000 }
    const history = [
      { role: "user", content: "tier-bound state" },
      { role: "assistant", content: null, tool_calls: [{ id: "tier-bound-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "tier-bound-call", name: "pwsh", content: "/work" },
    ]
    const identity = { tokenHash: "token-hash", modelType: 77, toolNames: ["pwsh", "read"], toolHash: "tool-hash" }
    // The official client keeps one conversation alive across menu tier
    // changes; the server reports the new budget in contextInfo afterwards.
    const claimed = store.claim(history, { ...identity, contextLength: "1024000" })
    expect(claimed?.state).toBe(state)
    expect(state.contextLength).toBe("1024000")
    expect(session.contextInfo).toBeNull()
    expect(begun.roundBody.requestContext).toEqual(tier("512000"))
    expect(begun.turnBody.requestContext).toEqual(tier("512000"))
  })

})

describe("local rewrite: official resume-data recovery after local state loss", () => {
  const opts = { nativeTools: true, nativeContextLength: "1M" }

  test("pending tool conversation is recovered with official resume-data and continues the same conversation by /turn", async () => {
    const dir = path.join(tmp, "resume-pending-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const pluginA = await CatPawAuthPlugin({ client: {}, directory: dir }, opts)
    const loaderA = await pluginA.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "resume-a", finished: true, content: [use("resume-call", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "resume-b", finished: true, content: [text("OFFICIAL-RESUME-PENDING-OK")] })],
    ]
    const first = await chat(loaderA, { tools: nativeTools, messages: [{ role: "user", content: "resume pending task" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.tool_calls[0].id).toBe("resume-call")
    const cid = fake.state.conversations.at(-1).id
    pluginA.closeNativeSessions()
    const file = path.join(dir, ".catpaw-native-sessions.json")
    const saved = JSON.parse(fs.readFileSync(file, "utf8"))
    expect(saved.archive.some((a) => a.conversationId === cid && a.completed === false)).toBe(true)
    saved.sessions = [] // simulate TTL expiry / worker state loss, keep only the durable receipt
    fs.writeFileSync(file, JSON.stringify(saved))
    fake.state.resumeData[cid] = { lastAssistantMessage: { messageId: "resume-native-msg", type: "assistant", content: "", toolCalls: [{ id: "resume-call", name: "pwsh", arguments: '{"command":"pwd"}' }] }, round: 1, conversationStatus: "running", conversationMetadata: {} }
    // The context tier may change while idle. Official resume-data still
    // proves the same conversation; the restored state adopts the new tier.
    const pluginB = await CatPawAuthPlugin({ client: {}, directory: dir }, { ...opts, nativeContextLength: "500K" })
    const loaderB = await pluginB.auth.loader(getAuth)
    const second = await chat(loaderB, { tools: nativeTools, messages: [
      { role: "user", content: "resume pending task" },
      { role: "assistant", content: null, tool_calls: [{ id: "resume-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "resume-call", name: "pwsh", content: "/work" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("OFFICIAL-RESUME-PENDING-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.resumeCalls).toEqual([cid])
    expect(fake.state.turnBodies[1].conversationId).toBe(cid)
    expect(fake.state.turnBodies[1].message.type).toBe("tool")
    const after = JSON.parse(fs.readFileSync(file, "utf8")).sessions.find((s) => s.stateData.conversationId === cid)
    expect(after?.stateData.contextLength).toBe("512000")
    expect(after?.completed).toBe(true)
    pluginB.closeNativeSessions()
  })

  test("completed conversation is recovered with official resume-data and accepts the next user turn without a new round", async () => {
    const dir = path.join(tmp, "resume-completed-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const pluginA = await CatPawAuthPlugin({ client: {}, directory: dir }, opts)
    const loaderA = await pluginA.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "resume-final-a", finished: true, content: [text("RESUME-FINAL-OK")] })],
      [nativeFrame({ id: "resume-final-b", finished: true, content: [text("OFFICIAL-RESUME-COMPLETED-OK")] })],
    ]
    const first = await chat(loaderA, { tools: nativeTools, messages: [{ role: "user", content: "completed task" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.content).toBe("RESUME-FINAL-OK")
    const cid = fake.state.conversations.at(-1).id
    pluginA.closeNativeSessions()
    const file = path.join(dir, ".catpaw-native-sessions.json")
    const saved = JSON.parse(fs.readFileSync(file, "utf8"))
    expect(saved.archive.some((a) => a.conversationId === cid && a.completed === true)).toBe(true)
    saved.sessions = []
    fs.writeFileSync(file, JSON.stringify(saved))
    fake.state.resumeData[cid] = { lastAssistantMessage: { messageId: "resume-native-final", type: "assistant", content: "RESUME-FINAL-OK", toolCalls: [] }, round: 1, conversationStatus: "running", conversationMetadata: {} }
    const pluginB = await CatPawAuthPlugin({ client: {}, directory: dir }, opts)
    const loaderB = await pluginB.auth.loader(getAuth)
    const second = await chat(loaderB, { tools: nativeTools, messages: [
      { role: "user", content: "completed task" },
      { role: "assistant", content: "RESUME-FINAL-OK" },
      { role: "user", content: "next task after resume" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("OFFICIAL-RESUME-COMPLETED-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.resumeCalls).toEqual([cid])
    expect(fake.state.turnBodies[1].conversationId).toBe(cid)
    expect(fake.state.turnBodies[1].message.type).toBe("user")
    pluginB.closeNativeSessions()
  })

  test("revived completed conversation rebuilds system/developer directives from the request", async () => {
    const dir = path.join(tmp, "resume-completed-directives-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const pluginA = await CatPawAuthPlugin({ client: {}, directory: dir }, opts)
    const loaderA = await pluginA.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "resume-dir-a", finished: true, content: [text("RESUME-DIR-A")] })],
      [nativeFrame({ id: "resume-dir-b", finished: true, content: [text("RESUME-DIR-B")] })],
    ]
    const history = [
      { role: "system", content: "SYS_RESUMED_DIRECTIVE" },
      { role: "developer", content: "DEV_RESUMED_DIRECTIVE" },
      { role: "user", content: "directive task" },
    ]
    const first = await chat(loaderA, { tools: nativeTools, messages: history })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.content).toBe("RESUME-DIR-A")
    const cid = fake.state.conversations.at(-1).id
    pluginA.closeNativeSessions()
    const file = path.join(dir, ".catpaw-native-sessions.json")
    const saved = JSON.parse(fs.readFileSync(file, "utf8"))
    saved.sessions = []
    fs.writeFileSync(file, JSON.stringify(saved))
    fake.state.resumeData[cid] = { lastAssistantMessage: { messageId: "resume-dir-final", type: "assistant", content: "RESUME-DIR-A", toolCalls: [] }, round: 1, conversationStatus: "running", conversationMetadata: {} }
    const pluginB = await CatPawAuthPlugin({ client: {}, directory: dir }, opts)
    const loaderB = await pluginB.auth.loader(getAuth)
    const second = await chat(loaderB, { tools: nativeTools, messages: [
      ...history,
      { role: "assistant", content: "RESUME-DIR-A" },
      { role: "user", content: "next task after directive resume" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("RESUME-DIR-B")
    expect(fake.state.resumeCalls).toEqual([cid])
    const turn = fake.state.turnBodies.at(-1)
    expect(turn.conversationId).toBe(cid)
    expect(JSON.stringify(turn.requestContext?.systemPromptContext ?? turn)).toContain("SYS_RESUMED_DIRECTIVE")
    expect(JSON.stringify(turn.requestContext?.rulesMessage ?? turn)).toContain("DEV_RESUMED_DIRECTIVE")
    pluginB.closeNativeSessions()
  })

  test("a live claim that useClaim discards is not revived from archives via resume-data", async () => {
    const dir = path.join(tmp, "discard-live-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, opts)
    const loader = await plugin.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "discard-a", finished: true, content: [use("discard-call", "pwsh", '{"command":"pwd"}')] })],
    ]
    const first = await chat(loader, { tools: nativeTools, messages: [{ role: "user", content: "discard task" }] })
    expect(first.status).toBe(200)
    const cid = fake.state.conversations.at(-1).id
    fake.state.resumeData[cid] = { lastAssistantMessage: { messageId: "discard-msg", type: "assistant", content: "", toolCalls: [{ id: "discard-call", name: "pwsh", arguments: '{"command":"pwd"}' }] }, round: 1, conversationStatus: "running", conversationMetadata: {} }
    const huge = "Z".repeat(1024 * 1024 + 10)
    await chat(loader, { tools: nativeTools, messages: [
      { role: "user", content: "discard task" },
      { role: "assistant", content: null, tool_calls: [{ id: "discard-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "discard-call", name: "pwsh", content: huge },
    ] })
    // The live claim matched but its continuation was rejected (tool result
    // >1MiB) and discarded. It must not revive the just-discarded receipt.
    expect(fake.state.resumeCalls).toEqual([])
    plugin.closeNativeSessions()
  })

  test("session-key catch-up is skipped after a discarded live claim and never drops a tool result", async () => {
    const dir = path.join(tmp, "discard-sessionkey-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, opts)
    const loader = await plugin.auth.loader(getAuth)
    const KEY = "shared-gateway-session-key"
    const chatOn = (body) => loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
      method: "POST", headers: { "x-magpie-session": KEY },
      body: JSON.stringify({ model: "longcat-2.0", stream: false, ...body }),
    })
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "sk-old-a", finished: true, content: [text("OLD-THREAD-ANSWER")] })],
      [nativeFrame({ id: "sk-new-a", finished: true, content: [use("sk-call", "pwsh", '{"command":"pwd"}')] })],
    ]
    const first = await chatOn({ tools: nativeTools, messages: [{ role: "user", content: "old task" }] })
    expect(first.status).toBe(200)
    expect((await first.json()).choices[0].message.content).toBe("OLD-THREAD-ANSWER")
    const cidOld = fake.state.roundBodies[0].conversationId
    const oldTurns = fake.state.turnBodies.filter((b) => b.conversationId === cidOld).length
    // A second conversation under the same gateway session key (a fresh round,
    // because a one-message history cannot continue the completed thread).
    const second = await chatOn({ tools: nativeTools, messages: [{ role: "user", content: "brand new task" }] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.tool_calls[0].id).toBe("sk-call")
    const cidNew = fake.state.roundBodies[1].conversationId
    expect(cidNew).not.toBe(cidOld)
    const huge = "Z".repeat(1024 * 1024 + 10)
    await chatOn({ tools: nativeTools, messages: [
      { role: "user", content: "brand new task" },
      { role: "assistant", content: null, tool_calls: [{ id: "sk-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "sk-call", name: "pwsh", content: huge },
      { role: "user", content: "QUEUED-FOLLOWUP" },
    ] })
    // The live claim matched the NEW conversation but its >1 MiB tool result
    // was rejected and discarded. Catch-up must not route the queued user
    // message to the older completed conversation (and drop the tool result).
    expect(fake.state.turnBodies.filter((b) => b.conversationId === cidOld).length).toBe(oldTurns)
    expect(JSON.stringify(fake.state.turnBodies.filter((b) => b.conversationId === cidOld))).not.toContain("QUEUED-FOLLOWUP")
    expect(fake.state.resumeCalls).toEqual([])
    const saved = JSON.parse(fs.readFileSync(path.join(dir, ".catpaw-native-sessions.json"), "utf8"))
    const oldRow = saved.sessions.find((s) => s.stateData.conversationId === cidOld)
    expect(oldRow?.completed).toBe(true)
    plugin.closeNativeSessions()
  })

  test("claimBySessionCatchup refuses tool-tailed / tool-preceded tails and leaves the session intact", async () => {
    const store = I.createNativeSessionStore()
    const state = { phase: "complete", conversationId: "cid-old", pendingCalls: [], modelType: 77, toolConfigs: [], availableTools: [], contextLength: null, systemPromptContext: "", rulesMessage: "" }
    const session = store.create(state, "tokenHash", "toolHash", "sess-key")
    session.completed = true
    session.clientLength = 1
    session.clientHash = "irrelevant"
    session.finalText = "OLD ANSWER"
    session.expiresAt = Date.now() + 3_600_000
    const scope = { tokenHash: "tokenHash", modelType: 77, toolNames: [], toolHash: "toolHash", toolRawHash: null, contextLength: null, sessionKey: "sess-key", toolState: null }
    const toolTail = [
      { role: "user", content: "task" },
      { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "pwsh", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call-1", content: "huge" },
    ]
    expect(await store.claimBySessionCatchup(toolTail, scope)).toBeNull()
    expect(await store.claimBySessionCatchup([...toolTail, { role: "user", content: "queued" }], scope)).toBeNull()
    expect(session.completed).toBe(true)
    expect(session.state.phase).toBe("complete")
    // A pure trailing user block on top of an assistant answer still catches up.
    const ok = await store.claimBySessionCatchup([
      { role: "user", content: "task" },
      { role: "assistant", content: "OLD ANSWER" },
      { role: "user", content: "next" },
    ], scope)
    expect(ok?.users?.length).toBe(1)
  })

  test("claimBySessionCatchup prefers the substantive thread and ignores tiny auxiliary states sharing the key", async () => {
    const incoming = (count) => {
      const out = [{ role: "user", content: "task" }]
      while (out.length < count - 1) out.push({ role: "assistant", content: "." })
      out.push({ role: "user", content: "next" })
      return out
    }
    const scope = { tokenHash: "tokenHash", modelType: 77, toolNames: [], toolHash: "toolHash", toolRawHash: null, contextLength: null, sessionKey: "sess-key", toolState: null }
    const makeStore = () => {
      const store = I.createNativeSessionStore()
      const add = (cid, clientLength, expiresIn, finalText) => {
        const state = { phase: "complete", conversationId: cid, pendingCalls: [], modelType: 77, toolConfigs: [], availableTools: [], contextLength: null, systemPromptContext: "", rulesMessage: "" }
        const s = store.create(state, "tokenHash", "toolHash", "sess-key")
        s.completed = true
        s.clientLength = clientLength
        s.clientHash = "irrelevant"
        s.finalText = finalText
        s.expiresAt = Date.now() + expiresIn
        return s
      }
      return { store, add }
    }
    // Main thread (long history, slightly older) + a tiny but more recently
    // used auxiliary state under the same gateway session key.
    {
      const { store, add } = makeStore()
      const main = add("cid-main", 200, 1_000_000, "MAIN")
      add("cid-aux", 3, 5_000_000, "tiny")
      const claimed = await store.claimBySessionCatchup(incoming(300), scope)
      expect(claimed?.session).toBe(main)
      expect(claimed?.users).toHaveLength(1)
    }
    // An older, larger completed conversation must not beat the newer, smaller
    // thread created after a client-side compaction rewrote the history.
    {
      const { store, add } = makeStore()
      const oldLarge = add("cid-old-large", 200, 1_000_000, "OLD LARGE")
      const newSmall = add("cid-new-small", 20, 5_000_000, "NEW SMALL")
      const claimed = await store.claimBySessionCatchup(incoming(30), scope)
      expect(oldLarge.clientLength).toBeGreaterThan(newSmall.clientLength)
      expect(claimed?.session).toBe(newSmall)
    }
    // Only the tiny auxiliary state exists, yet the incoming history is huge:
    // it is not that thread, so do not deliver anything to it.
    {
      const { store, add } = makeStore()
      const aux = add("cid-aux", 3, 5_000_000, "tiny")
      expect(await store.claimBySessionCatchup(incoming(300), scope)).toBeNull()
      expect(aux.completed).toBe(true)
      expect(aux.state.phase).toBe("complete")
    }
    // A genuinely short completed thread still catches up a small follow-up.
    {
      const { store, add } = makeStore()
      const short = add("cid-short", 3, 1_000_000, "short answer")
      const claimed = await store.claimBySessionCatchup(incoming(5), scope)
      expect(claimed?.session).toBe(short)
    }
  })

  test("live turn with populated resume-data still claims the live session and keeps its directives", async () => {
    const dir = path.join(tmp, "resume-live-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
    const loader = await plugin.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "live-directive-a", finished: true, content: [use("live-call", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "live-directive-b", finished: true, content: [text("LIVE-DIRECTIVE-OK")] })],
    ]
    const history = [
      { role: "system", content: "SYS_RULES_HERE" },
      { role: "developer", content: "DEV_RULES_HERE" },
      { role: "user", content: "live directive task" },
    ]
    const first = await chat(loader, { tools: nativeTools, messages: history })
    expect(first.status).toBe(200)
    const cid = fake.state.conversations.at(-1).id
    // Even when official resume-data would answer, the live claim must win:
    // no resume-data HTTP call, and the live state's directives stay intact.
    fake.state.resumeData[cid] = { lastAssistantMessage: { messageId: "live-resume-msg", type: "assistant", content: "", toolCalls: [{ id: "live-call", name: "pwsh", arguments: '{"command":"pwd"}' }] }, round: 1, conversationStatus: "running", conversationMetadata: {} }
    const second = await chat(loader, { tools: nativeTools, messages: [
      ...history,
      { role: "assistant", content: null, tool_calls: [{ id: "live-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "live-call", name: "pwsh", content: "/work" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("LIVE-DIRECTIVE-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.resumeCalls).toEqual([])
    const turn = fake.state.turnBodies[1]
    expect(turn.conversationId).toBe(cid)
    expect(JSON.stringify(turn.requestContext?.systemPromptContext ?? turn)).toContain("SYS_RULES_HERE")
    expect(JSON.stringify(turn.requestContext?.rulesMessage ?? turn)).toContain("DEV_RULES_HERE")
    plugin.closeNativeSessions()
  })
  test("live turn with populated resume-data still claims the live session and keeps its directives", async () => {
    const dir = path.join(tmp, "resume-live-" + Date.now())
    fs.mkdirSync(dir, { recursive: true })
    const plugin = await CatPawAuthPlugin({ client: {}, directory: dir }, { nativeTools: true })
    const loader = await plugin.auth.loader(getAuth)
    fake.state.turnFramesQueue = [
      [nativeFrame({ id: "live-directive-a", finished: true, content: [use("live-call", "pwsh", '{"command":"pwd"}')] })],
      [nativeFrame({ id: "live-directive-b", finished: true, content: [text("LIVE-DIRECTIVE-OK")] })],
    ]
    const history = [
      { role: "system", content: "SYS_RULES_HERE" },
      { role: "developer", content: "DEV_RULES_HERE" },
      { role: "user", content: "live directive task" },
    ]
    const first = await chat(loader, { tools: nativeTools, messages: history })
    expect(first.status).toBe(200)
    const cid = fake.state.conversations.at(-1).id
    fake.state.resumeData[cid] = { lastAssistantMessage: { messageId: "live-resume-msg", type: "assistant", content: "", toolCalls: [{ id: "live-call", name: "pwsh", arguments: '{"command":"pwd"}' }] }, round: 1, conversationStatus: "running", conversationMetadata: {} }
    const second = await chat(loader, { tools: nativeTools, messages: [
      ...history,
      { role: "assistant", content: null, tool_calls: [{ id: "live-call", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
      { role: "tool", tool_call_id: "live-call", name: "pwsh", content: "/work" },
    ] })
    expect(second.status).toBe(200)
    expect((await second.json()).choices[0].message.content).toBe("LIVE-DIRECTIVE-OK")
    expect(fake.state.rounds).toBe(1)
    expect(fake.state.turns).toBe(2)
    expect(fake.state.resumeCalls).toEqual([])
    const turn = fake.state.turnBodies[1]
    expect(turn.conversationId).toBe(cid)
    expect(JSON.stringify(turn.requestContext?.systemPromptContext ?? turn)).toContain("SYS_RULES_HERE")
    expect(JSON.stringify(turn.requestContext?.rulesMessage ?? turn)).toContain("DEV_RULES_HERE")
    plugin.closeNativeSessions()
  })

  describe("nativeFallbackBudgets", () => {
    // 妙手边缘网关约 96 秒返回 504：整段重放必须落在延迟安全区。
    test("keeps ordinary requests on the steady-state target", () => {
      expect(nativeFallbackBudgets(0)).toEqual({ historyTargetBytes: null, bodyBudget: null })
      expect(nativeFallbackBudgets(120_000)).toEqual({ historyTargetBytes: null, bodyBudget: null })
      expect(nativeFallbackBudgets(350_000)).toEqual({ historyTargetBytes: null, bodyBudget: null })
      expect(nativeFallbackBudgets(Number.NaN)).toEqual({ historyTargetBytes: null, bodyBudget: null })
    })

    test("caps a large full-history replay below the gateway timeout", () => {
      const mid = nativeFallbackBudgets(535_573)
      expect(mid.historyTargetBytes).toBe(180_000)
      expect(mid.bodyBudget).toBe(260_000)
      const huge = nativeFallbackBudgets(3_572_404)
      expect(huge.historyTargetBytes).toBe(200_000)
      expect(huge.bodyBudget).toBe(300_000)
      // The hard budget is always the tighter of the two so buildNativeRound
      // can never serialize a body larger than the latency-safe ceiling.
      expect(huge.bodyBudget).toBeLessThanOrEqual(300_000)
      expect(mid.bodyBudget).toBeLessThanOrEqual(260_000)
    })
  })

})
