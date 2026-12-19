<div align="center">

<img src="assets/trae.svg" alt="Trae" width="56" />

# Magpie Agent for Trae CN

在 Trae CN 的模型菜单里直接使用 Magpie 的模型和路由组。

本仓库基于 [lmy414/magpie-agent-trae](https://github.com/lmy414/magpie-agent-trae)（MIT）修改，修复了 macOS 新版 Trae CN 首次导入和 `invalid ak` 的问题。

[中文](README.md) | [English](README.en.md)

[![CI](https://img.shields.io/github/actions/workflow/status/xuanyi883-sudo/magpie-agent-trae/ci.yml?branch=main&label=CI)](https://github.com/xuanyi883-sudo/magpie-agent-trae/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node-%3E%3D20-339933)](package.json)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-0078D4)](#兼容性与凭据验证)
[![License](https://img.shields.io/github/license/xuanyi883-sudo/magpie-agent-trae)](LICENSE)

[概览](#概览) · [与原版的区别](#与原版的区别) · [兼容性](#兼容性与凭据验证) · [安装与使用](#安装与使用) · [工作原理](#工作原理) · [配置](#配置与环境变量) · [CLI](#cli-参考) · [诊断](#诊断与状态文件) · [安全](#安全与隐私边界)

</div>

## 概览

插件在本机运行一个只监听 `127.0.0.1` 的桥接，把 Trae 的模型请求转给 Magpie 网关。在受支持的 Trae CN 构建上，它还会把 Magpie 的模型目录写入 Trae 账户，让模型直接出现在 Trae 的模型菜单中。自动同步的条目带有“· Magpie”后缀。

| 能力 | 说明 |
| --- | --- |
| 模型目录 | 同步 Magpie 提供的模型和路由组，在 Trae 内直接切换 |
| 模型能力 | 同步图片支持、上下文长度、输出长度和思考档位 |
| 请求转发 | 保留流式输出、图片、工具调用和思考参数 |
| 目录更新 | 写入 Trae 账户模型目录并回读。Trae 在重新打开模型菜单、切换项目或重启时读取 |
| 移除与断开 | 删除插件新建、且未在 Trae 中被修改的条目，恢复接管前已有条目的配置 |
| 资源库 | 从 Magpie Library 同步选定的规则、技能和 MCP 服务器。macOS 上仅规则和技能可自动同步 |
| 更新检查 | 内置只提示、不自动安装的版本检查，并提供 `magpie-trae update` 手动升级 |

图片、工具和思考能力取决于所选上游。上游的套餐到期、限流和余额不足会原样返回。

## 与原版的区别

本仓库基于上游 `lmy414/magpie-agent-trae` v0.4.5 的代码修改，改动集中在 macOS 和 `3.4.x` 通用通道：

1. 修复 macOS `invalid ak`。macOS 单库布局扫描 `libharness.dylib` 时，94 位凭据材料前面可能紧挨十六进制字符，例如 3.4.36 里的 `type`。旧实现会从那个字符开始匹配，导致材料错位一个字节，派生出的密钥和 AAD 全错。现在枚举两个标记之间的全部重叠候选，只接受唯一候选或唯一紧邻结束标记的候选，其他情况直接报错。
2. 空目录首次安装自动导入。未核验的单库构建（macOS 3.4.32 及以上）遇到空账户目录时，现在也以 `empty_catalog_provisional` 模式写入模型，不再报 `trae_credential_empty_catalog_unverified`。
3. 不再把自己的写入当作验证。只有非本插件管理的条目，或接管前保存的原始 `ak`，才能证明当前构建的密钥。单库构建保持临时状态，不会在回读自己写入的 `ak` 后升级为已核验，也不写入 `verified-builds.json`。
4. 凭据缓存可以自愈。`local-credential.json` 的 `profile` 匹配但旧 `ak` 无法解码时，自动用当前密钥重新生成，同步不会卡住。

其余功能、状态文件和错误代码与上游相同。

## 兼容性与凭据验证

插件以只读方式扫描 Trae CN 的原生库，再用 AES-256-GCM 编码本地桥接令牌和空 SK。Windows 3.4.33 从 `harness.dll` 读取全部参数，旧版 Windows 还使用 `ai_agent.dll`。macOS 3.4.32 及以上只需 `libharness.dylib`，旧版随附 `libai_agent.dylib` 时插件会同时检查两个库。编码参数仅在运行时读取。

凭据验证分两条通道，二者都在写入云端之前完成。

| 通道 | 适用构建 | 判定依据 | `trust` 取值 |
| --- | --- | --- | --- |
| 通道 1：已核验白名单 | 下表列出的固定构建 | 库布局及对应的 SHA-256 与记录一致 | `verified` |
| 通道 2：`3.4.x` 通用通道 | 其他 `3.4.x` 构建 | 检查库中的结构，再用独立 `ak` 验证；空目录可临时写入 | `evergreen` → `cryptographically_verified` / `cached`；空目录冷启动为 `empty_catalog_provisional` |

### 已核验构建

| 平台与版本 | 构建 | 验证范围 |
| --- | --- | --- |
| Windows 3.4.18 | — | 0.3.x 已验证目录同步和 DeepSeek 对话 |
| Windows 3.4.20 | — | 0.3.x 已验证模型新增、修改、删除和回读 |
| Windows 3.4.24 | — | 0.4.0 已验证凭据和登录会话。验证时用真实账户新增、查询并删除临时模型，测试条目已清理 |
| Windows 3.4.25 | 2.3.108162 | 已验证 4 个现有模型的后台同步和 Trae 账户目录回读 |
| Windows 3.4.28 | 2.3.110868 | 已核验双 DLL SHA-256、本地登录会话读取、4 个现有模型目录回读及 `ak` 密文解密 |
| Windows 3.4.33 | 2.3.116726 | 已核验单 DLL SHA-256、原生编码结果、本地凭据解密及账户目录只读查询 |
| macOS 3.4.20 | — | 审阅者验证模型新增和移除，确认客户端文件未改动，应用代码签名仍有效 |
| macOS 3.4.28 | — | 已核验双 dylib SHA-256、凭据派生、4 个现有模型目录回读及一次对话请求 |
| macOS 3.4.32 | — | 按 `libharness.dylib` 的 SHA-256 核验构建。自动化测试覆盖单库解析和严格模式下的安装识别 |

macOS 3.4.36 不在白名单中，已通过 `3.4.x` 通用通道实测：凭据派生与原生库一致，249 个模型同步成功，并在 Trae 中完成一次对话。

macOS 只对标准安装启用原生同步，即 `/Applications/Trae CN.app` 或 `~/Applications/Trae CN.app`。其他位置的 macOS 安装走手动接入。

### 通用通道的三步确认

1. 检查库中的结构。双库布局要求两个库的参数互相印证。Windows 单库布局要求 `harness.dll` 同时包含密钥材料和唯一可识别的 AAD 指令序列。macOS 单库布局枚举 `libharness.dylib` 两个标记之间的所有 94 字符候选。只有一个候选，或只有一个候选紧邻结束标记时，接受该候选；相同候选重复出现或其他歧义都会失败。
2. 对账户目录已有的独立 `ak` 做认证解密。一条通过即可验证当前构建的参数。只有不由本插件管理的条目，或接管前保存的原始 `ak`，才算独立证据。
3. 新增模型后读回目录，确认保存的 `ak` 可解为本地桥接令牌。双库构建在回读成功后记录构建指纹。单库构建不把自身的写入回读当作证明，只有独立 `ak` 验证通过后才记录构建。

### 冷启动与断路器

| 场景 | 行为 |
| --- | --- |
| 账户里已有独立 `ak`，但都无法解密 | 抛出 `trae_credential_key_unverified`，不写入任何模型 |
| 账户目录为空，且允许临时写入 | 以 `empty_catalog_provisional` 模式写入。双库构建在首个模型回读成功后记录构建。单库构建保持临时状态，不写入 `verified-builds.json` |
| 账户目录为空，且禁止临时写入 | 抛出 `trae_credential_empty_catalog_unverified`，不写入模型 |
| 独立 `ak` 验证通过 | 将构建指纹写入 `~/.config/magpie-trae/verified-builds.json` |

缓存条目包含 `version`、`platform`、`harness`、`legacy` 和 `verifiedAt`。`harness` 和 `legacy` 记录对应库的 SHA-256，单库布局的 `legacy` 为 `null`。启动时，版本、平台和库指纹必须完全一致。

### 严格模式

默认开启通用通道。设置 `MAGPIE_TRAE_STRICT_BUILD_GUARD=1` 或插件选项 `"strictBuildGuard": true` 后，只接受上表白名单中的构建，其他版本一律回退到手动接入。适合只在已知构建上运行的环境。

`applicationName` 存在且不是 `trae-cn` 时，客户端按非 Trae CN 处理，进入手动接入，不读取原生库。

## 安装与使用

先安装并登录 Trae CN，在 Magpie 中配置可用模型，然后安装本仓库的插件：

```sh
magpie plugin add "github:xuanyi883-sudo/magpie-agent-trae"
```

本仓库跟随 `main` 分支分发，没有独立的 Release。插件内置的版本检查仍然查询上游 `lmy414/magpie-agent-trae` 的 GitHub Releases。如果你执行 `magpie-trae update` 并安装了上游新版本，上游版本会覆盖本仓库的修复。要切回本仓库版本，重新运行上面的 `magpie plugin add` 命令。设置 `MAGPIE_TRAE_NO_UPDATE_CHECK=1` 或插件选项 `"updateCheck": false` 可以关闭检查。

### 打开接入

在 Magpie 的 Agent 页面打开 Trae CN 接入开关。如果列表中看不到 Trae CN，展开底部的“显示其余”。插件在 Windows 和 macOS 上都使用 `dir: '~/.trae-cn'` 发现 Trae CN，这是 Trae CN 的跨平台产品数据目录。

初次同步完成后，打开 Trae 的模型菜单，选择带“· Magpie”后缀的条目，无需重启 Trae。**已打开的模型菜单会保留原列表**：在 Magpie 增删模型后，等同步完成，再关闭并重新打开模型菜单，或切换项目、重启 Trae。

首次在空账户目录上同步时，状态可能显示 `empty_catalog_provisional`。这是正常的临时状态，模型可以直接使用。账户里出现独立 `ak` 后，插件会自动完成验证并记录当前构建。

### 手动接入

运行 `magpie-trae setup` 查看桥接 URL 和本地令牌，运行 `magpie-trae models` 查看模型 ID。在源码目录可改用 `node cli.mjs setup` 和 `node cli.mjs models`。

在 Trae 的“设置 → 模型”中添加 OpenAI Chat Completions 自定义模型，打开“完整 URL”，填入桥接 URL、本地令牌和模型 ID。之后在 Trae 的设置里管理这些条目。[Trae 模型设置](https://docs.trae.cn/work_models)

保持 Magpie 运行、Trae 登录。移动安装位置或升级 Trae 后，重启 Magpie 让插件重新识别客户端。同一台电脑只安装本仓库或社区包中的一个版本，避免两个运行时管理同一套配置。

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

每次写入前先记录待完成操作，调用接口后回读确认。若响应丢失，下次同步先查询目录，再决定是否重试。移除模型或断开时，只处理日志记录的模型。用户在 Trae 中改过的条目会保留，并报告 `model_edited_in_trae`。账号变化后，插件停止使用旧账号的日志。

## 配置与环境变量

插件选项写在 Magpie 的插件配置中，环境变量在启动 Magpie 的环境中设置。选项优先于环境变量。

| 名称 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `port` | 选项 | `3498` | 本地桥接端口，只监听 `127.0.0.1` |
| `strictBuildGuard` | 选项 | `false` | 只接受已核验白名单构建，关闭 `3.4.x` 通用通道 |
| `allowUnverifiedEmptyCatalog` | 选项 | `true` | 允许通用通道构建在空目录中临时写入 |
| `updateCheck` | 选项 | `true` | 启用只提示的版本检查 |
| `TRAE_APP` | 环境变量 | — | 指向包含 `product.json` 的应用资源目录，用于非标准安装 |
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
| `magpie-trae restore-client` | 仅清理 0.3.x 在 Windows 上留下的客户端加载语句 |

`update` 输出 JSON。`action` 取值：`checked`、`up_to_date`、`updated`、`failed`、`error`。仅 `failed` 和 `error` 会把退出码设为 1。安装失败时附带可手动执行的 `hint`。

## 诊断与状态文件

运行 `magpie-trae status` 查看桥接与同步状态，运行 `magpie-trae models` 查看模型。`~` 指当前用户主目录，Windows 上对应 `%USERPROFILE%`。

| 文件 | 位置 | 内容 |
| --- | --- | --- |
| 连接信息 | `~/.config/magpie-trae/connection.json` | Magpie 网关地址、密钥和所选模型，可能含凭据 |
| 模型恢复日志 | `~/.config/magpie-trae/managed-models.json` | 同步日志，断开时用于撤回，可能含凭据 |
| 同步状态 | `~/.config/magpie-trae/sync-status.json` | 状态、模型数、错误代码、`trust` 通道 |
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
| `trae_credential_empty_catalog_unverified` | 账户目录为空，且临时写入被禁止 | 允许临时写入，或先在 Trae 中创建一个自定义模型 |
| `trae_credential_profile_unknown` | 原生库缺少可识别的编码结构、候选有歧义，或双库交叉校验失败 | 确认安装完整并升级插件 |
| `trae_credential_self_check_failed` | 编码后无法解回原值 | 升级插件并反馈日志 |
| `model_edited_in_trae` | 条目在 Trae 中被手动修改 | 插件保留该条目，不再覆盖 |
| `trae_account_changed` | 登录账号与恢复日志不一致 | 插件停止使用旧账号日志；确认账号后重新同步 |
| `trae_journal_scope_changed` | 企业租户或 API 域发生变化 | 切回原环境完成撤回，或先断开再重连 |

报告问题时，提供插件和 Trae 的版本、错误代码和已移除凭据的状态信息。连接信息和恢复日志可能包含凭据，请勿上传。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 模型菜单里没有“· Magpie”条目 | 运行 `magpie-trae status`，等同步状态变成 `synced`。关闭并重新打开模型菜单，或切换项目、重启 Trae |
| 对话报 `invalid ak` | 确认 Trae 是 3.4.x 并安装在标准位置。重启 Magpie 让插件重新读取原生库。仍失败时，当前构建可能尚未适配，可先改用手动接入 |
| 状态是 `empty_catalog_provisional` | 空目录首次自动导入的临时状态，模型可以正常使用。账户里出现独立 `ak` 后会自动升级并缓存 |
| 同步状态是 `pending` | 查看 `sync-status.json` 的 `code` 和 Magpie 日志。常见原因是 Trae 未登录、版本不在 `3.4.x`，或库结构发生了变化 |

## 回滚、卸载与旧版清理

- 手动接入：在 Magpie 关闭 Trae CN 接入，再到 Trae CN 的“设置 → 模型”移除不再使用的手动条目，然后卸载插件。
- 自动同步：在 Magpie 关闭 Trae CN 接入，等同步状态变为 `disconnected` 后再卸载。撤回完成前保留 `managed-models.json`。
- 切回上游 v0.4.5：`magpie plugin add "github:lmy414/magpie-agent-trae#v0.4.5"`。上游历史版本见 [上游 Releases](https://github.com/lmy414/magpie-agent-trae/releases)。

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

`npm test` 覆盖凭据通道、单库和双库扫描、哈希核验、断路器、冷启动、同步日志、撤回、桥接鉴权和更新检查，也包含本仓库新增的回归测试：十六进制字符紧邻材料时的候选错位、单库构建空目录冷启动、独立 `ak` 证据过滤，以及旧凭据缓存自愈。`npm run acceptance` 使用临时用户目录和本地测试服务，检查 Agent 注册、目录变化、转发和资源库恢复，不调用真实模型账户。

### 已知问题

长会话的 `3003 / SSE finish` 错误仍在排查。排查中观察到工具结果提交后续接失败，以及 Trae 云端返回 HTTP 500。根因尚未确认。

## 许可与致谢

本项目使用 MIT 许可证，安装包不附带 Trae 客户端文件。

本仓库基于 [lmy414/magpie-agent-trae](https://github.com/lmy414/magpie-agent-trae) 修改，原项目的作者与贡献者信息见上游仓库。登录信息解码代码来自社区实现，图标归属另有说明。见 [LICENSE](LICENSE)、[THIRD_PARTY.md](THIRD_PARTY.md)、[ASSET_NOTICE.md](ASSET_NOTICE.md)。

Windows 多盘安装的发现方法参考 CN-P5 的 [Magpie Trae Evergreen](https://github.com/CN-P5/magpie-trae-evergreen)。项目使用 Magpie 的 Agent 接口，实现参考社区插件。见 [Magpie Agent 文档](https://usemagpie.ai/docs/plugins#agents)、[Magpie 社区插件](https://github.com/magpie-community/plugins)。
