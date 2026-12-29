# magpie-cherry-plus

[![npm version](https://img.shields.io/npm/v/magpie-cherry-plus?color=cb3837&logo=npm)](https://www.npmjs.com/package/magpie-cherry-plus)
[![test](https://github.com/MakeBlackSheepGreat/magpie-cherry-plus/actions/workflows/test.yml/badge.svg)](https://github.com/MakeBlackSheepGreat/magpie-cherry-plus/actions/workflows/test.yml)
[![license](https://img.shields.io/github/license/MakeBlackSheepGreat/magpie-cherry-plus.svg)](LICENSE)

把 **Cherry Plus** 订阅接入 [Magpie](https://github.com/yetone/magpie) 的供应商插件。插件通过独立的浏览器授权为本机创建专属 Ed25519 设备密钥和 Cherry Cloud 会话，直连获取实时模型目录、额度并完成推理；登录完成后 **Cherry Studio 无需继续运行**。

> 非官方社区插件，与 Cherry Studio、Cherry AI 或 Magpie 官方无隶属关系。

## 目录

- [特性](#特性)
- [环境要求](#环境要求)
- [安装](#安装)
- [登录](#登录)
- [使用](#使用)
- [模型目录](#模型目录)
- [工作原理](#工作原理)
- [配置项](#配置项)
- [兼容导入已有会话](#兼容导入已有会话)
- [令牌与网络](#令牌与网络)
- [隐私与安全](#隐私与安全)
- [故障排查](#故障排查)
- [开发](#开发)
- [发布](#发布)
- [许可证](#许可证)

## 特性

- **独立设备会话**：通过浏览器授权创建新的设备密钥，不复制 Cherry Studio 的登录令牌。
- **直连 Cherry Cloud**：设备签名请求与令牌续期由插件完成，不经过 Cherry Studio 本地网关。
- **实时模型与权益**：按账号权益过滤模型目录，云端新增模型无需升级插件。
- **真实额度展示**：读取账号共享额度池，在 Magpie 中显示套餐、到期日与剩余比例。
- **可靠的令牌轮换**：每次请求读取最新 auth；访问令牌轮换导致 401 时，用新令牌重放一次。
- **隐私优先**：凭据只保存在 Magpie 私有配置中，不写入仓库、日志或请求正文。

## 环境要求

- 已安装 [Magpie](https://github.com/yetone/magpie)（插件由 Magpie 自带的 Bun 运行）。
- 拥有 Cherry Plus 权益的 Cherry Cloud 账号。
- **首次浏览器登录**：本机已安装官方 Cherry Studio 客户端（仅用于在登录握手时读取其内置登录签名，无需启动），或通过 `CHERRY_STUDIO_APP_ASAR` / `CHERRY_STUDIO_CLIENT_SECRET` 指定；已有 `cherry-account.json` 时可走兼容导入。

## 安装

从 npm 安装（推荐）：

```powershell
magpie plugin add magpie-cherry-plus
magpie plugin login cherry-plus
```

也可以从 GitHub 安装：

```powershell
magpie plugin add github:MakeBlackSheepGreat/magpie-cherry-plus
magpie plugin login cherry-plus
```

或者克隆后就地加载：

```powershell
git clone https://github.com/MakeBlackSheepGreat/magpie-cherry-plus.git
magpie plugin add .\magpie-cherry-plus
magpie plugin login cherry-plus
```

## 登录

```powershell
magpie plugin login cherry-plus
```

命令会让 Magpie 打开默认浏览器到 `accounts.cherryai.com.cn/desktop/authorize`。在浏览器中登录或确认授权后，命令行显示：

```text
✓ signed in to Cherry Plus · its models are cherry-plus/<model>
```

- 浏览器不会自动弹出时，加 `--no-open`，手动打开命令打印的授权链接。
- 登录完成后，Cherry Studio 可以关闭或退出；运行时不需要它。
- 重新登录会创建新的设备密钥与会话。

### 从旧版本升级

```powershell
magpie plugin logout cherry-plus
magpie plugin add magpie-cherry-plus
magpie plugin login cherry-plus
```

## 使用

在 Magpie 的 Agent 页面选择 `Cherry Plus` 下的模型，或使用 CLI：

```powershell
# 选择模型（将 <model-id> 换成当前目录中的模型键）
magpie codex cherry-plus/<model-id>

# 查看账号与额度
magpie quota cherry-plus
```

查看插件与登录状态：

```powershell
magpie plugin list
magpie plugin --json
```

`magpie plugin --json` 包含其他供应商的信息，建议只筛选 `cherry-plus` 相关字段。

## 模型目录

模型列表每次从认证接口实时读取，并按当前账号权益过滤；下表为插件内置元数据中已知的模型示例，**实际可用模型与能力以实时目录为准**。

| Magpie 模型键 | 线协议 `api.id` | 上下文 / 最大输出 | 推理档位 | 图片输入 |
| --- | --- | --- | --- | --- |
| `deepseek-v4.1-flash` | `deepseek-v4.1-flash` | 1,000,000 / 393,216 | none、low、high、max | 支持 |
| `deepseek-v4.1-flash-1214` | `deepseek-v4.1-flash-1214` | 1,000,000 / 393,216 | none、low、high、max | 支持 |
| `glm-5.3-flash` | `glm-5.3-flash` | 1,000,000 / 128,000 | low、high、max | 支持 |
| `qwen3.8-flash` | `qwen3.8-flash` | 1,000,000 / 128,000 | — | 仅文本 |
| `deepseek-v4.1-flash-free` | `deepseek-v4.1-flash(free)` | 1,000,000 / 384,000 | none、low、high、max | 支持 |

`endpoint_type` 为 `openai-chat-completions` 时使用 `@ai-sdk/openai-compatible`，为 `anthropic-messages` 时使用 `@ai-sdk/anthropic`。目录不携带推理档位，插件为已知模型补充公开档位；新模型先使用保守默认能力。

## 工作原理

```text
Agent → Magpie 网关 (:3425) → cherry-plus 插件
                              ├─ 本机专属 Ed25519 设备密钥
                              ├─ 每请求 v2 设备签名 + Idempotency-Key
                              ├─ 自动轮换 access / refresh 令牌
                              └─ → Cherry Cloud /v1/... → 模型

Cherry Studio 不在请求链中。
```

浏览器登录与刷新令牌流程记录在 [docs/protocol.md](docs/protocol.md)。

## 配置项

| 环境变量 / 选项 | 说明 |
| --- | --- |
| `CHERRY_STUDIO_APP_ASAR` | 指定官方 Cherry Studio 的 `resources/app.asar`，用于首次浏览器登录时读取客户端登录签名。 |
| `CHERRY_STUDIO_CLIENT_SECRET` | 直接指定本机已有的客户端登录签名（64 位十六进制），仅登录握手使用。 |
| `CHERRY_STUDIO_CREDENTIAL_FILE` | 指定兼容导入的 `cherry-account.json` 路径；显式路径不可用时不回退其他文件。 |
| `CHERRY_STUDIO_USER_DATA` | 指定 Cherry Studio 的用户数据目录。 |
| `CHERRY_PLUS_ACCOUNT_NAME` | 登录/导入时保存到 Magpie 的本地账号标签。 |
| `options.accountLabel` | 插件选项中的本地账号标签，优先级高于环境变量。 |

## 兼容导入已有会话

这是无法解析客户端登录签名时的回退路径，不是运行时依赖：

1. 从本机 Cherry Studio 的 `cherry-account.json` 导入已有设备会话，校验密钥匹配与未过期。
2. 用该会话刷新令牌，并把轮换结果镜像回原文件，再保存到 Magpie。
3. 发现顺序：`CHERRY_STUDIO_CREDENTIAL_FILE`（权威）→ `CHERRY_STUDIO_USER_DATA/Credentials/cherry-account.json` → 系统常见 Cherry Studio 数据目录。

导入模式与 Cherry Studio 共用同一条会话，两个程序同时刷新可能互相挤下线；长期使用建议保持 Cherry Studio 关闭，或优先使用独立浏览器登录。

## 令牌与网络

- access token 有效期约 10 分钟，`refreshLead=120` 秒；Magpie 在到期前调用插件的 `auth.refresh` 并持久化轮换结果。
- 每个推理请求都会重新读取宿主当前 auth。旧 access 在轮换窗口内返回 401 时，如果宿主已提供新 access，插件使用**同一请求体与幂等键**重放一次，不循环重试。
- 推理请求只允许发往官方 Cherry Cloud origin 的 `POST /v1/chat/completions` 与 `POST /v1/messages`；插件会移除入站凭据、Cookie、Magpie 头后重新签名。
- 会话被撤销或过期时，重新执行 `magpie plugin login cherry-plus`。

## 隐私与安全

- 浏览器模式创建的设备私钥、access/refresh token 只保存在 Magpie 私有的 `plugin-auth.json`；不会写入仓库或日志。
- 不读取 Cherry Studio 的 `cherry-account.json`（除非显式走兼容导入）；不抓取浏览器 Cookie，不复用官方登录态。
- 登录客户端签名只在内存中用于授权握手，不硬编码在仓库中，也不保存到 auth 或日志。
- 回环回调只监听 `127.0.0.1` 随机端口；校验 `state`、`authorization_id`、`handoff_code`，PKCE verifier 不出现在 URL 中。
- 插件不伪造额度、不绕过权益/限流，429/QUOTA_EXHAUSTED 原样返回。

漏洞与隐私问题请通过仓库的 GitHub Security Advisories 私下报告；详见 [SECURITY.md](SECURITY.md)。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 浏览器没有弹出 | 运行 `magpie plugin login cherry-plus --no-open`，手动打开打印的授权链接。 |
| 授权超时或未确认 | 在浏览器中完成登录后重试，不要关闭标签页直到看到完成页。 |
| 找不到客户端登录签名 | 安装一次官方 Cherry Studio，或设置 `CHERRY_STUDIO_APP_ASAR` / `CHERRY_STUDIO_CLIENT_SECRET`；已有 `cherry-account.json` 时会尝试兼容导入。 |
| 提示无法连接 `:23333` | 仍在运行旧版本桥接代码；更新到 `0.2.x` 并重新登录。 |
| 401 / 登录失效 | 插件会自动重放一次轮换窗口内的 401；若会话已撤销或过期，重新登录。 |
| 429 / QUOTA_EXHAUSTED | 查看 Cherry Cloud 账号额度或限流提示；插件不会重放计费请求。 |
| 400 `Invalid model format` | 更新到最新版插件，并使用当前目录中的 `api.id`，不要添加旧网关前缀。 |
| 模型列表为空或缺少模型 | 检查账号权益是否包含该模型；模型目录按实时权益过滤。 |

## 开发

无运行时 npm 依赖，使用 Node.js 标准库；测试需要 Node.js 22+。

```powershell
npm test
npm run check
```

目录结构：

```text
index.mjs                 Magpie 插件入口，唯一导出 CherryPlusPlugin
src/cloud.mjs             机器码、Ed25519 v2 签名、令牌刷新、受限 Cloud 请求
src/browser-login.mjs     浏览器授权、PKCE/HMAC、回环回调与登录签名解析
src/core.mjs              模型/权益/额度映射与 Magpie 钩子
test/core.test.mjs        单元与模拟集成测试
docs/protocol.md          协议规格与实现说明
SECURITY.md               隐私与漏洞报告约定
AGENTS.md                 维护者与代码 Agent 约定
```

本地开发安装：

```powershell
magpie plugin logout cherry-plus
magpie plugin add .\magpie-cherry-plus
magpie plugin login cherry-plus
```

修改代码后，桌面 Magpie 可能仍持有旧插件进程；在插件页关开插件，或重新执行登录。

## 发布

版本号同时写入 `package.json` 的 `version` 与 README。提交后创建并推送 `v*` tag，`.github/workflows/publish.yml` 会运行测试并通过 npm Trusted Publishing（OIDC）自动发布，不需要在仓库中保存 npm token：

```powershell
git tag v0.2.3
git push origin v0.2.3
```

## 许可证

[MIT](LICENSE)。Cherry Studio、Cherry Plus、Magpie 及相关标识归各自权利人所有。
