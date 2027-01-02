# magpie-mingzhu-auth

[Magpie](https://usemagpie.ai) / OpenCode provider plugin for **明珠AI** ([mz.rqez.cn](https://mz.rqez.cn)): account sign-in, the daily **十亿启航** check-in (1 亿 Token a day), Token balance, and the campaign's DeepSeek model. No credentials are bundled — each user signs in with their own account. / 把 **明珠AI** 接进 Magpie 的供应商插件：

- **每日签到 · 十亿启航**：每天自动领 **1 亿 Token**（连签第 7 天 +1 亿 + 10 亿），magpie 自己的签到调度器按北京时间每天调用一次；
- **Token 余额 / 连签天数 / 今日是否已签到**：显示在账号的用量卡片上；
- **模型对话**：账号登录后自动带上活动页给的「签到key」`sk-act-…`（就是 `POST /campaign/api/key` 重置的那把，扣 Token 余额、不扣美元），只提供活动绑定的那**一个**模型 `deepseek-v4.1-flash`。

在 Magpie 里怎么认它：供应商显示名是 **`明珠AI·签到免费`**（旧的 `ai-2` 自定义供应商同名「明珠AI」容易混，建议保持关闭），每个模型都带 **`签到免费 1M`** 标签；主模型 `mingzhu/deepseek-v4.1-flash`，上下文 **1,000,000** / 输出 **128,000**（Magpie 目录里 `deepseek-v4.1-flash` 就是这个值，实测站点也吃 1M）。

## 安装

从 GitHub 安装（推荐）：

```bash
magpie plugin add github:Gotya-OFFCIAL/magpie-mingzhu-auth
```

仓库打有 `magpie-plugin` 标签，几分钟后也会出现在 Magpie 的 **插件 → 发现 → 非官方插件 · GitHub** 里，点安装即可。

也可以下载本仓库，把 `magpie-mingzhu-auth` 文件夹放到任意固定位置（别放临时目录）就地加载：

```bash
magpie plugin add "<解压路径>/magpie-mingzhu-auth"
```

插件本身不含任何凭据，登录信息保存在各自电脑的 Magpie 里（`~/.config/magpie/plugin-auth.json`）。

## 登录

插件提供两种登录方式（Magpie → 插件 → 明珠AI → 登录）：

| 方式 | 做什么 | 什么时候用 |
| --- | --- | --- |
| 邮箱 + 密码 | `POST /api/v1/auth/login`，换回 access / refresh token，再读 `/campaign/api/status` 拿到 `api_key` | **推荐**，magpie 自己续期，和浏览器里的登录互不影响 |
| 粘贴浏览器会话 | 在站点登录后，F12 → Application → Local Storage，复制 `auth_token` 或 `refresh_token`（整段 JSON 也行） | 登录开启了人机验证，或者不想输密码 |

命令行等价写法（`1` = 邮箱密码，`2` = 粘贴会话）：

```bash
printf 'you@qq.com\n你的密码\n' | magpie plugin login mingzhu 1
```

## 自动签到

登录后，在 Magpie 里给 明珠AI 打开每日签到（写入 `settings.json` 的 `pluginCheckins.mingzhu: true`），magpie 会按 `checkinAt`（默认 09:00）每天执行一次；也可以在账号用量卡片上点「立即签到」手动触发。

签到逻辑（`src/checkin.mjs`）：

1. `GET /campaign/api/status` → `today_checked: true` 则 `done`；
2. 否则 `POST /campaign/api/checkin` → `earned: true` 则 `claimed`，`credit` 是签到前后的 `balance` 差值；返回「今日已签到」也是 `done`；
3. access token 被 401 拒绝时先续期再重试一次；登录彻底失效时返回失败提示重新登录；
4. 需要人机验证时返回 `captcha`，提示去 https://mz.rqez.cn/campaign/ 手动签到，半小时后自动重新读取。

## 站点事实（实测，2026-12-31 ~ 2027-01-02）

| 面 | 端点 | 说明 |
| --- | --- | --- |
| REST 登录 | `/api/v1/auth/login` `POST {email,password}` | 信封 `{code, message, data}`，`data:{access_token, refresh_token, expires_in, user}` |
| 续期 | `/api/v1/auth/refresh` `POST {refresh_token}` | 旧 refresh token 用一次即作废；失败 `401 + reason: REFRESH_TOKEN_INVALID` |
| 当前账号 | `/api/v1/auth/me` `GET` | Bearer access token |
| 活动状态 | `/campaign/api/status` `GET` | Bearer 会话；裸 JSON `{balance, streak, today_checked, api_key, invite_code, ledger, …}`；未登录 `401 {"detail":"请先登录"}` |
| 签到 | `/campaign/api/checkin` `POST` | 同上再加 `{earned, message}` |
| 对话 | `/v1/chat/completions`、`/v1/models` | Bearer `sk-act-…`（即 status 的 `api_key`、`key_name: "签到key"`），OpenAI 兼容；status 里 `endpoint: "/campaign/v1"`，实测 `/v1` 与 `/campaign/v1` 等价，插件用页面示例的 `/v1` |
| 登录配置 | `/api/v1/settings/public` | `turnstile_enabled` 等验证码开关，当前全关 |

签到只认会话 JWT，不认 `sk-act-…` 密钥（密钥拿去调 `/campaign/api/status` 会得到 401），所以账号是登录主体，密钥只是挂在账号下的 `apiKey`。

活动规则第 4 条写明「活动余额仅用于 DeepSeek-V4.1-flash-1214」，活动页的 Model 字段给的是 `deepseek-v4.1-flash`。`/v1/models` 虽然列出 6 个 id（`deepseek-v4.1-flash`、`deepseek-v4.1-flash-1214`、`DeepSeek-V4.1-Flash-1017`、`deepseek-flash`、`deepseek-flash-v4.1`、`workbuddy/deepseek-v4.1-flash`），但账本实测：用别名请求也全部记在 `DeepSeek-V4.1-flash-1214` 名下、扣同一个 Token 余额——它们只是同一后端的别名。所以插件过滤 `/v1/models`，只暴露 `CAMPAIGN_MODELS = ["deepseek-v4.1-flash"]` 这一个模型，标 1M 上下文 / 128K 输出。

## 开发 / 测试

```bash
node --test test/plugin.test.mjs     # 16 个用例，跑本地 mock 站点
node test/serve-mock.mjs 3498        # 起 mock 站点，配合 MINGZHU_ORIGIN 手动调
```

`MINGZHU_ORIGIN=http://127.0.0.1:3498 magpie plugin login mingzhu 1` 可在沙箱配置里完整走一遍登录+签到流程。

## 文件

```
index.mjs            入口：导出 MingzhuAuthPlugin
src/plugin.mjs       钩子：config / provider.models / auth(methods, loader, refresh, usage, checkin)
src/api.mjs          三个 API 面的客户端
src/signin.mjs       邮箱密码 / 粘贴会话两种登录
src/session.mjs      access token 续期（单飞 + 60 秒内复用）
src/checkin.mjs      每日签到
src/usage.mjs        用量卡片（Token 余额、连签、今日签到）
src/models.mjs       /v1/models 模型列表
src/jwt.mjs          JWT exp 解析
src/constants.mjs    供应商 id、地址、默认模型
test/                node:test + 本地 mock 站点
```
