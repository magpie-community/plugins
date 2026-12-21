# magpie-12zx

[![CI](https://github.com/yxr1995-maker/magpie-12zx/actions/workflows/ci.yml/badge.svg)](https://github.com/yxr1995-maker/magpie-12zx/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/yxr1995-maker/magpie-12zx)](https://github.com/yxr1995-maker/magpie-12zx/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

12ZX 公益站的独立 Magpie 插件，不依赖高级供应商。凭证走 Magpie 原生登录（访问凭证），签到走原生 `auth.checkin`，结果显示在供应商卡片上。

## 安装

从 [Releases](https://github.com/yxr1995-maker/magpie-12zx/releases) 下载源码包解压后，在目录里执行：

```sh
magpie plugin add "$PWD"
```

本地开发目录同样可用上面的命令。版本变更见 [CHANGELOG.md](CHANGELOG.md)。

装好后供应商列表出现 **12ZX 公益站**（`12zx`），模型列表登录后从 `/v1/models` 实时拉取。

## 登录凭证

只填一样，自动识别三种：

- **api 站网页登录令牌/PAT（推荐）**：登录 api.12zx.net 后在设置里取网页登录令牌。插件用它访问 api 面板，自动抓已有 `sk-` 令牌用于推理。
- **`sk-` 令牌**：api.12zx.net 的模型令牌，直接推理；没有主站 Cookie 时签到返回 ineligible 并提示补 Cookie。
- **主站 Cookie**：登录 www.12zx.net 后复制完整 Cookie（只粘 session-token 的值也行，没带名字插件自动补 `__Secure-next-auth.session-token=`）。只管签到/兑换。已实测 api 站是独立登录态，主站 Cookie 抓不了推理令牌；只填 Cookie 登录会明确提示改填 api 站网页登录令牌或 `sk-`。

旧版双填（API key + Cookie）存储的凭证继续兼容。Cookie 只发给 12ZX 主站，网页登录令牌只发给 api 站面板。主站登录有图形验证码，所以没有账号密码登录；凭证过期后重新登录再更新。

## 自动签到

Magpie 按北京时间每日调度，配置页也可手动触发。依次做：查用户信息（顺带完成「首次登录」任务）→ 读每日任务状态 → 每日签到 → 「AI 分站文本生成」任务未完成时发一条最短 Responses 调用补上（任务状态读不到时不盲发）→ 把全部算力兑换为 AI 分站代币（1 算力 = 10，幂等请求，结果不明下次确认、不重复扣）。发帖/回复类任务不自动做（社区刷量风险），签到结果里会提示还差几项。兑换的代币 24 小时过期，每日签到兑换即续期；令牌本身续期需人机验证，仍要手动。

签到流程末尾还会自动点 api 控制台的「公益余额续期 24 小时」：用网页登录令牌调续期接口，把快到期的余额批次延长 24 小时。没有网页登录令牌时跳过并在结果里提示；续期失败只写进结果消息，不影响签到兑换成败。

## 未实测项

- 每日任务状态接口路径为推断（`src/12zx.mjs` 的 `ZX.taskPaths`，仅 404 时换候选）；读不到只跳过 AI 生成任务，不影响签到兑换。
- api 面板令牌列表接口路径为推断（`ZX.tokenPaths`，仅 404/405 时换候选）；网页登录令牌抓不到 `sk-` 时登录会明确报错，不影响已存凭证。
- 公益余额续期接口路径为推断（`ZX.renewPaths`，仅 404/405 时换候选）；续期失败只提示，不影响签到兑换。

## 测试

```sh
npm test   # node --test，mock fetch
```

MIT License。非官方插件，与 12ZX 无关；公益站可能记录会话，敏感代码不要发送。
