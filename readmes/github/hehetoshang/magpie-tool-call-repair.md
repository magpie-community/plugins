# magpie-tool-call-repair

Magpie 网关中间件：修复 Flint / Laguna 等本地模型的工具调用问题。

**一句话结论：Flint 和 Laguna 的工具调用问题，根因在模型服务端的 parser 缺失或版本过旧。Magpie 插件只能做「参数语法修复」和「历史清理」的辅助工作，不能替代服务端解析。**

本文对应的部署顺序：

1. **模型服务端**（根因，必须做）：Flint 加 `--tool-call-parser flint`；Laguna 加 `--tool-call-parser poolside_v1`（见下文）。
2. **验证**：`choices[0].message.tool_calls` 非空且 `function.arguments` 是合法 JSON 字符串。
3. **Magpie 中间件**（兜底）：`Fix Tool Args` 处理参数 JSON 语法；本仓库的 `clean-history.middleware.js` 处理跨模型切换时的历史残留。
4. **Kilo / 客户端**：正常配置，无需特殊插件（见下文「Kilo 客户端」）。

## 第一层：模型服务端

Flint 和 Laguna 的工具调用格式不是 OpenAI 标准。Magpie 收到的是「普通文本」而非 `tool_calls` 数组时，任何网关插件都无能为力。必须在服务端开启正确的 parser。

### Flint 1.1

Flint 的聊天模板输出：

```text
<tool_call>NAME<arg_key>K</arg_key><arg_value>V</arg_value></tool_call>
```

缺少解析器时，工具调用会以字面文本留在 `content` 里。

- vLLM / llama.cpp 启动参数：`--tool-call-parser flint --reasoning-parser flint --grammar-backend flint`
- **llama_cpp 的已知坑**：旧版 `ToolFormat::detect` 会把 Flint 误判为 Qwen3 格式，导致长时间 agent 运行中 0 次工具调用，模型自己都「意识到」调用被搞坏了。querymt PR #1395 已修复，新增了 `ToolFormat::Flint`，检测顺序在 Qwen3 之前。**确保你用的 llama_cpp 构建包含这个修复。**

### Laguna XS 2.1

Laguna 的格式：

```text
<tool_call>{name}\n<arg_key>K</arg_key>\n<arg_value>V</arg_value>...</tool_call>
```

- vLLM 启动参数：`--tool-call-parser poolside_v1 --reasoning-parser poolside_v1`
- **关键版本要求**：必须用包含 **vLLM PR #47311** 的构建。没有这个修复，`poolside_v1` 解析器会静默丢弃「函数名后没有换行」的工具调用，原始标记泄漏到回复里。
- **旧版回退**：如果暂时无法升级，用 `--tool-call-parser glm47` 替代。
- **SGLang 用户**：`--tool-call-parser poolside_v1` 同样可用，解析器会按 schema 做类型强制转换。

### 验证

用 curl 或 OpenAI SDK 发一个带 `tools` 的请求，检查返回：

```bash
curl -s http://127.0.0.1:8000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model": "flint-1.1", "messages": [{"role": "user", "content": "用工具查询 1+1"}],
        "tools": [{"type": "function", "function": {"name": "calc", "parameters": {"type": "object"}}}]}'
```

检查 `choices[0].message.tool_calls` 是否非空，以及 `function.arguments` 是否是合法 JSON 字符串。如果 `tool_calls` 为空但 `content` 里有 `<tool_call>` 标记，说明第一层没生效。

## 第二层：Magpie 中间件（兜底，不是根治）

第一层生效后，到达 Magpie 的回复已经是标准 `tool_calls`。此时中间件只处理两类残留问题。

### 中间件 A：参数 JSON 语法修复（复用 Fix Tool Args）

如果 Flint / Laguna 在流式输出 `arguments` 时偶尔产生非法 JSON（裸键、裸值、尾逗号），由 **Fix Tool Args** 兜底：它缓冲 arguments 到 `finish_reason` 再整段修复发出。它的前提是 `tool_calls` 结构已经存在，它不处理格式转换。

**依赖方式（本仓库已内置）**：Magpie 没有插件之间的依赖声明字段，网关中间件又运行在 Go 的 moejs 引擎里、没有 `node_modules`，所以在 `package.json` 写 `dependencies` 只会安装文件、不会激活中间件。因此本仓库把社区版 **Fix Tool Args**（`@magpie-community/middleware-fix-tool-args` 0.1.7，MIT，上游 `magpie-community/plugins` 的 `packages/fix-tool-args`）原样放进 `vendor/fix-tool-args.middleware.js`，由 `index.middleware.js` 把它的 `onEvent` 与本地的 `onRequest` / `onResponse` 一起导出：**一次安装，两个中间件都生效**。

