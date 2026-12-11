# magpie-prompt (Prompt Studio)

基于 [magpie](https://usemagpie.ai) 官方社区插件 `@magpie-community/middleware-system-prompt` 增强打造的网关提示词编排中间件，内置可视化设置页面，零外部依赖，支持 `Anthropic`、`OpenAI Chat`、`OpenAI Responses`、`Google Gemini` 四大协议。

## 核心增强功能

1. **可选生效范围过滤（全部留空时默认对所有请求生效）**
   - **供应商 ID（可选，`providers`）**：在 `onProvider` 阶段按实际路由命中的 `ctx.provider.id` 精准过滤（不区分大小写，支持 `*` 通配符如 `team-*`）。在路由组 / Fallback 场景下各候选供应商独立隔离，互不污染。页面自动读取 Magpie 已配置供应商供一键点选，并在供应商菜单提供「配置提示词」快捷入口。
   - **模型前缀（可选，`models`）**：支持完整模型 ID 或任意 `/` 后的段前缀与 `*` 通配符匹配。
   - **客户端 Agent（可选，`agents`）**：支持 `claude`、`claude-desktop`、`codex`、`opencode`、`pi`、`omp`、`gemini`、`agy`、`cursor`、`cline`、`aider`、`zed`、`droid`、`hermes`、`dsh`、`goose`、`amp`、`openclaw`、`cherrystudio`、`copilot`、`kettu` 等主流客户端一键快捷选择与自定义输入。

2. **默认简单模式 + 高级编排模式开关 (`advanced`)**
   - **默认关闭（简单模式）**：仅注入系统提示词，当请求已有系统提示词时支持四种策略：
     - 追加到原系统提示词之后（`override: true, position: "append"`，推荐，保护 Prompt Cache）
     - 前置到原系统提示词之前（`override: true, position: "prepend"`，New API 风格）
     - 仅保留原系统提示词（`override: false`）
     - 完全替换原系统提示词（`override: true, position: "replace"`，不推荐）
   - **开启高级编排模式**：提供可视化消息序列编排器，自由添加、启用/禁用、拖拽或上下调整以下五类节点：
     - **原系统提示词 (`original_system`)**：内置标识，代表客户端自带的系统提示词，可调整顺序或关闭以移除。
     - **系统提示词 (`system`)**：可添加任意条，随意放置在原系统提示词前后或对话中。
     - **用户提示词 (`user`)**：可添加任意条，插在系统提示词与原文之间，或追加到原文之后。
     - **助手提示词 (`assistant`)**：可添加任意条，与用户提示词自由组合（支持 Few-shot / 确认对话 / 原文后 Prefill 预填）；Gemini 协议下自动映射为 `model` 角色。
     - **原文标识 (`original`)**：内置标识（不可删除），代表客户端发来的原始对话消息流，可自由拖拽位置。

3. **正则替换 (`regexes`)：请求/返回双向与细粒度条目控制**
   - **生效方向 (`direction`)**：
     - `request`（发送到上游）：在请求发往上游前重写文本；
     - `response`（返回到客户端）：在回复返回客户端时重写（同时支持非流式 `onResponse` 与流式 SSE `onEvent`）；
     - `both`（双向）：同一条正则同时对发送和返回生效。
   - **生效范围 (`scope`)**：
     - `all`（全部）：对原文与当前规则自定义提示词同时生效（返回侧默认作用于回复正文，不破坏思考块签名）；
     - `original`（仅原文）：仅对客户端发来的原系统提示词和原对话消息生效；
     - `custom`（仅自定义）：仅对当前规则注入的自定义提示词生效；
     - `targets`（指定条目）：可精准勾选生效条目，包括：
       - `original_system`（原系统提示词）、`original`（全部原文对话）、`original_user`（仅原文用户消息）、`original_assistant`（仅原文助手消息）
       - `custom_system`（简单模式自定义系统提示词）或高级编排中的任意单个自定义条目 `block:<id>`
       - `response_text`（返回回复正文）、`response_thinking`（返回思考/推理内容）
   - 支持标准正则标志（`g` / `i` / `m` / `s` / `u`）、捕获组替换（`$1` / `$2` / `$&`）、实时语法校验与顺序链式执行。

4. **多规则支持 (`rules`) & 实时协议预览**
   - 支持在可视化页面管理多条独立规则，单规则时自动保存为扁平 JSON 方便 CLI 查看。
   - 内置四大协议发送预览、返回预览与原始 JSON 导入/导出。

## 安装方式

在 Magpie 中直接通过 GitHub 仓库或本地目录安装：

```bash
# 从 GitHub 仓库安装
magpie plugin add https://github.com/foamcold/magpie-prompt

# 或从本地目录安装
magpie plugin add /path/to/magpie-prompt
```

安装并启用后：
- 在 Magpie 侧边栏 **Plugins › 提示词编排 (Prompt Studio)** 打开可视化配置页面；
- 或通过 CLI 直接配置 JSON：

```bash
magpie plugin options magpie-prompt '{"system_prompt":"用中文回答。","override":true,"providers":["my-relay"]}'
```

## 配置示例

### 1. 默认模式（可选按供应商 ID / 模型 / Agent 过滤）

```json
{
  "system_prompt": "请使用简洁的中文回答。",
  "override": true,
  "position": "append",
  "providers": ["my-relay"],
  "models": ["gemini-2.5"],
  "agents": ["claude", "pi"],
  "advanced": false
}
```

### 2. 高级编排模式（在系统提示词与原文之间插入任意用户/助手提示词）

```json
{
  "providers": ["my-relay"],
  "advanced": true,
  "blocks": [
    { "role": "original_system", "enabled": true },
    { "role": "system", "content": "严格遵守输出格式。", "enabled": true },
    { "role": "user", "content": "请确认你已理解以上规则。", "enabled": true },
    { "role": "assistant", "content": "明白，我将严格按照规则执行。", "enabled": true },
    { "role": "original", "enabled": true },
    { "role": "assistant", "content": "好的，以下是回答：\n", "enabled": true }
  ]
}
```

### 3. 正则替换示例（指定方向、范围与单条目）

```json
{
  "advanced": true,
  "blocks": [
    { "id": "orig-sys", "role": "original_system", "enabled": true },
    { "id": "blk-sys", "role": "system", "content": "请以 {{ROLE}} 身份回答。", "enabled": true },
    { "id": "orig-msg", "role": "original", "enabled": true }
  ],
  "regexes": [
    {
      "name": "替换指定自定义条目占位符",
      "enabled": true,
      "pattern": "\\{\\{ROLE\\}\\}",
      "flags": "g",
      "replacement": "资深架构师",
      "direction": "request",
      "scope": "targets",
      "targets": ["block:blk-sys"]
    },
    {
      "name": "仅脱敏原文用户消息",
      "enabled": true,
      "pattern": "sk-[A-Za-z0-9]{16,}",
      "flags": "g",
      "replacement": "[REDACTED_KEY]",
      "direction": "request",
      "scope": "targets",
      "targets": ["original_user"]
    },
    {
      "name": "清理模型返回中的多余前缀",
      "enabled": true,
      "pattern": "^当然可以[！!，,]\\s*",
      "flags": "g",
      "replacement": "",
      "direction": "response",
      "scope": "all"
    }
  ]
}
```

### 4. 多规则模式 (`rules`)

```json
{
  "rules": [
    {
      "name": "全局中文偏好",
      "enabled": true,
      "system_prompt": "优先使用中文交流。",
      "override": true,
      "position": "append",
      "advanced": false
    },
    {
      "name": "中转站高级编排",
      "enabled": true,
      "providers": ["my-relay"],
      "advanced": true,
      "blocks": [
        { "role": "original_system", "enabled": true },
        { "role": "user", "content": "Ready?", "enabled": true },
        { "role": "assistant", "content": "Ready.", "enabled": true },
        { "role": "original", "enabled": true }
      ]
    }
  ]
}
```

## 四大协议映射行为

| 协议 | 系统提示词区 | 对话消息区 | 特殊处理说明 |
| --- | --- | --- | --- |
| **OpenAI Chat** | 开头连续 `system`/`developer` 消息 | 其余 `messages` | 保留原 `developer` 角色与数组 `content`；高级模式下 `system` 块支持原位插在任意位置 |
| **Anthropic** | 顶层 `system` | `messages` | 保留原有 `system` 数组与 `cache_control`；所有启用的 `system` 块按相对顺序汇总到顶层 `system` |
| **OpenAI Responses** | 顶层 `instructions` | `input` | 头部 `system` 合并进 `instructions`，对话后 `system` 原位放入 `input`；字符串 `input` 自动包装为数组 |
| **Google Gemini** | `systemInstruction` / `system_instruction` | `contents` | 保留原键名与 `parts`；`assistant` 块自动映射为 `{ role: "model", parts: [{ text }] }` |

## 运行测试

```bash
npm test
```
