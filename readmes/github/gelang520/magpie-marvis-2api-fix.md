# Marvis 修复版 0.6.1-fix9

更新日期为 2027-01-02。基于 [try2223/magpie-marvis-2api](https://github.com/try2223/magpie-marvis-2api) 的 `6ff9eec2e911` 整理，通过本公开仓库分发，沿用 MIT 许可。

本版针对 403 / 4100406 的端点兼容、号池缓存隔离和错误诊断进行修复。账号登录态、模型权限、额度和服务可用性以腾讯上游的实际响应为准。

## 本版改动

| 项目 | 行为 |
|---|---|
| 首发请求 | 默认访问 `/v1/chat/completions`，保留调用方指定模型 |
| 端点兼容 | 仅遇到 403 / 4100406 时，用同一模型和请求体重试 `/v1/messages` 一次 |
| 成功记录 | 按账号、凭据、模型和网关分别记录成功端点，保留 30 分钟，最多 512 项 |
| 号池隔离 | 账号 A 的失败不会直接返回给账号 B，失败结果不进入共享短路缓存 |
| 完整上下文 | 保留全部历史、system 和 developer 消息，移除自动裁剪历史 |
| 原生工具 | 原样转发工具定义和调用历史，移除工具文本桥接及打包改写 |
| 模型保真 | RPC 5104002 保留上游故障，模型选择交给调用方和宿主路由 |
| 账号保留 | 升级和服务启动保留已有 OAuth、NAS 和其他供应商账号 |
| 上下文超限 | 对显式输出预算尝试降低一次，仍使用同一个端点并保留输入历史 |
| 登录和计时 | 合入上游 NAS 登录、OAuth 续期、首字计时及路由观测 |

旧版 `0.5.11-fix7` 对 `4100406` 的报错会把原因直接归到设备或出口 IP，并按请求内容共用 60 秒失败缓存。这两个行为已经移除。

## 安装和更新

Magpie 插件添加界面填写公开仓库地址。

```text
https://github.com/gelang520/magpie-marvis-2api-fix
```

命令行新装使用下列命令。

```bash
magpie plugin add github:gelang520/magpie-marvis-2api-fix
```

已安装用户在插件管理中检查更新并重载插件，随后核对版本为 `0.6.1-fix9`。GitHub 源跟踪默认分支的提交。本修复版通过 GitHub 分发，没有发布到上游同名 npm 包。

包名保持 `magpie-marvis-2api`，供应商 ID 保持 `marvis`，原有账号和路由继续使用。

## 插件选项

```json
{
  "endpointMode": "auto",
  "固定QIMEI36": ""
}
```

`endpointMode` 接受以下三个值。

| 值 | 请求方式 |
|---|---|
| `auto` | 默认先 chat，4100406 时重试 messages，成功后记住端点 |
| `chat` | 固定 `/v1/chat/completions` |
| `messages` | 固定同网关的 `/v1/messages`，使用 OpenAI 形状请求体 |

OAuth 账号可以继续使用原有固定设备配置，优先级为账号文件值、全局文件值、插件选项值。空字符串表示沿用原有获取方式。NAS 账号沿用上游登录方式。

旧的 `first_line_*`、`system_to_user`、`official_system_fallback`、`tools_pack`、`tools_bridge` 和 `qimei_fresh` 开关已经退出请求处理。更新后无需继续调整提示词首句。

## 错误读法

`endpoint_access_denied` 会列出真实的端点结果，例如 `chat=403/4100406, messages=403/4100406`，同时保留上游原文。这个结果说明当前账号、模型和报文在两个端点都收到 403，进一步归因需要上游权限及请求证据。

若兼容端点对所选模型返回 `5104002`，插件保留该 RPC 故障。上游的 `main-auto` 等内部槽位可能对应其他模型，修复版保持调用方选择，避免自动切换后继续显示原模型名。

上游 5xx 错误统一附加宿主可识别的 `error.message`，保留实际 HTTP 状态、原有 JSON 字段和业务码。`5104002` 标记为 `upstream_rpc_error`，其他 5xx 标记为 `upstream_http_error`，并列出实际经过的端点，避免号池只显示笼统的 `Upstream HTTP 500`。

普通内容过滤响应继续返回 403，登录过期返回 401，额度耗尽返回 429，模型不可用返回 404。上下文容量不足返回 `context_overflow`，并说明输出预算重试结果。

响应头 `x-marvis-endpoint` 标记成功请求实际经过的端点，上游模型名继续通过 `x-marvis-upstream-model` 等现有字段提供。

## 上下文和输出

插件完整转发输入历史。模型目录中的上下文容量是声明值，单个账号和后端能接收多少输入仍需真实请求验证。

本仓库保留 `8192` 默认输出预算。输出预算与输入历史共用模型容量，该值不会把历史自动截成 8K。调用方可以显式设置 `max_tokens` 或 `max_completion_tokens`，超过实际容量时按错误结果处理。

## 验证

```bash
node --test
node scripts/check.mjs
npm pack --dry-run
```

回归覆盖两个端点切换、账号隔离、凭据轮换、缓存时效与容量、大历史和原生工具保留、RPC 故障模型保真，以及服务真实启动后账号文件保持原样。真实上游结果单独记录在 [CHANGELOG.md](./CHANGELOG.md)。

仓库仅包含源码、测试、文档与示例。账号导出、Cookie、Token、密钥和服务器配置保存在使用者自己的实例中。

## 开发资料

- [CHANGELOG.md](./CHANGELOG.md) 记录版本改动和复测结果。
- [docs/install.md](./docs/install.md) 提供上游安装细节，涉及旧版功能时以本文为准。
- [AGENTS.md](./AGENTS.md) 提供仓库模块与验证入口。
- [NOTICE.md](./NOTICE.md) 和 [THIRD-PARTY.md](./THIRD-PARTY.md) 记录项目来源及第三方归属。
- [LICENSE](./LICENSE) 为 MIT 许可正文。
