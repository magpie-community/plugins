import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CatPawAuthPlugin, _internal as I } from "./index.mjs"
import { buildNativeRound } from "./native_proto.mjs"
import { fakeCatPaw } from "./fake.mjs"

// Isolated-fork acceptance tests for capabilities layered onto the reviewed
// community plugin. No production process/files are involved and no real token
// is read: every request goes to the local fake upstream.

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="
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
