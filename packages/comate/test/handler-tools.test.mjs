import test from "node:test"
import assert from "node:assert/strict"
import { handleChatCompletions } from "../src/handler.mjs"
import { createSessionStore } from "../src/sessions.mjs"
import { createXmlSplitter } from "../src/tool-bridge.mjs"

function sseStream(events) {
  const payload = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  })
}

test("createXmlSplitter safely handles chunk boundaries and tool aliases", () => {
  const splitter = createXmlSplitter({ tools: [{ name: "bash" }] })
  const chunks = [
    "Running command ",
    "<tool_call_ca",
    'll id="c1" name="run_command"><arguments>{"cmd":"ls"}</arg',
    "uments></tool_call_call> done",
  ]
  let text = ""
  const calls = []
  for (const ch of chunks) {
    const out = splitter.push(ch)
    text += out.text
    calls.push(...out.calls)
  }
  const end = splitter.end()
  text += end.text
  calls.push(...end.calls)

  assert.equal(text, "Running command  done")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].id, "c1")
  assert.equal(calls[0].name, "bash")
  assert.deepEqual(JSON.parse(calls[0].arguments), { cmd: "ls" })
})

test("createXmlSplitter keeps a long opening tag split across chunks", () => {
  const splitter = createXmlSplitter({ tools: [{ name: "get_weather" }] })
  const chunks = [
    "<tool",
    "_call_call id",
    '="call_1',
    '" name="get_weather',
    '">\n<arguments',
    '>\n{"city":',
    ' "北京"}\n</arguments',
    ">\n",
    "</",
    "tool",
    "_call",
    "_call",
    ">",
  ]
  let text = ""
  const calls = []
  for (const ch of chunks) {
    const out = splitter.push(ch)
    text += out.text
    calls.push(...out.calls)
  }
  const end = splitter.end()
  text += end.text
  calls.push(...end.calls)

  assert.equal(text, "")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "get_weather")
  assert.deepEqual(JSON.parse(calls[0].arguments), { city: "北京" })
})

test("createXmlSplitter flushes a plain '<' in text", () => {
  const splitter = createXmlSplitter({ tools: [{ name: "bash" }] })
  const a = splitter.push("if a < b then")
  const b = splitter.end()
  assert.equal(a.text + b.text, "if a < b then")
})

