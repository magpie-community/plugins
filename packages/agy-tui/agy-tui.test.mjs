import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { agyEnv, answerOf, attached, handle, homeOfAuth, modelEntry, parseModels, pastedPaths, promptOf, screenTail, settleHome, tokenFile, turnOf, writeMedia, writePostStopPlugin } from "./index.mjs"
import { liveText, liveToolCalls, replyOf, toolCallsOf } from "./live.mjs"
import { startMcpServer } from "./mcp-http.mjs"
import { ALWAYS_LOAD, instructionsForTools, MAX_EXPOSED_NAME, MCP_PREFIX, normalizeTools } from "./tools.mjs"
import { agyTokens, TOOL_TOKEN_BUDGET } from "./tool-budget.mjs"

// a 1x1 PNG, and the same as a data: URL
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64")
const pngURL = `data:image/png;base64,${PNG.toString("base64")}`
// a few bytes standing for an MP4 (agy reads a video's bytes as they are)
const MP4 = Buffer.from("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=", "base64")
const mp4URL = `data:video/mp4;base64,${MP4.toString("base64")}`
const TAKES = /agy's prompt attaches images \(PNG, JPEG, GIF, WebP, BMP, TIFF, SVG\) and videos \(MP4, MOV, WebM, AVI\) only/

describe("promptOf", () => {
  test("one user message is pasted as it is", () => {
    expect(promptOf([{ role: "user", content: "hi there" }])).toBe("hi there")
  })
  test("instructions and the conversation come before the last message", () => {
    const p = promptOf([
      { role: "system", content: "Be brief." },
      { role: "user", content: [{ type: "text", text: "one" }] },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ])
    expect(p).toBe("Be brief.\n\nUser: one\n\nAssistant: two\n\nUser: three")
  })
  test("a part agy can't attach is refused, not dropped", () => {
    const one = (part) => () => promptOf([{ role: "user", content: [{ type: "text", text: "read it" }, part] }])
    expect(one({ type: "input_audio", input_audio: { data: "AAAA", format: "wav" } })).toThrow(/only; the message has audio \(wav\)$/)
    expect(one({ type: "input_audio", input_audio: { data: "AAAA", format: "wav" } })).toThrow(TAKES)
    expect(one({ type: "file", file: { file_data: "data:application/pdf;base64,JVBERi0=" } })).toThrow(/the message has a PDF$/)
    expect(one({ type: "file", file: { file_data: "data:audio/mpeg;base64,AAAA" } })).toThrow(/the message has audio \(audio\/mpeg\)$/)
    expect(one({ type: "file", file: { file_data: "data:text/plain;base64,aGk=" } })).toThrow(/a file of type text\/plain$/)
    expect(one({ type: "file", file: { file_id: "file-123" } })).toThrow(/a file by its id$/)
    expect(one({ type: "input_file", file_data: "data:application/pdf;base64,JVBERi0=", filename: "a.pdf" })).toThrow(/a PDF$/)
    expect(one({ type: "file", data: "JVBERi0=", mediaType: "application/pdf" })).toThrow(/a PDF$/)
    expect(one({ type: "document" })).toThrow(/a document part$/)
  })
  test("assistant tool_calls (with or without text) and tool results are serialized, including a trailing tool result", () => {
    const p = promptOf([
      { role: "user", content: "What is the weather in Paris?" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }],
      },
      { role: "tool", tool_call_id: "call_1", content: '{"temp_c": 18, "condition": "sunny"}' },
    ])
    expect(p).toBe(
      'User: What is the weather in Paris?\n\n'
      + 'Assistant: [Tool call get_weather (id=call_1): {"city":"Paris"}]\n\n'
      + 'Tool result (get_weather, id=call_1): {"temp_c": 18, "condition": "sunny"}',
    )

    const parallel = promptOf([
      { role: "system", content: "Be concise." },
      { role: "user", content: "Weather in Paris and time in Tokyo?" },
      {
        role: "assistant",
        content: "Checking both.",
        tool_calls: [
          { id: "call_a", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } },
          { id: "call_b", type: "function", function: { name: "get_time", arguments: '{"city":"Tokyo"}' } },
        ],
      },
      { role: "tool", tool_call_id: "call_a", name: "get_weather", content: "18C" },
      { role: "tool", tool_call_id: "call_b", content: "19:00" },
    ])
    expect(parallel).toBe(
      "Be concise.\n\n"
      + "User: Weather in Paris and time in Tokyo?\n\n"
      + 'Assistant: Checking both.\n[Tool call get_weather (id=call_a): {"city":"Paris"}]\n[Tool call get_time (id=call_b): {"city":"Tokyo"}]\n\n'
      + "Tool result (get_weather, id=call_a): 18C\n\n"
      + "Tool result (get_time, id=call_b): 19:00",
    )
  })
  test("a file magpie could only name in words, in the last message, is refused; in an earlier one it stays", () => {
    // what magpie's gateway puts in a Chat body for a file Chat can't carry
    expect(() => promptOf([{ role: "user", content: "summarize this[attachment application/pdf]" }])).toThrow(/the message has a PDF$/)
    expect(() => promptOf([{ role: "user", content: "[attachment audio/wav: https://example.invalid/a.wav]what is said" }])).toThrow(/audio \(audio\/wav\)$/)
    expect(promptOf([
      { role: "user", content: "summarize this[attachment application/pdf]" },
      { role: "assistant", content: "It is a report." },
      { role: "user", content: "thanks" },
    ])).toBe("User: summarize this[attachment application/pdf]\n\nAssistant: It is a report.\n\nUser: thanks")
  })
  test("the last message must be from the user or a tool", () => {
    expect(() => promptOf([{ role: "user", content: "a" }, { role: "assistant", content: "b" }])).toThrow(/user/)
    expect(() => promptOf([{ role: "user", content: "a" }, { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "x", arguments: "{}" } }] }])).toThrow(/user/)
  })
})

