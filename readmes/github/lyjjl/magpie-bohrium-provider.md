# 玻尔科学空间 Magpie Provider

将玻尔模型接入 Magpie 的 OpenAI Responses API，并管理账号日常任务。

API key 用于模型聚合；手机号登录同时提供任务自动化。

## Install

从 GitHub 安装：

```sh
magpie plugin add github:lyjjl/magpie-bohrium-provider
```

插件使用纯 MJS，Magpie 直接加载源码。本地开发可在插件目录运行 `magpie plugin add .`。

## Quickstart

```sh
magpie plugin login bohrium
magpie models
magpie quota bohrium
```

选择「手机号登录（推荐）」、「注册并登录」或「API key（仅聚合）」。两个手机号入口都在本地页面完成图形验证和短信验证码，并为账号启用自动任务。

## 登录方式

| 方式 | 输入 | 能力 |
| --- | --- | --- |
| 手机号登录（推荐） | 手机号、短信验证码 | 模型发现、推理、账号用量与自动任务 |
| 注册并登录 | 手机号、短信验证码 | 手机号注册登录、模型发现、推理、账号用量与自动任务 |
| API 聚合 | 模型网关 API key | 模型发现与推理转发，仅用于聚合 |

「手机号登录（推荐）」保留直接手机号验证码登录。「注册并登录」是独立入口，使用固定注册链接 `https://l.dp-lib.com/ieRTpZBU`，以平台手机号验证码接口的 `autoRegist: true` 参数完成认证，并在账号网关配置前检查邀请关系与参与资格。两个手机号入口均自动配置名为 `Magpie` 的专用密钥，默认支付方式为 `photon_only`，并启用账号自动任务；创建密钥前在登录页确认当前模型服务协议与数据授权协议。API key 仅参与模型聚合请求。

同一供应商可重复登录多个账号，凭据和任务记录分别保存到 Magpie 对应账号。

## 模型与自动任务

- **动态模型：**通过账号凭据实时读取 `/models`，模型列表和能力字段均采用服务端数据。
- **Responses 接入：**原生 Responses 模型优先使用 `/responses`；其他对话模型由 Magpie 按各自协议转换。
- **本地工具调用：**函数工具及结果在 Agent 和模型之间传递，工具由接入 Magpie 的 Agent 执行。
- **账号自动化：**自动执行五项每日任务和活动期内的七项新手任务，用量卡片分别展示进度，并提供「执行任务」入口。
- **新手奖励：**执行 AI 小导师、专业版问答、追问、笔记、文献详情、收藏与分享，奖励和活动期限采用服务端状态。
- **任务清理：**清理插件本次创建的会话、笔记和分享，移除本次新增的收藏位置；待清理记录随账号保存。

详细配置见 [Magpie 插件](docs/Magpie插件.md)，任务条件与清理协议见 [自动任务协议](docs/自动任务协议.md)。

## License

UNLICENSED