另外附一个非流式路径的 `repair-response-args.middleware.js`（在 `onResponse` 里修复完整回复的 `tool_calls` 参数 JSON），同样由 `index.middleware.js` 一起加载。

> 不要在本包之外再单独安装社区的 `fix-tool-args`，否则同一条流的 `onEvent` 会被处理两次。

### 中间件 B：历史残留清理（本仓库）

切换模型时，历史消息里可能残留：

- Flint 的 `<arg_key>` / `<arg_value>` 原始标记（如果某轮解析失败）
- Laguna 的 `<tool_call>` 原始文本
- 各模型特有的推理内容（Flint 的 `reasoning_details`、Laguna 的 `<think>`）

`clean-history.middleware.js` 在请求发往上游前扫描 `messages` 数组：

```javascript
export function onRequest(body, ctx) {
  if (!body || !Array.isArray(body.messages)) return body;
  for (const msg of body.messages) {
    if (typeof msg.content === "string") {
      msg.content = msg.content
        .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "")
        .replace(/<arg_key>[\s\S]*?<\/arg_value>/g, "")
        .trim();
      if (msg.content === "") msg.content = "[历史工具调用记录已清理]";
    }
    // 可选：清理 reasoning 中的跨家族不兼容内容
  }
  return body;
}
```

安装（一次安装本包，历史清理 + Fix Tool Args 全部生效）：

```bash
magpie plugin add ./magpie-tool-call-repair
# 或从 GitHub：
magpie plugin add github:hehetoshang/magpie-tool-call-repair
```

只想装历史清理（不带 Fix Tool Args）时，也可单独装单文件：

```bash
magpie plugin add ./clean-history.middleware.js
```

选项（JSON，`magpie plugin options <名字> '<json>'`）：

- `clearReasoning: true` —— 强制清理历史中所有 assistant 消息的推理字段（无论是否切换模型）。默认 `false`。
- `mode: "always"` —— 等价于 `clearReasoning: true`。
- `mode: "off"` —— 关闭内置的 Fix Tool Args 流式参数修复（上游行为）；历史清理不受影响。

> **注意**：Magpie 中间件没有跨请求记忆（`ctx.state` 是请求级的）。无法检测「上一轮」用的模型，所以中间件只能在消息自带 per-message 模型标记（`model` / `response_model` / `model_name` / `requested_model` / `asked_model`）且与当前 `body.model` 不同时清理推理字段。如果消息不带任何模型标记、或者你确定总是跨模型切换，用 `clearReasoning: true` 强制清理。

## 第三层：Kilo 客户端（配置配合）

Kilo 期望收到标准 OpenAI `tool_calls`。第一层生效后，Kilo 不需要额外插件。

但有一个已知问题：**会话中途切换模型时，Kilo 会把前一个模型的 `reasoning` 内容转成普通 `text` 回放进历史**，导致新模型模仿这种格式。缓解方式：在 Magpie 的 `onRequest` 中间件里，当检测到 `body.model` 与上一轮不同时，主动剥离历史中的 `reasoning` 字段（或将其置空）——就是 `clean-history.middleware.js` 中的逻辑。

## 部署顺序

1. **模型服务端**：Flint 加 `--tool-call-parser flint`（并确保 llama_cpp 含 PR #1395）；Laguna 加 `--tool-call-parser poolside_v1`（并确保 vLLM 含 PR #47311，或回退 `glm47`）。
2. **验证**：确认到达 Magpie 的回复中 `tool_calls` 非空。
3. **Magpie 中间件**：安装本仓库（`magpie plugin add github:hehetoshang/magpie-tool-call-repair`），一次获得内置的 Fix Tool Args（参数 JSON 语法修复）与 `clean-history`（历史残留清理）。
4. **Kilo**：正常配置，无需特殊插件。

## 项目结构

```text
.
├── index.middleware.js                 # 包入口：组合导出 onRequest / onEvent / onResponse
├── clean-history.middleware.js         # 历史残留清理（onRequest）
├── repair-response-args.middleware.js  # 参数 JSON 语法修复（非流式，onResponse）
├── vendor/
│   ├── fix-tool-args.middleware.js     # 上游 Fix Tool Args 0.1.7（MIT，原样）
│   ├── LICENSE.magpie-community-plugins
│   └── README.md                       # 上游来源与更新说明
├── lib/repair-arguments.js             # JSON 修复核心（裸键 / 裸值 / 尾逗号）
├── test/test.js                        # 无依赖冒烟测试：node test/test.js
├── package.json                        # magpie 插件声明 + npm 元数据
├── LICENSE                             # MIT
└── README.md                           # 本文
```

## 测试

```bash
node test/test.js
```

## 许可证

MIT — 见 [LICENSE](LICENSE)。