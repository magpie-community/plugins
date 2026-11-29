import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { agyEnv, answerOf, attached, handle, homeOfAuth, modelEntry, parseModels, pastedPaths, promptOf, screenTail, tokenFile, turnOf, writeImages } from "./index.mjs"

// a 1x1 PNG, and the same as a data: URL
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64")
const pngURL = `data:image/png;base64,${PNG.toString("base64")}`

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
  test("a tool result, or a part agy can't attach, is refused, not dropped", () => {
    expect(() => promptOf([{ role: "user", content: "a" }, { role: "tool", content: "b" }])).toThrow(/tool/)
    expect(() => promptOf([{ role: "user", content: [{ type: "input_audio", input_audio: { data: "AAAA", format: "wav" } }] }])).toThrow(/text and images only/)
    expect(() => promptOf([{ role: "user", content: [{ type: "file", file: { file_data: "data:application/pdf;base64,JVBERi0=" } }] }])).toThrow(/not an image/)
  })
  test("the last message is the user's", () => {
    expect(() => promptOf([{ role: "user", content: "a" }, { role: "assistant", content: "b" }])).toThrow(/user/)
  })
})

describe("turnOf", () => {
  test("an image is attached, and marked where it was in the text", () => {
    const t = turnOf([{ role: "user", content: [{ type: "text", text: "What is in it?" }, { type: "image_url", image_url: { url: pngURL } }] }])
    expect(t.prompt).toBe("What is in it?\n[Image 1]")
    expect(t.images).toHaveLength(1)
    expect(t.images[0].type).toBe("image/png")
    expect(Buffer.compare(t.images[0].data, PNG)).toBe(0)
  })
  test("every turn's images come, in the order they were sent", () => {
    const jpeg = `data:image/jpg;base64,${PNG.toString("base64")}`
    const t = turnOf([
      { role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }, { type: "text", text: "first" }] },
      { role: "assistant", content: "a cat" },
      { role: "user", content: [{ type: "text", text: "and this?" }, { type: "input_image", image_url: jpeg }, { type: "file", file: { file_data: pngURL } }] },
    ])
    expect(t.prompt).toBe("User: [Image 1]\nfirst\n\nAssistant: a cat\n\nUser: and this?\n[Image 2]\n[Image 3]")
    expect(t.images.map((im) => im.type)).toEqual(["image/png", "image/jpeg", "image/png"])
  })
  test("an image alone is a message", () => {
    expect(turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url: pngURL } }] }]).prompt).toBe("[Image 1]")
  })
  test("a link to an image, a type agy doesn't attach, or an empty or oversized one is refused", () => {
    const one = (url) => () => turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url } }] }])
    expect(one("https://example.invalid/cat.png")).toThrow(/inline/)
    expect(one("data:image/heic;base64,AAAA")).toThrow(/not image\/heic/)
    expect(one("data:image/png;base64,")).toThrow(/empty/)
    expect(one("data:image/svg+xml,%E0%A4%A")).toThrow(/can't be read/)
    expect(turnOf([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/svg+xml,%3Csvg%2F%3E" } }] }]).images[0].data.toString()).toBe("<svg/>")
    expect(one(`data:image/png;base64,${Buffer.alloc(21 * 1024 * 1024).toString("base64")}`)).toThrow(/up to 20 MB/)
  })
  test("text alone is pasted as it was", () => {
    expect(turnOf([{ role: "user", content: "hi" }])).toEqual({ prompt: "hi", images: [] })
  })
})

describe("attaching", () => {
  test("each image is written to the turn's folder, named in order", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-tui-images-"))
    try {
      const files = writeImages(path.join(dir, "attachments"), [{ type: "image/png", data: PNG }, { type: "image/jpeg", data: PNG }])
      expect(files.map((f) => path.relative(dir, f))).toEqual([path.join("attachments", "image-1.png"), path.join("attachments", "image-2.jpg")])
      expect(Buffer.compare(fs.readFileSync(files[0]), PNG)).toBe(0)
      expect(writeImages(path.join(dir, "none"), [])).toEqual([])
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
  test("Gemini's and Claude's models say they take images, others say nothing", () => {
    expect(modelEntry({ id: "gemini-3.1-pro-low", name: "G" }).capabilities.input.image).toBe(true)
    expect(modelEntry({ id: "claude-sonnet-4-6", name: "C" }).capabilities.input.image).toBe(true)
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
})

// The real agy (AGY_TUI_TEST_AGY) in magpie's terminal (MAGPIE_EXE, a magpie
// with tui-helper), in an account home of a temp XDG_STATE_HOME, on an API
// key against a fake Gemini on loopback. Every other host goes to a proxy
// that isn't there, so nothing reaches the network and no account is used.
const agy = process.env.AGY_TUI_TEST_AGY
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

  test("streamed, the answer comes as chunks", async () => {
    const res = await ask("hello agy-tui, streamed", true)
    expect(res.status).toBe(200)
    const text = await res.text()
    const content = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).map((o) => o.choices?.[0]?.delta?.content ?? "").join("")
    expect(content).toBe("pong from the fake")
    expect(text.trim().endsWith("data: [DONE]")).toBe(true)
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
