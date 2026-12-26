import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { CatPawAuthPlugin, _internal } from "./index.mjs"
import { parseNativeSnapshot } from "./native_proto.mjs"
import { fakeCatPaw } from "./fake.mjs"

// A model writes white space round a tool's name now and then
// (" mcp__example__get_item", plugins#3002). An agent knows no such tool.
// All of it runs against fake.mjs: no request leaves this process.

let fake
let realFetch
let native
let text
const auth = async () => ({ type: "oauth", access: fake.state.token, expires: 0, source: "web", accountId: "Tester" })
const client = { auth: { set: async () => {} } }

beforeAll(async () => {
  fake = fakeCatPaw()
  realFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith("https://ai.catpaw.meituan.com")) return realFetch(url.replace("https://ai.catpaw.meituan.com", fake.url), init)
    throw new Error(`a test asked for ${url}`)
  }
  native = await (await CatPawAuthPlugin({ client }, { nativeTools: true })).auth.loader(auth)
  text = await (await CatPawAuthPlugin({ client })).auth.loader(auth)
})
afterAll(() => {
  globalThis.fetch = realFetch
  fake.server.stop(true)
})
beforeEach(() => fake.state.reset())

const fn = (name, prop) => ({ type: "function", function: { name, description: name, parameters: { type: "object", properties: { [prop]: { type: "string" } }, required: [prop] } } })
const tools = [fn("pwsh", "command"), fn("mcp__example__get_item", "id")]
const use = (toolCallId, toolName, toolParams) => ({ type: "tool_use", toolCallId, toolName, toolParams })
const say = (t) => ({ type: "text", text: t })
const frame = (finished, ...content) => ({ message: { id: "m1", finished, content } })
const ask = (loader, body) => loader.fetch("https://ai.catpaw.meituan.com/v1/chat/completions", {
  method: "POST",
  body: JSON.stringify({ model: "longcat-2.0", stream: false, tool_choice: "auto", tools, messages: [{ role: "user", content: "go" }], ...body }),
})
const history = (name) => [
  { role: "user", content: "go" },
  { role: "assistant", content: "On it.", tool_calls: [{ id: "c1", type: "function", function: { name, arguments: '{"id":"7"}' } }] },
  { role: "tool", tool_call_id: "c1", content: "seven" },
  { role: "user", content: "and now?" },
]

// a stream as its agent reads it
async function read(res) {
  const out = { text: "", calls: [], finish: null, error: null }
  for (const line of (await res.text()).split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue
    const f = JSON.parse(line.slice(6))
    if (f.error) out.error = f.error.message
    const c = f.choices?.[0]
    if (!c) continue
    out.text += c.delta.content ?? ""
    for (const t of c.delta.tool_calls ?? []) {
      const cur = (out.calls[t.index] ??= { name: "", args: "" })
      cur.name += t.function?.name ?? ""
      cur.args += t.function?.arguments ?? ""
    }
    if (c.finish_reason) out.finish = c.finish_reason
  }
  return out
}