describe("turnOf", () => {
  test("an image is attached, and marked where it was in the text", () => {
    const t = turnOf([{ role: "user", content: [{ type: "text", text: "What is in it?" }, { type: "image_url", image_url: { url: pngURL } }] }])
    expect(t.prompt).toBe("What is in it?\n[Image 1]")
    expect(t.media).toHaveLength(1)
    expect(t.media[0].type).toBe("image/png")
    expect(Buffer.compare(t.media[0].data, PNG)).toBe(0)
  })
  test("every turn's images come, in the order they were sent", () => {
    const jpeg = `data:image/jpg;base64,${PNG.toString("base64")}`
    const t = turnOf([
      { role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }, { type: "text", text: "first" }] },
      { role: "assistant", content: "a cat" },
      { role: "user", content: [{ type: "text", text: "and this?" }, { type: "input_image", image_url: jpeg }, { type: "file", file: { file_data: pngURL } }] },
    ])
    expect(t.prompt).toBe("User: [Image 1]\nfirst\n\nAssistant: a cat\n\nUser: and this?\n[Image 2]\n[Image 3]")
    expect(t.media.map((im) => im.type)).toEqual(["image/png", "image/jpeg", "image/png"])
  })
  test("a video is attached as an image is, in each shape a Chat body has one, and marked apart", () => {
    const t = turnOf([{ role: "user", content: [
      { type: "text", text: "what happens" },
      { type: "video_url", video_url: { url: mp4URL } },
      { type: "image_url", image_url: { url: pngURL } },
      { type: "file", file: { file_data: `data:video/quicktime;base64,${MP4.toString("base64")}` } },
      { type: "file", data: MP4.toString("base64"), mediaType: "video/webm" },
      { type: "file", file: { file_data: MP4.toString("base64"), filename: "clip.AVI" } },
      { type: "file", file: { file_data: `data:image/tif;base64,${PNG.toString("base64")}` } },
    ] }])
    expect(t.prompt).toBe("what happens\n[Video 1]\n[Image 1]\n[Video 2]\n[Video 3]\n[Video 4]\n[Image 2]")
    expect(t.media.map((m) => m.type)).toEqual(["video/mp4", "image/png", "video/quicktime", "video/webm", "video/x-msvideo", "image/tiff"])
    expect(Buffer.compare(t.media[0].data, MP4)).toBe(0)
  })
  test("an image alone is a message", () => {
    expect(turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }] }]).prompt).toBe("[Image 1]")
  })
  test("a link to an image, a type agy doesn't attach, or an empty or oversized one is refused", () => {
    const one = (url) => () => turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url } }] }])
    expect(one("https://example.invalid/cat.png")).toThrow(/inline/)
    expect(one("data:image/heic;base64,AAAA")).toThrow(/the message has an image of type image\/heic$/)
    expect(one("data:video/x-matroska;base64,AAAA")).toThrow(/a video of type video\/x-matroska$/)
    expect(() => turnOf([{ role: "user", content: [{ type: "video_url", video_url: { url: "https://example.invalid/a.mp4" } }] }])).toThrow(/inline/)
    expect(one("data:image/png;base64,")).toThrow(/empty/)
    expect(one("data:image/svg+xml,%E0%A4%A")).toThrow(/can't be read/)
    expect(turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/svg+xml,%3Csvg%2F%3E" } }] }]).media[0].data.toString()).toBe("<svg/>")
    // agy's ReadMediaFile reads 10 MB of an image, 50 MB of a video
    expect(one(`data:image/png;base64,${Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64")}`)).toThrow(/an image is 11 MB; agy attaches up to 10 MB of one/)
    expect(one(`data:image/png;base64,${Buffer.alloc(10 * 1024 * 1024).toString("base64")}`)).not.toThrow()
    expect(one(`data:video/mp4;base64,${Buffer.alloc(50 * 1024 * 1024 + 1).toString("base64")}`)).toThrow(/a video is 51 MB; agy attaches up to 50 MB of one/)
    expect(one(`data:video/mp4;base64,${Buffer.alloc(50 * 1024 * 1024).toString("base64")}`)).not.toThrow()
  })
  test("text alone is pasted as it was", () => {
    expect(turnOf([{ role: "user", content: "hi" }])).toEqual({ prompt: "hi", media: [] })
  })
})

