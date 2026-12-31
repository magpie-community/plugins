// A tool call is matched to a declared tool by exact name, then by a prefix.
// 读取 is a prefix of 读取并删除, so with only 读取并删除 offered, a call to 读取
// ran it. Letters outside a-z now have to be the same in both names; a call
// left without a tool ends as one to any unknown name does.
import { test, expect } from "bun:test"
import { OrcaTermAuthPlugin, _internal } from "./index.mjs"

process.env.ORCATERM_NO_PACE = "1"

const tool = (name) => ({
  type: "function",
  function: { name, parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
})
const written = (name) => JSON.stringify({ tool_calls: [{ name, arguments: { path: "a.txt" } }] })
const ran = (name, tools, body = written(name)) =>
  _internal.callsOfBody(body, { tools: tools.map(tool), toolChoice: "auto" }).calls.map((c) => c.function.name)

test("a name in another script reaches its own tool only", () => {
  for (const [name, tools, want] of [
    ["读取", ["读取并删除"], []],
    ["读取并删除", ["读取"], []],
    ["读取", ["读取2"], []],
    ["读取2", ["读取"], []],
    ["read写入", ["read"], []],
    ["read", ["read写入"], []],
    ["读", ["读取", "写入"], []],
    ["читать", ["читать_и_удалить"], []],
    // का is क with a vowel sign, which Unicode counts as a mark, not a letter
    ["read_क", ["read_का"], []],
    ["读取", ["读取并删除", "读取"], ["读取"]],
    ["写入", ["读取", "写入"], ["写入"]],
    ["read写入", ["read", "read写入"], ["read写入"]],
    ["ЧИТАТЬ", ["читать"], ["читать"]],
    // drifted in a-z only
    ["read写入", ["read写入_file"], ["read写入_file"]],
  ]) {
    expect([name, tools, ran(name, tools)]).toEqual([name, tools, want])
    expect([name, tools, ran(name, tools, written(name) + "}")]).toEqual([name, tools, want])
  }
})

test("Latin names go where they went", () => {
  for (const [name, tools, want] of [
    ["Read_File", ["read_file"], ["read_file"]],
    ["read", ["read_file"], ["read_file"]],
    ["read_file_v2", ["read", "read_file"], ["read_file"]],
    ["web", ["web_search", "web_browse"], []],
    ["write", ["read"], []],
    ["read-file", ["read_file"], []],
  ]) {
    expect([name, tools, ran(name, tools)]).toEqual([name, tools, want])
  }
})

const frame = (content) => `data: ${JSON.stringify({ content, reasoningContent: "", type: "ai", code: 0 })}\n\n`
const pieces = (s, n) => Array.from({ length: Math.ceil(s.length / n) }, (_, i) => s.slice(i * n, (i + 1) * n))

/** One chat through the plugin's fetch: what the caller gets, and how often OrcaTerm was asked. */
async function chat(reply, tools, stream) {
  const realFetch = globalThis.fetch
  let turns = 0
  globalThis.fetch = async () => {
    turns++
    return new Response(pieces(reply, 5).map(frame).join("") + "data: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })
  }
  try {
    const plugin = await OrcaTermAuthPlugin({ client: { app: { log: () => {} } } })
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "uin=12345; skey=SECRET123456" }))
    const res = await loader.fetch("https://lightai.cloud.tencent.com/assistant/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "TokenHub/glm-5.3",
        stream,
        tools: tools.map(tool),
        messages: [{ role: "user", content: "read a.txt" }],
      }),
    })
    const text = await res.text()
    const got = { status: res.status, content: "", calls: [], error: null, finish: null, turns }
    const events = stream
      ? text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)))
      : [JSON.parse(text)]
    for (const j of events) {
      if (j.error) got.error = { code: j.error.code, message: j.error.message }
      const ch = j.choices?.[0]
      const said = ch?.delta ?? ch?.message
      got.content += said?.content ?? ""
      for (const c of said?.tool_calls ?? []) got.calls.push(c.function.name)
      if (ch?.finish_reason) got.finish = ch.finish_reason
    }
    return got
  } finally {
    globalThis.fetch = realFetch
  }
}

const shapes = {
  "the instructed object": (n) => written(n),
  "a mended object": (n) => written(n) + "}",
  "a tagged object": (n) => `<tool_call>${JSON.stringify({ name: n, arguments: { path: "a.txt" } })}</tool_call>`,
  "a bare object": (n) => JSON.stringify({ name: n, arguments: { path: "a.txt" } }),
  "a broken bare object": (n) => `{"name":"${n}","arguments":{"path":"a.txt"`,
  "name({…})": (n) => `${n}({"path":"a.txt"})`,
}

for (const [label, shape] of Object.entries(shapes)) {
  for (const stream of [true, false]) {
    test(`${label}, ${stream ? "streamed" : "not streamed"}: 读取 with only 读取并删除 offered ends as an unknown tool does`, async () => {
      const got = await chat(shape("读取"), ["读取并删除"], stream)
      const unknown = await chat(shape("write"), ["read_and_delete"], stream)
      expect(got.calls).toEqual([])
      expect({ ...got, content: got.content.replaceAll("读取", "write") }).toEqual(unknown)
      // it ends in an error or in the text itself, never in nothing
      expect(got.error?.message || got.content).toBeTruthy()
    })
  }
}