describe("a reply's tool name with white space round it, native tools on", () => {
  for (const [what, name] of [["before it", " mcp__example__get_item"], ["after it", "mcp__example__get_item "], ["a line and a tab", "\n\tmcp__example__get_item\r\n"], ["a wide space", "\u3000mcp__example__get_item\u00a0"]])
    test(`${what}: the call has the tool's name`, async () => {
      fake.state.turnFramesQueue = [[frame(true, say("Looking"), use("c1", name, '{"id":"7"}'))]]
      const res = await ask(native)
      expect(res.status).toBe(200)
      const choice = (await res.json()).choices[0]
      expect(choice.finish_reason).toBe("tool_calls")
      expect(choice.message.tool_calls.map((c) => [c.id, c.function])).toEqual([["c1", { name: "mcp__example__get_item", arguments: '{"id":"7"}' }]])
    })

  test("streamed, with the name still to come in the first frame: one call, whole", async () => {
    fake.state.turnFramesQueue = [[
      frame(false, say("Look"), use("c1", " ", "")),
      frame(false, say("Looking"), use("c1", " mcp__example__get_item", '{"id":')),
      frame(true, say("Looking"), use("c1", " mcp__example__get_item", '{"id":"7"}')),
    ]]
    expect(await read(await ask(native, { stream: true }))).toEqual({ text: "Looking", calls: [{ name: "mcp__example__get_item", args: '{"id":"7"}' }], finish: "tool_calls", error: null })
  })

  test("white space alone is no call, and its arguments go nowhere; the call beside it goes through", async () => {
    for (const blank of ["", " ", "\n\t"]) {
      const content = [use("c0", blank, '{"id":"lost"}'), use("c1", "pwsh", '{"command":"ls"}')]
      fake.state.turnFramesQueue = [[frame(true, ...content)], [frame(true, ...content)]]
      const res = await ask(native, { stream: true })
      expect(await read(res)).toEqual({ text: "", calls: [{ name: "pwsh", args: '{"command":"ls"}' }], finish: "tool_calls", error: null })
      const whole = await (await ask(native)).text()
      expect(JSON.parse(whole).choices[0].message.tool_calls.map((c) => c.function.name)).toEqual(["pwsh"])
      expect(whole).not.toContain("lost")
    }
  })

  test("a turn whose only call has no name is an error, with words before it or none, never an answer that finished", async () => {
    for (const words of [[], [say("I'll look it up.")]]) {
      const frames = [frame(true, ...words, use("c0", "  ", '{"id":"lost"}'))]
      fake.state.turnFramesQueue = [frames, frames]
      const got = await read(await ask(native, { stream: true }))
      expect(got.error).toContain("called a tool without naming it")
      expect(got.finish).toBeNull()
      expect(got.calls).toEqual([])
      const res = await ask(native)
      expect(res.status).toBe(502)
      expect((await res.json()).error.message).toContain("called a tool without naming it")
    }
  })

  test("a name that is still none once trimmed is refused as before", () => {
    for (const name of ["get item", "x".repeat(129), "get(item)", undefined])
      expect(() => parseNativeSnapshot({ finished: true, content: [use("c1", name, "{}")] })).toThrow("invalid toolName")
  })
})

describe("a history that holds such a name, native tools on", () => {
  test("goes by the native tools, the name trimmed and the call and its result still paired", async () => {
    const bodies = []
    for (const name of [" mcp__example__get_item", "mcp__example__get_item\n", "mcp__example__get_item"]) {
      fake.state.reset()
      fake.state.turnFramesQueue = [[frame(true, say("done"))]]
      const res = await ask(native, { messages: history(name) })
      expect(res.status).toBe(200)
      expect(fake.state.turnBodies[0].toolConfigs.map((c) => c.name)).toEqual(["pwsh", "mcp__example__get_item"])
      const sent = fake.state.roundBodies[0].messages.map((m) => m.content)
      expect(sent[1]).toEqual([say("On it."), { type: "tool_use", toolCallId: "c1", toolName: "mcp__example__get_item", toolParams: '{"id":"7"}' }])
      expect(sent[2]).toEqual([{ type: "tool_result", toolCallId: "c1", toolResult: "seven" }])
      bodies.push(JSON.stringify(sent))
    }
    expect(new Set(bodies).size).toBe(1)
  })

  test("any other name goes by the text path, which answers", async () => {
    for (const name of [" ", "get item", "x".repeat(129)]) {
      fake.state.reset()
      const res = await ask(native, { messages: history(name) })
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].message.content).toContain("你好")
      expect(fake.state.turnBodies[0].toolConfigs).toEqual([])
      expect(fake.state.rounds).toBe(1)
    }
  })
})