describe("attaching", () => {
  test("each image and video is written to the turn's folder, named in order", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-images-"))
    try {
      const files = writeMedia(path.join(dir, "attachments"), [{ type: "image/png", data: PNG }, { type: "video/quicktime", data: MP4 }, { type: "image/tiff", data: PNG }, { type: "video/x-msvideo", data: MP4 }])
      expect(files.map((f) => path.relative(dir, f))).toEqual(["image-1.png", "video-1.mov", "image-2.tiff", "video-2.avi"].map((n) => path.join("attachments", n)))
      expect(Buffer.compare(fs.readFileSync(files[0]), PNG)).toBe(0)
      expect(Buffer.compare(fs.readFileSync(files[1]), MP4)).toBe(0)
      expect(writeMedia(path.join(dir, "none"), [])).toEqual([])
      expect(fs.existsSync(path.join(dir, "none"))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  test("the paths are pasted one a line, quoted as a terminal quotes a dragged file's", () => {
    expect(pastedPaths(["/t/a/image-1.png", "/t/a/image-2.jpg"], "darwin")).toBe("/t/a/image-1.png\n/t/a/image-2.jpg")
    expect(pastedPaths(["/t/my dir/image-1.png", "/t/it's/x.png"], "linux")).toBe("'/t/my dir/image-1.png'\n'/t/it'\\''s/x.png'")
    expect(pastedPaths(["C:\\Users\\a\\image-1.png", "C:\\Users\\a b\\image-2.png"], "win32")).toBe("C:\\Users\\a\\image-1.png\n\"C:\\Users\\a b\\image-2.png\"")
  })
  test("what agy's prompt shows attached is read from its screen", () => {
    expect(attached("x\n  ▸ 📎 1 media attached (file, 80 B, image/png)  (ctrl+o to expand)\n>")).toBe(1)
    expect(attached("  ▸ 📎 3 media attached  (ctrl+o to expand)")).toBe(3)
    expect(attached("> /t/a/image-1.png")).toBe(0)
  })
  test("Gemini's and Claude's models say they take images, Gemini's videos too, others say nothing", () => {
    expect(modelEntry({ id: "gemini-3.1-pro-low", name: "G" }).capabilities.input).toEqual({ text: true, image: true, video: true, audio: false, pdf: false })
    expect(modelEntry({ id: "claude-sonnet-4-6", name: "C" }).capabilities.input).toEqual({ text: true, image: true, video: false, audio: false, pdf: false })
    expect(modelEntry({ id: "gpt-oss-120b-medium", name: "O" }).capabilities).toBeUndefined()
  })
})

test("parseModels reads agy models' lines", () => {
  expect(parseModels("gemini-3.1-pro-low  Gemini 3.1 Pro (Low)\n\nclaude-sonnet-4-6  Claude Sonnet 4.6\nWarning: something\n")).toEqual([
    { id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" },
    { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  ])
})

test("an account's agy runs in its home, its sign-in in a file", () => {
  const env = agyEnv("/h", { PATH: "/bin", HOME: "/real" }, "darwin")
  expect(env.HOME).toBe("/h")
  expect(env.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0")
  expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true")
  expect(agyEnv("/h", { agy_cli_disable_auto_update: "false" }, "darwin").AGY_CLI_DISABLE_AUTO_UPDATE).toBeUndefined()
  expect(agyEnv("C:\\h", {}, "win32").USERPROFILE).toBe("C:\\h")
})

test("an account's home is never a path out of its folder", () => {
  expect(homeOfAuth({ metadata: { agyHome: "../../etc" } })).toBeNull()
  expect(homeOfAuth({ key: "agy-tui:../x" })).toBeNull()
  expect(homeOfAuth({ key: "agy-tui:abcdef0123456789" })).toEndWith(path.join("magpie-agy-tui", "accounts", "abcdef0123456789"))
})

test("agy's first-run screens are marked passed, over the file `agy models` writes with none passed", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-settle-"))
  const file = path.join(home, ".gemini", "antigravity-cli", "cache", "onboarding.json")
  try {
    settleHome(home)
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ consumerOnboardingComplete: true, onboardingComplete: true })
    // what agy 1.5.20's `agy models` writes into a home that has none
    fs.writeFileSync(file, JSON.stringify({ consumerOnboardingComplete: false, enterpriseOnboardingComplete: false, onboardingComplete: false }, null, 2))
    settleHome(home)
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true })
    fs.writeFileSync(file, "{half")
    settleHome(home)
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ consumerOnboardingComplete: true, onboardingComplete: true })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("an error shows agy's warning, not its whole screen", () => {
  const screen = "  logo\n────\n> hi\n⚠ agent executor error: quota\nError ID: 1\n────────\n>\n────\n  ? for shortcuts"
  expect(screenTail(screen)).toBe("⚠ agent executor error: quota\nError ID: 1")
  expect(screenTail("a\nb\n  ? for shortcuts")).toBe("a\nb")
})

describe("answerOf", () => {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-brain-"))
  const conv = (id, rows) => {
    const dir = path.join(brain, id, ".system_generated", "logs")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "transcript_full.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n")
  }
  conv("old", [{ type: "USER_INPUT", content: "the question" }, { type: "PLANNER_RESPONSE", content: "old answer" }])
  conv("other", [{ type: "USER_INPUT", content: "another question" }, { type: "PLANNER_RESPONSE", content: "not ours" }])
  conv("ours", [{ type: "USER_INPUT", content: "<USER_REQUEST>\nthe question\n</USER_REQUEST>" }, { type: "PLANNER_RESPONSE", content: "first" }, { type: "PLANNER_RESPONSE", content: "the answer" }])
  afterAll(() => fs.rmSync(brain, { recursive: true, force: true }))

  test("a turn whose text starts with an image is found by its words, not the mark", () => {
    expect(answerOf(brain, new Set(["old"]), "[Image 1]\nthe question")).toEqual({ id: "ours", answer: "the answer" })
  })
  test("the turn's conversation is the new one with its words, and its last response", () => {
    expect(answerOf(brain, new Set(["old"]), "the question")).toEqual({ id: "ours", answer: "the answer" })
  })
  test("nothing before the turn is taken for it", () => {
    expect(answerOf(brain, new Set(["old", "ours"]), "the question")).toBeNull()
  })
})

// agy's conversation store (live.mjs): a PLANNER_RESPONSE step's payload
// as agy 1.5.20 writes it, 1 step type, 4 status, 20.1 the text
describe("the reply read from agy's conversation store", () => {
  const varint = (n) => { const out = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128) } out.push(n); return out }
  const field = (f, bytes) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes]
  const payload = (status, text, extra = []) => Uint8Array.from([8, 15, 32, status, ...extra, ...field(20, [...field(1, [...new TextEncoder().encode(text)]), ...field(8, [...new TextEncoder().encode(text)])])])

  test("a step's text is its field 20.1, as the model wrote it; none yet is empty; garbage is null", () => {
    expect(replyOf(payload(8, "**half** of"))).toBe("**half** of")
    expect(replyOf(payload(3, "中文 ✓", field(5, [1, 2, 3])))).toBe("中文 ✓")
    expect(replyOf(Uint8Array.from([8, 15, 32, 8]))).toBe("")
    expect(replyOf(Uint8Array.from([0xff, 0xff]))).toBeNull()
    expect(replyOf(null)).toBeNull()
  })

  test("liveText joins the conversation's replies in order and skips other steps; no store is null", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-live-"))
    try {
      expect(liveText(home, "conv")).toBeNull()
      expect(liveText(home, "../escape")).toBeNull()
      const dir = path.join(home, ".gemini", "antigravity-cli", "conversations")
      fs.mkdirSync(dir, { recursive: true })
      const db = new Database(path.join(dir, "conv.db"))
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)")
      db.run("INSERT INTO steps VALUES (0, 14, 3, ?)", [Uint8Array.from([8, 14])])
      db.run("INSERT INTO steps VALUES (2, 15, 8, ?)", [payload(8, "second, coming")])
      db.run("INSERT INTO steps VALUES (1, 15, 3, ?)", [payload(3, "first")])
      // read while agy still has it open, its pages in the WAL
      expect(liveText(home, "conv")).toBe("first\n\nsecond, coming")
      db.close()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  test("toolCallsOf and liveToolCalls decode repeated field 20.7 tool calls", () => {
    const enc = (s) => [...new TextEncoder().encode(s)]
    const tcField = (id, name, args) => field(7, [...field(1, enc(id)), ...field(2, enc(name)), ...field(3, enc(args))])
    const withCalls = Uint8Array.from([
      8, 15, 32, 3,
      ...field(20, [
        ...field(1, enc("Checking both.")),
        ...tcField("call_real_1", "mcp_t_get_weather", '{"city":"Paris"}'),
        ...tcField("call_real_2", "mcp_t_get_time", '{"city":"Tokyo"}'),
      ]),
    ])
    expect(replyOf(withCalls)).toBe("Checking both.")
    expect(toolCallsOf(withCalls)).toEqual([
      { id: "call_real_1", name: "mcp_t_get_weather", arguments: '{"city":"Paris"}' },
      { id: "call_real_2", name: "mcp_t_get_time", arguments: '{"city":"Tokyo"}' },
    ])
    expect(toolCallsOf(Uint8Array.from([8, 15, 32, 3]))).toEqual([])
    expect(toolCallsOf(Uint8Array.from([0xff, 0xff]))).toBeNull()

    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-live-tc-"))
    try {
      const dir = path.join(home, ".gemini", "antigravity-cli", "conversations")
      fs.mkdirSync(dir, { recursive: true })
      const db = new Database(path.join(dir, "conv.db"))
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)")
      db.run("INSERT INTO steps VALUES (1, 15, 3, ?)", [withCalls])
      expect(liveToolCalls(home, "conv")).toEqual([
        { id: "call_real_1", name: "mcp_t_get_weather", arguments: '{"city":"Paris"}' },
        { id: "call_real_2", name: "mcp_t_get_time", arguments: '{"city":"Tokyo"}' },
      ])
      db.close()
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

describe("tools.mjs", () => {
  const weather = {
    type: "function",
    function: {
      name: "get_weather",
      description: "Get weather for a city",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  }
  const clock = {
    type: "function",
    function: {
      name: "get_time",
      description: "Get current time for a city",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  }

  test("tool_choice modes: omitted, auto, none, required, named function, and 400 refusals", () => {
    expect(normalizeTools({}).tools).toEqual([])
    expect(instructionsForTools(normalizeTools({}))).toContain("Answer in text.")

    const auto = normalizeTools({ tools: [weather, clock], tool_choice: "auto" })
    expect(auto.mode).toBe("auto")
    expect(auto.tools.map((t) => t.name)).toEqual(["get_weather", "get_time"])
    expect(auto.tools.every((t) => t._meta?.[ALWAYS_LOAD] === true)).toBe(true)

    const none = normalizeTools({ tools: [weather], tool_choice: "none" })
    expect(none.mode).toBe("none")
    expect(none.tools).toEqual([])
    expect(instructionsForTools(none)).toContain("Answer in text.")

    const req = normalizeTools({ tools: [weather, clock], tool_choice: "required" })
    expect(req.mode).toBe("required")
    expect(req.tools).toHaveLength(2)
    expect(instructionsForTools(req)).toMatch(/must call at least one/i)

    const named = normalizeTools({ tools: [weather, clock], tool_choice: { type: "function", function: { name: "get_time" } } })
    expect(named.mode).toBe("function")
    expect(named.tools.map((t) => t.name)).toEqual(["get_time"])
    expect(instructionsForTools(named)).toContain(`${MCP_PREFIX}get_time`)

    const bad = (body) => () => normalizeTools(body)
    expect(bad({ tools: [weather], tool_choice: { type: "function", function: { name: "missing" } } })).toThrow(/undeclared tool missing/)
    expect(bad({ tools: [], tool_choice: "required" })).toThrow(/at least one tool/)
    expect(bad({ tools: [weather], tool_choice: "bogus" })).toThrow(/unsupported tool_choice/)
    expect(bad({ tools: [weather, weather] })).toThrow(/duplicate tool get_weather/)
    expect(bad({ tools: [{ type: "code_interpreter" }] })).toThrow(/unsupported tool type/)
    expect(bad({ tools: "not-an-array" })).toThrow(/must be an array/)
  })

  test("bidirectional aliasing satisfies ^[a-zA-Z0-9_-]{1,64}$ under mcp_t_ and resolves collisions", () => {
    const longA = "a".repeat(65) + "_one"
    const longB = "a".repeat(65) + "_two"
    const spec = normalizeTools({
      tools: [
        { type: "function", function: { name: "getUserInfo" } },
        { type: "function", function: { name: "my-tool.v2" } },
        { type: "function", function: { name: "my-tool_v2" } },
        { type: "function", function: { name: longA } },
        { type: "function", function: { name: longB } },
      ],
    })
    expect(spec.tools).toHaveLength(5)
    expect(spec.toExposed.get("getUserInfo")).toBe("getUserInfo")
    expect(spec.toExposed.get("my-tool_v2")).toBe("my-tool_v2")
    const exposedNames = spec.tools.map((t) => t.name)
    expect(new Set(exposedNames).size).toBe(5)
    for (const exposed of exposedNames) {
      expect(exposed.length).toBeLessThanOrEqual(MAX_EXPOSED_NAME)
      expect(`${MCP_PREFIX}${exposed}`).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    }
    for (const original of ["getUserInfo", "my-tool.v2", "my-tool_v2", longA, longB]) {
      const exposed = spec.toExposed.get(original)
      expect(spec.resolveOriginalName(exposed)).toBe(original)
      expect(spec.resolveOriginalName(`${MCP_PREFIX}${exposed}`)).toBe(original)
    }
  })

  test("schema pipeline expands $ref/oneOf, sanitizes RE2/enums, fills Gemini array items, strips toolSummary from required, and applies fitTools", () => {
    const complex = {
      type: "function",
      function: {
        name: "complex_tool",
        description: "Runs a complex query",
        parameters: {
          type: "object",
          $defs: {
            tag: { type: "string", const: "v1" },
          },
          properties: {
            tag: { $ref: "#/$defs/tag" },
            mode: { oneOf: [{ type: "string", enum: ["fast"] }, { type: "string", enum: ["slow"] }] },
            ecma_regex: { type: "string", pattern: "^(?=.*[a-z])\\u0041+$" },
            re2_unicode: { type: "string", pattern: "^\\u0041+$" },
            untyped_list: { type: "array" },
            numeric_enum: { type: "integer", enum: [1, 2, 3] },
            open_map: { type: "object" },
            toolSummary: { type: "string" },
          },
          required: ["tag", "toolSummary"],
        },
      },
    }
    const { tools } = normalizeTools({ tools: [complex] })
    const s = tools[0].inputSchema
    expect(s.$defs).toBeUndefined()
    expect(s.properties.tag).toEqual({ type: "string", enum: ["v1"] })
    expect(s.properties.mode.enum).toEqual(["fast", "slow"])
    expect(s.properties.ecma_regex.pattern).toBeUndefined()
    expect(s.properties.ecma_regex.description).toContain("pattern:")
    expect(s.properties.re2_unicode.pattern).toBe("^\\x{0041}+$")
    expect(s.properties.untyped_list.items).toBeDefined()
    expect(s.properties.numeric_enum.enum).toBeUndefined()
    expect(s.properties.numeric_enum.description).toContain("Allowed values:")
    expect(s.properties.open_map.additionalProperties).toBe(true)
    expect(s.required).toEqual(["tag"])

    // fitTools keeps all tools while trimming oversized descriptions under budget
    const hugeTools = Array.from({ length: 12 }, (_, i) => ({
      type: "function",
      function: {
        name: `tool_${i}`,
        description: `Tool ${i}: ` + "verbose description ".repeat(400),
        parameters: { type: "object", properties: { q: { type: "string", description: "query ".repeat(300) } } },
      },
    }))
    expect(hugeTools.reduce((n, t) => n + agyTokens(JSON.stringify(t)), 0)).toBeGreaterThan(TOOL_TOKEN_BUDGET)
    const fitted = normalizeTools({ tools: hugeTools }).tools
    expect(fitted).toHaveLength(12)
    expect(fitted.reduce((n, t) => n + agyTokens(JSON.stringify(t)), 0)).toBeLessThanOrEqual(TOOL_TOKEN_BUDGET)
  })
})

describe("mcp-http.mjs and post-stop.mjs", () => {
  test("MCP Streamable HTTP server enforces secret path, speaks JSON-RPC, captures ordered calls and writes stop marker synchronously", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-mcp-"))
    const marker = path.join(dir, ".agents", "mcp-called")
    const server = await startMcpServer({
      tools: [{ name: "get_weather", description: "Weather", inputSchema: { type: "object", properties: {} }, _meta: { [ALWAYS_LOAD]: true } }],
      markerPath: marker,
    })
    try {
      // Wrong path / missing secret rejected
      const wrong = await fetch(`http://127.0.0.1:${server.port}/mcp/wrong`, { method: "POST", body: "{}" })
      expect(wrong.status).toBe(404)

      // GET -> 405, DELETE -> 200
      expect((await fetch(server.url, { method: "GET" })).status).toBe(405)
      expect((await fetch(server.url, { method: "DELETE" })).status).toBe(200)

      const post = (body) => fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })

      // server/discover -> -32601
      const disc = await (await post({ jsonrpc: "2.0", id: 1, method: "server/discover" })).json()
      expect(disc.error.code).toBe(-32601)

      // initialize + notifications + ping
      const init = await (await post({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-11-25" } })).json()
      expect(init.result.protocolVersion).toBe("2025-11-25")
      expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202)
      expect((await post({ jsonrpc: "2.0", method: "notifications/roots/list_changed" })).status).toBe(202)
      expect((await (await post({ jsonrpc: "2.0", id: 3, method: "ping" })).json()).result).toEqual({})

      // tools/list
      const listed = await (await post({ jsonrpc: "2.0", id: 4, method: "tools/list" })).json()
      expect(listed.result.tools).toHaveLength(1)
      expect(listed.result.tools[0]._meta[ALWAYS_LOAD]).toBe(true)

      // post-stop.mjs returns {} before any tool call
      const stopScript = path.join(import.meta.dir, "post-stop.mjs")
      const beforeHook = spawnSync(process.execPath, [stopScript, marker], { encoding: "utf8" })
      expect(JSON.parse(beforeHook.stdout)).toEqual({})
      expect(fs.existsSync(marker)).toBe(false)

      // Parallel tools/call captured in order + marker written before reply
      const r1 = await (await post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_weather", arguments: { city: "Paris" } } })).json()
      expect(r1.result).toEqual({ content: [{ type: "text", text: "ok" }] })
      expect(fs.existsSync(marker)).toBe(true)
      const r2 = await (await post({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "get_time", arguments: { city: "Tokyo" } } })).json()
      expect(r2.result).toEqual({ content: [{ type: "text", text: "ok" }] })
      expect(server.calls).toEqual([
        { name: "get_weather", arguments: { city: "Paris" } },
        { name: "get_time", arguments: { city: "Tokyo" } },
      ])

      // post-stop.mjs returns terminate once marker exists
      const afterHook = spawnSync(process.execPath, [stopScript, marker], { encoding: "utf8" })
      expect(JSON.parse(afterHook.stdout)).toEqual({ terminationBehavior: "terminate" })

      // Windows wrapper generation check
      const winEnv = writePostStopPlugin(dir, "C:\\temp\\mcp-called", {
        platform: "win32",
        execPath: "C:\\Program Files\\bun\\bun.exe",
        hook: "C:\\Users\\é\\post-stop.mjs",
      })
      expect(winEnv.MAGPIE_AGY_STOP_HOOK).toBe("C:\\Users\\é\\post-stop.mjs")
      expect(fs.existsSync(path.join(dir, ".agents", "plugins", "magpie-stop", "post-stop.cmd"))).toBe(true)
      expect(JSON.parse(fs.readFileSync(path.join(dir, ".agents", "plugins", "magpie-stop", "plugin.json"), "utf8"))).toEqual({ name: "magpie-stop" })
    } finally {
      await server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

// agy's default agent, never a custom one: from agy 1.5.17 a session of a
// custom agent (--agent, .agents/agents/*) costs about four times the quota
// (plugins#1684, as agy-cli's #1683). A fake agy (its --version and --help)
// behind a fake tui-helper (test/fake-tui-helper.mjs), which records what it
// was asked to start and the turn's folder as agy would find it.
describe.skipIf(process.platform === "win32")("a turn on agy's default agent", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-default-")))
  const state = path.join(tmp, "state")
  const home = path.join(state, "magpie-agy-tui", "accounts", "abcdef0123456789")
  const record = path.join(tmp, "record.json")
  const sh = (name, body) => {
    const file = path.join(tmp, name)
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return file
  }
  const fakeAgy = (name, version) => sh(name, [
    `case "$1" in`,
    `  --version) echo ${version} ;;`,
    `  --help) echo "Usage: agy [flags]"; echo "      --include-default-customizations   load agy's default customizations (default true)" ;;`,
    `  *) echo "the fake agy runs only behind the fake helper" >&2; exit 1 ;;`,
    `esac`,
  ].join("\n"))
  const current = fakeAgy("agy-1.5.19", "1.5.19")
  const old = fakeAgy("agy-1.5.17", "1.5.17")
  const silent = fakeAgy("agy-silent", "")
  const helper = sh("magpie", `exec '${process.execPath}' '${path.join(import.meta.dir, "test", "fake-tui-helper.mjs")}' "$@"`)
  const saved = {}
  const set = (k, v) => { saved[k] = process.env[k]; process.env[k] = v }

  beforeAll(() => {
    fs.mkdirSync(path.dirname(tokenFile(home)), { recursive: true })
    fs.writeFileSync(tokenFile(home), "")
    set("XDG_STATE_HOME", state)
    set("MAGPIE_EXE", helper)
    set("FAKE_TUI_RECORD", record)
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const ask = (agy) => {
    set("AGY_PATH", agy)
    fs.rmSync(record, { force: true })
    return handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content: "hello on the default agent" }] }),
    })
  }

  test("no turn passes --agent or writes .agents/agents; AGENTS.md says to answer in text, and every tool is denied", async () => {
    const res = await ask(current)
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
    const r = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(r.path).toBe(current)
    expect(r.args.some((a) => a === "--agent" || a.startsWith("--agent="))).toBe(false)
    expect(r.files.some((f) => f.startsWith(".agents/agents"))).toBe(false)
    expect(r.files.some((f) => f.endsWith("agent.md"))).toBe(false)
    // what the old agent gave: text only, no tools, no customizations
    expect(r.agentsMd).toContain("Answer in text.")
    expect(JSON.parse(r.skills).exclude).toContain("antigravity-guide")
    expect(r.args).toContain("--include-default-customizations=false")
    expect(r.hook).toHaveLength(1)
    expect(r.hook[0].decision).toBe("deny")
    expect(r.hook[0].reason).toMatch(/^run_command is turned off in this session/)
  }, 30_000)

  // what a stream's client gets: each content delta, and when it came
  const readStream = async (res) => {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    const deltas = []
    const events = []
    let buf = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let at
      while ((at = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, at)
        buf = buf.slice(at + 2)
        if (!line.startsWith("data: ")) continue
        events.push(line.slice(6))
        if (line === "data: [DONE]") continue
        const content = JSON.parse(line.slice(6)).choices?.[0]?.delta?.content
        if (content) deltas.push({ content, at: Date.now() })
      }
    }
    return { deltas, events }
  }

  test("streamed, the reply comes piece by piece as agy commits it to its store, before the transcript has it", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_STREAM", JSON.stringify(["# Title\n\n", "Some **bold** ", "words, and", "\n\n| a | b |\n|---|---|\n| 1 | 2 |"]))
    set("FAKE_TUI_STREAM_MS", "400")
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-3.1-pro-low", stream: true, messages: [{ role: "user", content: "stream it" }] }),
      })
      expect(res.status).toBe(200)
      const { deltas, events } = await readStream(res)
      // the model's own markdown, whole, not agy's drawing of it
      expect(deltas.map((d) => d.content).join("")).toBe("# Title\n\nSome **bold** words, and\n\n| a | b |\n|---|---|\n| 1 | 2 |")
      // as it came: several deltas, the first well before the last
      expect(deltas.length).toBeGreaterThanOrEqual(3)
      expect(deltas.at(-1).at - deltas[0].at).toBeGreaterThanOrEqual(600)
      expect(JSON.parse(events.at(-2)).choices[0].finish_reason).toBe("stop")
      expect(events.at(-1)).toBe("[DONE]")
      // the conversation goes with the turn
      expect(fs.readdirSync(path.join(home, ".gemini", "antigravity-cli", "conversations")).filter((f) => f.startsWith("fake-conversation"))).toEqual([])
    } finally {
      delete process.env.FAKE_TUI_STREAM
      delete process.env.FAKE_TUI_STREAM_MS
    }
  }, 30_000)

  test("streamed with nothing in agy's store, the transcript's answer comes whole at the end", async () => {
    set("AGY_PATH", current)
    const res = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-low", stream: true, messages: [{ role: "user", content: "no store" }] }),
    })
    expect(res.status).toBe(200)
    const { deltas } = await readStream(res)
    expect(deltas.map((d) => d.content)).toEqual(["the fake's answer"])
  }, 30_000)

  const askImage = (content) => handle(home, "agy-tui://local/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "gemini-3.1-pro-low", messages: [{ role: "user", content }] }),
  })

  test("an image is pasted as its path before the text, agy attaches it, and its file goes with the turn", async () => {
    set("AGY_PATH", current)
    fs.rmSync(`${record}.turn`, { force: true })
    const res = await askImage([{ type: "text", text: "what is in the picture" }, { type: "image_url", image_url: { url: pngURL } }])
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("the fake's answer")
    const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    expect(turn.prompt).toBe("what is in the picture\n[Image 1]")
    expect(turn.media).toEqual([{ name: "image-1.png", base64: PNG.toString("base64") }])
    // the turn's folder, and the image in it, are gone
    const r = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(r.files).toContain("attachments/image-1.png")
    expect(fs.existsSync(r.dir)).toBe(false)
  }, 30_000)

  test("a video goes as an image does, pasted with it, and its file goes with the turn", async () => {
    set("AGY_PATH", current)
    fs.rmSync(`${record}.turn`, { force: true })
    const res = await askImage([{ type: "text", text: "what happens" }, { type: "video_url", video_url: { url: mp4URL } }, { type: "image_url", image_url: { url: pngURL } }])
    expect(res.status).toBe(200)
    const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
    expect(turn.prompt).toBe("what happens\n[Video 1]\n[Image 1]")
    expect(turn.media).toEqual([{ name: "video-1.mp4", base64: MP4.toString("base64") }, { name: "image-1.png", base64: PNG.toString("base64") }])
    expect(fs.existsSync(JSON.parse(fs.readFileSync(record, "utf8")).dir)).toBe(false)
  }, 30_000)

  test("a PDF, a sound, or a video for a model that sees none is refused before agy starts", async () => {
    set("AGY_PATH", current)
    const cases = [
      ["gemini-3.1-pro-low", [{ type: "text", text: "summarize[attachment application/pdf]" }], /the message has a PDF$/],
      ["gemini-3.1-pro-low", [{ type: "input_audio", input_audio: { data: "AAAA", format: "mp3" } }], /the message has audio \(mp3\)$/],
      ["claude-sonnet-4-6", [{ type: "video_url", video_url: { url: mp4URL } }], /^claude-sonnet-4-6 takes no video; a Gemini model does$/],
    ]
    for (const [model, content, error] of cases) {
      fs.rmSync(record, { force: true })
      const res = await handle(home, "agy-tui://local/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content }] }) })
      expect(res.status).toBe(400)
      expect((await res.json()).error.message).toMatch(error)
      expect(fs.existsSync(record)).toBe(false)
    }
  }, 30_000)

  test("an image agy takes for text stops the turn before anything is sent", async () => {
    set("AGY_PATH", current)
    set("FAKE_TUI_NO_MEDIA", "1")
    set("AGY_TUI_ATTACH_TIMEOUT_MS", "1500")
    fs.rmSync(`${record}.turn`, { force: true })
    try {
      const res = await askImage([{ type: "text", text: "what is in the picture" }, { type: "image_url", image_url: { url: pngURL } }])
      expect(res.status).toBe(502)
      expect((await res.json()).error.message).toMatch(/^agy didn't attach the image \(it shows 0\)/)
      expect(fs.existsSync(`${record}.turn`)).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_NO_MEDIA
      delete process.env.AGY_TUI_ATTACH_TIMEOUT_MS
    }
  }, 30_000)

  test("an agy older than 1.5.19, or one that won't say its version, is refused before a turn starts", async () => {
    for (const agy of [old, silent]) {
      const res = await ask(agy)
      expect(res.status).toBe(503)
      expect((await res.json()).error.message).toMatch(/Update agy/)
      expect(fs.existsSync(record)).toBe(false)
    }
  }, 30_000)

  const sampleTools = [
    {
      type: "function",
      function: {
        name: "my-tool.v2",
        description: "Get weather for a city",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    },
    {
      type: "function",
      function: {
        name: "get_time",
        description: "Get current time for a city",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    },
  ]

  test("caller tools: text + tool call restores aliased name, reads real call ID from DB, enforces PreToolUse + PostInvocation + permissions, and isolates turnHome", async () => {
    set("AGY_PATH", current)
    const aliased = normalizeTools({ tools: sampleTools }).toExposed.get("my-tool.v2")
    set("FAKE_TUI_TEXT", "Let me check Paris.")
    set("FAKE_TUI_TOOL_CALLS", JSON.stringify([{ id: "call_db_weather_1", name: aliased, arguments: { city: "Paris" } }]))
    fs.rmSync(record, { force: true })
    fs.rmSync(`${record}.turn`, { force: true })
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          messages: [{ role: "user", content: "Weather in Paris?" }],
          tools: sampleTools,
        }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.content).toBe("Let me check Paris.")
      expect(body.choices[0].message.tool_calls).toEqual([
        { id: "call_db_weather_1", type: "function", function: { name: "my-tool.v2", arguments: '{"city":"Paris"}' } },
      ])

      const r = JSON.parse(fs.readFileSync(record, "utf8"))
      const turn = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      // Still strictly default agent, never --agent
      expect(r.args.some((a) => a === "--agent" || a.startsWith("--agent="))).toBe(false)
      expect(r.files.some((f) => f.startsWith(".agents/agents"))).toBe(false)
      // Isolated turnHome, never writing mcp_config.json into accountHome
      expect(r.home).toBe(path.join(r.dir, "home"))
      expect(fs.existsSync(path.join(home, ".gemini", "config", "mcp_config.json"))).toBe(false)
      // Targeted MCP permissions in --settings, no --dangerously-skip-permissions
      expect(r.args).not.toContain("--dangerously-skip-permissions")
      expect(r.settings.permissions).toEqual({ allow: ["mcp(t/*)"] })
      // PreToolUse denies built-in run_command and allows mcp_t_*
      expect(r.hook[0].decision).toBe("deny")
      expect(r.mcpHook[0].decision).toBe("allow")
      expect(turn.toolHookDecisions[0].decisions[0].decision).toBe("allow")
      // PostInvocation returns {} before call and terminate after call
      expect(r.postStopBefore).toEqual([{}])
      expect(turn.postStopAfter).toEqual([{ terminationBehavior: "terminate" }])
      // MCP handshake exposed both tools with alwaysLoad
      expect(r.mcpInit.discoverError).toBe(-32601)
      expect(r.mcpInit.tools.map((t) => t.name)).toEqual([aliased, "get_time"])
      expect(fs.existsSync(r.dir)).toBe(false)
    } finally {
      delete process.env.FAKE_TUI_TEXT
      delete process.env.FAKE_TUI_TOOL_CALLS
    }
  }, 30_000)

  test("parallel tool calls with no text return content: null, both calls in order, and fallback call_<hex> IDs", async () => {
    set("AGY_PATH", current)
    const aliased = normalizeTools({ tools: sampleTools }).toExposed.get("my-tool.v2")
    set("FAKE_TUI_TEXT", "")
    set("FAKE_TUI_TOOL_CALLS", JSON.stringify([
      { name: aliased, arguments: { city: "Paris" } },
      { name: "get_time", arguments: { city: "Tokyo" } },
    ]))
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          messages: [{ role: "user", content: "Paris weather and Tokyo time" }],
          tools: sampleTools,
        }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.choices[0].finish_reason).toBe("tool_calls")
      expect(body.choices[0].message.content).toBeNull()
      const calls = body.choices[0].message.tool_calls
      expect(calls).toHaveLength(2)
      expect(calls[0].id).toMatch(/^call_[0-9a-f]{24}$/)
      expect(calls[1].id).toMatch(/^call_[0-9a-f]{24}$/)
      expect(calls[0].function).toEqual({ name: "my-tool.v2", arguments: '{"city":"Paris"}' })
      expect(calls[1].function).toEqual({ name: "get_time", arguments: '{"city":"Tokyo"}' })
    } finally {
      delete process.env.FAKE_TUI_TEXT
      delete process.env.FAKE_TUI_TOOL_CALLS
    }
  }, 30_000)

  test("streamed SSE sends text deltas via live.mjs followed by indexed delta.tool_calls and finish_reason tool_calls", async () => {
    set("AGY_PATH", current)
    const aliased = normalizeTools({ tools: sampleTools }).toExposed.get("my-tool.v2")
    set("FAKE_TUI_STREAM", JSON.stringify(["Checking ", "both cities..."]))
    set("FAKE_TUI_STREAM_MS", "200")
    set("FAKE_TUI_TOOL_CALLS", JSON.stringify([
      { id: "call_sse_1", name: aliased, arguments: { city: "Paris" } },
      { id: "call_sse_2", name: "get_time", arguments: { city: "Tokyo" } },
    ]))
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          stream: true,
          messages: [{ role: "user", content: "Stream tools" }],
          tools: sampleTools,
        }),
      })
      expect(res.status).toBe(200)
      const { deltas, events } = await readStream(res)
      expect(deltas.map((d) => d.content).join("")).toBe("Checking both cities...")
      const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e))
      const tcDeltas = parsed.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? [])
      expect(tcDeltas).toEqual([
        { index: 0, id: "call_sse_1", type: "function", function: { name: "my-tool.v2", arguments: '{"city":"Paris"}' } },
        { index: 1, id: "call_sse_2", type: "function", function: { name: "get_time", arguments: '{"city":"Tokyo"}' } },
      ])
      expect(parsed.at(-1).choices[0].finish_reason).toBe("tool_calls")
      expect(events.at(-1)).toBe("[DONE]")
    } finally {
      delete process.env.FAKE_TUI_STREAM
      delete process.env.FAKE_TUI_STREAM_MS
      delete process.env.FAKE_TUI_TOOL_CALLS
    }
  }, 30_000)

  test("tool_choice filtering, none bypass, unknown tool 400, and round-2 role:tool completion", async () => {
    set("AGY_PATH", current)

    // Unknown tool_choice -> 400 before agy starts
    fs.rmSync(record, { force: true })
    const badRes = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-3.1-pro-low",
        messages: [{ role: "user", content: "hi" }],
        tools: sampleTools,
        tool_choice: { type: "function", function: { name: "nope" } },
      }),
    })
    expect(badRes.status).toBe(400)
    expect(fs.existsSync(record)).toBe(false)

    // tool_choice: "none" -> no MCP, uses accountHome directly
    fs.rmSync(record, { force: true })
    const noneRes = await handle(home, "agy-tui://local/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-3.1-pro-low",
        messages: [{ role: "user", content: "just answer" }],
        tools: sampleTools,
        tool_choice: "none",
      }),
    })
    expect(noneRes.status).toBe(200)
    const rNone = JSON.parse(fs.readFileSync(record, "utf8"))
    expect(rNone.home).toBe(home)
    expect(rNone.mcpConfig).toBeNull()
    expect(rNone.settings.permissions).toBeUndefined()

    // Named function tool_choice -> only that tool listed on MCP, plus AGENTS.md instruction
    fs.rmSync(record, { force: true })
    set("FAKE_TUI_TOOL_CALLS", JSON.stringify([{ id: "call_forced", name: "get_time", arguments: { city: "Tokyo" } }]))
    try {
      const forcedRes = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          messages: [{ role: "user", content: "time?" }],
          tools: sampleTools,
          tool_choice: { type: "function", function: { name: "get_time" } },
        }),
      })
      expect(forcedRes.status).toBe(200)
      const rForced = JSON.parse(fs.readFileSync(record, "utf8"))
      expect(rForced.mcpInit.tools.map((t) => t.name)).toEqual(["get_time"])
      expect(rForced.agentsMd).toContain("mcp_t_get_time")
    } finally {
      delete process.env.FAKE_TUI_TOOL_CALLS
    }

    // Round 2 ending with role: "tool" -> final text answer
    set("FAKE_TUI_TEXT", "Paris is 18C and sunny.")
    try {
      const round2 = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          tools: sampleTools,
          messages: [
            { role: "user", content: "Weather in Paris?" },
            { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "my-tool.v2", arguments: '{"city":"Paris"}' } }] },
            { role: "tool", tool_call_id: "call_1", content: '{"temp_c":18,"condition":"sunny"}' },
          ],
        }),
      })
      expect(round2.status).toBe(200)
      const body2 = await round2.json()
      expect(body2.choices[0].finish_reason).toBe("stop")
      expect(body2.choices[0].message.content).toBe("Paris is 18C and sunny.")
      const turn2 = JSON.parse(fs.readFileSync(`${record}.turn`, "utf8"))
      expect(turn2.prompt).toContain('Tool result (my-tool.v2, id=call_1): {"temp_c":18,"condition":"sunny"}')
    } finally {
      delete process.env.FAKE_TUI_TEXT
    }
  }, 30_000)

  test("refreshed antigravity-oauth-token inside turnHome is atomically synced back to accountHome with mode 0600", async () => {
    set("AGY_PATH", current)
    const tokenPath = tokenFile(home)
    fs.writeFileSync(tokenPath, '{"access_token":"old"}', { mode: 0o600 })
    set("FAKE_TUI_REFRESH_TOKEN", '{"access_token":"fresh-123"}')
    set("FAKE_TUI_TEXT", "done")
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          messages: [{ role: "user", content: "refresh token test" }],
          tools: sampleTools,
        }),
      })
      expect(res.status).toBe(200)
      expect(fs.readFileSync(tokenPath, "utf8")).toBe('{"access_token":"fresh-123"}')
      expect(fs.statSync(tokenPath).mode & 0o777).toBe(0o600)
    } finally {
      delete process.env.FAKE_TUI_REFRESH_TOKEN
      delete process.env.FAKE_TUI_TEXT
      fs.writeFileSync(tokenPath, "", { mode: 0o600 })
    }
  }, 30_000)

  test("toolSummary is restored when declared in a tool's schema, and abort waits for cleanup before returning", async () => {
    set("AGY_PATH", current)
    const nestedTools = [
      {
        type: "function",
        function: {
          name: "outer_cmd",
          description: "Tool declaring toolSummary",
          parameters: {
            type: "object",
            properties: { cmd: { type: "string" }, toolSummary: { type: "string" } },
            required: ["cmd", "toolSummary"],
          },
        },
      },
    ]
    set("FAKE_TUI_TEXT", "")
    set("FAKE_TUI_TOOL_CALLS", JSON.stringify([{ id: "call_ts_1", name: "outer_cmd", arguments: { cmd: "ls" } }]))
    try {
      const res = await handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          messages: [{ role: "user", content: "run outer_cmd" }],
          tools: nestedTools,
        }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments)).toEqual({
        cmd: "ls",
        toolSummary: "outer_cmd",
      })
    } finally {
      delete process.env.FAKE_TUI_TEXT
      delete process.env.FAKE_TUI_TOOL_CALLS
    }

    // Abort mid-stream: response finishes cleanly and ws is already deleted once handle() settles
    set("FAKE_TUI_STREAM", JSON.stringify(["part1", "part2", "part3", "part4"]))
    set("FAKE_TUI_STREAM_MS", "500")
    fs.rmSync(record, { force: true })
    const ac = new AbortController()
    try {
      const p = handle(home, "agy-tui://local/chat/completions", {
        method: "POST",
        signal: ac.signal,
        body: JSON.stringify({
          model: "gemini-3.1-pro-low",
          messages: [{ role: "user", content: "abort me" }],
          tools: sampleTools,
        }),
      })
      setTimeout(() => ac.abort(), 500)
      const res = await p
      expect(res.status).toBe(499)
      if (fs.existsSync(record)) {
        const r = JSON.parse(fs.readFileSync(record, "utf8"))
        expect(fs.existsSync(r.dir)).toBe(false)
      }
    } finally {
      delete process.env.FAKE_TUI_STREAM
      delete process.env.FAKE_TUI_STREAM_MS
    }
  }, 30_000)
})

