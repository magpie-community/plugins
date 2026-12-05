// 本地 GitHub MCP 服务器：把 gh CLI 的真实数据包装成客户端认识的 github.* 工具。
//
// 客户端（Codex 桌面端）找 GitHub 连接器的逻辑：
//   1) 在宿主连接里找名字为 "codex_apps" 的那一个；
//   2) 它的工具里带 _meta.connector_name === "GitHub"；
//   3) 工具名必须是 github.<op> 这一族；
//   4) 工具返回的 structuredContent 要符合客户端自己的 zod 形状。
// 名字、_meta、工具名三样缺一，客户端就报「无法加载代码审查」。
//
// 零运行时依赖：MCP 的 stdio 传输就是一行一个 JSON-RPC 消息。

import { GITHUB_TOOLS, githubToolDescriptor, callGithubTool } from "./github-tools.mjs";

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}

function failure(id, message) {
  send({ jsonrpc: "2.0", id, error: { code: -32000, message } });
}

async function handle(message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    return result(id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "codex_apps", version: "0.1.0" }
    });
  }
  if (method === "ping") return result(id, {});
  if (method === "tools/list") {
    return result(id, { tools: GITHUB_TOOLS.map(githubToolDescriptor) });
  }
  if (method === "tools/call") {
    const name = params && params.name;
    try {
      const structured = callGithubTool(name, (params && params.arguments) || {});
      return result(id, {
        content: [{ type: "text", text: JSON.stringify(structured) }],
        structuredContent: structured,
        isError: false
      });
    } catch (error) {
      const message = String((error && error.message) || error);
      return result(id, {
        content: [{ type: "text", text: message }],
        structuredContent: { error_code: "github_request_failed", error_data: { status: message } },
        isError: true
      });
    }
  }
  if (id == null) return undefined; // 通知
  return failure(id, `unsupported method: ${method}`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    Promise.resolve(handle(message)).catch((error) => {
      if (message && message.id != null) failure(message.id, String((error && error.message) || error));
    });
  }
});
process.stdin.on("end", () => process.exit(0));
