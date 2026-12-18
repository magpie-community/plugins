# SCNet Connect for Magpie

![SCNet](icon.png)

将超算互联网（SCNet）的模型接入 Magpie。供应商 ID 是 `scnet`，默认模型是 `scnet/SCNet-Max`。项目移植自 [DSH SCNet Connect](https://github.com/Phoeky/dsh-scnet-connect)，可独立运行。

## 安装

在 Magpie 的「插件 → 添加插件」中输入 `magpie-scnet-connect`，或运行：

```sh
magpie plugin add magpie-scnet-connect
magpie plugin login scnet
magpie provider test scnet SCNet-Max
```

登录后，在 Magpie 的供应商页面选择 `scnet/SCNet-Max` 测试，或在 Agent 里选中该模型并发送一条消息。

| 登录方式 | 能力 |
| --- | --- |
| SCNet 手机短信登录 | 使用已注册的 SCNet 手机号登录。支持模型调用、查看免费额度、手动签到及每日自动签到。 |
| SCNet 模型服务 API Key | 输入 SCNet 提供的 `sk-…` Key，用于模型调用。 |
| 导入本机 SCNet 客户端 Key | 从运行 Magpie 的机器上读取客户端已落盘的 Key，用于模型调用。Key 轮换后需重新导入。 |

短信登录会获取该账号的模型服务 API Key。如果 SCNet 返回「模型服务尚未开通」，插件会尝试为当前账号开通模型服务，再获取 Key。

如果平台要求图形验证码，请在 SCNet 官网或客户端完成验证。客户端登录后发起一次模型对话，再选择导入本机 Key。远程 Magpie 或 Docker 中，短信登录和手动输入 API Key 更方便。

## 模型与额度

- 模型列表会显示客户端目录中的全部模型；已登录账号则按其 `/models` 返回的可用模型展示，并用本地目录补充能力信息。`SCNet-Max` 在列表中可用时标注「免费」并置顶；网关查询失败时回退到本地目录，缺少目录时仅显示内置的 `SCNet-Max`。付费模型是否可调用及实际费用以账号权限和 SCNet 计费为准。SCNet `/models` 只返回模型 ID，未收录于本地目录的模型按通用文本模型处理。
- 可以重复登录添加多个账号。Magpie 的账号路由策略决定选路顺序。网关返回额度耗尽时，插件将其映射为 `429`，由 Magpie 按配置尝试其他账号。
- 短信登录账号的 `SCNet-Max` 免费余量和最早到期时间显示在用量卡片里。签到可在 Magpie 用量页手动触发，或在用量设置中启用每日签到。
- 模型走 SCNet OpenAI Chat Completions。Magpie 负责调用统计和其他客户端协议的转换。

插件使用 SCNet 的网页会话接口办理短信登录和签到。登录凭据由运行插件的 Magpie 实例保存。SCNet 接口变动时，相关功能可能需要适配。

[Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)
