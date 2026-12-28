# 商汤小浣熊 · Magpie Agent 插件

把商汤小浣熊（桌面端，box-agent 运行时）接到 [Magpie](https://usemagpie.ai)：在 Agent 页给它选 Magpie 的模型，资源库的指令、MCP 服务器和技能一并交给它；窗口里另有一页只读的「小浣熊会话」。

**小浣熊桌面端 · Magpie Agent 插件 · MIT License**

一行安装：

```sh
magpie plugin add github:<owner>/magpie-agent-xiaohuanxiong
```

---

## 概览

小浣熊自己管理模型和密钥，改动要落在它读得懂的地方。这个插件只做三件事：

- **接入**：把 Magpie 的网关地址、密钥和所选模型写进 `config.yaml` 与「新会话默认模型」，断开时逐键还原。
- **资源库**：MCP 服务器写进 `mcp.json`，技能放进 `agent/skills`，指令则由网关 hook 注入每个请求的系统提示词。
- **会话查看**：Magpie 窗口里多一页「小浣熊会话」，只读显示小浣熊自己的对话。

## 为什么要这个插件

| 能力 | 手动改配置 | 本插件 |
| :--- | :---: | :---: |
| 模型走 Magpie 网关 | 手填地址、密钥、模型名 | Agent 页选一次，或 `magpie xiaohuanxiong <provider>/<model>` |
| 切回小浣熊自己的模型 | 记住原来的值再改回 | `magpie xiaohuanxiong disconnect`，逐键还原 |
| 资源库的 MCP | 自己拼 `mcp.json` | 资源库勾选即写，Claude 形状 |
| 资源库的技能 | 自己拷文件夹 | 自动放进 `agent/skills` |
| 资源库的指令 | 小浣熊没有全局指令文件 | 网关 hook 注入，只对小浣熊生效 |
| 看小浣熊的会话 | 翻 `session.jsonl` | 窗口里的只读页面 |

## 功能

- **网关接入**：`api_base` / `api_key` / `provider` / `model` / `context_window` / `max_output_tokens` 与桌面端模型设置的 `officev3.llm.remote_*` 一起写；上下文和输出上限只写正数，未知就不写。
- **新会话默认模型**：写进 `default-session-model-binding.json`，`source` 为 `profile`，避免桌面端把内置模型抢回去。
- **资源库三件套**：MCP（`mcp.json`，Claude 形状）、技能（`agent/skills`）、指令（网关 hook，Anthropic / OpenAI Chat / Responses 三种形状都能注入）。
- **三个开关**：记忆、语言润色、跳过计划确认，写在 `config.yaml` 顶层。
- **会话页**：只读快照，左侧最近 20 个会话，右侧消息，长消息折叠。

## 安装

**在 Magpie 里加**（推荐）：插件页 → 添加插件，填仓库地址；或命令行：

```sh
magpie plugin add github:<owner>/magpie-agent-xiaohuanxiong
```

本地文件夹用：

```sh
magpie plugin add ./magpie-agent-xiaohuanxiong
```

装好后 Agent 页出现「商汤小浣熊」，插件分组里出现「小浣熊会话」页。

## 使用

1. 在 Agent 页给小浣熊选一个模型：

   ```sh
   magpie xiaohuanxiong <provider>/<model>
   ```

2. 重启小浣熊（或新开会话）。它只在启动时读配置，已开的会话保持原模型。
3. 断开：

   ```sh
   magpie xiaohuanxiong disconnect
   ```

   写进去的键逐个还原成接入前的值，原来没有的键会被删掉。

模型选择器里，接入后那一项显示为 `Magpie`。

## 命令

| 场景 | 命令 |
| :--- | :--- |
| 选模型 | `magpie xiaohuanxiong <provider>/<model>` |
| 查看当前接入 | `magpie xiaohuanxiong` |
| 断开并还原 | `magpie xiaohuanxiong disconnect` |
| 记忆开关 | `magpie xiaohuanxiong memory true\|false` |
| 语言润色 | `magpie xiaohuanxiong polish true\|false` |
| 跳过计划确认 | `magpie xiaohuanxiong plan-approval true\|false` |
| 分配 MCP | `magpie library mcp agents <server> xiaohuanxiong` |
| 分配技能 | `magpie library skill agents <skill> xiaohuanxiong` |

## 它写哪些文件

| 文件 | 写入 |
| :--- | :--- |
| `~/.office-raccoon/agent/config/config.yaml` | `api_base`、`api_key`、`provider`、`model`、`context_window`、`max_output_tokens`，以及 `officev3.llm.remote_*`；三个开关也在顶层 |
| `~/.office-raccoon/user-data/default-session-model-binding.json` | `modelBinding.model`、`source`、`contextWindow`、`maxTokens`、`label` |
| `~/.office-raccoon/agent/config/mcp.json` | 资源库给它的 MCP 服务器（Claude 形状） |
| `~/.office-raccoon/agent/skills` | 资源库给它的技能 |

`model-profiles.json` 不写：桌面端创建会话时按 `officev3.llm` 现算，哈希对不上的外部写入会被判为无效。

## 工作原理

```text
Magpie Agent 页（商汤小浣熊）
├── 选模型 ──▶ xiaohuanxiong.agent.js（moejs）
│              └── 写 config.yaml + default-session-model-binding.json
│
├── 每个请求 ──▶ hooks.js
│              └── 资源库指令注入 system / instructions
│
├── 资源库 ──▶ mcp.json、agent/skills
│
└── 小浣熊会话页
               └── main.js（插件宿主）读 sessions/*/session.jsonl
                   └── 写 page/live.js，页面只读显示
```

插件宿主在 Magpie 启动时跑一次 `main.js`：读会话目录，写 `page/live.js`。这个文件是个人数据，不随包发布、不进 git，重启 Magpie 会重建。

## 注意

- **别在小浣熊自己的「模型设置」里改模型或地址**：桌面端会按自己的设置写回，Magpie 的接线随之失效。重选一次模型即可。
- **Sessions 页读不到小浣熊的会话**：Magpie 自带的 Sessions 页只显示网关会话，读本地会话要 Magpie 内置一份读取 `~/.office-raccoon/agent/sessions/*/session.jsonl` 的适配器，插件的描述符里没有这个入口。所以插件自带了一页只读的「小浣熊会话」。
- **会话页是快照**：新会话要重启 Magpie 才出现；每个会话只显示最近 60 条消息、每条最多 4000 字。

## 仓库结构

```text
xiaohuanxiong.agent.js   Agent 描述符与 connect()，跑在 moejs 里（无 Node API）
hooks.js                 网关 hook：把资源库指令注入请求
main.js                  插件宿主入口：生成会话快照
page/                    「小浣熊会话」页
icon.js / icon.png       Agent 行与插件卡片的图标
test/                    19 个用例
```

开发：

```sh
npm test          # 等同 node --test，用 Node 自带的 test runner
```

没有运行时依赖，Node 20 及以上即可。

## License

[MIT](LICENSE)

**链接：** 简体中文（本页） · [English](README.en.md) · [Changelog](CHANGELOG.md)
