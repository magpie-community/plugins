# magpie-prompt · 提示词工作室

**简体中文** | [English](README.en.md)

面向 [Magpie](https://usemagpie.ai) 的可视化 **提示词工作室（Prompt Studio）** 网关中间件，采用预设管理架构，支持按供应商 / 模型 / Agent 精准过滤、多角色消息编排与双向细粒度正则替换；内置零外部依赖的中英双语配置界面，完整支持 **Anthropic**、**OpenAI Chat**、**OpenAI Responses** 和 **Google Gemini** 四大协议。

## 界面预览

![提示词工作室 — 中文界面](docs/preview-zh.png)

## 核心功能

### 1. 预设管理与实时总开关

- **插件实时总开关**（`enabled`）：顶部一键开启或关闭插件，切换即实时生效且独立于「保存更改 / 放弃修改」；关闭后零开销原样透传所有请求与响应。
- **单预设生效**（`active_preset` + `presets`）：通过预设下拉栏快速切换、新建、重命名、复制和删除预设，同一时间仅当前选中的预设生效。
- **导入与导出预设**：支持导出当前预设或全部预设合集（`.json` 文件下载或一键复制）；导入支持文件选择、拖拽上传和直接粘贴，自动识别 Prompt Studio 预设/合集、旧版规则格式及通用对话补全预设 JSON（`prompts`、`prompt_order` 与 `extensions.regex_scripts`）。

### 2. 生效范围：全局 / 自定义

- **全局模式**（`scope_mode: "global"`）：对所有经过 Magpie 的请求生效，界面自动收起为精简单行。
- **自定义模式**（`scope_mode: "custom"`）：按需展开可选过滤条件（留空表示不限制，多项条件同时满足为 AND；切回全局模式时仍保留已填条件）：
  - **供应商 ID**（`providers`）：在 `onProvider` 阶段按实际命中的 `ctx.provider.id` 过滤（不区分大小写，支持 `*` 通配符，Fallback 候选供应商严格隔离），自动读取 Magpie 已配置供应商。
  - **模型前缀**（`models`）：支持完整模型 ID、`/` 后的任意段前缀与 `*` 通配符匹配。
  - **客户端 Agent**（`agents`）：内置 21 个主流 Agent 一键快捷选择与自定义输入。

### 3. 提示词配置与可缩放编辑弹窗

- **默认简单模式**（`advanced: false`）：单行展示系统提示词名称、摘要与字符数，支持四种已有系统提示词处理策略（追加、前置、仅保留、完全替换）。
- **高级编排模式**（`advanced: true`）：固定列宽对齐的精简列表，仅展示角色标签、名称、字符数、开关与操作按钮，支持自由拖拽排序、上下移动与双语快捷模板，覆盖 `原系统提示词`、`系统`、`用户`、`助手`、`原对话消息流` 五类节点。
- **独立提示词编辑界面**：点击条目或「编辑」按钮打开编辑器，支持 **文本框与弹窗双向自由缩放** 及 **一键最大化**；内置 **撤销 / 重做**（`Ctrl+Z` / `Ctrl+Y`）、**查找与替换**（`Ctrl+F` / `Ctrl+H`，支持区分大小写 `Aa`、正则搜索 `.*`、上/下一个定位、单条替换与全部替换）、全选、复制、整理空白、清空，以及实时行列与字符 / Token 估算。

### 4. 双向正则替换与实时测试器

- 精简列表展示方向标签、名称、作用域标签与正则摘要，支持拖拽排序与独立开关。
- 点击「编辑」打开可缩放正则编辑弹窗：支持方向（发送到上游、返回客户端、双向）、范围（全部、仅原对话、仅自定义、指定条目）、目标条目精准勾选（`original_system`、`original`、`original_user`、`original_assistant`、`custom_system`、`block:<id>`、`response_text`、`response_thinking`）、标志位（`g` / `i` / `m` / `s` / `u`）、替换文本查找替换，以及 **实时正则测试预览**。
- 返回侧同时支持非流式（`onResponse`）与流式 SSE（`onEvent`），并准确跟随最终命中的 Fallback 供应商。

### 5. 性能优化与向后兼容

- 中间件内置 `WeakMap` 缓存，预编译正则与通配符匹配器，避免每个请求或流式分片重复解析。
- 前端采用精简列表 DOM、`DocumentFragment` 批量渲染、防抖脏检查与预览渲染，并实时提示 Magpie 64 KB 配置上限。
- 完全兼容官方 `system-prompt` 扁平配置与旧版 `rules: [...]` 配置，打开页面自动平滑迁移。

## 安装方式

在 Magpie 客户端的 **插件 › 发现** 中搜索 `magpie-prompt`、`Prompt Studio` 或 `提示词工作室` 一键安装，或通过命令行安装：

```bash
# 从 GitHub 仓库安装
magpie plugin add https://github.com/foamcold/magpie-prompt

# 或从本地目录安装
magpie plugin add /path/to/magpie-prompt
```

## 配置示例

```json
{
  "enabled": true,
  "active_preset": "coding",
  "presets": [
    {
      "id": "coding",
      "name": "代码开发预设",
      "scope_mode": "custom",
      "providers": ["my-relay"],
      "agents": ["claude", "pi"],
      "advanced": true,
      "blocks": [
        { "id": "orig-sys", "role": "original_system", "enabled": true },
        { "id": "blk-sys", "role": "system", "name": "回答规范", "content": "请使用简洁准确的中文回答。", "enabled": true },
        { "id": "blk-u1", "role": "user", "name": "用户确认", "content": "请确认你已完全理解以上指令。", "enabled": true },
        { "id": "blk-a1", "role": "assistant", "name": "助手确认", "content": "明白，我已完全理解并将严格按照指令执行。", "enabled": true },
        { "id": "orig-msg", "role": "original", "enabled": true }
      ],
      "regexes": [
        {
          "id": "rx-1",
          "name": "脱敏用户密钥",
          "enabled": true,
          "pattern": "sk-[A-Za-z0-9]{16,}",
          "flags": "g",
          "replacement": "[REDACTED]",
          "direction": "request",
          "scope": "targets",
          "targets": ["original_user"]
        }
      ]
    }
  ]
}
```

## 四大协议映射行为

| 协议 | 系统提示词区 | 对话消息区 | 特殊处理说明 |
| --- | --- | --- | --- |
| **OpenAI Chat** | 开头连续 `system` / `developer` 消息 | 其余 `messages` | 保留原 `developer` 角色与数组 `content`；高级模式下 `system` 块支持原位插在任意位置 |
| **Anthropic** | 顶层 `system` | `messages` | 保留原有 `system` 数组与 `cache_control`；所有启用的 `system` 块按相对顺序汇总到顶层 `system` |
| **OpenAI Responses** | 顶层 `instructions` | `input` | 头部 `system` 合并进 `instructions`，对话后 `system` 原位放入 `input`；字符串 `input` 自动包装为数组 |
| **Google Gemini** | `systemInstruction` / `system_instruction` | `contents` | 保留原键名与 `parts`；`assistant` 块自动映射为 `{ role: "model", parts: [{ text }] }` |

## 运行测试

```bash
npm test
```

## 致谢

- 感谢 [Magpie](https://usemagpie.ai) 官方社区插件 `@magpie-community/middleware-system-prompt` 提供的设计灵感与配置兼容基础。
- 感谢 Magpie 团队及社区贡献者提供的网关与插件生态。
- 感谢 [LINUX DO](https://linux.do) 社区的交流与支持。

## 许可证

[MIT](LICENSE)
