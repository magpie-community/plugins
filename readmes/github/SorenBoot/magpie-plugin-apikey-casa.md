# 大肥鱼 Magpie 插件

[大肥鱼](https://apikey.casa) 的 Magpie 模型供应商插件，供应商 ID 为 `apikey-casa`。插件从账号 API Key 的 `/v1/models` 读取模型，调用模型时向同源网关请求添加该 API Key。

支持 API Key 登录、网页登录令牌和独立浏览器登录。网页会话用于读取账户用量与签到，并从账户复用启用中的 OpenAI 分组 API Key；纯 API Key 登录只使用用户提供的密钥。插件不会创建、修改或撤销站点密钥。

## 安装

从 GitHub 安装：

```powershell
magpie plugin add github:SorenBoot/magpie-plugin-apikey-casa
magpie plugin login apikey-casa
magpie provider test apikey-casa
magpie quota apikey-casa
```

从本地源码安装时，在项目目录执行 `magpie plugin add .`。

公开仓库为 [SorenBoot/magpie-plugin-apikey-casa](https://github.com/SorenBoot/magpie-plugin-apikey-casa)，Topics 包含 `magpie` 和 `magpie-plugin`。后者用于 Magpie「插件 → 发现 → 非官方插件 · GitHub」检索；显示时间取决于 GitHub 索引和 Magpie 目录缓存刷新。

供应商图标通过 `auth.icon` 提供，市场卡片通过 `package.json` 的 `magpie.icon` 提供；两者使用同一张站点公开图标 `icon.jpg`，图片随安装包分发。

登录方式：

- **大肥鱼 API Key**：验证密钥并载入模型。此方式不提供账户签到权限。
- **大肥鱼网页登录令牌**：填写网页登录 `access_token`，可选填写 `refresh_token`；插件会复用该账号已有的 OpenAI 分组 API Key。
- **大肥鱼浏览器登录**：插件打开独立 Chrome / Edge 窗口。请在站点中自行登录；插件读取本次浏览器会话，并复用该账号已有的 OpenAI 分组 API Key。

已登录站点后，可以在浏览器开发者工具控制台复制网页登录令牌：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
  expires_at: Number(localStorage.getItem("token_expires_at")),
}))
```

每个 OpenAI 分组使用一把启用中的现有 Key。模型目录只读取 OpenAI 分组；同名模型优先低倍率分组，模型请求按目录选择的分组 Key 路由。模型刷新只读取，不创建或更改 Key。

站点的 GPT-5.6 / GPT-6 系列模型会在 Magpie 中提供思考级别 `low`、`medium`、`high`、`xhigh`、`max`。网页登录时，如果分组配置了 `max_reasoning_effort`，只列出不超过该上限的档位；字段留空时提供全部档位。所选档位通过 Responses 的 `reasoning.effort` 或 Chat Completions 的 `reasoning_effort` 传给站点。

## 额度与每日签到

启用后，Magpie 可在供应商用量卡片显示 API Key 额度、今日消费，以及网页会话可读取的账户余额、用量和签到状态。纯 API Key 登录无法查询网页会话数据或签到。

签到按北京时间每天一次，奖励进入站点余额。执行前插件先查询 `/api/v1/redeem/checkin`；今日已签或奖励为零时不提交。可领取时只提交一次 POST，再检查站点确认结果。失败时不自动重放签到请求，下一次执行会先读取实时状态。每日时间和自动开关由 Magpie 管理，插件不自行启动定时任务；新登录默认是否启用签到取决于 Magpie 设置。

| 功能 | 站点接口 |
| --- | --- |
| 账号信息与会话续期 | `/api/v1/auth/me`、`/api/v1/auth/refresh` |
| 实时模型目录 | `/v1/models` |
| API Key 额度与今日消费 | `/v1/usage?timezone=Asia%2FShanghai` |
| 账户今日用量 | `/api/v1/usage/dashboard/stats` |
| 签到状态与领取 | `GET` / `POST /api/v1/redeem/checkin` |

## 浏览器登录

每次登录使用新建的临时 Chrome / Edge profile。完成或取消后关闭本次窗口并清理该目录。

| 环境变量 | 用途 |
| --- | --- |
| `APIKEY_CASA_BROWSER` | Chrome / Edge 可执行文件路径 |
| `APIKEY_CASA_PROFILE` | 临时 profile 的父目录 |

默认 profile 父目录位于 Windows `%LOCALAPPDATA%\magpie\apikey-casa-browser`，macOS / Linux `~/.config/magpie/apikey-casa-browser`，并遵循 `XDG_CONFIG_HOME`。

## 验证

```powershell
npm test
```

默认回归测试使用本地模拟接口，不会登录真实账号、调用真实模型或提交真实签到。安装 Chrome / Edge 后，可用 `APIKEY_CASA_BROWSER_TEST=1` 运行本地浏览器会话测试；设置 `MAGPIE_HOST` 和 `MAGPIE_BUN` 可启用本机 Magpie 宿主集成测试，两项仍只访问本地 fixture。

公开站点前端确认了登录与续期令牌字段、API Key 与 OpenAI 分组读取方式、用量查询和签到流程。真实账号的模型调用、额度字段和签到结果尚未进行线上验证。