describe("the text path", () => {
  const { resolveToolName } = _internal
  const called = async (offered, name, args) => {
    fake.state.turnFramesQueue = [[{ message: { content: [say("Looking"), use("c1", name, args)], finished: true } }]]
    return (await (await ask(text, { tools: offered })).json()).choices[0].message.tool_calls?.map((c) => c.function)
  }

  test("a name with white space round it is the tool it names, where another is spelled like it but for a separator", async () => {
    expect(await called([fn("readfile", "path"), fn("read_file", "path")], " read_file", '{"path":"a"}')).toEqual([{ name: "read_file", arguments: '{"path":"a"}' }])
  })

  test("the tool's own name but for white space reaches the agent without a needed argument too, as the plain name does", async () => {
    expect(await called(tools, "pwsh", "{}")).toEqual([{ name: "pwsh", arguments: "{}" }])
    expect(await called(tools, " pwsh", "{}")).toEqual([{ name: "pwsh", arguments: "{}" }])
  })

  test("white space alone calls no tool, a tool with no Latin letter in its name neither", async () => {
    expect(await called([fn("读取", "path")], "  ", '{"path":"a"}')).toBeUndefined()
    expect(resolveToolName("\n", [fn("读取", "path")])).toBeNull()
  })

  // a reply that is the call as the prompt asks for it, with the tools of a request
  const wrote = async (offered, name, args, stream = false) => {
    fake.state.reset()
    const frames = [frame(true, say(JSON.stringify({ tool_calls: [{ name, arguments: args }] })))]
    fake.state.turnFramesQueue = [frames, frames]
    return ask(text, { tools: offered, stream })
  }
  const reached = async (offered, name, args) => (await (await wrote(offered, name, args)).json()).choices[0].message.tool_calls?.map((c) => [c.function.name, JSON.parse(c.function.arguments)])

  test("a call to 写入, with 读取 and read offered, gets what any tool it wasn't given gets", async () => {
    const offered = [fn("读取", "path"), fn("read", "path")]
    for (const name of ["写入", "write"]) {
      const res = await wrote(offered, name, { path: "a" })
      expect(res.status).toBe(200)
      const choice = (await res.json()).choices[0]
      expect(choice.message.tool_calls).toBeUndefined()
      expect(choice.finish_reason).toBe("stop")
      expect(choice.message.content).toContain(name)
      // asked once more, with the names it has
      expect(fake.state.turns).toBe(2)
      expect(fake.state.conversations.at(-1).prompt).toContain("Call only these tools, by their exact names: 读取, read.")
      const got = await read(await wrote(offered, name, { path: "a" }, true))
      expect([got.calls, got.finish, got.error]).toEqual([[], "stop", null])
      expect(got.text).toContain(name)
      // as a tool_use block
      expect(await called(offered, name, '{"path":"a"}')).toBeUndefined()
    }
  })

  test("two tools with no Latin letter in their names: each is reached by its own call", async () => {
    const offered = [fn("读取", "path"), fn("写入", "path")]
    for (const name of ["读取", "写入", " 写入\n"]) {
      expect(await reached(offered, name, { path: "a" })).toEqual([[name.trim(), { path: "a" }]])
      expect(await called(offered, name, '{"path":"a"}')).toEqual([{ name: name.trim(), arguments: '{"path":"a"}' }])
    }
  })

  test("a name is near a tool's only when their letters outside a-z are the same", () => {
    const to = (name, ...names) => resolveToolName(name, names.map((n) => fn(n, "path")))
    // partly Latin: 读取2 and 写入2 differ by more than a separator
    expect(to("写入2", "读取2")).toBeNull()
    expect(to("写入2", "读取2", "写入2")).toBe("写入2")
    expect(to("读取-2", "写入_2", "读取_2")).toBe("读取_2")
    expect(to("Read_文件", "read写入", "read文件")).toBe("read文件")
    // near two tools is near none
    expect(to("读取2", "读取_2", "读取2_")).toBeNull()
    // no a-z or digit in the name: itself or nothing, by a prefix neither
    expect(to("读取", "读取并删除")).toBeNull()
    expect(to("读取并删除", "读取")).toBeNull()
    expect(to("读取2", "读取")).toBeNull()
    expect(to("📁", "📂")).toBeNull()
    expect(to("📁read", "📁")).toBeNull()
    // a prefix whose rest is letters outside a-z is another name
    expect(to("read写入", "read")).toBeNull()
    expect(to("读取file", "读取file_text")).toBe("读取file_text")
    // vowel signs are letters too: กิน and กัน are two words
    expect(to("กิน2", "กัน2")).toBeNull()
  })

  test("Latin names go where they went", () => {
    const names = ["todowrite", "read", "powershell", "mcp__a__get_item", "web_fetch", "webfetch2", "readx", "v2_run"].map((n) => fn(n, "path"))
    const went = { todo_write: "todowrite", "Todo-Write": "todowrite", read_file: "read", READ: "read", powershell_command: "powershell", power: "powershell", mcp_a_get_item: "mcp__a__get_item", "web.fetch": "web_fetch", webfetch: "web_fetch", web: null, V2run: "v2_run", grep: null, "2": null }
    expect(Object.fromEntries(Object.keys(went).map((n) => [n, resolveToolName(n, names)]))).toEqual(went)
  })

  test("an argument with no Latin letter in its name stays under it, and a Latin one still finds its spelling", async () => {
    const write = fn("write", "内容")
    write.function.parameters.properties.filePath = { type: "string" }
    expect(await reached([write], "write", { 路径: "a", file_path: "b" })).toEqual([["write", { 路径: "a", filePath: "b" }]])
  })
})
