# 玻尔科学空间（Bohrium）Magpie / Agent2API 插件

面向 **Agent2API（内置 Magpie 脚本宿主）** 与兼容 OpenCode v1 的 **Magpie** 的独立提供商插件，用于接入玻尔科学空间模型网关，并管理账号、API Key、模型目录、每日任务、余额用量、新手任务和邀请奖励进度。

> 社区第三方插件，非玻尔官方产品。活动规则、奖励资格与到账结果以玻尔官方页面显示为准。

## 功能

- **浏览器一键登录**：自动打开独立临时 Chrome/Edge 配置窗口，登录完成后读取 `brmToken` 并关闭窗口、清理临时目录。
- **网页令牌 / Cookie 登录**：支持粘贴 `brmToken`、浏览器 Cookie、含 `brmToken` 的 JSON，或桌面端 `.cookies` 数组；支持自动续期、每日任务、余额与进度查询。
- **纯 API Key 登录**：只用于模型调用，无法领取每日任务或查询网页端余额与任务进度。
- **仅光子 API Key**：无可用 Key 时自动创建 `payment_method=photon_only` 的“仅光子”Key；已有 Key 不会重复创建，多把 Key 时由你在下拉框或浏览器页面中选择。
- **模型目录**：优先从模型网关动态读取，失败时回落到门户模型目录或内置目录。
- **原生协议**：按模型支持能力分别使用 Responses、Chat Completions、Anthropic Messages 原生 SDK 协议，并暴露协议别名。
- **每日任务**：自动领取 `club.bohrium.com` 当日未领取任务，并自动触发对应产品的真实体验链路（Web 端对话、客户端对话、文献上传解析并提问、学术写作提交、App 端对话），随后回读任务状态并如实显示进度。
- **余额与用量**：显示光子余额、账户余额、近 24 小时用量、套餐信用值、每日任务、新手任务与邀请奖励进度。

## 安装

在 Agent2API 的插件页搜索 **“玻尔科学空间”** 或 **“Bohrium”** 安装；也可以在远程安装处输入：

```text
sudojia/magpie-plugin-bohrium
```

或直接使用仓库地址：

```text
https://github.com/sudojia/magpie-plugin-bohrium
```

兼容 OpenCode v1 JS 插件的 Magpie 版本也可直接加载该仓库或本地插件目录。

## 登录方式

### 1. 浏览器登录（推荐）

1. 在插件账号页选择 **“玻尔科学空间浏览器登录”**。
2. 插件会用独立临时浏览器打开玻尔登录页；新用户完成注册，老用户直接登录。
3. 登录成功后插件自动读取 `brmToken`。
4. 账号没有 API Key 且开启自动创建时，插件会创建一个 **仅光子** Key；有多把 Key 时会在浏览器窗口内弹出选择层，建议选择“仅光子”。
5. 选择完成后浏览器自动关闭，临时配置目录会被清理。

### 2. 网页令牌 / Cookie

适合直接粘贴浏览器会话：

- 直接粘贴 `brmToken`（仅光子 Key 会自动读取/创建）；
- 粘贴完整 Cookie 字符串（需包含 `brmToken=...`）；
- 粘贴含 `brmToken` 的 JSON；
- 在原始 Magpie 没有动态下拉框时，可同时填写 `preferredKeyId` 指定使用的 Key ID；
- 可选填写 `manualApiKey` 直接指定 API Key（仍需有效的 `brmToken` 才能领取每日任务和查询进度）。

### 3. 纯 API Key

只填写 API Key 即可调用模型。该模式不能领取每日任务，也无法查询光子余额、新手任务和邀请奖励；如需这些功能，请使用浏览器或网页令牌登录。

## API Key 与仅光子说明

