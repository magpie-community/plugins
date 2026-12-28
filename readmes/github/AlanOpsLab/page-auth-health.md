# 登录健康 (page-auth-health)

Magpie 页面插件：一页看清所有账号的登录凭证状态——有效期倒计时、续期失败、厂商拒绝、模型 hold。

## 它显示什么

- **页头汇总**：账号总数、已过期 / 临期（剩不到 24 小时）/ 未知有效期的数量、近 7 天续期失败数（网络类 / 厂商拒绝类）、未解开的模型 hold 数
- **账号卡片**（按严重程度排序，坏的在前）：
  - 状态徽章：`有效` / `临期` / `已过期` / `未知` / `API 密钥`
  - 有效期倒计时（剩余 / 已过期多久）；厂商没给过期时间的显示「?」
  - 近 7 天失败统计：总次数 + 网络类 / 厂商类拆分 + 最近一次时间
  - 最近一次失败原因原文（悬停看全文）
  - `需重新登录` 红徽章：厂商已经明确拒绝（`refused by the vendor` / `has expired` / `not signed in`），重试救不回来，要人工重登
- **模型 hold 表**：`model not served: not asked again before ...` 的聚合——哪个服务的哪个模型被暂停、到什么时候解开、被打了多少次

数据来自两处（都只读）：配置目录的 `plugin-auth.json`（只取有效期等元数据，**不碰任何 token**）+ magpie 的 `app.log`（解析续期失败 / 掉登录 / hold 行）。日志全量解析一次约几十毫秒，超过 8MB 只读尾部。

## 口径

- **临期**：oauth 有效期剩不到 24 小时。很多 provider 的 access token 只有几小时寿命、由 magpie 自动续，所以「临期」是常态，配合失败数看才有意义
- **续期成功没有日志行**，因此失败数只统计 `auth.refresh` 失败与掉登录事件；网络类失败（ENOTFOUND / ECONNRESET / 超时）通常是本机代理或厂商端点连通问题，magpie 会保留凭证稍后重试
- 日志里不带账号后缀的老格式（`auth.refresh: ...`）会挂到该 provider 的全部账号上，卡片会标注「该服务的多账号共享此记录」
- hold 到期时间按日志文案的 `UTC+8` 解释；本机时区不是 UTC+8 时误差最多几小时

## 安装

发布到你的 GitHub 仓库并打上 `magpie-plugin` topic，即可出现在 magpie 插件页；或本地：

```
magpie plugin add ./packages/page-auth-health
```

## 开发

```
node --test test/     # 10 个测试
node serve.mjs        # 手动起服务，浏览器开 http://127.0.0.1:3524/
```

插件选项：`port`（默认 3524）、`logPath`（app.log 不在默认位置时指定）。

## 结构

| 文件 | 作用 |
| --- | --- |
| `index.mjs` | 宿主入口：启动页面服务 |
| `lib/server.mjs` | HTTP 服务：口令防护、Host/Origin 校验、静态托管、报告接口 |
| `lib/logparse.mjs` | 纯解析：日志行 → 续期失败 / 掉登录 / 调用 hold 事件 |
| `lib/report.mjs` | 纯计算：凭证状态 + 事件 → 看板报告 |
| `page/` | magpie 框架里的带路页 |
| `ui/` | 看板本体 |

## 隐私

页面服务只监听 127.0.0.1，API 要每次启动随机生成的口令（只随页面导航注入，跨源拿不到）。报告里只有账号 ID / 显示名 / 有效期 / 失败原因等元数据，**任何 token 都不会出现在接口响应里**，也不发往任何外部服务。

<!-- 截图位：docs/screenshot.png -->
