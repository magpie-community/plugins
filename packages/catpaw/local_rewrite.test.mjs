import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { deflateSync } from "node:zlib"
import { CatPawAuthPlugin, _internal as I } from "./index.mjs"
import { buildNativeRound, prepareNativeImages } from "./native_proto.mjs"
import { compressNativeImageDataUrl, clearNativeImageCompressionCache, OFFICIAL_IMAGE_TARGET_BYTES, OFFICIAL_IMAGE_HARD_BYTES } from "./native_image_codec.mjs"
import { fakeCatPaw } from "./fake.mjs"

// Isolated-fork acceptance tests for capabilities layered onto the reviewed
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

  test("legacy production gate enables the same native/vision capability without migrating options yet", async () => {
    const dir = path.join(tmp, "legacy-enabled")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, ".native-tools-enabled"), "")
    const plugin = await CatPawAuthPlugin({ client: {}, directory: dir })
    const cfg = {}
    await plugin.config(cfg)
    expect(cfg.provider.catpaw.models["longcat-2.0"].modalities.input).toEqual(["text", "image"])

    const offDir = path.join(tmp, "legacy-off")
    fs.mkdirSync(offDir, { recursive: true })
    const off = await CatPawAuthPlugin({ client: {}, directory: offDir })
    const offCfg = {}
    await off.config(offCfg)
    expect(offCfg.provider.catpaw.models["longcat-2.0"].modalities.input).toEqual(["text"])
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
  test("constants mirror the vendor CLI ladder", () => {
    expect(OFFICIAL_IMAGE_TARGET_BYTES).toBe(1_048_576)
    expect(OFFICIAL_IMAGE_HARD_BYTES).toBe(3_145_728)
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

describe("local rewrite: transcript/DSML and mixed-call hardening", () => {
  test("observed [User]/Tool-result echo beside a real call is suppressed, real call kept", () => {
    const leak = "[User]\nTool result for call_26618142bdf34ba6974cebe9:\nSuccess. Updated the following files:\nM E:\\linux-ios17\\tmp\\sub_bn549_551_frontier.md"
    const reply = leak + "\n" + JSON.stringify({ tool_calls: [{ name: "read", arguments: { file_path: "preview.png" } }] })
    const got = I.callsOfReply([], reply, { tools: nativeTools, tool_choice: "auto" })
    expect(got.calls.map((c) => c.function.name)).toEqual(["read"])
    expect(got.text).toBe("")
    expect(got.broken).toBeNull()
    expect(I.containsLeakedToolTemplate(leak)).toBe(true)
    expect(I.containsLeakedToolTemplate("The marker [User] is documented inline.")).toBe(false)
  })

  test("DSML residue beside a call and leak-only replies fail closed", () => {
    const dsml = "[User]\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name=\"pwsh\">"
    expect(I.containsLeakedToolTemplate(dsml)).toBe(true)
    expect(I.callsOfReply([], dsml, { tools: nativeTools, tool_choice: "auto" })).toMatchObject({ calls: [], text: "", broken: "unreadable" })
    expect(I.isEmptyToolReply("  \n")).toBe(true)
  })

  test("native tool_use plus text-only calls merge and exact repeats dedupe", () => {
    const args1 = '{"command":"pwd"}'
    const args2 = '{"file_path":"a.txt"}'
    const textReply = JSON.stringify({ tool_calls: [{ name: "pwsh", arguments: { command: "pwd" } }, { name: "read", arguments: { file_path: "a.txt" } }] })
    const got = I.callsOfReply([{ id: "native-1", name: "pwsh", params: args1 }], textReply, { tools: nativeTools, tool_choice: "auto" })
    expect(got.calls.map((c) => c.function.name)).toEqual(["pwsh", "read"])
    expect(got.text).toBe("")
    expect(got.broken).toBeNull()
  })

  test("native tool_use plus a malformed mixed text envelope salvages complete text-only calls", () => {
    const reply = '{"tool_calls":[{"name":"pwsh","arguments":{"command":"pwd"}},{"name":"read","arguments":{"file_path":"a.txt"}}'
    const got = I.callsOfReply([{ id: "native-1", name: "pwsh", params: '{"command":"pwd"}' }], reply, { tools: nativeTools, tool_choice: "auto" })
    expect(got.calls.map((c) => c.function.name)).toEqual(["pwsh", "read"])
    expect(got.text).toBe("")
    expect(got.broken).toBeNull()
  })

  test("polluted assistant history is not sent back as a few-shot leak, while legitimate inline prose stays", () => {
    const leak = "[User]\nTool result for call_real:\nSuccess."
    const flat = I.flattenMessagesForPrompt([
      { role: "assistant", content: leak, tool_calls: [{ id: "call_real", type: "function", function: { name: "apply_patch", arguments: "{}" } }] },
      { role: "assistant", content: "The literal marker [User] is documented inline.", tool_calls: [{ id: "call_doc", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "user", content: leak },
    ])
    const assistants = flat.filter((m) => m.role === "assistant")
    expect(assistants[0].content).not.toContain("Tool result for")
    expect(assistants[0].content).toContain('"tool_calls"')
    expect(assistants[1].content).toContain("documented inline")
    expect(flat.find((m) => m.role === "user").content).toBe(leak)
  })
})

describe("local rewrite: calls-only output invariant at the pipeline", () => {
  test("text streaming/buffered: arbitrary non-blacklisted prose beside calls never reaches content", async () => {
    const prose = "ARBITRARY PREAMBLE: pretend result and any future wording variant."
    const callText = JSON.stringify({ tool_calls: [{ name: "pwsh", arguments: { command: "echo ROOT_OK" } }] })
    const loader = await loaderFor({})
    for (const stream of [false, true]) {
      fake.state.reset()
      fake.state.turnFramesQueue = [[{ message: { content: [{ type: "text", text: prose + "\n" + callText }] }, finished: true }]]
      const res = await chat(loader, { stream, tools: nativeTools, messages: [{ role: "user", content: "continue" }] })
      if (stream) {
        const raw = await res.text()
        expect(raw).not.toContain("ARBITRARY PREAMBLE")
        expect(raw).not.toContain('"content"')
        expect(raw).toContain('"tool_calls"')
        expect(raw).toContain('"finish_reason":"tool_calls"')
      } else {
        const body = await res.json()
        expect(body.choices[0].message.content).toBeNull()
        expect(body.choices[0].message.tool_calls).toHaveLength(1)
      }
    }
  })

  test("native streaming/buffered: arbitrary prose beside tool_use never reaches content; final no-call prose still arrives", async () => {
    const loader = await loaderFor()
    for (const stream of [false, true]) {
      fake.state.reset()
      fake.state.turnFramesQueue = [[nativeFrame({ id: "m-tool", finished: true, content: [text("ARBITRARY NATIVE PREAMBLE", "reason"), use("c-native", "pwsh", '{"command":"echo OK"}')] })]]
      const res = await chat(loader, { stream, tools: nativeTools, messages: [{ role: "user", content: "continue" }] })
      if (stream) {
        const raw = await res.text()
        expect(raw).not.toContain("ARBITRARY NATIVE PREAMBLE")
        expect(raw).not.toContain('"content"')
        expect(raw).toContain('"reasoning_content":"reason"')
        expect(raw).toContain('"finish_reason":"tool_calls"')
      } else {
        const body = await res.json()
        expect(body.choices[0].message.content).toBeNull()
        expect(body.choices[0].message.reasoning_content).toBe("reason")
      }
      fake.state.reset()
      fake.state.turnFramesQueue = [[nativeFrame({ id: "m-final", finished: true, content: [text("NATIVE FINAL ANSWER", "think")] })]]
      const answer = await (await chat(loader, { stream, tools: nativeTools, messages: [{ role: "user", content: "answer" }] })).text()
      expect(answer).toContain("NATIVE FINAL ANSWER")
    }
  })
})