- 创建 Key 页面：[https://coding-plan.dp.tech/#access](https://coding-plan.dp.tech/#access)
- 模型网关 Base URL：`https://open.bohrium.com/openapi/model-gateway/v1`
- 自动创建时请求体固定使用 `payment_method: "photon_only"`，并按 `/portal-config` 动态附带当前协议版本。
- 自动创建只在账号 **完全没有 Key** 时发生；已有 1 把 Key 时直接读取使用，有多把 Key 时由你选择，不会偷偷新建。
- 如不希望自动创建，可在插件开关中关闭 **“无可用 API Key 时自动创建仅光子 Key”**。

## 原生协议与模型别名

插件会根据每个模型在网关返回的 `protocols` 自动选择协议，而不是把所有模型都压成 OpenAI Chat Completions：

| 模型协议 | Agent2API / OpenCode `api.npm` | 网关路径 |
| --- | --- | --- |
| 优先 `responses` | `@ai-sdk/openai` | `/responses` |
| `chat` | `@ai-sdk/openai-compatible` | `/chat/completions` |
| `messages` | `@ai-sdk/anthropic` | `/messages` |

- 每个模型的主条目优先使用 `responses > chat > messages`。
- 其余支持的协议会暴露别名，例如 `模型ID@chat`、`模型ID@responses`、`模型ID@messages`；别名只改变协议，实际发往网关的 `api.id` 仍是原始模型 ID。
- 模型网关的 Anthropic Messages 接口同样要求 `Authorization: Bearer <API Key>`，不接受 `x-api-key`。插件在 `loader.fetch` 中会删除宿主默认的 `x-api-key` 并改写为 Bearer。

## 每日任务（club.bohrium.com）

`auth.checkin` 会读取并领取属于 `bohrium-user-community` 的每日任务，然后对当日仍为「已领取待完成」任务自动执行对应体验：

- **体验玻尔科学空间「Web 端」**：代发一条 Web 端科研对话并上报该次任务事件；
- **体验玻尔科学空间「客户端」**：以桌面客户端标识代发一条对话并上报该次任务事件；
- **体验玻尔「文献阅读」**：自动创建/复用「文献阅读」文件夹，上传一份内置示例 PDF，等待解析就绪后在阅读页发起一次提问并上报；
- **体验玻尔「学术写作」**：代发一次写作任务并上报；
- **体验玻尔科学空间「App 端」**：以 App 标识代发一条对话并上报。

执行完后插件会轮询 `club.bohrium.com/api/plaza/tasks` 回读状态，直到全部完成或超时。如果某项自动完成失败（例如网络异常、服务端暂未计入、账号缺少身份字段），签到结果会如实列出「未完成：…」及失败原因；稍后手动再次触发签到即可重试。所有动作都走玻尔自身接口，不修改本地客户端、不伪造客户端登录，也不保证光子即时到账，最终以 `club.bohrium.com/#/daily` 页面为准。

## 新手任务与 10,000 光子说明

### 新手任务（7 项）

新手任务面板显示 7 项真实站内操作，例如专业版问答、追问、保存到笔记、打开文献详情、收藏论文、分享对话等，奖励节点为 200 光子和 7 天 Plus 体验会员（共两档）。

- 插件会在账号用量中显示当前完成进度。
- 新手任务必须由你在玻尔网页或客户端中真实操作完成；模型网关调用不会替代这些站内操作，插件也不会调用内部接口伪造完成状态。

### 下载客户端送 10,000 光子

玻尔科学空间下载页写明：**新用户注册送 30 天 Plus 体验会员，首次登录客户端再领 10,000 光子**。

- 该奖励要求实际下载并首次登录“玻尔·科学空间”客户端，由服务端按客户端登录行为核验。
- 仅使用本插件或模型网关 API **不能**领取这份客户端下载奖励；插件不会伪装客户端登录或绕过活动规则。

### 邀请有礼（最高 10,000 光子）

邀请活动（`activityId=2`）的规则是：符合条件的受邀用户在邀请关系绑定后的 7×24 小时内，于玻尔科学空间网页端、桌面客户端或玻尔 App「任务」模式中完成真实提问：

- 完成 1 次有效对话：邀请人与受邀人各得 5,000 光子；
- 同一窗口累计完成 6 次有效对话：邀请人与受邀人再各得 5,000 光子；
- 受邀请人是否可参与取决于新用户或 90 天未提问回流资格，并受邀请人 200 人奖励名额限制。

这条邀请奖励可以在网页端完成，**不强制下载客户端**，但必须是玻尔站内真实提问；通过本插件直连模型网关的 API 请求不计入邀请进度。插件会在账号用量中显示受邀进度和已到账金额，但不会代刷对话。

## 配置项

在插件设置中通常无需修改：

- `wwwUrl`：`https://www.bohrium.com`
- `clubUrl`：`https://club.bohrium.com`
- `portalUrl`：`https://coding-plan.dp.tech`
- `baseUrl`：`https://open.bohrium.com/openapi/model-gateway/v1`
- `sbCloudUrl`：`https://sb-cloud.dp.tech`（每日任务对话与事件上报服务地址）
- `auto_create_key`：默认开启，仅在账号没有任何 API Key 时自动创建仅光子 Key

## 隐私与运行说明

- 插件不向自身目录写入任何运行时缓存；凭据由 Agent2API / Magpie 宿主保存。
- 插件不会在日志、错误信息或界面中输出完整的 `brmToken` 或 API Key。
- 浏览器登录每次使用独立临时配置目录，并在完成、取消或超时后关闭浏览器、清理目录。
- 自动领取每日任务属于远端状态变更；若只想查看余额，不要手动触发签到操作。
