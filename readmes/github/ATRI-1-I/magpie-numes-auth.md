# magpie-numes-auth

[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-blue.svg)](./LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Plugin-purple.svg)](https://usemagpie.ai)

把 **Numes（`numes.ai`）** 接进 [magpie](https://usemagpie.ai) 和 [OpenCode](https://opencode.ai)：浏览器点一下登录，模型和价格都是现拉的。

<sub>Unofficial provider plugin for numes.ai — OpenAI-compatible gateway, browser sign-in, live model catalogue.</sub>

## 能做什么

- **浏览器登录，不用手抄 key**：走 Numes 自己的 Keycloak 设备码授权（`numes-cli-device` 客户端），批准一次就在你账号里建一把专用 key —— 和 `numes auth login` 做的是同一件事。
- **也可以贴 key**：已经有 `sk-` 的直接粘，管理 key（`mk-`）也能用。
- **模型表是实时的**：`GET /models` 拉这个账号现在能调的模型，按供应商的 canonical id（`author/slug`）对齐，不维护死名单。
- **免费模型标成免费**：`:free` 端点、或 prompt/completion 都是 0 的模型带 `free`，进 magpie 的 **Free first** 路由那一档。收费模型绝不误标 —— 这条最容易写错。
- **价格显示对了**：Numes 的单价是「每 token」，插件换算成 magpie 用的「每百万 token」，读图 / 缓存读都有单独价。
- **额度看 key 自己的**：`GET /key` 给的限额、剩余、当日 / 月度用量直接上卡片；带限额的 key 会算成进度条（`used` 百分比），没限额的只显示数字，不假装有占比。
- **管理 key 也能填**：`mk-` 的 key 除了看自己的限额，还能读到账户余额（`/credits`，按插件选项里的币种）。
- **会话粘住同一个上游**：把 magpie 的 session id 通过 `X-Session-Id` 传过去，同一段对话不会在供应商之间来回跳，prompt 缓存能命中。

## 模型

插件不自带模型名单：登录前显示一个文档里的示例模型占位，登录后立刻换成 `GET /models` 的真实列表。图片生成 / embedding 这类**输出不是文本**的条目会被过滤掉 —— 留在对话模型列表里只会让 agent 选中然后 400。

列表按**免费优先**排：`free` 的模型排在最前，其余保持上游顺序。magpie 对没人挑过的 provider 只露出前 24 个，而账号没额度时每个付费模型都回 `402 insufficient_credits` —— 免费模型要是排在两百多位，整个 provider 看起来就像坏了。只有免费模型能用的话，也可以只暴露它一个：

```sh
magpie provider models numes none
magpie provider models numes +deepseek-deepseek-v4.1-flash:free
```

## 安装

```sh
magpie plugin add ./magpie-numes-auth
magpie plugin login numes        # 浏览器登录（推荐）
magpie provider test numes
```

也可以给 git 地址：`magpie plugin add github:ATRI-1-I/magpie-numes-auth`。

## 登录

**① 浏览器登录（推荐）**

```sh
magpie plugin login numes
```

浏览器会打开 Numes 的批准页，点批准，插件在后台：

1. 拿设备码换 token（Keycloak 设备码授权，`offline_access` 一起要）；
2. 用这个 session 调 `/app/v1/accounts` 找到你的账户（个人 / 组织，多账户可用 `account` 选项指定）；
3. 在你账号里建一把名为 `magpie YYYY-MM-DD` 的推理 key；
4. 用 `GET /key` 回读一遍确认它能用，然后才交给 magpie。

token 只用来建 key，不会进推理请求 —— 真正发出去的是那把 `sk-`。

**② 贴已有的 key**

```sh
magpie plugin login numes        # 选第二个方式，粘 key
```

在 [numes.ai/dashboard/keys](https://numes.ai/dashboard/keys) → **Create key** → 类型 **Inference** → 选结算币种（USD 或 BTC，**建了就不能改**）→ 复制 `sk-…`。

- key 的秘密只显示一次。
- 想同时看到账户总余额，就用 **Management**（`mk-`）key 登录。
- Numes 的免费请求要求账号邮箱已验证，否则 `403 verified_email_required`；账号侧的事，插件不掺和。

## 多账号

每把 key 登一次就是一张独立的卡，额度、并发各算各的：

```sh
magpie plugin login numes    # 再来一把
```

## 自建 / 测试环境

```sh
magpie plugin options magpie-numes-auth '{"api":"https://api.example/api/v1","currency":"USD"}'
```

`api` 换网关地址（也可以用环境变量 `NUMES_BASE_URL`），`currency` 决定管理 key 读 `/credits` 时问哪个币种（默认 USD）。

## 出错的时候

| 状态 | 插件怎么做 | 你能看到什么 |
|---|---|---|
| 登录批准页没及时点 | 设备码 10 分钟过期，登录失败 | 提示「没有及时批准」，重跑一次 `magpie plugin login numes` |
| 建 key 失败 | 把服务端原话带出来，不静默 | 例如「建 key 失败：… 也可以先用粘贴 key 那个方式」 |
| `401 invalid_credentials` | 标记账号要重新登录 | 卡片提示登录失效，不是无限重试 |
| `402 insufficient_credits` | 原样透传 | 供应商自己的错误原文，换账号或充值后重试 |
| key 被停用 | 卡片 `error` 一句「这把 key 已被停用」 | 不用去翻 /key 的 JSON |
| `/models` 拉不到 | 退回上一次的模型表 | 不会把 provider 变空 |

## 开发

```sh
node test.mjs    # 16 项，全离线，fetch 打桩
```

## 结构

| 文件 | 干什么 |
|---|---|
| `index.mjs` | 插件本体，钩子见文件头 |
| `test.mjs` | 钩子回归测试（config / models / usage / loader / chat.headers / 设备码登录） |
| `icon.png` | provider 图标，同时以 data URI 内嵌进 `package.json` |

## 许可

MIT-NC 1.0，见 [LICENSE](./LICENSE)。
