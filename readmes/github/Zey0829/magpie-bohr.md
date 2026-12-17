<div align="center">

<img src="assets/icon.png" width="112" alt="玻尔·科学空间">

# 玻尔 · 科学空间 for magpie

### 402 的时候不用干等：7 个模型走玻尔桌面端的 Sigma 通道，同一模型名还能自动换通道。

[![version](https://img.shields.io/badge/version-0.3.11-111111)](CHANGELOG.md)
[![channel](https://img.shields.io/badge/channel-Sigma%20desktop-2f81f7)](#模型与通道)
[![models](https://img.shields.io/badge/models-7-6ea8fe)](#模型与通道)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>baijiu666/magpie-bohr</code> 0.3.8 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与 Bohrium / DP Technology 没有隶属或合作关系。
> 私人仓库，请勿外传或公开分发。

把**玻尔·科学空间**（Bohrium SciX，DP Technology）的模型接进 [magpie](https://usemagpie.ai)。

这个分支把聊天接到 Sigma 桌面通道、模型目录按 Sigma 实时目录校正，并补上登录容错/自动续期与光子到期额度；签到、奖励这些上游逻辑保留。

> 之前账号池走 openapi 网关，模型列表里 40 条看着都能选，真正发出去很多条直接 HTTP 402 `insufficient_funds`，号还会被排进休息队列。
> 现在这批模型改走玻尔桌面端同一个 Sigma 通道，账号没余额也能聊；目录只列真的能用的 7 个模型。

```text
7 个聊天模型 · 8 个请求 id（旧 kimi-k3 兼容）
4 个模型带同身份备用通道 app-audit-*
网关目录 46 条（聊天 40 条）→ JWT 账号只展示 7 个 Sigma 聊天模型 + dp-kev 决策模型
10 个源码文件改动（含新增 sigma.mjs / expiry.mjs）
```

---

## 这次改了什么

- **7 个模型改走 Sigma 桌面通道** —— 不新增模型条目，沿用原来目录里的模型 id，在转发层分流。`POST /chat/completions` 命中路由就发到 `sigma-search/.../scix/llm/chat/completions?tag=shrimp-brain-v2`，带 `Authorization: Bearer <brmToken>`、`x-scix-runtime: scix_local`、`x-scix-execution` 执行信封和 W3C `traceparent`
- **一个模型名，两条同身份通道** —— 主通道网络错误或返回可重试状态（404 / 408 / 409 / 425 / 5xx）时自动换 `app-audit-*` 备用通道，换通道前按 `Retry-After` 等待（最多 5 秒），每次重试都换一套新的执行信封（新的 `sessionId` / `runId` / `callId`）；400 / 401 / 402 / 403 / 422 直接返回，不乱重试。429 限流不换通道并保留 `Retry-After` / `x-ratelimit-*` 响应头；429 里 `allowed: false` 或 `model_not_allowed` 归为 403 模型不可用，不按限流处理
- **目录听 Sigma 的** —— JWT 账号拉 Sigma `/scix/llm/models`，用实时 `input` / `reasoning_efforts` / `context_window` / `max_output_tokens` / `usageMultiplier` 校正图片能力、推理档位、上下文与倍率；网关目录失败或缺 `cpa_` Key 时，用静态 7 个模型兜底。`kimi-k3` 展示为 `swe-2.1` / `SWE-2.1`，旧请求 id 仍兼容
- **登录更抗故障** —— 网关 Key 创建失败仍保存 brmToken 登录；多个 Key 逐个校验轮换；brmToken 到期前由 magpie 的 `auth.refresh` 自动续期（24 小时提前量）；旧账号缺 `expires` 时会在下一次加载/用量/签到时自动补上；新增「粘贴 brmToken」登录入口
- **Sigma 并发与超时** —— 每账号默认并发 2（`MAGPIE_BOHR_SIGMA_CONCURRENCY`）、全局默认并发 6（`MAGPIE_BOHR_SIGMA_GLOBAL_CONCURRENCY`）、每账号请求起始间隔 1000ms ±30% 抖动（`MAGPIE_BOHR_SIGMA_MIN_INTERVAL_MS` / `MAGPIE_BOHR_SIGMA_JITTER_PCT`）；首包默认 300 秒、流式空闲默认 300 秒（`MAGPIE_BOHR_SIGMA_TIMEOUT_MS` / `MAGPIE_BOHR_SIGMA_IDLE_TIMEOUT_MS` 可调）
- **限速与冷却** —— 402 冷却 30 分钟、403 冷却 10 分钟并返回 `risk_control`、429 按 `Retry-After`（至少 60 秒）冷却；冷却中直接返回 429 `account_cooldown`，不再发上游请求；可重试错误的 `Retry-After` 超过 10 秒时不等待，直接交还宿主处理；provider `maxConcurrency` 从 24 降到 8
- **防封安全默认值** —— `invite` 默认关闭且不再扫描账号池互绑；`auto-daily-tasks` / `auto-novice-tasks` / `auto-rewards` 默认关闭；签到只跑显式开启的子项并串行加随机等待；每日任务不再自动发 query-events 或伪造客户端对话；邀请活跃档自动补报从签到移除；登录后不再自动领一次性光子
- **光子到期优先与明细** —— 从积分流水重建光子到期批次，上报 `runsOutAt` / `runsOut` 给 magpie 智能路由，并附带一项 `光子明细`（剩余包数、合计、7 天内到期、最近到期）；流水不完整或没有到期日时回退原来的套餐/额外光子窗口
- **多账号标识** —— 账号显示改为 `昵称 (uid)`，避免同昵称串号
- **回显和请求一致** —— 上游返回体里的 `model` 字段改回请求的模型 id，magpie 不再打「请求 X · 实际 Y」的假警告；流式和非流式都做了；流收到 `[DONE]` 立即收尾，坏帧会给出错误事件而不是静默截断
- **基座与维护** —— main 为上游 0.3.8 快照；当前分支改过 `index.mjs`（`auth.refresh`、`decide: true`、到期缓存清理）；仓库内带 `tests/` 与 GitHub Actions

---

## 模型与通道

| 模型 id | 显示名 | Sigma 主通道 | 备用通道 |
|---|---|---|---|
| `deepseek-v4-pro-0813` | DeepSeek V4 Pro | `dspro-high` | `app-audit-dspro-high` |
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash | `dsflash-high` | `app-audit-dsflash-high` |
| `glm-5.3-flash` | GLM-5.3-Flash | `glm-5.3f` | — |
| `glm-5.4` | GLM-5.4 | `glm-5.4` | — |
| `swe-2.1`（旧 id `kimi-k3` 仍兼容） | SWE-2.1 | `kimi-k3` | `app-audit-kimi-k3` |
| `kimi-k3.1-pro` | Kimi K3.1 Pro | `kimi-k3.1-pro` | `app-audit-kimi-k3.1-pro` |
| `qwen4-max` | Qwen4-Max | `qwen4-max` | — |

模型指纹来自 2026-12-16 的低频实测（并发 1–2）。隐藏目录里的同身份 `app-audit-*` 已核对：

| 备用通道 | 实际模型 |
|---|---|
| `app-audit-dsflash-high` | deepseek-v4.1-flash-1214 |
| `app-audit-dspro-high` | deepseek-v4-pro |
| `app-audit-kimi-k3` | SWE-2.1 |
| `app-audit-kimi-k3.1-pro` | kimi-k3.1-pro |

> 网关目录共 46 条（其中聊天模型 40 条）：带 brmToken 的账号只展示 7 个 Sigma 聊天模型，并保留可用的 `dp-kev` 决策模型；其余会 402 的模型先隐藏。网关目录失败时用静态 7 个模型兜底。

---

## 登录与日常功能

- 登录：`magpie plugin login bohr`，支持浏览器登录（独立窗口，登录完成离开登录页后才读 Cookie）、从本机导入、粘贴 `cpa_` Key、粘贴 brmToken JWT / 整行 Cookie
- 聊天：`bohr/<模型 id>`；上面 7 个聊天模型走 Sigma，`dp-kev` 决策模型与其它接口按原网关逻辑
- 自动续期：brmToken 的 JWT `exp` 会写入 `expires`，magpie 在到期前 24 小时调用 `auth.refresh`；旧账号缺 `expires` 时下一次加载/用量/签到时自动补写
- 网关 Key 容错：逐个尝试现有 Key，全部失效才新建；Key 不可用时仍可按 brmToken 保存登录
- **自动签到默认关闭**：每日任务、新手任务、客户端注册赠送、学术写作赠送、邀请活跃档这些自动动作都还在，但要到插件选项里显式开启对应开关才会跑；开启后按顺序串行并带随机等待
- **邀请活动默认关闭**：开启后只绑定 `package.json` 的内置邀请码，不再扫描账号池里其他账号的邀请码；默认关闭时不绑定
- 用量与计费：有积分流水时显示「限时光子（按到期）」与「光子明细」，否则显示本月套餐额度与额外光子；每账号 Sigma 默认并发 2、全局 6、起始间隔 1 秒 ±30%，网关路径 `maxConcurrency = 8`；用量卡片、导出账号保留

---

## 插件选项（默认全关）

| key | 说明 | 默认 |
|---|---|---|
| `invite` | 登录时绑定内置邀请码（不再扫描账号池） | 关 |
| `auto-daily-tasks` | 签到时只领取每日任务并读取状态，不发送伪造对话/事件 | 关 |
| `auto-novice-tasks` | 签到时自动执行新手任务（含收藏、分享、提问等写操作） | 关 |
| `auto-rewards` | 登录后与签到时自动领取客户端注册赠送、学术写作赠送 | 关 |

---

## 防封与风险提示

- 2026-12-16 官方公告写的是「部分福利活动临时下线」「Kimi 恢复正式计费」，没有宣布封号；社区里的「新号没光子」「登录不上」「10 个号被连坐」属于社区反馈，其中连坐说法没有官方文件确认。
- 官方用户服务协议（2026-01-22 更新）5.4.9 / 8.3.6 允许平台暂停或封禁账号，并把非授权第三方插件接入列为禁止行为；用这个插件前请只用能承受损失的账号。
- 公开案例里「同一设备/同一出口 IP 挂多个账号」是常见关联信号，插件无法替你隔离出口；最保守的用法是一台设备一个号或独立出口、低频使用。
- 遇到登录失败或账号受限：先用官方客户端确认，不要在同一设备上反复重登、换号或重新注册；连坐与批量换号可能把更多账号拖进去。
- 插件默认关闭邀请、自动任务和一次性领奖；需要时再逐项开启。平台活动临时下线期间，自动任务失败属于平台状态，不是插件故障。

---

## 安装

仓库是私有的，需要本机 git 有权限（已登录有权限的 GitHub 账号）：

```bash
magpie plugin add github:Zey0829/magpie-bohr#v0.3.11
magpie plugin login bohr
```

如果 magpie 拉不下私有仓库，先在终端用有权限的 GitHub 账号登录（例如 `gh auth login` 或配置 git 凭据），再重试。

---

## 文件对照

| 文件 | 用途 |
|---|---|
| `src/sigma.mjs` | 新增：Sigma 请求头与执行信封、模型路由表、双通道回退、错误分类、并发/超时、SSE/JSON 回显修正 |
| `src/chat.mjs` | 改动：`forward()` 里识别聊天请求的模型，只有 JWT 账号命中路由才走 `sigmaForward()`，未命中仍走原网关 |
| `src/models.mjs` | 改动：Sigma 实时能力/倍率合并、静态 7 模型兜底、`kimi-k3` → `swe-2.1` 别名与显示名 |
| `src/expiry.mjs` | 新增：积分余额与流水缓存、光子到期批次估算、光子明细 |
| `src/quota.mjs` | 改动：额度窗口优先用到期窗口，签到后清理过期缓存 |
| `src/login.mjs` | 改动：Key 轮换、JWT-only 登录、`auth.refresh` 续期、`昵称 (uid)`、粘贴 brmToken、登录页落地后才读 Cookie、默认不自动领奖/不默认绑邀请 |
| `src/rewards.mjs` | 改动：每日任务默认只领取与读取状态，不再自动发 query-events 或伪造客户端对话 |
| `src/invite-chain.mjs` | 改动：移除账号池跨账号邀请码扫描，只用内置邀请码 |
| `src/config.mjs` | 改动：新增积分与积分流水路径 |
| `index.mjs` | 改动：`auth.refresh` / `refreshLead`、`decide: true`、`expires` 回填、到期缓存清理、签到分项开关与串行等待 |
| `tests/plugin.test.mjs` | 新增：38 项离线 mock 测试 |
| `.github/workflows/test.yml` | 新增：推送到 GitHub 时跑语法检查与测试 |
| `CHANGELOG.md` | 0.3.11 / 0.3.10 / 0.3.9 条目记录各次改动 |
| `NOTICE.md` | 来源、参考项目与许可说明 |

---

## 已知限制

- 只覆盖 `POST /chat/completions` 的聊天请求；图片、嵌入、视频等接口仍走原逻辑
- Sigma 需要账号登录态里有 brmToken JWT（`refresh` 字段）；只有 API Key 的账号走不了这条通道，继续使用原网关
- 不接入 `agent.bohrium.com` 智能体平台：平台模型目录（`/api/v1/models`、`/api/v1/models-new`、`/api/v1/evaluation-targets/models`）不能直接用 brmToken 作为 OpenAI 兼容聊天模型调用；公开智能体只能使用上游预先配置的模型/档位，直连评测模型禁用工具且必须创建评测任务
- 协议来自桌面端的静态分析与真机验证，上游随时可能变更；上游报错会带说明原样透传
- 指纹结果有日期，上游换模型后按实测重新核对
- 模型隐藏只针对当前账号池：网关目录失败时显示静态 7 个模型；API Key 账号保持完整目录
- 仅 API Key 登录读不到光子余额、任务与邀请
- 光子到期批次是按流水先到期先消耗估算，不是官方财务值；流水缺到期日、页数超限或任一页失败时不生成到期窗口，回退原额度窗口
- 自动续期与光子到期排序只过了离线 mock；本机真机未触发到期前续期，也未用真实账号验证到期路由排序
- 浏览器登录用独立临时配置文件；本机已打开的浏览器配置目录不会被复用。如果浏览器拦截调试登录，改用「从本机导入」或「粘贴 brmToken」
- 决策模型 `/systemone` 已实现；旧版 magpie 的宿主 `/v1/decisions` 只路由内置渠道，需要 magpie 0.1.6573 及以上
- 新手任务会员场景 7 项可通过动作上报完成；默认场景 5 项为旧任务集，业务接口成功但任务不计数
- 邀请活跃档自动补报已从签到移除；进度只读，奖励需在官方页面按真实使用完成

---

## 参考源

| 来源 | 用在哪 |
|---|---|
| `baijiu666/magpie-bohr`（MIT，0.3.8，原仓库已删） | 基础插件源码与 0.3.7 / 0.3.8 修复；`CHANGELOG.md` 中的个人信息已替换为占位 |
| [aqiu817/magpie-bohr](https://github.com/aqiu817/magpie-bohr)（Apache-2.0） | Sigma 桌面通道协议、实时目录字段与执行上下文参考，未复制代码 |
| [Yakap168/magpie-bohrium-scix](https://github.com/Yakap168/magpie-bohrium-scix)（MIT） | `auth.refresh` 与 `auth.refreshLead` 的 magpie 宿主契约、续期端点与单飞思路参考，未复制代码 |
| [isheng-eqi/magpie-bohrium-scix](https://github.com/isheng-eqi/magpie-bohrium-scix)（上游 UNLICENSED） | 光子到期窗口与 `runsOutAt` / `runsOut` 思路参考；全部按行为重写，未复制代码 |
| [玻尔·科学空间首页](https://www.bohrium.com/bohrscience) | 2026-12-16 官方福利活动调整公告参考 |
| [用户服务协议](https://cdn.dp.tech/bohrium/web/static/agreement/useragreement_inside_chinese.html) | 第三方插件与账号处置条款参考 |

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

## 许可

MIT，见 [LICENSE](LICENSE)；来源与修改说明见 [NOTICE.md](NOTICE.md)。

本项目与 Bohrium / DP Technology 没有关联。
