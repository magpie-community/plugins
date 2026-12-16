<div align="center">

# DeepTutor+ · Magpie Agent Plugin

**一次接入全部 Magpie 模型 · 15 项小功能与嵌入模型可视化配置 · 资源库 MCP 自动桥接**

[![DeepTutor](https://img.shields.io/badge/DeepTutor-%E2%89%A5%201.7.0-4f46e5?style=flat-square)](https://github.com/HKUDS/DeepTutor)
[![Magpie](https://img.shields.io/badge/Magpie-Agent%20Plugin-111827?style=flat-square)](https://usemagpie.ai)
[![Platforms](https://img.shields.io/badge/OS-Windows%20%7C%20macOS%20%7C%20Linux-0ea5e9?style=flat-square)](#跨平台工作区发现)
[![License](https://img.shields.io/badge/License-MIT-16a34a?style=flat-square)](LICENSE)

**简体中文** · [English](README.en.md) · [更新日志](CHANGELOG.md) · [配置原理](docs/deeptutor-config.md) · [MCP 桥接](docs/deeptutor-mcp.md)

</div>

---

## 为什么需要 DeepTutor+？

新版 Magpie 已经内置了一个 `deeptutor` Agent，但它只会在 DeepTutor 中写入 **单个模型**（`llm-model-magpie`），导致：
- 在 DeepTutor 桌面端 / Web 端无法手动切换到 Magpie 中的其它模型；
- DeepTutor 内置的快速任务模型（会话标题、会话建议、阅读辅助等）因为引用不到其它模型而失效。

**`DeepTutor+`（Agent ID：`deeptutor-plus`）** 独立注册在 Magpie 的 Agents 页面中，与内置 `deeptutor` 互不冲突，提供完整的多模型与小功能模型管理体验：

| 能力对比 | Magpie 内置 `deeptutor` | **DeepTutor+ (`deeptutor-plus`)** |
| :--- | :---: | :---: |
| 写入全部 Magpie 模型与路由组，支持 DeepTutor 内自由切换 | 仅写入单个选中模型 | **全量同步**（选中项自动设为默认） |
| 同步模型上下文窗口、显式视觉能力 (`vision: true/false`) 与推理能力 (`reasoning`) | 否 | **自动映射** |
| 在 Magpie 中直接配置 14 项小功能模型 + 可选 Embedding 嵌入模型 | 否 | **展开行 + Agents 面板双支持** |
| 同步 Magpie 资源库 MCP（自动兼容本地回环 SSRF 白名单） | 仅基础桥接 | **完整翻译 + 健康诊断** |
| 断开即按原值还原，不改动 `search` / `setup.json`（Embedding 按需可选、清空还原） | 是 | **是** |

---

## 核心特性

- **全量模型一次写入**：Magpie 提供的所有模型与路由组一次性写入 DeepTutor 的 `model_catalog.json`，你在 Magpie 选中的模型自动设为默认，其余模型随时可在 DeepTutor 界面自由切换。
- **能力元数据自动识别**：自动将 Magpie 模型的 `context`、显式 `images`（`true` 与 `false` 均同步，未声明则交由 DeepTutor 自动识别）与 `efforts` 映射为 DeepTutor 的 `context_window`、`capabilities.vision` 与 `capabilities.reasoning`，避免按名称误判并让视觉筛选与推理档位开箱即用。
- **15 项小功能 & 嵌入模型一站式配置**：
  - **原生展开行**：在 Magpie → **Agents** 点击展开 **DeepTutor+**，即可直接配置核心任务模型（全局任务、会话标题、会话建议、对话追问提示）以及折叠在高级项中的学习、阅读、文档图片描述、知识库 RAG 与可选的 **Embedding 嵌入路由**；同样支持 CLI `magpie deeptutor-plus <key> <model>`。
  - **Agents 面板 & 侧边栏页面**：在 Magpie 的 Agents 页面下方直接提供原生主题下拉选择器与嵌入模型组合输入框，支持视觉标签展示、**一键批量应用到全部 11 项任务模型**、一键重置，并自动双向同步。
  - **可选的 Embedding 路由**：支持通过面板 / 展开行或 `magpie plugin options` 为 DeepTutor 的 Embedding 服务指定完整 Magpie 路由 ID（写入 `/v1/embeddings`，同网关自动复用密钥、跨网关隔离密钥，留空即删除插件 profile 并还原原选择）。
- **资源库 MCP 智能桥接**：将 Magpie 资源库分配给 **DeepTutor+** 的 HTTP / SSE / stdio MCP 服务翻译至 DeepTutor 的 `mcp.json`（统一使用 `magpie-deeptutor-` 前缀，绝不覆盖用户自建服务），并为 `127.0.0.1` / `localhost` HTTP 服务自动写入 `allow_private_network: true`。
- **零环境变量自动发现**：支持 **Open DeepTutor 桌面端**（Windows / macOS / Linux）与 **CLI**（`$DEEPTUTOR_HOME`），通过固定符号链接 `~/.config/magpie/deeptutor-home` 直连真实工作区。
- **开箱即用的健康体检**：`node tools/doctor.mjs` 一键排查内置单模型冲突、悬空的任务模型引用、失效的 MCP 运行时 PID 文件（如未启动的桌面端 MCP 桥接）与可执行路径问题。

---

## 快速开始

### 1. 前置条件

- 已安装并运行 **Magpie**（本地网关默认监听 `http://127.0.0.1:3425`）。
- 已安装 **DeepTutor ≥ 1.7.0**（Open DeepTutor 桌面端至少启动过一次，或 CLI 已初始化工作区）。

### 2. 安装插件

**方式 A：在 Magpie 客户端直接添加（推荐）**

打开 Magpie → **Plugins** → 添加插件：

```text
github:Emilia06120878/magpie-agent-deeptutor
```

或使用 Magpie CLI：

```bash
magpie plugin add github:Emilia06120878/magpie-agent-deeptutor
```

**方式 B：一键安装脚本（自动探测工作区并校验）**

```powershell
# Windows (PowerShell)
powershell -c "irm https://raw.githubusercontent.com/Emilia06120878/magpie-agent-deeptutor/main/install.ps1 | iex"
```

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/Emilia06120878/magpie-agent-deeptutor/main/install.sh | sh
```

### 3. 切换并启用 DeepTutor+

> **重要**：如果你此前连接过 Magpie 内置的 `DeepTutor`，请先断开内置项，再连接 **DeepTutor+**，避免内置单模型覆盖全量模型列表。

1. 在 Magpie → **Agents** 页面断开内置的 `DeepTutor`（或运行 `magpie deeptutor disconnect`）。
2. 在 **DeepTutor+** 行选择你的默认主对话模型 —— Magpie 会把全部可用模型一次性写入 DeepTutor。
3. **配置小功能模型**（任选其一，双向同步）：
   - 在 Agents 页面底部 **DeepTutor+ 小功能模型配置** 面板（或左侧栏 **DeepTutor+** 页面）中通过下拉框直接点选；
   - 或直接点击展开 **DeepTutor+** 行编辑各字段 / 通过 CLI 设置。
4. 如需使用 Magpie 资源库的 MCP 工具，前往 **Library → MCP** 勾选 **DeepTutor+**。
5. 在 DeepTutor 中新开一个对话（修改 MCP 或首次切换桌面端建议重启 Open DeepTutor）。

---

## 全部 15 项小功能 / 辅助与嵌入模型

| 分组 | Setting Key / CLI 键名 | 功能说明 | DeepTutor 目标文件 | 默认展示 |
| :--- | :--- | :--- | :--- | :---: |
| **核心对话** | `task_default` | 全局默认快速任务模型 | `model_catalog.json` → `services.task` | 常驻 |
| **核心对话** | `session_title` | 会话标题自动生成 | `model_catalog.json` → `overrides.session_title` | 常驻 |
| **核心对话** | `chat_starters` | 会话建议 / 开场推荐问题 | `model_catalog.json` → `overrides.chat_starters` | 常驻 |
| **核心对话** | `chat_ask_hint` | 对话追问快捷提示 | `model_catalog.json` → `overrides.chat_ask_hint` | 常驻 |
| **学习掌握** | `mastery_goal_name` | 学习目标命名 | `model_catalog.json` → `overrides.mastery_goal_name` | 高级 |
| **学习掌握** | `mastery_ask_hint` | 掌握页快捷提示问答 | `model_catalog.json` → `overrides.mastery_ask_hint` | 高级 |
| **阅读辅助** | `reading_ask_hint` | 阅读划词追问 | `model_catalog.json` → `overrides.reading_ask_hint` | 高级 |
| **阅读辅助** | `reading_vocabulary` | 阅读生词与术语解释 | `model_catalog.json` → `overrides.reading_vocabulary` | 高级 |
| **阅读辅助** | `reading_translation` | 阅读划词翻译 | `model_catalog.json` → `overrides.reading_translation` | 高级 |
| **阅读辅助** | `reading_guidance` | 阅读导读指导 | `model_catalog.json` → `overrides.reading_guidance` | 高级 |
| **阅读辅助** | `reading_quiz` | 阅读测验生成 | `model_catalog.json` → `overrides.reading_quiz` | 高级 |
| **文档解析** | `image_description` | 文档插图描述（视觉模型） | `document_parsing.json` → `image_description_model` | 高级 |
| **知识库 RAG** | `query_rewrite` | 检索查询改写 | `query_rewrite.json` → `model` | 高级 |
| **知识库 RAG** | `lightrag_llm` | LightRAG 知识图谱默认 LLM | `lightrag.json` → `llm_profile_id / llm_model_id` | 高级 |
| **知识库 RAG** | `embedding_model` | 知识库 Embedding 嵌入模型（需填写完整 `provider/model`） | `model_catalog.json` → `services.embedding` (`/v1/embeddings`) | 高级 |

> 留空任意一项即自动移除对应的 Magpie 覆盖（`embedding_model` 留空会清除插件创建的 `embedding-profile-magpie` 并还原原有嵌入选择），非 Magpie 的用户自定义 Provider 不会被误删。
>
> **可选 CLI 方式配置嵌入路由**：也兼容直接通过插件选项写入（将示例路由替换为你的实际嵌入路由）：
> ```bash
> magpie plugin options github:Emilia06120878/magpie-agent-deeptutor '{"embeddingModel":"ollama/bge-m3:latest"}'
> ```
> 更换嵌入模型后，建议在 DeepTutor 的 Embedding 设置中先测试连接，已有知识库索引可能需要重建。

---

## 工作原理

```text
Magpie Agents 页 (DeepTutor+)
  ├── 选主模型 ──▶ deeptutor.agent.mjs (moejs)
  │                  └── 全量写入 model_catalog.json → services.llm.profiles[0]
  │                      (含 context_window / capabilities.vision / reasoning)
  │
  ├── 展开行 / Agents 面板 / 侧边栏页
  │                  └── 写入 magpie_deeptutor.roles 或 plugins.json options
  │                        └── index.mjs (Bun 宿主目录监听)
  │                              ├── 同步 model_catalog.json → services.task + overrides + 可选 services.embedding
  │                              ├── 同步 document_parsing.json / query_rewrite.json / lightrag.json
  │                              └── 刷新 ui/catalog-data.js（离线零网络提供下拉列表）
  │
  └── Library → MCP
                     └── ~/.config/magpie/deeptutor-mcp-bridge.json (Claude 格式)
                           └── index.mjs 翻译写入 mcp.json (保留用户服务 + 本地私网白名单)
```

---

## 跨平台工作区发现

插件按以下优先级解析 DeepTutor 工作区，并自动将 `~/.config/magpie/deeptutor-home` 链接至目标目录：

1. 显式环境变量 `DEEPTUTOR_HOME`（适用于 CLI 或自定义工作区目录）。
2. Open DeepTutor 桌面端默认数据目录（需已运行过一次、存在 `model_catalog.json`）：
   - **Windows**：`%LOCALAPPDATA%\Open DeepTutor\workspace`
   - **macOS**：`~/Library/Application Support/Open DeepTutor/workspace`
   - **Linux**：`${XDG_CONFIG_HOME:-~/.config}/Open DeepTutor/workspace`

---

## 常用命令速查

| 场景 | 命令 |
| :--- | :--- |
| 运行安装前与运行态全面体检 | `node tools/doctor.mjs`（加 `--json` 输出结构化报告） |
| 断开 Magpie 内置单模型 `deeptutor` | `magpie deeptutor disconnect` |
| 连接 **DeepTutor+** 并设默认模型 | `magpie deeptutor-plus group/acme-chat` |
| 用 CLI 设置某项小功能模型 | `magpie deeptutor-plus session_title group/acme-fast` |
| 查看 **DeepTutor+** 当前全部配置 | `magpie deeptutor-plus` |
| 断开 **DeepTutor+** 并还原原配置 | `magpie deeptutor-plus disconnect` |
| 运行完整单元测试 | `npm test` |

---

## 排障指南

<details>
<summary><b>DeepTutor 里只看到一个模型（或看不到其它 Magpie 模型）</b></summary>

1. 运行 `node tools/doctor.mjs`，若看到 `WARNING: Magpie's built-in single-model "deeptutor" agent is currently active`，说明当前接管配置的是 Magpie 内置版而非本插件。
2. 执行 `magpie deeptutor disconnect`，然后到 Magpie → **Agents** 页面改用 **DeepTutor+** 选择你的默认模型。
3. 重启 Open DeepTutor 桌面端（或刷新设置页）即可看到 `Magpie` Profile 下的全部模型。

</details>

<details>
<summary><b>报错 <code>MCP server '...' failed to connect: McpError: Connection closed</code>（例如 <code>toonflow</code>）</b></summary>

这类报错通常来自 DeepTutor `mcp.json` 中手动添加的**桌面端临时运行时 MCP**（参数包含 `--runtime .../mcpRuntimeXXXX.json`）：
- 这类桥接脚本在启动时会校验 JSON 中记录的桌面端进程 `pid` 是否存活；当对应桌面应用（如 Toonflow）未运行时，子进程会立即退出并触发 `Connection closed`。
- 运行 `node tools/doctor.mjs` 会自动定位失效的 `--runtime` 条目。
- 解决方法：在 DeepTutor → **设置 → MCP** 中停用或移除该条目，或先启动对应的桌面应用再重连。

</details>

<details>
<summary><b>本地 HTTP MCP 服务（<code>127.0.0.1</code>）无法连接</b></summary>

DeepTutor 1.7.x 默认开启 SSRF 防护，会拦截未声明 `allow_private_network: true` 的回环 HTTP MCP 地址。本插件在同步 Magpie 资源库中的回环 HTTP / SSE 服务时会自动开启 `allow_private_network: true`；如果你手动编辑过 `mcp.json`，请确认对应条目已开启该选项，并重启 DeepTutor 让 MCP 管理器重载。

</details>

<details>
<summary><b>对话时报 <code>httpx.InvalidURL: Invalid port: ':1]'</code></b></summary>

这是系统环境变量 `NO_PROXY` 同时包含 `[::1]` 导致的 httpx 解析错误。将 `[::1]` 移除、仅保留 `::1` 即可：

```text
NO_PROXY=192.0.2.10,198.51.100.1,.local,localhost,127.0.0.1,::1
```

</details>

---

## 仓库结构

```text
deeptutor.agent.mjs           moejs Agent 描述符、14 项展开设置与全量模型 connect()
index.mjs                     Bun 插件宿主：工作区链接、目录监听、MCP 桥接与角色同步
lib/roles.mjs                 14 项小功能模型的纯 JS 单一事实源（moejs / Node 共用）
lib/role-sync.mjs             展开行、面板选项与 DeepTutor 4 个配置文件的双向同步引擎
lib/mcp-bridge.mjs            Claude mcpServers → DeepTutor servers 翻译与健康诊断
lib/home-paths.mjs            Windows / macOS / Linux 桌面端工作区路径规则
lib/constants.mjs             共享路径与 Windows 安全的原子 JSON 写入
ui/                           Magpie 原生主题 Agents 面板与侧边栏可视化配置页
tools/doctor.mjs              全链路体检工具（内置冲突、任务模型、MCP 诊断）
install.ps1 / install.sh      跨平台一键安装脚本
test/                         单元测试与隐私合规检查
docs/                         插件契约、DeepTutor 配置架构与 MCP 桥接说明
```

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
