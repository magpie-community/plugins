<div align="center">

<img src="assets/trae.svg" alt="Trae" width="56" />

# Magpie Agent for Trae CN

在 Trae CN 的模型菜单里直接使用 Magpie 的模型和路由组。

[中文](README.md) | [English](README.en.md)

[![CI](https://img.shields.io/github/actions/workflow/status/lmy414/magpie-agent-trae/ci.yml?branch=main&label=CI)](https://github.com/lmy414/magpie-agent-trae/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/lmy414/magpie-agent-trae)](https://github.com/lmy414/magpie-agent-trae/releases)
[![Node](https://img.shields.io/badge/Node-%3E%3D20-339933)](package.json)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-0078D4)](#兼容性与双通道验证)
[![License](https://img.shields.io/github/license/lmy414/magpie-agent-trae)](LICENSE)

[概览](#概览) · [兼容性](#兼容性与双通道验证) · [安装](#安装与更新) · [工作原理](#工作原理) · [配置](#配置与环境变量) · [CLI](#cli-参考) · [诊断](#诊断与状态文件) · [安全](#安全与隐私边界)

</div>

## 概览

插件在本机运行一个只监听 `127.0.0.1` 的桥接，把 Trae 的模型请求转给 Magpie 网关。在受支持的 Trae CN 构建上，它还会把 Magpie 的模型目录写入 Trae 账户，让模型直接出现在 Trae 的模型菜单中。未启用 Trae CN 原生同步但检测到 Trae CLI 时，插件会把模型与 Magpie 资源库中标记给 Trae 的 MCP 服务器同步到 `~/.trae/traecli.toml`。自动同步的模型条目带有“· Magpie”后缀。

| 能力 | 说明 |
| --- | --- |
| 模型目录 | 同步 Magpie 提供的模型和路由组，在 Trae 内直接切换 |
| 模型能力 | 同步图片支持、上下文长度、输出长度和思考档位 |
| 请求转发 | 保留流式输出、图片、工具调用和思考参数 |
| 目录更新 | 写入 Trae 账户模型目录并回读。Trae 在重新打开模型菜单、切换项目或重启时读取 |
| Trae CLI 同步 | 未启用 Trae CN 原生同步但检测到 Trae CLI 时，将模型与 Magpie 资源库中标记给 Trae 的 MCP 服务器写入 `traecli.toml` 的受管区块，保留用户自有配置 |
| 移除与断开 | 删除插件新建、且未在 Trae 中被修改的条目，恢复接管前已有条目的配置 |
| 资源库 | 从 Magpie Library 同步选定的规则、技能和 MCP 服务器。macOS 上仅规则和技能可自动同步 |
| 更新检查 | 内置只提示、不自动安装的版本检查，并提供 `magpie-trae update` 手动升级 |

图片、工具和思考能力取决于所选上游。上游的套餐到期、限流和余额不足会原样返回。

## 兼容性与双通道验证

插件以只读方式扫描 Trae CN 的原生库，再用 AES-256-GCM 编码本地桥接令牌和空 SK。Windows 3.4.33、3.4.37、3.4.38 和 3.4.42 从 `harness.dll` 读取全部参数。旧版 Windows 还使用 `ai_agent.dll`。编码参数仅在运行时读取。

macOS 版 Trae CN 3.4.32 和 3.4.38 只需 `libharness.dylib`。插件按已安装的 Trae 库识别架构。旧版随附 `libai_agent.dylib` 时，插件会同时检查两个库。

凭据验证分两条通道，二者都会在写入云端之前完成。

| 通道 | 适用构建 | 判定依据 | `trust` 取值 |
| --- | --- | --- | --- |
| 通道 1：已核验白名单 | 下表列出的固定构建 | 库布局及对应的 SHA-256 与记录一致 | `verified` |
| 通道 2：`3.4.x` 通用通道 | 其他 `3.4.x` 构建 | 检查库中的结构，再用账户里已有的 `ak` 验证 | `evergreen` → `cryptographically_verified` / `cached` |

### 已核验构建

| 平台与版本 | 构建 | 验证范围 |
| --- | --- | --- |
| Windows 3.4.18 | — | 0.3.x 已验证目录同步和 DeepSeek 对话 |
| Windows 3.4.20 | — | 0.3.x 已验证模型新增、修改、删除和回读 |
| Windows 3.4.24 | — | 0.4.0 已验证凭据和登录会话。验证时用真实账户新增、查询并删除临时模型，测试条目已清理 |
| Windows 3.4.25 | 2.3.108162 | 已验证 4 个现有模型的后台同步和 Trae 账户目录回读 |
| Windows 3.4.28 | 2.3.110868 | 已核验双 DLL SHA-256、本地登录会话读取、4 个现有模型目录回读及 `ak` 密文解密 |
| Windows 3.4.33 | 2.3.116726 | 已核验单 DLL SHA-256、原生编码结果、本地凭据解密及账户目录只读查询 |
| Windows 3.4.37 | 2.3.118797 | 已核验单 DLL SHA-256、空目录验证、模型菜单和断线后重试 DeepSeek 对话 |
| Windows 3.4.38 | 2.3.119685 | 已核验单 DLL SHA-256、账户目录和 DeepSeek 流式对话 |
| Windows 3.4.42 | 2.3.122315 | 已核验单 DLL SHA-256；本机客户端更新后，0.4.7 核验该构建并同步 5 个模型。0.4.8 的固定哈希路径由自动化测试覆盖，未在真机复测模型菜单和对话 |
| macOS 3.4.20 | — | 审阅者验证模型新增和移除，确认客户端文件未改动，应用代码签名仍有效 |
| macOS 3.4.28 | — | 已核验双 dylib SHA-256、凭据派生、4 个现有模型目录回读及一次对话请求 |
| macOS 3.4.32 | — | 按 `libharness.dylib` 的 SHA-256 核验构建。自动化测试覆盖单库解析和严格模式下的安装识别 |
| macOS 3.4.38 | 2.3.119685 | 已核验 Apple Silicon 和 Intel 官方包的库指纹，并与同版 Windows 双向验证桥接标记和空 SK。未在 Mac 上实测登录后的模型菜单和对话 |

macOS 只对标准安装启用原生同步，即 `/Applications/Trae CN.app` 或 `~/Applications/Trae CN.app`。其他位置的 macOS 安装走手动接入。

### 通道 2 的三步确认

1. 检查库中的结构。双库布局要求两个库的参数互相印证。Windows 单库布局要求 `harness.dll` 同时包含密钥材料和唯一可识别的 AAD 指令序列。macOS 单库布局要求 `libharness.dylib` 中的两个标记之间只有一组符合格式的参数。
2. 对账户目录已有的 `ak` 做认证解密。一条通过即可验证当前构建的参数。
3. 新增模型后读回目录，确认保存的 `ak` 可解为本地桥接令牌。

### 冷启动与断路器

| 场景 | 行为 |
| --- | --- |
| 通用通道需要用已有 `ak` 验证，但都无法解密 | 抛出 `trae_credential_key_unverified`，不写入任何模型 |
| 双库构建的账户目录为空，且允许临时写入 | 以 `empty_catalog_provisional` 模式写入。首个模型回读成功后记录构建 |
| 未核验的单库构建缺少已有 `ak`，或双库构建禁止临时写入 | 抛出 `trae_credential_empty_catalog_unverified`，不写入模型 |
| 通用通道核验通过 | 将构建指纹写入 `~/.config/magpie-trae/verified-builds.json` |

缓存条目包含 `version`、`platform`、`harness`、`legacy` 和 `verifiedAt`。`harness` 和 `legacy` 记录对应库的 SHA-256，单库布局的 `legacy` 为 `null`。启动时，版本、平台和库指纹必须完全一致。

### 严格模式

默认开启通道 2。设置 `MAGPIE_TRAE_STRICT_BUILD_GUARD=1` 或插件选项 `"strictBuildGuard": true` 后，只接受上表白名单中的构建，其他版本一律回退到手动接入。适合只在已知构建上运行的环境。

`applicationName` 存在且不是 `trae-cn` 时，客户端按非 Trae CN 处理，进入手动接入，不读取原生库。

## 安装与更新

先安装并登录 Trae CN，在 Magpie 中配置可用模型，然后从 GitHub Release 安装插件：

```sh
magpie plugin add "github:lmy414/magpie-agent-trae#v0.4.10"
```

### 版本检查与手动升级

插件每 6 小时最多检查一次 GitHub Releases（带 ETag 缓存），**只提示，不自动安装**。检测到新版本时，日志会输出一条提示，`/health` 的 `update` 字段也会给出当前版本与最新版本。升级仍由你决定。

```sh
magpie-trae update --check   # 只检查最新 Release，不安装
magpie-trae update           # 检查并交给 Magpie 安装最新 Release 标签
```

设置 `MAGPIE_TRAE_NO_UPDATE_CHECK=1` 或插件选项 `"updateCheck": false` 可以关闭检查。

### 其他安装方式

| 方式 | 命令 | 用途 |
| --- | --- | --- |
| GitHub Release | `magpie plugin add "github:lmy414/magpie-agent-trae#v0.4.10"` | 默认方式，安装正式发布版本 |
| 跟踪主分支 | `magpie plugin add "github:lmy414/magpie-agent-trae"` | 跟随 `main` 分支，可配合 `magpie plugin update` 拉取最新提交 |
| 离线包 | 下载 `magpie-agent-trae-0.4.10.tgz`，校验 SHA-256 后解压，在 `package` 目录运行 `magpie plugin add .` | 无网络环境 |

发布页提供 `.tgz` 和 `SHA256SUMS.txt`：[Releases](https://github.com/lmy414/magpie-agent-trae/releases)

### 打开接入

在 Magpie 的 Agent 页面打开 Trae 接入开关。如果列表中看不到 Trae，展开底部的“显示其余”。插件在 Windows 和 macOS 上都使用 `dir: '~/.trae-cn'` 发现 Trae，这是 Trae 的跨平台产品数据目录。

未启用 Trae CN 原生同步（未安装 Trae CN，或版本不在支持范围内）且检测到 Trae CLI 时，插件会自动将 Magpie 模型同步到 `~/.trae/traecli.toml`，位置可由 `TRAE_HOME` 覆盖。模型受管内容位于 `# >>> magpie-trae managed models` 与 `# <<< magpie-trae managed models` 标记之间，MCP 受管内容位于 `# >>> magpie-trae managed mcp` 与 `# <<< magpie-trae managed mcp` 标记之间；插件只更新这两个区块，保留用户自有配置。MCP 条目取自 Magpie 资源库 `~/.config/magpie/library.json`，仅同步 `agents` 包含 `trae-local` 或 `trae-cli` 且未暂停的条目，支持 stdio 与 HTTP，跳过 Trae CLI 不支持的 SSE；与用户自有 `[mcp_servers.<name>]` 同名的条目会被跳过。断开连接或移除条目时，仅清理对应受管区块。如果用户配置把 `mcp_servers` 或 `models` 定义成插件无法扩展的形式（内联表、数组表，或 `[[models]]` 之外的任何 `models` 定义），插件拒绝写入并报告 `trae_cli_mcp_namespace_closed` 或 `trae_cli_models_namespace_closed`，配置文件保持原样；资源库中重名的 MCP 条目只写入第一条；受管标记重复出现时同样拒绝写入并报告 `trae_cli_block_malformed`。

初次同步完成后，打开 Trae 的模型菜单，选择带“· Magpie”后缀的条目，无需重启 Trae。**已打开的模型菜单会保留原列表**：在 Magpie 增删模型后，等同步完成，再关闭并重新打开模型菜单，或切换项目、重启 Trae。

### 手动接入

运行 `magpie-trae setup` 查看桥接 URL 和本地令牌，运行 `magpie-trae models` 查看模型 ID。在源码目录可改用 `node cli.mjs setup` 和 `node cli.mjs models`。

在 Trae 的“设置 → 模型”中添加 OpenAI Chat Completions 自定义模型，打开“完整 URL”，填入桥接 URL、本地令牌和模型 ID。之后在 Trae 的设置里管理这些条目。[Trae 模型设置](https://docs.trae.cn/work_models)

保持 Magpie 运行、Trae 登录。移动安装位置或升级 Trae 后，重启 Magpie 让插件重新识别客户端。只安装本仓库或社区包中的一个版本，避免两个运行时管理同一套配置。

## 工作原理

下图展示聊天请求、模型目录同步和凭据用途。

![Magpie 与 Trae 的聊天请求、模型目录同步和凭据用途](assets/architecture.zh-CN.svg)

### 模型怎样进入 Trae

`connect()` 返回 Magpie 网关地址、密钥和所选模型的能力信息，Magpie 宿主将其写入 `~/.config/magpie-trae/connection.json`。Trae 的发现目录与连接配置分开，清空所选模型不会删除发现目录。[`trae.agent.js`](trae.agent.js)

同步器把选中的模型转换为 Trae 的自定义模型配置，写入 Trae 账户服务。模型地址指向本地桥接。插件使用本机已有的 Trae 登录会话调用模型管理接口，不写入 Trae 的 SQLite 模型缓存。[`sync.mjs`](sync.mjs)、[`trae-api.mjs`](trae-api.mjs)

写入前先完成凭据验证，再把本地令牌和空 SK 编码为原生格式。[`trae-local-token.mjs`](trae-local-token.mjs)

### 聊天请求怎样转发

TraeWork 仍由 Trae 云端编排会话。模型请求通过 Trae 原生反向隧道到达本地桥接，再由 Magpie 按供应商和路由配置调用上游。

桥接默认监听 `127.0.0.1:3498`，只接受本机请求。它拒绝带浏览器 `Origin` 的请求，并检查本地 `Host`、本地令牌和所选模型 ID。转发时使用 Magpie 网关密钥，保留消息体和响应流。下游连接提前关闭时，桥接会关闭对应的上游请求。[`bridge.mjs`](bridge.mjs)

### 同步与撤回

![模型同步、Trae 读取目录的时机与断开恢复](assets/lifecycle.zh-CN.svg)

同步器每 5 秒检查连接配置。配置不变时，每 60 秒重新核对 Trae 账户中的模型目录。接口响应和回读确认也需要时间，检查间隔不等于同步耗时。

每次写入前先记录待完成操作，调用接口后回读确认。若响应丢失，下次同步先查询目录，再决定是否重试。若待完成操作的目标条目已不在目录中，插件会再读取一次目录确认，然后只丢弃这条日志记录并继续同步，不发起任何删除或覆盖。移除模型或断开时，只处理当前账号日志记录的模型。用户在 Trae 中改过的条目会保留，并报告 `model_edited_in_trae`。账号变化时，插件先把旧账号的日志原子归档为 `managed-models.<accountHash>.json`，再加载新账号自己的归档日志或创建空日志。新账号会正常同步，断开时即使新账号没有日志也会进入 `disconnected`，绝不会把旧账号的 ID、条目或快照用于新账号。日后切回旧账号且仍处于断开状态时，插件会自动恢复该账号的归档日志并撤回孤儿条目，完成后清理归档。

## 从 WSL 访问桥接

桥接只监听 `127.0.0.1`，只接受本机回环客户端，并要求本地桥接标记。插件不会为此开放局域网或公网访问，也不会修改防火墙。WSL 内请使用 `http://127.0.0.1:3498/v1/chat/completions`。

**先在 WSL 内对比两条命令的结果**

```sh
curl --noproxy '*' http://127.0.0.1:3498/health
curl http://127.0.0.1:3498/health
```

- 第一条返回桥接的健康状态、第二条超时或报错时，请在客户端的代理例外中加入 `127.0.0.1` 和 `localhost`。使用 curl 时请显式写入 `no_proxy` 并保留原有条目；本机实测 curl 8.18 没有按 `127.*` 跳过代理。Windows 11 22H2 及以上的 `autoProxy` 也会把 Windows 的代理信息带进 WSL。
- 两条都失败时，请先确认 Windows 上同一地址的 `/health` 正常；Windows 正常再检查 WSL 的网络模式配置。
- 两条都正常但对话仍返回 504 时，请再核对发起对话的客户端代理设置和上游服务。仅凭 `volc-dcdn` 之类的错误页无法确定请求在哪一段超时；请求是否到达桥接，请用桥接 `/health` 里的 `received` 和 `lastInbound` 核对。
- **不要改成局域网地址**：桥接不监听局域网地址，并拒绝非回环客户端；这类请求会超时或被拒绝。

**镜像网络（mirrored）**

按[微软文档](https://learn.microsoft.com/windows/wsl/networking)，Windows 11 22H2 及以上可在 `%USERPROFILE%\.wslconfig` 的 `[wsl2]` 段设置 `networkingMode=mirrored`。改动可能需要重启 WSL 才生效：先保存所有 WSL 工作，再在 PowerShell 执行 `wsl --shutdown`——它会立即终止所有正在运行的发行版和 WSL 2 虚拟机，然后重新打开 WSL 复测。`localhostForwarding` 在镜像网络下会被忽略。

运行 `magpie-trae wsl-check` 做只读诊断。它读取本机 `/health` 和 `%USERPROFILE%\.wslconfig`，在 WSL 内分别以绕过代理环境变量和遵循代理环境变量的方式探测一次 `/health`，输出 `diagnosis` 与处理建议。命令不写任何文件，不修改网络或防火墙设置；`diagnosis` 不是 `loopback_ok` 时退出码为 1。

`diagnosis` 只由实测结果决定：`loopback_ok`、`proxy_env_request_failed`、`loopback_unreachable`、`bridge_down`、`wsl_unavailable`、`probe_failed`、`probe_unavailable`。报告里的 `wsl.configuredNetworkingMode` 只是从 `.wslconfig` 读到的配置值，不是对当前生效网络模式的测量；缺省或未知取值都不能用来判断故障原因。

Trae 运行在 Windows 上，同步写入的地址保持 `http://127.0.0.1:<端口>/v1/chat/completions`，不需要改动。

## 配置与环境变量

插件选项写在 Magpie 的插件配置中，环境变量在启动 Magpie 的环境中设置。选项优先于环境变量。

| 名称 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `port` | 选项 | `3498` | 本地桥接端口，只监听 `127.0.0.1` |
| `strictBuildGuard` | 选项 | `false` | 只接受已核验白名单构建，关闭 `3.4.x` 通用通道 |
| `allowUnverifiedEmptyCatalog` | 选项 | `true` | 允许通用通道的双库构建在空目录中临时写入 |
| `updateCheck` | 选项 | `true` | 启用只提示的版本检查 |
| `TRAE_APP` | 环境变量 | — | 指向包含 `product.json` 的应用资源目录，用于非标准安装 |
| `TRAE_HOME` | 环境变量 | `~/.trae` | Trae CLI 配置目录，模型与 MCP 同步写入其中的 `traecli.toml` |
| `MAGPIE_TRAE_PORT` | 环境变量 | `3498` | `magpie-trae` CLI 查询 `/health` 时使用的端口 |
| `MAGPIE_TRAE_STRICT_BUILD_GUARD` | 环境变量 | 未设置 | 设为 `1` 等同 `strictBuildGuard: true` |
| `MAGPIE_TRAE_REQUIRE_EXISTING_AK` | 环境变量 | 未设置 | 设为 `1` 等同 `allowUnverifiedEmptyCatalog: false` |
| `MAGPIE_TRAE_NO_UPDATE_CHECK` | 环境变量 | 未设置 | 设为 `1` 关闭内置版本检查 |
| `MAGPIE_BIN` | 环境变量 | — | `magpie-trae update` 调用的 Magpie 可执行文件路径 |

macOS 上还可以用 `TRAE_CN_APP_ROOT` 指向应用资源目录。

`package.json` 中的默认选项：

```json
{
  "magpie": {
    "options": {
      "port": 3498,
      "strictBuildGuard": false,
      "allowUnverifiedEmptyCatalog": true,
      "updateCheck": true
    }
  }
}
```

## CLI 参考

| 命令 | 作用 |
| --- | --- |
| `magpie-trae status` | 输出 `/health`，含连接状态、同步状态、`trust` 通道和最近一次请求 |
| `magpie-trae models` | 输出桥接当前提供的模型列表 |
| `magpie-trae setup` | 显示平台、版本、模式、`trust` 通道，以及手动接入所需的 URL 和本地令牌 |
| `magpie-trae update [--check]` | 检查 GitHub Releases；不加 `--check` 时交给 `magpie plugin add` 安装最新 Release |
| `magpie-trae serve` | 只启动桥接，不启用原生同步，用于排查 |
| `magpie-trae wsl-check` | 只读诊断 WSL 能否访问本机桥接，输出 `diagnosis` 与处理建议 |
| `magpie-trae restore-client` | 仅清理 0.3.x 在 Windows 上留下的客户端加载语句 |
| `magpie-trae reset-journal` | 将当前活动日志归档为账号隔离备份，清除所有日志里卡住的 `pending` 记录（保留模型条目），并让下次同步按目录重新核对 |

`update` 输出 JSON。`action` 取值：`checked`、`up_to_date`、`updated`、`failed`、`error`。仅 `failed` 和 `error` 会把退出码设为 1。安装失败时附带可手动执行的 `hint`。

## 诊断与状态文件

运行 `magpie-trae status` 查看桥接与同步状态，运行 `magpie-trae models` 查看模型。`~` 指当前用户主目录，Windows 上对应 `%USERPROFILE%`。

如果 Trae 报 `4028`，请展开错误详情。`sync.state` 为 `synced` 只表示目录已同步。在 Trae 发消息前后各查一次 `http://127.0.0.1:3498/health`，对比 `received` 和 `lastInbound`。

- `-102` 表示连接遭拒。确认 Magpie 在运行，且 Trae 使用的端口与插件一致。插件进程仍在运行时，监听意外关闭后会自动重试。若 `status` 仍报 `bridge_connection_refused`，请重启 Magpie。若报 `bridge_port_in_use`，请检查端口占用。
- 如果 `received` 没有增加，请检查 Trae 所在环境能否访问本机桥接。远程环境的 `127.0.0.1` 指向该环境自身。
- 如果本次请求返回 `401 local_auth_invalid`，请重新选择同步的模型。手动配置时使用 `magpie-trae setup` 输出的桥接标记。请勿将 Magpie 网关密钥填入 Trae。

| 文件 | 位置 | 内容 |
| --- | --- | --- |
| 连接信息 | `~/.config/magpie-trae/connection.json` | Magpie 网关地址、密钥和所选模型，可能含凭据 |
| 模型恢复日志 | `~/.config/magpie-trae/managed-models.json` | 当前登录账号的活动同步日志，断开时用于撤回，可能含凭据 |
| 账号归档日志 | `~/.config/magpie-trae/managed-models.<accountHash>.json` | 按 64 位小写账号哈希隔离保存的旧账号日志，用于日后切回账号时撤回云端孤儿条目，可能含凭据 |
| 同步状态 | `~/.config/magpie-trae/sync-status.json` | 状态、模型数、MCP 数、错误代码、`trust` 通道；Trae CN 原生同步与 Trae CLI 同步共用 |
| 凭据缓存 | `~/.config/magpie-trae/local-credential.json` | 本机编码后的桥接令牌，绑定当前构建 |
| 构建核验缓存 | `~/.config/magpie-trae/verified-builds.json` | 库布局、SHA-256 和核验时间 |
| 更新状态 | `~/.config/magpie-trae/update-status.json` | 当前版本、最新版本、来源和检查时间 |

状态目录权限为 `0700`，文件权限为 `0600`。

| 错误代码 | 含义 | 处理 |
| --- | --- | --- |
| `trae_credential_version_unsupported` | 版本不在白名单，且不满足 `3.4.x` 通用通道（或开启了严格模式） | 升级插件，或手动接入 |
| `trae_credential_build_unsupported` | 白名单版本的库布局或哈希不匹配 | 确认 Trae 安装完整，必要时重装 |
| `trae_credential_layout_unsupported` | 缺少所需的原生库，或当前库布局尚不支持 | 确认安装完整，或手动接入 |
| `trae_credential_key_unverified` | 账户已有 `ak`，但都无法用本机密钥解密 | 不写入任何模型。升级插件后重试 |
| `trae_credential_empty_catalog_unverified` | 目录缺少可用于核验的 `ak`，且当前构建无法临时写入 | 先在 Trae 中创建一个自定义模型 |
| `trae_credential_profile_unknown` | 原生库缺少可识别的编码结构，或双库交叉校验失败 | 确认安装完整并升级插件 |
| `trae_credential_self_check_failed` | 编码后无法解回原值 | 升级插件并反馈日志 |
| `model_edited_in_trae` | 条目在 Trae 中被手动修改 | 插件保留该条目，不再覆盖 |
| `trae_account_changed` | 检测到旧版活动日志属于其他登录账号 | 插件会自动归档旧日志并加载当前账号的归档。若需要立即清除当前活动日志，运行 `magpie-trae reset-journal` |
| `sync_account_invalid` | 登录账号或日志中的账号哈希不是 64 位小写十六进制 | 插件拒绝读写云端，检查日志文件并使用 `magpie-trae reset-journal` 归档 |
| `sync_journal_account_mismatch` | 归档文件名与日志内容的账号哈希不一致 | 插件拒绝使用该归档，修复或移走异常文件后重试 |
| `trae_journal_scope_changed` | 企业租户或 API 域发生变化 | 切回原环境完成撤回，或先断开再重连 |
| `pending_model_missing_in_trae` | 待完成更新的目标条目已不在账户目录中（旧版会一直卡在 `trae_pending_model_missing`） | 插件只丢弃该条日志记录并重新核对：仍在使用的模型会重新写入，不发起任何删除或覆盖 |

报告问题时，提供插件和 Trae 的版本、错误代码和已移除凭据的状态信息。连接信息和恢复日志可能包含凭据，请勿上传。

## 回滚、卸载与旧版清理

- 手动接入：在 Magpie 关闭 Trae 接入，再到 Trae 的“设置 → 模型”移除不再使用的手动条目，然后卸载插件。
- 自动同步：在 Magpie 关闭 Trae 接入，等同步状态变为 `disconnected` 后再卸载。撤回完成前保留当前活动日志和所有 `managed-models.<accountHash>.json` 归档。Trae CLI 的模型与 MCP 受管区块在断开时自动清理。
- 如果同步因账号切换卡住，运行 `magpie-trae reset-journal`。命令会归档当前日志，并清除活动日志与所有账号归档里卡住的 `pending` 记录；模型条目保持不变，后续同步会按当前登录账号和账户目录重新核对。若待完成更新的目标条目已在 Trae 中被删除，同步会自动丢弃该条记录并继续，不再需要手动清理。
- 回滚到旧版本：`magpie plugin add "github:lmy414/magpie-agent-trae#v0.4.1"`，或使用对应的 `.tgz`。

### 旧版 0.3.x 清理

插件只在执行清理命令时修改 Trae 客户端文件。

旧版 Windows 安装可能在 `out/main.js` 末尾留下加载语句。对于 Windows 标准安装，在源码目录运行 `node cli.mjs restore-client`。命令只移除与旧版完全匹配的加载语句，并删除 `out/magpie-model-refresh.cjs`。macOS 上该命令返回 `not_needed`。

`restore-client` 只清理 0.3.x 遗留文件，不能用来恢复模型配置。

## 安全与隐私边界

| 边界 | 约束 |
| --- | --- |
| 网络监听 | 桥接只监听 `127.0.0.1`，拒绝浏览器 `Origin`，校验本地 `Host` |
| 本机鉴权 | `Authorization` 必须等于公开的本地桥接标记，该值不是上游密钥 |
| 上游凭据 | Magpie 网关密钥只存在 `connection.json`，仅在转发时使用，不写入日志或 `/health` |
| Trae 登录 | 只读取本机已有会话，不发起登录、续期或修改 |
| 原生库 | 只读扫描；安装包不包含 Trae 客户端文件或内置密钥 |
| 密钥材料 | 只在运行时读取。构建缓存记录库指纹和核验时间 |
| 云端写入 | 只管理本插件创建或接管的模型条目，不写 Trae 的 SQLite 缓存 |
| 更新检查 | 只访问 GitHub Releases API（带 ETag 缓存），只提示，不自动安装 |

## 开发与验证

需要 Node.js 20 或更高版本，无需安装 npm 依赖。

```sh
npm test              # 单元测试
npm run acceptance    # 需要本机 Magpie 与其 Bun 宿主
npm pack --dry-run    # 检查发布内容
```

`npm test` 覆盖凭据通道、单库和双库扫描、哈希核验、断路器、冷启动、同步日志、撤回、桥接鉴权和更新检查。`npm run acceptance` 使用临时用户目录和本地测试服务，检查 Agent 注册、目录变化、转发和资源库恢复，不调用真实模型账户。

### 在 Windows 上核验 macOS 构建

先安装插件已核验的同版 Windows 客户端。下载官方 macOS 的 arm64 和 x64 压缩包，按官方更新清单校验 SHA-512，分别解压。将两个 `.app` 路径传给下面的脚本。

```sh
node scripts/verify-macos-build.mjs "arm64/Trae CN.app" "x64/Trae CN.app"
```

脚本只读应用文件，用公开桥接标记和空 SK 验证两端的编码是否兼容，然后输出构建指纹。脚本不读账号数据。真实的菜单和对话仍需在已登录的 Mac 上验证。

### 已知问题

长会话的 `3003 / SSE finish` 错误仍在排查。排查中观察到工具结果提交后续接失败，以及 Trae 云端返回 HTTP 500。根因尚未确认。

## 许可与来源

项目使用 MIT 许可证。安装包不附带 Trae 客户端文件。登录信息解码代码来自社区实现，图标归属另有说明。[LICENSE](LICENSE)、[THIRD_PARTY.md](THIRD_PARTY.md)、[ASSET_NOTICE.md](ASSET_NOTICE.md)

Windows 多盘安装的发现方法参考 CN-P5 的 [Magpie Trae Evergreen](https://github.com/CN-P5/magpie-trae-evergreen)。项目使用 Magpie 的 Agent 接口，实现参考社区插件。[Magpie Agent 文档](https://usemagpie.ai/docs/plugins#agents)、[Magpie 社区插件](https://github.com/magpie-community/plugins)
