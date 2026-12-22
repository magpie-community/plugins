# magpie-sidrune

[![CI](https://github.com/yxr1995-maker/magpie-sidrune/actions/workflows/ci.yml/badge.svg)](https://github.com/yxr1995-maker/magpie-sidrune/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/yxr1995-maker/magpie-sidrune)](https://github.com/yxr1995-maker/magpie-sidrune/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Sidrune AI 的独立 Magpie 插件，不依赖高级供应商。凭证走 Magpie 原生登录（访问凭证），签到走原生 `auth.checkin`、额度走原生 `auth.usage`（账户余额 + 福利余额），结果显示在供应商卡片上。旧版手动填 key 登录的没有 refresh token，需移除供应商后重新登录填 refresh token 才能显示余额并自动签到。

## 安装

从 [Releases](https://github.com/yxr1995-maker/magpie-sidrune/releases) 下载源码包解压后，在目录里执行：

```sh
magpie plugin add "$PWD"
```

本地开发目录同样可用上面的命令。版本变更见 [CHANGELOG.md](CHANGELOG.md)。

装好后供应商列表出现 **Sidrune AI**（`sidrune`），模型列表登录后从 `/v1/models` 实时拉取。

## 登录凭证

登录时填两样：

1. **API key**（可选）：任一分组的 `sk-` 密钥。不填则登录后自动拉全部分组、逐组复用或创建 `magpie-<分组>` key，各分组模型以 `<分组>/<模型>` 暴露。
2. **网页 refresh token**：登录 cn.sidrune.ai 后控制台运行 `copy(localStorage.getItem('refresh_token'))`。只发给 cn.sidrune.ai 面板接口，用于签到/抽奖/兑换。

## 自动签到

Magpie 按北京时间每日调度，配置页也可手动触发。依次做：每日签到（`POST /api/v1/welfare/checkin`）→ 有免费抽奖次数逐次抽（`POST /api/v1/welfare/draw`，上限 20）→ 限时抽奖报名（`GET /api/v1/lottery/activities` 找 registering 且未报名的轮次，`POST /api/v1/lottery/rounds/{id}/register`）→ 福利余额满足门槛（累计消费 > 20 元）时 1:1 兑换为账户余额（`POST /api/v1/welfare/exchange/balance`）。福利状态读 `GET /api/v1/welfare/profile`。前置条件：余额大于 0 且先成功发起一次 API 调用，签到才解锁。

## 全分组建 key

```sh
SIDRUNE_REFRESH_TOKEN=<token> node scripts/create-group-keys.mjs
```

拉全部分组、逐组建 key（同名跳过），输出 `sidrune-providers.json`（权限 600，已被 .gitignore 挡住）。任选一个分组的 key 填进插件登录即可。

## 接口实测状态

- 福利/抽奖路径已于 2026-12-23 对照 cn.sidrune.ai 前端 bundle（welfare chunk）原文核实：`/welfare/profile|checkin|draw|packages`、`/welfare/exchange/balance|package|unlock`、`/welfare/records`、`/lottery/activities|next|history|rounds/{id}[/register]`，均在 `/api/v1` 前缀下带 Authorization 头。分组 `GET /api/v1/groups/available` 与 key 列表 `GET /api/v1/keys` 已验证存在（401 对照 404）。响应字段仍宽容解析。
- refresh token 轮换只保存在进程内存；若站点每次刷新都轮换，插件重启后需重新粘贴新 token。

## 测试

```sh
npm test   # node --test，mock fetch
```

MIT License。非官方插件，与 Sidrune 无关；中转站可能记录会话，敏感代码不要发送。
