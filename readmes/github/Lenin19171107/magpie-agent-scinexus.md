# SciNexus · 科研枢纽 — 喜鹊 Agent 插件

简体中文 · [English](README.en.md) · [主程序仓库](https://github.com/Lenin19171107/scinexus-desktop) · [安全说明](SECURITY.md) · [参与贡献](CONTRIBUTING.md) · [变更记录](CHANGELOG.md) · [Apache 2.0](LICENSE)

**SciNexus（科研枢纽）** 是面向 Windows 11 x64 的独立社区开源**科研智能体工作台（Research Agent Workspace）**，*连接模型、工具与研究*，让每一位科研人都无门槛地使用上科研 Agent。

本插件（`v0.2.2`）为**社区非官方喜鹊 Agent 插件**，用于在 [喜鹊（Magpie）](https://usemagpie.ai) 的 **Agent** 页添加 **`SciNexus · 科研枢纽`** 条目，将喜鹊中已授权的模型目录与默认模型同步至 **SciNexus `v0.4.1`**（兼容最低 **SciNexus `0.4.0`**；旧版 `OpenScience-增强版 0.3.0+` 共用同一内部标识）。本版在 `magpie.json` 中新增显式 `protocol: "responses"` 声明，供支持 OpenAI Responses API（`/v1/responses`）的配套桌面端与网关使用；实际 `/v1/responses` 调用与原生 PDF 输入取决于桌面端/运行时及上游模型能力，单独安装本插件不会在 `v0.4.1` 及更早版本中自动启用 Responses 路径。**不使用喜鹊也能直接运行 SciNexus 主程序**（支持自带 API 密钥或本地模型）。

> **非官方与未签名提示**：本插件未经喜鹊官方审阅，也未收录于官方社区仓库 `magpie-community/plugins`；主程序安装包 `SciNexus-0.4.1-Windows-x64.exe` **未配置代码签名**，Windows SmartScreen 可能提示未知发布者，运行前请核对来源为 `Lenin19171107/scinexus-desktop`。`v0.2.2` 已通过合成输入单元测试；喜鹊 `0.1.7582` CLI 隔离验证基于早期发布基线，不宣称已完成 `v0.2.2` 真实桌面 GUI、`/v1/responses` 端到端或付费模型实机验证。

## 1. 先安装配套主程序（SciNexus）

- **主程序仓库**：[Lenin19171107/scinexus-desktop](https://github.com/Lenin19171107/scinexus-desktop)（`v0.4.1`，兼容最低 `0.4.0`）
- **Windows 11 x64 安装包**：[SciNexus-0.4.1-Windows-x64.exe](https://github.com/Lenin19171107/scinexus-desktop/releases/download/v0.4.1/SciNexus-0.4.1-Windows-x64.exe)（未签名）
- 安装后建议先启动一次默认配置档案的 SciNexus，以初始化配置目录；如桌面端已开但喜鹊尚未发现，可先开启并启动 SciNexus 后再刷新喜鹊 **Agent** 页。

## 2. 安装与更新本插件（v0.2.2）

- **本次更新说明**：`v0.2.2` 在 `magpie.json` 中新增显式 `protocol: "responses"` 声明（实际 `/v1/responses` 路由与原生 PDF 输入取决于配套桌面端与网关/模型支持），同时保留既有 Agent ID、回环地址与配置文件路径。
- **已有插件更新提示**：已安装 `0.2.0` 或 `0.2.1` 的用户直接更新本插件即可，**无需先卸载**，也**无需批量更新其他插件**；仅当之前装过早期 `0.1.0`（`OpenScience-增强版`）旧插件或本地开发目录时，请先在喜鹊 **Agent** 页关闭旧开关并解除连接，再到 **插件** 页移除旧插件，避免双插件争写配置。
- **喜鹊详情入口（浏览器唤起喜鹊确认安装）**：[usemagpie.ai/p/github/Lenin19171107/magpie-agent-scinexus](https://usemagpie.ai/p/github/Lenin19171107/magpie-agent-scinexus)
- **GitHub 安装（推荐）**：
  - 喜鹊命令行：`magpie plugin add github:Lenin19171107/magpie-agent-scinexus`
  - 喜鹊桌面端：打开 **插件 → 添加插件**，填入 `github:Lenin19171107/magpie-agent-scinexus`；或在仓库为 `magpie-plugin` topic 收录后，于 **插件 → 发现 → 非官方插件 · GitHub** 查找（该列表由喜鹊按 GitHub topic 自动抓取，**不代表喜鹊官方审阅或背书**）。
- **Release 压缩包 / 本地文件夹安装**：下载 [magpie-agent-scinexus-0.2.2.zip](https://github.com/Lenin19171107/magpie-agent-scinexus/releases/download/v0.2.2/magpie-agent-scinexus-0.2.2.zip)（或访问 [Releases](https://github.com/Lenin19171107/magpie-agent-scinexus/releases)）并解压至本地目录（如 `D:\Plugins\magpie-agent-scinexus`，需保留该目录且包含 `package.json`），执行：
  ```powershell
  magpie plugin add "D:\Plugins\magpie-agent-scinexus"
  ```
  或在喜鹊 **插件 → 添加插件** 选择该文件夹。添加后前往喜鹊 **Agent** 页开启 **SciNexus · 科研枢纽** 并选择模型。

## 3. 原 ID 兼容、配置文件与推理档限制

- **平滑兼容标识**：为保护旧版升级后的已有项目、手工配置与连接状态，本插件继续沿用以下内部标识与路径：
  - 喜鹊 Agent ID：`openscience-enhanced`（仅更新显示名为 `SciNexus · 科研枢纽`）
  - 配置文件：`~/.config/openscience-enhanced/magpie.json`（Windows 下对应 `%USERPROFILE%\.config\openscience-enhanced\magpie.json`）
  - 主程序内部提供商 ID：`ose-magpie`（配合 Windows 应用 ID `org.openscienceenhanced.desktop` 与默认档案 `%APPDATA%\OpenScience Enhanced`）
- **写入边界与隔离**：喜鹊写入并还原 `version: 1`、`protocol: "responses"`、`baseUrl`（仅接受本机回环 `gateway.v1`）、`apiKey`、`defaultModel`、`models` 与可选 `effort`；既有 `SciNexus v0.4.0+` / `v0.4.1` 会忽略未知的 `protocol` 字段以保持旧配置兼容。主程序使用 `--user-data-dir` 隔离启动时**不会读取**默认 `magpie.json`。
- **新旧对话与手工配置**：`defaultModel` 仅作用于**新对话**，已有对话保持原模型不变；主程序内手工添加的 API 连接与手动校准的上下文/输出上限不受影响。喜鹊 **资源库（Library）** 同步与上游付费托管服务（如 Ace）均**默认不启用**。
- **推理档实际限制**：实测喜鹊 `0.1.7582` 将选中的推理档保留在网关侧，不会写入 `magpie.json`。插件仅同步模型声明的 `efforts` 列表供工作区单独选择；仅当宿主明确提供有效 `effort` 时才显示为同步默认值，不承诺双向实时同步。

## 4. 断开与恢复

1. 在喜鹊 **Agent** 页关闭 **SciNexus · 科研枢纽** 开关（或切回非喜鹊配置），或在 **插件** 页停用/移除插件；`magpie.json` 缺失 `apiKey` 即判为断开。
2. 若异常退出残留配置，先退出喜鹊与 SciNexus，再备份并删除 `~/.config/openscience-enhanced/magpie.json`。清理该文件不影响手工模型配置、已有对话或研究数据。

## 5. 个人信息保护、费用与安全回报

- **不收集数据**：本插件与 SciNexus 基于 Apache-2.0 免费开源，无遥测、不收集或上传账号凭据、密钥、模型目录、对话内容或研究文件；主程序仅接受本机回环网关（`127.0.0.1`、`localhost`、`::1`），前端不直接读取磁盘密钥。
- **第三方计费**：模型调用与订阅额度消耗遵循你在喜鹊中所配服务商的账单与条款，本插件不加价、不抽成。
- **安全与问题回报**：提交公开 Issue 前请务必脱敏，**切勿贴出 `apiKey`、`magpie.json` 原文、本机用户名、个人绝对路径或未公开科研数据**。主程序问题请提交至 [scinexus-desktop Issues](https://github.com/Lenin19171107/scinexus-desktop/issues)；安全漏洞请按 [安全说明](SECURITY.md) 通过 GitHub 私密安全公告回报。

## 6. 来源与无隶属声明

- **维护者与许可**：由 `Lenin19171107` 基于 [Apache License 2.0](LICENSE) 独立维护。
- **上游来源**：SciNexus 主程序是基于 [Synthetic Sciences 的 OpenScience 2.0.156](https://github.com/synthetic-sciences/openscience/tree/v2.0.156) 独立维护的 Windows 社区衍生版，非上游官方产品；OpenScience 名称与原版设计归 Synthetic Sciences 所有。
- **无隶属关系**：本插件与 Synthetic Sciences 及喜鹊（Magpie / `yetone/magpie`）官方均无隶属、合作、代理或背书关系。