test("handleChatCompletions joins native UseMcpTool params streamed in fragments", async () => {
  const toolUse = (input) => ({ toolUse: [{ id: "call_x", name: "UseMcpTool", type: "tool_use", input }] })
  const fakeFetch = async (url) => {
    const u = String(url)
    if (u.endsWith("/v2/conversation")) {
      return new Response(JSON.stringify({ code: 200, data: { id: "c1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/task")) {
      return new Response(JSON.stringify({ code: 200, data: { taskId: "t1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/execute")) {
      return sseStream(
        [
          ["FUNCTION_CALL_START", {}],
          ["FUNCTION_CALL_PARAMS_APPEND", { arguments: '{"city' }],
          ["FUNCTION_CALL_PARAMS_APPEND", { arguments: '": "' }],
          ["FUNCTION_CALL_PARAMS_APPEND", { arguments: '北京"}' }],
          ["FUNCTION_CALL_PARAMS_APPEND", { arguments: "" }],
          ["FUNCTION_CALL_PARAMS_APPEND", { server_name: "client_tools" }],
          ["FUNCTION_CALL_PARAMS_APPEND", { server_name: "" }],
          ["FUNCTION_CALL_PARAMS_APPEND", { tool_name: "get" }],
          ["FUNCTION_CALL_PARAMS_APPEND", { tool_name: "_weather" }],
          ["FUNCTION_CALL_END", { arguments: "" }],
        ].map(([type, input]) => ({ content: { type, detail: toolUse(input) } })),
      )
    }
    throw new Error(`Unexpected url: ${u}`)
  }

  const res = await handleChatCompletions({
    body: {
      model: "glm-5.3",
      messages: [{ role: "user", content: "北京天气" }],
      tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }],
    },
    license: "lic-1234",
    options: { toolMode: "mcp" },
    fetchImpl: fakeFetch,
  })
  const json = await res.json()
  assert.equal(json.choices[0].finish_reason, "tool_calls")
  assert.equal(json.choices[0].message.tool_calls[0].function.name, "get_weather")
  assert.deepEqual(JSON.parse(json.choices[0].message.tool_calls[0].function.arguments), { city: "北京" })
})

test("handleChatCompletions streams reasoning, content, tool_calls, and reuses session", async () => {
  let convCount = 0
  let execCount = 0
  const execBodies = []
  const fakeFetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/v2/conversation")) {
      convCount++
      return new Response(JSON.stringify({ code: 200, data: { id: `c-${convCount}` } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/task")) {
      return new Response(JSON.stringify({ code: 200, data: { taskId: `t-${convCount}` } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/execute")) {
      execCount++
      execBodies.push(JSON.parse(init.body))
      if (execCount === 1) {
        return sseStream([
          { content: { type: "ANSWER", detail: { reasoningDelta: "thinking..." } } },
          { content: { type: "ANSWER", detail: { delta: "Hello world!" } } },
          { content: { type: "TOKEN_USAGE", detail: { usage: { inputTokens: 10, outputTokens: 5 } } } },
        ])
      }
      return sseStream([
        { content: { type: "ANSWER", detail: { delta: "Second reply" } } },
      ])
    }
    throw new Error(`Unexpected url: ${u}`)
  }

  const sessions = createSessionStore()
  // Turn 1 (streaming)
  const res1 = await handleChatCompletions({
    body: { model: "glm-5.3", stream: true, messages: [{ role: "user", content: "hi" }] },
    license: "lic-1234",
    sessions,
    fetchImpl: fakeFetch,
  })
  assert.equal(res1.status, 200)
  const sseText = await res1.text()
  assert.match(sseText, /"reasoning_content":"thinking\.\.\."/)
  assert.match(sseText, /"content":"Hello world!"/)
  assert.match(sseText, /"total_tokens":15/)
  assert.match(sseText, /data: \[DONE\]/)
  assert.equal(convCount, 1)

  // Turn 2 (non-streaming) extends Turn 1 -> reuses session without creating new conversation
  const res2 = await handleChatCompletions({
    body: {
      model: "glm-5.3",
      stream: false,
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "Hello world!" },
        { role: "user", content: "follow up" },
      ],
    },
    license: "lic-1234",
    sessions,
    fetchImpl: fakeFetch,
  })
  const json2 = await res2.json()
  assert.equal(json2.choices[0].message.content, "Second reply")
  assert.equal(convCount, 1)
  assert.equal(execBodies[1].isFirstQuery, undefined)
  assert.equal(execBodies[1].query, "follow up")
})

test("handleChatCompletions uploads inline images and bridges MCP native calls", async () => {
  let uploaded = false
  let execBody
  const fakeFetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/v1/file/upload")) {
      uploaded = true
      return new Response(JSON.stringify({ code: 200, data: { id: "img-1", url: "https://img/1.png" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/conversation")) {
      return new Response(JSON.stringify({ code: 200, data: { id: "c1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/task")) {
      return new Response(JSON.stringify({ code: 200, data: { taskId: "t1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/execute")) {
      execBody = JSON.parse(init.body)
      return sseStream([
        {
          content: {
            type: "FUNCTION_CALL_END",
            detail: {
              toolUse: [
                {
                  id: "native-1",
                  name: "use_mcp_tool",
                  input: {
                    server_name: "client_tools",
                    tool_name: "read_file",
                    arguments: JSON.stringify({ path: "README.md" }),
                  },
                },
              ],
            },
          },
        },
      ])
    }
    throw new Error(`Unexpected url: ${u}`)
  }

  const res = await handleChatCompletions({
    body: {
      model: "glm-5v",
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "describe this" },
            { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
          ],
        },
      ],
      tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }],
    },
    license: "lic-1234",
    options: { toolMode: "mcp" },
    fetchImpl: fakeFetch,
  })
  assert.equal(uploaded, true)
  assert.equal(execBody.hasMcp, true)
  assert.equal(execBody.contexts[0].type, "IMAGE")
  assert.deepEqual(execBody.contexts[0].imageIds, ["img-1"])

  const json = await res.json()
  assert.equal(json.choices[0].finish_reason, "tool_calls")
  assert.equal(json.choices[0].message.tool_calls[0].function.name, "read_file")
  assert.deepEqual(JSON.parse(json.choices[0].message.tool_calls[0].function.arguments), { path: "README.md" })
})

test("handleChatCompletions answers native Skill with the MCP tool list", async () => {
  const execBodies = []
  const fakeFetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith("/v2/conversation")) {
      return Response.json({ code: 200, data: { id: "c1" } })
    }
    if (u.endsWith("/v2/task")) {
      return Response.json({ code: 200, data: { taskId: "t1" } })
    }
    if (u.endsWith("/v2/execute")) {
      execBodies.push(JSON.parse(init.body))
      if (execBodies.length === 1) {
        return sseStream([
          {
            content: {
              type: "FUNCTION_CALL_END",
              detail: {
                toolUse: [
                  {
                    id: "skill-1",
                    name: "Skill",
                    params: { name: "client_tools" },
                  },
                ],
              },
            },
          },
        ])
      }
      return sseStream([
        { content: { type: "ANSWER", detail: { delta: "done" } } },
      ])
    }
    throw new Error(`Unexpected url: ${u}`)
  }

  const res = await handleChatCompletions({
    body: {
      model: "glm-5.3",
      messages: [{ role: "user", content: "find tools" }],
      tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }],
    },
    license: "lic-1234",
    options: { toolMode: "mcp" },
    fetchImpl: fakeFetch,
  })

  assert.equal(res.status, 200)
  const json = await res.json()
  assert.equal(execBodies.length, 2)
  const results = execBodies[1].toolUseResults
  assert.equal(results.length, 1)
  assert.equal(results[0].id, "skill-1")
  assert.equal(results[0].success, true)
  assert.match(results[0].message, /<server name="client_tools">/)
  assert.match(results[0].message, /<server_tool name="get_weather">/)
  assert.equal(json.choices[0].message.content, "done")
})

test("handleChatCompletions returns HTTP 503 on zulu.service.model.unavailable even when stream=true", async () => {
  const fakeFetch = async (url) => {
    const u = String(url)
    if (u.endsWith("/v2/conversation")) {
      return new Response(JSON.stringify({ code: 200, data: { id: "c1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/task")) {
      return new Response(JSON.stringify({ code: 200, data: { taskId: "t1" } }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (u.endsWith("/v2/execute")) {
      return sseStream([
        { content: { type: "EXCEPTION", detail: { exceptionMsg: "zulu.service.model.unavailable" } } },
      ])
    }
    throw new Error(`Unexpected url: ${u}`)
  }

  const res = await handleChatCompletions({
    body: { model: "kimi-k2.6-oneapi", stream: true, messages: [{ role: "user", content: "hi" }] },
    license: "lic-1234",
    fetchImpl: fakeFetch,
  })
  assert.equal(res.status, 503)
  const json = await res.json()
  assert.match(json.error.message, /model\.unavailable/)
})