// The real agy (AGY_TUI_TEST_AGY) in magpie's terminal (MAGPIE_EXE, a magpie
// with tui-helper), in an account home of a temp XDG_STATE_HOME, on an API
// key against a fake Gemini on loopback. Every other host goes to a proxy
// that isn't there, so nothing reaches the network and no account is used.
const agy = process.env.AGY_TUI_TEST_AGY
const SLOW = ["# Heading\n\n", "Some **bold** ", "words, then ", "a table:\n\n", "| a | b |\n|---|---|\n| 1 | 2 |"]
describe.skipIf(!agy || !process.env.MAGPIE_EXE)("the real agy", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-state-"))
  const id = "abcdef0123456789"
  const home = path.join(state, "magpie-agy-tui", "accounts", id)
  const brain = path.join(home, ".gemini", "antigravity-cli", "brain")
  const said = []
  const seen = []
  let fake
  const saved = {}
  const set = (k, v) => { saved[k] = process.env[k]; process.env[k] = v }

  beforeAll(() => {
    fake = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url)
        if (req.method !== "POST" || !url.pathname.includes("streamGenerateContent")) return Response.json({ models: [] })
        const body = await req.json()
        let last = ""
        for (const c of body.contents ?? []) for (const p of c.parts ?? []) {
          if (c.role === "user" && p.text) last = p.text
          if (c.role === "user" && p.inlineData) seen.push(p.inlineData)
        }
        said.push(last)
        const saw = seen.some((d) => d.mimeType === "image/png" && d.data === PNG.toString("base64"))
        // a reply in pieces, half a second apart, as Gemini streams one
        if (last.includes("stream it slowly")) {
          const enc = new TextEncoder()
          return new Response(new ReadableStream({
            async start(c) {
              for (let i = 0; i < SLOW.length; i++) {
                await Bun.sleep(500)
                const end = i === SLOW.length - 1
                const chunk = {
                  candidates: [{ content: { role: "model", parts: [{ text: SLOW[i] }] }, ...(end ? { finishReason: "STOP" } : {}), index: 0 }],
                  ...(end ? { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 30, totalTokenCount: 40 } } : {}),
                }
                c.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\r\n\r\n`))
              }
              c.close()
            },
          }), { headers: { "Content-Type": "text/event-stream" } })
        }
        const reply = last.includes("describe the picture") ? (saw ? "a one-pixel picture" : "no picture came") : last.includes("hello agy-tui") ? "pong from the fake" : last.includes("say nothing") ? null : "a title"
        if (reply === null) return new Response(JSON.stringify({ error: { code: 400, message: "the fake refused", status: "INVALID_ARGUMENT" } }), { status: 400, headers: { "Content-Type": "application/json" } })
        const chunk = {
          candidates: [{ content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP", index: 0 }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 },
        }
        return new Response(`data: ${JSON.stringify(chunk)}\r\n\r\n`, { headers: { "Content-Type": "text/event-stream" } })
      },
    })
    const ac = path.join(home, ".gemini", "antigravity-cli")
    fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true })
    fs.mkdirSync(ac, { recursive: true })
    // the API key's provider; the workspace is trusted by the plugin, not here
    fs.writeFileSync(path.join(ac, "settings.json"), JSON.stringify({ modelProvider: "gemini" }))
    fs.writeFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: {} }))
    // what the plugin checks for a signed-in account; agy here signs in
    // with the key
    fs.writeFileSync(tokenFile(home), "")
    const none = "http://127.0.0.1:9"
    set("XDG_STATE_HOME", state)
    set("AGY_PATH", agy)
    set("GEMINI_API_KEY", "fake-key")
    set("GOOGLE_GEMINI_BASE_URL", `http://127.0.0.1:${fake.port}`)
    for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) set(k, none)
    for (const k of ["NO_PROXY", "no_proxy"]) set(k, "127.0.0.1,localhost")
    set("LANG", "en_US.UTF-8")
  })
  afterAll(() => {
    fake?.stop(true)
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(state, { recursive: true, force: true })
  })

  const ask = (content, stream) => handle(home, "agy-tui://local/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "gemini-3.1-pro-low", stream, messages: [{ role: "user", content }] }),
  })

  test("a message is typed into agy, and its answer comes back", async () => {
    const res = await ask("hello agy-tui", false)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.choices[0].message.content).toBe("pong from the fake")
    expect(said.some((s) => s.includes("hello agy-tui"))).toBe(true)
    // the turn's conversation is gone from the account's home
    expect(fs.existsSync(brain) ? fs.readdirSync(brain) : []).toEqual([])
  }, 180_000)

  test("an image reaches Gemini as the image it was, beside the text, and nothing of it is kept", async () => {
    const res = await ask([{ type: "text", text: "describe the picture" }, { type: "image_url", image_url: { url: pngURL } }], false)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.choices[0].message.content).toBe("a one-pixel picture")
    expect(said.some((s) => s.includes("describe the picture") && !s.includes("image-1.png"))).toBe(true)
    // agy's copy of the upload is in the conversation, which goes with the turn
    expect(fs.existsSync(brain) ? fs.readdirSync(brain) : []).toEqual([])
  }, 180_000)

  test("a video and a TIFF reach Gemini as what they were, and nothing of them is kept", async () => {
    // a real one-second MP4 and TIFF (AGY_TUI_TEST_MEDIA), else the bytes
    // stand-ins (agy reads a file's bytes as they are)
    const dir = process.env.AGY_TUI_TEST_MEDIA
    const mp4 = dir ? fs.readFileSync(path.join(dir, "clip.mp4")) : MP4
    const tiff = dir ? fs.readFileSync(path.join(dir, "pix.tiff")) : PNG
    const from = seen.length
    const res = await ask([
      { type: "text", text: "what happens in the clip" },
      { type: "video_url", video_url: { url: `data:video/mp4;base64,${mp4.toString("base64")}` } },
      { type: "image_url", image_url: { url: `data:image/tiff;base64,${tiff.toString("base64")}` } },
    ], false)
    expect(res.status).toBe(200)
    // each request of the turn (its title's too) carries them; once each,
    // agy's images before its videos (each kind is marked on its own)
    expect([...new Set(seen.slice(from).map((d) => JSON.stringify([d.mimeType, d.data])))].map((j) => JSON.parse(j))).toEqual([["image/tiff", tiff.toString("base64")], ["video/mp4", mp4.toString("base64")]])
    expect(said.some((s) => s.includes("what happens in the clip") && !s.includes("video-1.mp4"))).toBe(true)
    expect(fs.existsSync(brain) ? fs.readdirSync(brain) : []).toEqual([])
  }, 180_000)

  test("streamed, the answer comes as chunks", async () => {
    const res = await ask("hello agy-tui, streamed", true)
    expect(res.status).toBe(200)
    const text = await res.text()
    const content = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).map((o) => o.choices?.[0]?.delta?.content ?? "").join("")
    expect(content).toBe("pong from the fake")
    expect(text.trim().endsWith("data: [DONE]")).toBe(true)
  }, 180_000)

  test("streamed, the model's own markdown comes piece by piece while agy is still writing it", async () => {
    const res = await ask("stream it slowly", true)
    expect(res.status).toBe(200)
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    const deltas = []
    let buf = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let at
      while ((at = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, at)
        buf = buf.slice(at + 2)
        if (!line.startsWith("data: {")) continue
        const content = JSON.parse(line.slice(6)).choices?.[0]?.delta?.content
        if (content) deltas.push({ content, at: Date.now() })
      }
    }
    expect(deltas.map((d) => d.content).join("")).toBe(SLOW.join(""))
    expect(deltas.length).toBeGreaterThanOrEqual(3)
    // the pieces came 2s apart end to end; at least half of that shows
    expect(deltas.at(-1).at - deltas[0].at).toBeGreaterThanOrEqual(1_000)
    expect(fs.existsSync(brain) ? fs.readdirSync(brain) : []).toEqual([])
    const convs = path.join(home, ".gemini", "antigravity-cli", "conversations")
    expect(fs.existsSync(convs) ? fs.readdirSync(convs) : []).toEqual([])
  }, 180_000)

  test("agy's first-run screens, marked not passed by `agy models`, don't hold the turn", async () => {
    // what `agy models` leaves in a home that has signed in (the 504 "no
    // prompt in 90s" a user met on 0.1.3)
    const file = path.join(home, ".gemini", "antigravity-cli", "cache", "onboarding.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ consumerOnboardingComplete: false, enterpriseOnboardingComplete: false, onboardingComplete: false }))
    const res = await ask("hello agy-tui, after agy models", false)
    expect(res.status).toBe(200)
    expect((await res.json()).choices[0].message.content).toBe("pong from the fake")
  }, 180_000)

  test("a turn agy answers with nothing is an error with what agy drew", async () => {
    const res = await ask("say nothing", false)
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.error.message).toMatch(/^agy answered nothing:\n⚠ .*the fake refused/)
    expect(body.error.message).not.toContain("────")
  }, 180_000)

  test("signed out, the account is told to sign in again", async () => {
    const res = await handle(path.join(state, "nobody"), "agy-tui://local/chat/completions", { body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }) })
    expect(res.status).toBe(401)
    expect(res.headers.get("X-Magpie-Sign-In")).toBe("expired")
  })
})
