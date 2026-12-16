# magpie-bohr-enhance

> **⚠️ 风险声明（先读这个）**：本插件是 [magpie-bohr](https://github.com/aqiu817/magpie-bohr) 的**非官方增强分支**，包含上游社区版为通过审查而移除的能力（自动任务完成、可选 cost 显示等）。它会向 Bohrium 上报由插件发起的真实使用事件、并可能触碰上游风控——**用不用、用到什么程度由你自己决定**；上游规则一变即可能失效或封号。作者不对任何账号后果负责。不收录进 magpie 官方插件市场。

[English](README.en.md) | 中文

把**玻尔·科学空间**（Bohrium SciX，DP Technology）的模型接入 [magpie](https://usemagpie.ai)，并增强账号自动化。

> 找的是它吗：**玻尔**（bó ěr）·科学空间 / Bohrium / bohrium.com / SciMaster / 玻尔机房「光子」——常被写成「**波尔**」「**玻璃尔**」。是同一个：https://www.bohrium.com 。

## 与 registry 版（magpie-bohr）的关系

| | registry 版 `magpie-bohr` | 本版 `magpie-bohr-enhance` |
|---|---|---|
| provider id | `bohr` | `bohr-enhance`（可并存） |
| 每日任务 | 只领取 + 如实汇报 | **领取 + 真实提问点亮**（见下） |
| cost 显示 | 不填 | **可选**光子倍率（默认关） |
| 模型目录 | 7 个可见模型保守校准 | **可选**全量目录（含隐藏模型，默认关） |
| 新手任务 | 无 | **一次性奖励补领**（真机验收协议） |
| 并发 | 固定 1 | **可选** maxConcurrency |
| 市场 | magpie registry #2592 | 不送审，仅 GitHub / npm |

两版可同时安装（provider id 不同互不冲突）；建议先在 enhance 上验证再决定日常用哪版。

## 登录方式（三选一，与 registry 版相同）

| 方式 | 适用 | 说明 |
|---|---|---|
| **玻尔桌面端（推荐）** | 本机装有玻尔·科学空间（Windows / macOS）且已登录 | 自动从桌面端本地凭据读取 brmToken，零操作 |
| **浏览器登录** | 无桌面端 | 本地说明页引导登录 bohrium.com 后回贴 Cookie |
| **粘贴 brmToken** | 兜底 | 直接粘贴 JWT 或整行 Cookie 请求头 |

brmToken 是 180 天有效的 RS256 JWT，过期后重新走一遍登录即可。

## 每日任务：真实提问点亮（enhance 核心）

签到钩子会：

1. 到玻尔用户社区任务中心领取当日可领任务；
2. 对每项待完成任务，向科学空间 Cloud Brain **提交一条真实的科研提问**（服务端受理、真实生成回答、消耗真实配额），拿到响应中的**真实查询标识**；
3. 把完成事件**绑定在该真实查询标识上**上报——每条事件都对应一次真实产品使用，不是伪造活跃；
4. 立即取消回答工作流、删除本次任务会话（cloud 与 agent 双镜像），把残留降到最低；
5. 轮询任务状态（全部点亮即提前返回），如实汇报。

支持的 task_key：`bohrium_science_space_web` / `bohrium_science_space_app` / `bohrium_literature_reading` / `bohrium_academic_writing`。`bohrium_science_space_client` 的云端受理协议尚在核验中，暂如实汇报"需桌面端使用"。

> 这与 0.2.0 被 magpie registry 审查判 "fake activity" 撤掉的裸事件上报**不是一回事**：裸事件凭空造 queryId；本版每条事件都挂着一次真实提问。协议字段组合来自竞品（lyjjl/magpie-bohrium-provider）公开的服务端验收记录并经真机复刻核对。

## 插件选项（magpie plugin options / plugins.json）

| option | 默认 | 说明 |
|---|---|---|
| `showPhotonMultiplierCost` | `false` | 把光子倍率写进模型 cost 并在模型名前加 `≈Nx光子` 前缀。注意 magpie 把 cost 当 USD/百万 token 展示——开了就明示这是相对倍率，避免自己被骗 |
| `fullModelCatalog` | `false` | Sigma 目录全量直出（含上游未公开列出的隐藏模型），风险自担 |
| `maxConcurrency` | `1` | 请求并发上限（1–20；竞品实测上游 429 阶梯，4~6 较稳） |

## 安装

```bash
magpie plugin add github:aqiu817/magpie-bohr-enhance
magpie plugin login bohr-enhance
```

npm 包名 `magpie-bohr-enhance`（发布后可用 `magpie plugin add npm:magpie-bohr-enhance`）。

## 协议事实（逆向实锤）

- 上游端点：`POST https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm/chat/completions?tag=shrimp-brain-v2`
- 鉴权：`Authorization: Bearer <brmToken>` + `X-Bohrium-Platform: web`
- 请求/响应：标准 OpenAI chat completions；思考内容在 `reasoning_content`（插件双写为 `reasoning`）
- 实时模型目录：`GET /bohrapi/v1/sigma-search/api/v1/scix/llm/models?tag=shrimp-brain-v2`（`presentation.usageMultiplier` = 光子倍率）
- 每日任务：`club.bohrium.com/api/plaza/tasks`（claim）+ `sb-cloud.dp.tech/api/v1/chat`（真实提问）+ `sb-cloud.dp.tech/api/v1/query-events`（事件上报）
- 新手任务：`platform-gateway.dp.tech/platform-gateway/v1/novice_task/list?scene=novice_task_membership`

## 免责声明

本插件面向个人科研助手场景，调用的是用户自己账号在玻尔平台（Bohrium，DP Technology 官方产品）上的模型通道。本插件与 Bohrium/DP Technology 无 affiliation；协议来自对桌面客户端与 Web 端的静态逆向与真机验证，上游随时可能变更。**enhance 版的自动化能力不在上游服务条款的明确许可范围内，账号风险（限速、封号、奖励追回）由使用者自担。**

明确不做的事：不内置任何人的邀请码、不代刷邀请里程碑、不替插件作者牟利——那是拿用户账号给自己换利益，不是审查问题，是良心问题。

## License

Apache-2.0
