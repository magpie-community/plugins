# 轻享AI Magpie 插件

[轻享AI](https://gogo.aiqingxiang.xyz/check-in) 的 Magpie / OpenCode 供应商插件，供应商 ID 为 `gogoqingxiang`。支持 Codex 与 Claude Code 客户端身份适配、额度查询和每日签到。运行时无第三方依赖，需要 Node.js 22 以上版本或 Magpie 自带的 Bun。

## 安装

从 GitHub 安装：

```powershell
magpie plugin add github:SorenBoot/magpie-plugin-gogoqingxiang
magpie plugin login gogoqingxiang
```

本地源码安装可在本项目目录执行 `magpie plugin add .`，也可在 Magpie 插件页添加目录。已有网页登录账号升级后，请在 Magpie 中手动刷新一次轻享AI的模型列表。

## GitHub 仓库与发现

仓库为 [SorenBoot/magpie-plugin-gogoqingxiang](https://github.com/SorenBoot/magpie-plugin-gogoqingxiang)，版本为 `0.1.7`，是独立维护的第三方插件。

Topics 为 `daily-checkin`、`magpie`、`magpie-plugin`、`openai-responses`、`opencode-plugin`、`gogoqingxiang`、`codex`、`claude-code`、`anthropic`。其中 `magpie-plugin` 用于 Magpie 的非官方 GitHub 插件发现，显示时间受 GitHub 索引和目录缓存刷新影响。

公开仓库包含源码、测试、说明和许可证；`.local/`、登录会话、运行缓存及本地安装包不上传。

## 登录

| 登录方式 | 模型调用 | 签到 |
| --- | --- | --- |
| 浏览器登录 | 读取全部分组，缺少 Key 时自动创建 | 支持 |
| API Key | 选择 Key 所属的 OpenAI / Codex 或 Anthropic / Claude Code 分组 | 需要网页登录 |
| 网页令牌 | 读取全部分组，缺少 Key 时自动创建 | 支持 |

浏览器登录会打开独立 Chrome / Edge 窗口。用户在网站自行登录；插件读取同源页面的 `auth_token`、`refresh_token`、`token_expires_at`，不读取密码。每次创建空白临时 profile，完成或取消后清理本次目录。不同邮箱分别保存，重复登录同一邮箱更新账号。

浏览器或网页令牌登录会读取当前账号可用的全部分组。每个分组优先复用第一个启用中的 Key；某个分组没有可用 Key 时，插件会创建名为 `Magpie · 分组名` 的专用 Key。已有 Key 不会被修改或删除。自动创建使用站点请求幂等键，并按服务端 `409 IDEMPOTENCY_IN_PROGRESS` 的重试提示重新读取或复用首个请求的结果。站点重放已删除 Key 的创建结果时，插件会用返回的 Key 值继续生成下一次稳定请求，恢复该分组；任何目标分组恢复失败都会明确报错，不会静默遗漏模型。单独使用 API Key 登录时必须选择与站点分组一致的协议；不能仅根据模型名称判断协议。

网页登录后，也可以在该站点开发者工具控制台复制会话 JSON，粘贴至网页令牌入口：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
  expires_at: Number(localStorage.getItem("token_expires_at")),
}))
```

模型调用使用分组 API Key，签到使用网页会话。网页会话过期且无法续期时，插件仍可用已保存的 Key 查询模型。请在 Magpie 的轻享AI 账号上选择「重新登录」，用原账号完成浏览器登录后再点「立即签到」。多个账号需分别登录。

模型分组暂时不可用时，其他分组仍会加载，插件会告知 Magpie 这次列表不完整。网站验证账号并同步分组 Key 后，即使所有模型目录都暂时不可用，也能保存网页登录并签到。若模型和签到同时超时，请检查供应商和账号是否单独设为直连；浏览器依赖系统代理才能访问网站时，两处都应跟随系统代理。

浏览器可通过 `GOGOQINGXIANG_BROWSER` 指定可执行文件，临时目录父目录可通过 `GOGOQINGXIANG_PROFILE` 指定。默认位于用户数据目录下的 `magpie/gogoqingxiang-browser`。

## 选择分组和思考等级

浏览器或网页令牌登录后，模型名称保持原来的 `模型原名 · 分组名 · 分组倍率×` 格式，模型 ID 保持网站原始 ID，和 0.1.3 的列表一致。多个分组返回同名模型时，列表按网站分组顺序保留第一次出现的模型，并使用该分组的 Key，后续同 ID 结果不覆盖旧版名称和模型 ID。单独使用 API Key 登录时同样保留网站的原始模型 ID。

思考等级优先使用网站模型目录，并按分组上限筛选。第 34 组的 `gpt-6.3-astra` 在目录仅列出 `none` 或未列出档位时，补充已实测的 `low`、`medium`、`high`、`xhigh`、`max`。其他分组不套用这项设置。

## Codex 与 Claude Code

OpenAI 分组使用 Responses 协议，模型目录读取带 `client_version` 的 Codex manifest。请求注入 Codex User-Agent、`originator: codex_cli_rs` 和 `x-codex-window-id`。已有窗口标识保留，缺少时使用本次 loader 的会话标识。Responses 的指令、工具、历史和附件保持调用方发送的内容。

Anthropic 分组使用 Messages 协议。请求注入 Claude Code User-Agent、`x-app: cli`、`anthropic-version` 与 `claude-code-20250219` beta，保留原有 beta。对 Messages 请求补入 Claude Code 身份提示，并保留原有 system 内容；缺少 `metadata.user_id` 时生成客户端设备与会话标识，不将 API Key 原文放入标识。已有 `user_id` 保持原值。`/messages/count_tokens` 使用相同客户端请求头。

客户端身份适配依据本站公开配置和 Sub2API 的公开客户端校验实现。站点具体渠道还可配置版本或其它限制，真实账号验证结果见下文。可通过插件选项更新 User-Agent：

```json
{
  "codexUserAgent": "codex_cli_rs/0.158.0 (windows; x86_64)",
  "claudeUserAgent": "claude-cli/2.1.327 (external, cli)"
}
```

模型来源于站点实时目录；手动刷新会重新读取网页登录账号的全部分组，并复用或补齐各分组 Key。旧版网页账号升级后需刷新一次模型列表，以补齐本次新增的分组 Key 和路由。模型上下文与输出默认配置为 128,000 / 32,768，这是客户端配置，未经本站完整窗口验证。插件不处理长会话封装、轮次限制或自动续接。

普通响应和流式响应直接透传，不解析或重放模型输出。模型凭据仅注入配置网关的同源请求，不跟随重定向。

## 图标与额度

插件内置站点公开的 SVG 图标，通过 `auth.icon` 提供给 Magpie。额度卡片通过 `auth.usage` 显示账户余额，以及北京时间今日消费、请求数和 tokens；浏览器、网页令牌和 API Key 登录均支持查询。余额来自站点实时接口，不使用签到奖励推算。

## 每日签到

在 Magpie 的「供应商 → 轻享AI → 编辑 → 高级 → 签到」开启对应账号并设置时间。插件通过 `auth.checkin` 接入 Magpie 调度，不自行启动定时任务，安装后不会自动开启签到。

签到先查询状态，站点暂停或当天已签到时不提交领取。并发触发共用一次领取，成功后读取状态确认。请求失败不会自动重复提交领取；后续执行会先查询真实状态。奖励和连续天数使用站点返回值，不固定奖励金额。本站公开时区为 `Asia/Shanghai`，当前未返回经验证的下一次重置时间，调度使用 Magpie 的默认北京时间日界。

仅实现当日签到，不执行补签、消耗补签卡或扣余额补签。

| 功能 | 接口 |
| --- | --- |
| 网页账号 | `GET /api/v1/auth/me` |
| 会话续期 | `POST /api/v1/auth/refresh` |
| 分组、Key 获取与自动创建 | `GET /api/v1/groups/available`、`GET /api/v1/keys`、`POST /api/v1/keys` |
| Codex 模型 | `GET /v1/models?client_version=0.158.0` |
| Anthropic 模型 | `GET /v1/models` |
| 余额与今日用量 | `GET /v1/usage?timezone=Asia%2FShanghai` |
| 签到状态 | `GET /api/v1/check-in/status` |
| 领取奖励 | `POST /api/v1/check-in` |

## 验证

```powershell
npm test
```

默认运行本地接口验证。可设置以下环境变量，增加真实浏览器和本机真实 Magpie 宿主的集成验证；两者都使用 localhost 服务与模拟凭据：

```powershell
$env:GOGOQINGXIANG_BROWSER_TEST = '1'
$env:MAGPIE_HOST = '<Magpie 源码目录>/src/internal/plugin/host.js'
$env:MAGPIE_BUN = '<Magpie Bun 可执行文件>'
npm test
```

2026-12-08 已通过本地接口测试、真实 Edge 登录隔离与清理测试，以及真实 Magpie 宿主加载、双协议模型识别、账号保存和重启恢复测试。2026-12-09 已使用真实账号验证当日签到、签到状态与余额查询。2026-12-19 实测 GPT-6.3 Astra 回传五档思考参数，GPT-6.1 Sol 回传 `high`。Claude Opus 5.5 的默认请求和 `high` 请求均返回 502，尚未确认可用档位。

安装包只包含运行文件、说明和许可证。`.local/` 为本地测试文件目录，不进入安装包。
