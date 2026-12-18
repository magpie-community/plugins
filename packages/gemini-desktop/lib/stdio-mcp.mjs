import { buildTools } from "./tools.mjs"
import { readLocalPluginVersion } from "./updater.mjs"

const PROTOCOL_VERSION = "2024-11-05"

function writeMessage(obj, useContentLength = false) {
  const json = JSON.stringify(obj)
  if (useContentLength) {
    const bytes = Buffer.byteLength(json, "utf8")
    process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`)
  } else {
    process.stdout.write(`${json}\n`)
  }
}

export async function runStdioMcpServer(pluginInput = {}) {
  const toolsMap = buildTools(pluginInput)
  let detectedContentLength = false
  let buffer = Buffer.alloc(0)

  const handleRequest = async (msg) => {
    if (!msg || typeof msg !== "object") return
    const { id, method, params } = msg

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return
    }

    if (method === "initialize") {
      writeMessage(
        {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {}, prompts: {} },
            serverInfo: {
              name: "magpie-gemini-desktop",
              version: readLocalPluginVersion(),
            },
          },
        },
        detectedContentLength
      )
      return
    }

    if (method === "ping") {
      writeMessage({ jsonrpc: "2.0", id, result: {} }, detectedContentLength)
      return
    }

    if (method === "prompts/list") {
      const promptDesc =
        "把你的口语需求自动分流给本机官方 Gemini 桌面端（Nano Banana 2K 生图 / Lyria 配乐 / 16:9 & 9:16 动效 MP4 & GIF / Google 实时搜索 / YouTube 总结 / 后台重活 / 用法示范 / 冒烟测试 / 升级）"
      const promptArgs = [
        {
          name: "request",
          description: "任意需求，例如：怎么用 / 画张2K封面图 / 后台审计全仓 / 冒烟测试 / 升级",
          required: false,
        },
      ]
      writeMessage(
        {
          jsonrpc: "2.0",
          id,
          result: {
            prompts: [
              { name: "ga", description: promptDesc, arguments: promptArgs },
              { name: "magpie-gemini-desktop", description: promptDesc, arguments: promptArgs },
            ],
          },
        },
        detectedContentLength
      )
      return
    }

    if (method === "prompts/get") {
      const promptName = String(params?.name || "")
      if (promptName !== "ga" && promptName !== "magpie-gemini-desktop") {
        writeMessage(
          {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown prompt: ${promptName}` },
          },
          detectedContentLength
        )
        return
      }
      const reqText = String(params?.arguments?.request || "").trim()
      const instruction = [
        "请直接调用 MCP 工具 `auto`（若通过 Magpie 网关则名为 `magpie-gemini-desktop_auto`），传入：",
        `- \`text\`: ${JSON.stringify(reqText)}`,
        "- `dir`: 当前工作区目录的绝对路径",
        "",
        "不要改写用户原话，等待工具返回后结论先行汇报（路由到了哪一档、产出文件路径或引导步骤）。",
      ].join("\n")
      writeMessage(
        {
          jsonrpc: "2.0",
          id,
          result: {
            description: "Magpie Gemini Desktop 智能路由入口",
            messages: [
              {
                role: "user",
                content: { type: "text", text: instruction },
              },
            ],
          },
        },
        detectedContentLength
      )
      return
    }

    if (method === "tools/list") {
      const tools = Object.entries(toolsMap).map(([name, def]) => ({
        name,
        description: def.description,
        inputSchema: def.args,
      }))
      writeMessage({ jsonrpc: "2.0", id, result: { tools } }, detectedContentLength)
      return
    }

    if (method === "tools/call") {
      const toolName = String(params?.name || "")
      const rawName = toolName.startsWith("magpie-gemini-desktop_")
        ? toolName.slice("magpie-gemini-desktop_".length)
        : toolName
      const def = toolsMap[rawName]
      if (!def) {
        writeMessage(
          {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Unknown tool: ${toolName}` },
          },
          detectedContentLength
        )
        return
      }
      try {
        const text = await def.execute(params?.arguments || {})
        writeMessage(
          {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: String(text) }],
            },
          },
          detectedContentLength
        )
      } catch (err) {
        writeMessage(
          {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify({ ok: false, error: String(err?.message || err) }) }],
            },
          },
          detectedContentLength
        )
      }
      return
    }

    if (id !== undefined) {
      writeMessage(
        {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        },
        detectedContentLength
      )
    }
  }

  let processing = Promise.resolve()
  const enqueue = (rawJson) => {
    processing = processing
      .then(async () => {
        try {
          const parsed = JSON.parse(rawJson)
          await handleRequest(parsed)
        } catch {}
      })
      .catch(() => {})
  }

  process.stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length > 0) {
      const textStart = buffer.slice(0, Math.min(32, buffer.length)).toString("utf8")
      if (/^Content-Length:\s*\d+/i.test(textStart)) {
        detectedContentLength = true
        const crlfSep = buffer.indexOf("\r\n\r\n")
        const lfSep = buffer.indexOf("\n\n")
        let actualSep = -1
        let sepLen = 0
        if (crlfSep >= 0 && (lfSep < 0 || crlfSep < lfSep)) {
          actualSep = crlfSep
          sepLen = 4
        } else if (lfSep >= 0) {
          actualSep = lfSep
          sepLen = 2
        }
        if (actualSep < 0) break
        const header = buffer.slice(0, actualSep).toString("utf8")
        const m = header.match(/Content-Length:\s*(\d+)/i)
        if (!m) {
          buffer = buffer.slice(actualSep + sepLen)
          continue
        }
        const len = Number(m[1])
        const bodyStart = actualSep + sepLen
        if (buffer.length < bodyStart + len) break
        const body = buffer.slice(bodyStart, bodyStart + len).toString("utf8")
        buffer = buffer.slice(bodyStart + len)
        enqueue(body)
        continue
      }

      const nlIdx = buffer.indexOf(0x0a)
      if (nlIdx < 0) break
      const line = buffer.slice(0, nlIdx).toString("utf8").trim()
      buffer = buffer.slice(nlIdx + 1)
      if (line) enqueue(line)
    }
  })

  await new Promise((resolve) => {
    process.stdin.on("end", () => {
      processing.finally(() => {
        if (process.stdout.writableFinished) {
          resolve()
          return
        }
        process.stdout.write("", () => resolve())
      })
    })
  })
}
