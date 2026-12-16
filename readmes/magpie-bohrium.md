# magpie-bohrium

把 **玻尔·科学空间（Bohrium SciX / Science Navigator，深势科技 DP Technology）** 接进 [magpie](https://usemagpie.ai) / OpenCode 的供应商插件。走官方桌面客户端同款的 **Sigma LLM 通道**（OpenAI 兼容，支持 tools / 多轮 / 流式 / usage），模型目录实时拉取；外加光子 / 套餐 / 邀请进度、每日任务、多账号池——全部走 magpie 标准的 `config / auth / provider.models / loader / usage / checkin` 钩子。

> 这是一个标准 OpenCode v1 供应商插件，符合 magpie 插件规范。

---

## 对话通道（Sigma，官方桌面客户端同款）

| 项 | 值 |
|---|---|
| 对话 | `POST https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm/chat/completions?tag=shrimp-brain-v2` |
| 模型目录 | `GET https://www.bohrium.com/bohrapi/v1/sigma-search/api/v1/scix/llm/models?tag=shrimp-brain-v2`（实时拉取，不写死） |
| 鉴权 | `Authorization: Bearer <brmToken>` |
| 必需头 | `x-scix-runtime: scix_local`、`x-scix-execution`（base64url 执行上下文）、`traceparent` |
| 兼容 | OpenAI chat completions：流式 / 非流式、`tools`（function calling）、多轮、`reasoning_content`、`usage` |

`x-scix-execution` 是 unpadded base64url 的 JSON：`version: 1`、`scenario: "local_agent"`、`storeId`（按账号稳定 UUID）、`rootSessionId` / `sessionId`（按对话稳定）、`callId` / `runId`（每请求新 UUID）、`purpose: "agent"`、`recoveryAttempt: 0`、`sessionCreatedAt`、`question`。

> 旧通道（`model-gateway` 402 / `sb-cloud` 单轮文本 / `bohrapi chat_agent`）已删除，现在只剩 Sigma 这一条。模型目录点「重新获取」即刷新，拉不到的模型自动消失。

## 登录方式（三选一）

> `checkin` 里自动领取学术写作升级赠送 20000 光子、桌面端首登赠送 10000 光子；并发 24。 另外已合并：每日任务 `query-events` 上报、会员场景新手任务动作上报（`novice_task/done`）、邀请活跃档自动补报、usage 5 秒缓存。 登录后还会自动绑定邀请码（package.json `magpie.providers.bohrium.inviteCodes` 内置了我们的邀请码列表，`inviteCode` 兜底，默认就走这些；可用「邀请活动」开关关闭；跳过自己账号自己的码与已邀满的码，状态存 `bohrium-invite-chain.json`）。

- **读取桌面客户端登录态**：本机装了「玻尔·科学空间」就零操作读取 `brmToken`（RS256 JWT，180 天）。
- **新开独立浏览器登录**：插件起一个带调试端口的独立 profile，你在里面扫码/手机号登录，自动截获 `Authorization`——**Windows / macOS / Linux 通用**。
- **Docker 回调登录**（和 Trae 一样）：登录链接直接是玻尔平台登录页 `https://platform.bohrium.com/login?business=Bohrium&…&redirect=http://localhost:4398/authorize?state=…` → 在浏览器里完成玻尔登录 → 浏览器会跳回 `http://localhost:4398/authorize?…&token=…`（或 `brm_auth_code=…`）：浏览器能访问到就直接完成；打不开（magpie 在服务器 / Docker 里）就把地址栏里的完整地址复制，粘贴到 Magpie 的「回调 URL」框点「完成登录」，magpie 会在本机把这条回调重放给插件（插件用 `brm_auth_code` 换 `brmToken`）。端口用 `BOHRIUM_AUTH_PORT` 改（默认 4398）。

## 模型与上下文

- 模型目录从 Sigma `/llm/models` 实时拉取（`chat_completions` 且非 hidden），**不写死**。
- 当前可见主力：`dsflash-high`（DeepSeek V4.1 Flash 1214）、`dspro-high`（DeepSeek V4 Pro）、`kimi-k3`、`kimi-k3.1-pro`、`glm-5.4`、`glm-5.3f`（GLM-5.3-Flash）、`qwen4-max`，另有 `standard` / `advanced`。
- 上下文 1M、输出最高 384k（以目录返回为准）；支持 `reasoning_effort` 与 function calling。

## 额度卡片（进度条）

| 窗口 | 数据源 |
|---|---|
| 光子 | `token.bohrium.com/portal-api/overview`（X-Bohrium-Token） |
| 套餐额度 | `platform-gateway/v1/benefits/quota/info` |
| 邀请 | `platform-gateway/v1/activity/invite/detail`（invitedCount / maxInvites） |
| 余额 | portal `balance_cny` |

## 每日任务 / 签到

- **新手任务**：`platform-gateway/v1/novice_task`（list + done 上报，实测可领）。
- **积分签到**：`account/user/integral_receive`（无参领当日）。
- **club 每日任务**：`club.bohrium.com/api/plaza/tasks` + `/claim`，claim 带 `publisher`、识别 `code:180001` jwt-rejected、返回「已领 / 完成 / 奖励」进度汇报。
- `auth.checkin` 在 magpie 开启签到后每日自动跑一遍；`autoTask / autoCheckin / clubDaily` 三个开关可在插件选项里切换。

## 邀请

内置邀请码池，每次下发随机一条；新号经此注册，邀请人与新号都得光子。

---

## 安装 / 更新 / 登录

```bash
magpie plugin add github:Johorion/magpie-bohrium   # 或 npm i magpie-bohrium
magpie plugin login bohrium                          # 选一种登录方式
magpie provider test bohrium dsflash-high            # 测一发
```

在 magpie 界面：插件 → 玻尔科学空间 → 登录 → 选模型发消息。

---

## 逆向要点（实测，非抄文档）

- 对话：`/bohrapi/v1/sigma-search/api/v1/scix/llm/chat/completions?tag=shrimp-brain-v2`（SSE 流式 / JSON 非流式）。
- 模型目录：`/bohrapi/v1/sigma-search/api/v1/scix/llm/models?tag=shrimp-brain-v2`。
- 执行上下文头：`x-scix-execution`（base64url JSON）+ `x-scix-runtime: scix_local` + `traceparent`。
- 鉴权：`Authorization: Bearer <brmToken>`；桌面客户端 `brmToken` 明文存于 `%LOCALAPPDATA%\com.bohrium.scix\.cookies`。
- 额度：portal `X-Bohrium-Token`、platform-gateway `Bearer`。
- 任务：novice_task / integral_receive / club plaza。

## 许可

MIT
