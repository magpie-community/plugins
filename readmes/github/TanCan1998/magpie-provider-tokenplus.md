# TokenPlus for Magpie

[![MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Last commit](https://img.shields.io/github/last-commit/TanCan1998/magpie-provider-tokenplus/main?style=flat-square)](https://github.com/TanCan1998/magpie-provider-tokenplus/commits/main)

通过 Magpie 的供应商插件接入 TokenPlus。使用项目 API Key 登录后，插件从官方 `/v1/models` 分页读取该项目可用的文本输出模型，并保留 TokenPlus 返回的完整模型 ID。

## 安装与登录

从 GitHub 安装：

```powershell
magpie plugin add github:TanCan1998/magpie-provider-tokenplus
magpie plugin login tokenplus
magpie provider refresh tokenplus
magpie provider set tokenplus billing=payg
```

在本目录开发时用 `magpie plugin add .`，本地目录安装会引用该目录，移动后需重新安装。

登录只有一条入口，分两步：

1. **项目 API Key**：打开 <https://www.tokenplus.cn/workspace/keys>，点「添加」，名称填 `magpie`，把生成的密钥填入。
2. **读取余额（可跳过）**：选「打开浏览器登录（显示余额）」会打开独立的 Chrome、Edge 或 Chromium 窗口，登录 TokenPlus 后插件读取当前账户余额；选「跳过，不查询余额」则只保存项目 Key，不打开浏览器。

登录后，在 Magpie 的模型列表中选择 TokenPlus 模型，即可用于路由组或已接入 Magpie 的客户端。也可以从 Magpie 插件页打开 TokenPlus 并添加账户。

本地目录安装会引用这个目录。移动目录后，在新位置重新安装。`billing=payg` 将 Magpie 供应商页的计费类型标为「按量付费」。

## 余额显示

第二步选择打开浏览器时，插件读取该网页登录当前账户的资金接口，并在 Magpie 的用量页显示余额。请使用项目所属的 TokenPlus 账户登录，以便余额对应实际计费账户。

余额以「有效额度 / 总额度」显示，并附带剩余百分比：

- 有效额度：现金余额与可用代金券之和；
- 总额度：累计充值金额与代金券面额之和（作废、退回的券不计）；
- 余额卡片另列出「现金余额」和「代金券」两行，便于核对余额构成。

因此新充值和赠送的代金券未消费时，剩余百分比为 100%；消费后按已用金额递减。

```powershell
magpie plugin login tokenplus
magpie provider refresh tokenplus
```

余额是登录时可选的一步：跳过余额时只保存项目 Key，之后在 Magpie 里重新登录并选「打开浏览器登录」即可补上余额。浏览器会话保存在该 Magpie 账户的登录记录中，仅用于读取资金接口。网页登录过期时同样重新登录即可恢复余额显示，模型发现和对话继续使用项目 Key。

## 支持范围

- 对话协议包括 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages，支持流式响应。具体模型和服务端点的功能以 TokenPlus 为准。
- TokenPlus 充值后按实际调用量计费。余额来自账户充值页使用的网页接口，项目预算和密钥限额可在 TokenPlus 控制台查看。

## 本地测试

```powershell
npm test
```

测试使用模拟响应，可在没有 TokenPlus 项目密钥的环境运行。插件运行时没有额外包依赖。

- [TokenPlus 快速入门](https://www.tokenplus.cn/docs)
- [TokenPlus 模型列表接口](https://www.tokenplus.cn/docs/list-models)
- [TokenPlus 统一 API](https://www.tokenplus.cn/docs/guides/unified-api)
- [Magpie 社区插件开发指引](https://github.com/magpie-community/plugins#write-your-own)
