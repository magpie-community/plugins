# 玻尔科学空间 Magpie Provider

将玻尔模型接入 Magpie 的 OpenAI Responses API，并管理账号日常任务。

API key 用于模型聚合；手机号登录同时提供任务自动化。

## Install

从 GitHub 安装：

```sh
magpie plugin add github:lyjjl/opencode-bohrium-auth
```

插件使用纯 MJS，Magpie 直接加载源码。本地开发可在插件目录运行 `magpie plugin add .`。

## Quickstart

```sh
magpie plugin login bohrium
magpie models
magpie quota bohrium
```

选择 API key 或手机号登录。手机号模式在浏览器完成图形验证、短信验证码和专用密钥配置。

## 登录方式

| 方式 | 输入 | 能力 |
| --- | --- | --- |
| API 聚合 | 模型网关 API key | 模型发现与推理转发 |
| 账号登录 | 手机号、验证码 | 模型发现、推理、账号用量与自动任务 |

账号模式管理名为 `Magpie` 的专用密钥，默认仅使用光子。创建时在登录页确认当前模型服务协议与数据授权协议。

同一供应商可重复登录多个账号，凭据和任务记录分别保存到 Magpie 对应账号。

## 模型与自动任务

- **动态模型：**通过账号凭据实时读取 `/models`，模型列表和能力字段均采用服务端数据。
- **Responses 接入：**原生 Responses 模型优先使用 `/responses`；其他对话模型由 Magpie 按各自协议转换。
- **本地工具调用：**函数工具及结果在 Agent 和模型之间传递，工具由接入 Magpie 的 Agent 执行。
- **账号自动化：**自动执行 Web、客户端、文献阅读、学术写作与 App 五项每日任务；旧版当日 `3/5` 记录自动续跑，用量卡片提供「执行任务」入口。
- **任务会话清理：**仅删除插件为自动任务创建的会话，清理状态随任务结果保存。

详细配置见 [Magpie 插件](docs/Magpie插件.md)，任务条件与清理协议见 [自动任务协议](docs/自动任务协议.md)。

## License

UNLICENSED
