# magpie-sidrune

[![CI](https://github.com/yxr1995-maker/magpie-sidrune/actions/workflows/ci.yml/badge.svg)](https://github.com/yxr1995-maker/magpie-sidrune/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/yxr1995-maker/magpie-sidrune)](https://github.com/yxr1995-maker/magpie-sidrune/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Sidrune AI 的独立 Magpie 插件，不依赖高级供应商。凭证走 Magpie 原生登录（访问凭证），签到走原生 `auth.checkin`，结果显示在供应商卡片上。

## 安装

从 [Releases](https://github.com/yxr1995-maker/magpie-sidrune/releases) 下载源码包解压后，在目录里执行：

```sh
magpie plugin add "$PWD"
```

本地开发目录同样可用上面的命令。版本变更见 [CHANGELOG.md](CHANGELOG.md)。

装好后供应商列表出现 **Sidrune AI**（`sidrune`），模型列表登录后从 `/v1/models` 实时拉取。

## 登录凭证

登录时填两样：

1. **API key**：任一分组的 `sk-` 密钥。想一次建全分组 key，跑 `scripts/create-group-keys.mjs`（见下）。
2. **网页 refresh token**：登录 cn.sidrune.ai 后控制台运行 `copy(localStorage.getItem('refresh_token'))`。只发给 cn.sidrune.ai 面板接口，用于签到/抽奖/兑换。

## 自动签到

Magpie 按北京时间每日调度，配置页也可手动触发。依次做：每日签到 → 有免费抽奖次数逐次抽（上限 20）→ 限时抽奖免费参与 → 福利余额满足门槛（累计消费 > 20 元）时 1:1 兑换为账户余额。前置条件：余额大于 0 且先成功发起一次 API 调用，签到才解锁。

## 全分组建 key

```sh
SIDRUNE_REFRESH_TOKEN=<token> node scripts/create-group-keys.mjs
```

拉全部分组、逐组建 key（同名跳过），输出 `sidrune-providers.json`（权限 600，已被 .gitignore 挡住）。任选一个分组的 key 填进插件登录即可。

## 未实测项

- 福利接口路径为按 Sub2API 面板惯例推断（`src/sidrune.mjs` 的 `PATHS`），账户余额为 0 时无法实测；赠额到账、首次调用解锁后对照浏览器网络日志核对，改常量一处即可。
- refresh token 轮换只保存在进程内存；若站点每次刷新都轮换，插件重启后需重新粘贴新 token。

## 测试

```sh
npm test   # node --test，mock fetch
```

MIT License。非官方插件，与 Sidrune 无关；中转站可能记录会话，敏感代码不要发送。
