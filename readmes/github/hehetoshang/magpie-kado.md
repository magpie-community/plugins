<div align="center">

# magpie-kado

**把 Kado（api.kado.so）的模型接入 [Magpie](https://usemagpie.ai)**

[![npm version](https://img.shields.io/npm/v/magpie-kado?color=blue)](https://www.npmjs.com/package/magpie-kado)
[![license](https://img.shields.io/npm/l/magpie-kado)](./LICENSE)

<img src="https://ts4.tc.mm.bing.net/th/id/ODF.57zEkdXDJo852GT5RvhKBg?w=32&h=32&qlt=90&pcl=fffffa&o=6&pid=1.2" width="64" height="64" alt="magpie-kado logo"/>

</div>

> 每个 `safety_identifier` 每日限额 2,000,000 token。**429 时自动更换 `safety_identifier` 的逻辑默认关闭**，如需启用请在配置里显式打开（见「限额与自动更换 safety_identifier」）。供应商 ID 是 `kado`，模型是 `kado/kado` 与 `kado/kado-overflow`，API Key 登录，模型目录实时同步。

> ⚠️ **风险提示**：开启「429 自动更换 safety_identifier」（`rotateOn429: true`）属于规避上游按 `safety_identifier` 维度累计的每日公平使用额度，可能触发 Kado 的滥用检测，导致账号被限制、暂停或**封禁**。该功能默认关闭；开启风险自担，请勿用于规避配额。

本项目移植自 [dsh-kado-connect](https://github.com/Phoeky/dsh-kado-connect)（DeepSeek Harness 版），可独立运行。DSH 版里的「设置 → Kado」页面、凭据存储与代理探测，在 Magpie 里由 Magpie 自己承担（登录、供应商页、账号路由、每账号代理），插件只保留 Kado 特有的部分。

## 安装

```sh
magpie plugin add magpie-kado
magpie plugin login kado
magpie provider test kado kado
```

也可以在 Magpie 的「插件 → 添加插件」里输入 `magpie-kado`，或从仓库安装 `github:Phoeky/magpie-kado`。

登录后，在 Magpie 的供应商页面选择 `kado/kado` 测试，或在 Agent 里选中该模型并发送一条消息。

### 哪里申请 Key

| 位置 | 内容 |
| --- | --- |
| 供应商卡片 | 官网链接 [kado.so](https://kado.so) |
| 用量卡片 | **Get an API key / 获取 API Key** 按钮，点击在浏览器打开 [kado.so/sign-up](https://kado.so/sign-up) |
| 密钥输入框 | 提示里写着申请地址（纯文字，不可点击） |

Magpie 的登录对话框由 Magpie 自己绘制，插件只能给到标题与提示文字，**输入框旁没有可放链接的字段**；可点击的入口是上表前两处。

## 功能特性

| 特性 | 说明 |
| --- | --- |
| **API Key 登录** | 粘贴 `kado_live_…` 即可；可登录多个账号，由 Magpie 的路由策略选路 |
| **safety_identifier** | 自动注入稳定的非 PII 标识符（SHA-256，64 位十六进制），按账号派生 |
| **token 用量统计与自动停用** | 按每个 `safety_identifier` 统计今日 token 用量；累计达到 2,000,000 token 后自动停止使用该标识符并在用量卡片显示，等待 UTC 00:00 重置 |
| **429 自动恢复（默认关闭）** | 在供应商页的「插件选项」或 `magpie plugin options magpie-kado '{"rotateOn429": true}'` 开启后，限流时自动轮换标识符并重试当前请求，最多 2 次；⚠️ 开启可能被 Kado 判定为滥用，导致**封号** |
| **实时模型目录** | 用账号的 Key 同步 `/v1/models`，与默认声明合并 |
| **联网搜索** | `kado/kado` 和 `kado/kado-overflow` 可在 Magpie「设置 → 模型 → 网页搜索」中选为替其他模型搜索的候选 |
| **用量卡片** | 写明每个标识符的限额与重置时间，显示今日已用/剩余 token、今日已自动更换次数，并带「获取 API Key」按钮 |
| **思考档位** | `off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` 共 7 档 |
| **代理** | 走 Magpie 为该供应商或账号设置的代理，插件无需自己探测 |

## 限额与自动更换 safety_identifier

实测 Kado 的限额是**按 `safety_identifier` 维度独立累计的每日额度**：

| 项目 | 实测结果 |
| --- | --- |
| 限额 | 每个 `safety_identifier` 每日 **2,000,000 token**（不含 prompt 缓存命中） |
| 重置 | 每日 **UTC 00:00** |
| 用完的表现 | `HTTP 429`，`rate_limit_exceeded` |
| 恢复 | 开启自动更换时，插件换一个新的 `safety_identifier` 立即恢复，无需等待重置 |
| 本地统计 | 插件从上游响应 `usage` 累计每个 `safety_identifier` 今日的 token 数；达到 2,000,000 后自动停止使用该标识符，用量卡片显示「今日已用 / 剩余」，UTC 00:00 自动重置（统计只在内存中，重启后重新累计） |

> ⚠️ **风险提示**：显式打开 `"rotateOn429": true` 等于规避上游按 `safety_identifier` 维度累计的每日额度，存在账号被封禁/停用的风险，且不受上游支持。请确认你理解风险并愿意承担后再开启。

**自动更换默认关闭**：429 时不会更换标识符，也不会重试，响应原样返回给 Magpie。可用下面任一方式开启（⚠️ 有封号风险，见上方提示）：

**方式一：Magpie 界面（推荐）** — 打开 Kado 供应商页（或「插件 → 已安装 → magpie-kado」），在「插件选项」里打开「429 自动更换 safety_identifier（有封号风险）」并保存；保存后 Magpie 会自动重载插件。

**方式二：命令行** — 一行 JSON 设置插件选项：

```sh
magpie plugin options magpie-kado '{"rotateOn429": true}'
```

关闭：`magpie plugin options magpie-kado '{"rotateOn429": false}'`（或 `magpie plugin options magpie-kado off` 恢复默认）。

**方式三：直接编辑 `~/.config/magpie/plugins.json`** — 在该插件条目里加 `options`（`options` 是 Magpie 传给插件的插件选项；保存后重载插件）：

```json
{
  "plugins": [
    { "spec": "magpie-kado@latest", "options": { "rotateOn429": true } }
  ]
}
```

旧版 Magpie（没有「插件选项」开关）可以用 `config` 里的供应商配置，同样生效：

```json
{
  "plugins": [{ "spec": "magpie-kado@latest" }],
  "config": {
    "provider": {
      "kado": { "rotateOn429": true }
    }
  }
}
```

开启后，插件在 429 时自动更换标识符并重试当前请求（最多 2 次，优先遵循 `Retry-After`，否则指数退避）。更换后的值只保存在内存里：重启后回到稳定值；若该值当天已用完，会自动再次更换。

标识符按账号的 Key 派生（SHA-256），所以同一个 Key 在哪台机器上都得到同一个稳定值，而不同账号互不干扰。上游只会看到哈希，看不到 Key。

## 模型与能力

| 项目 | 值 |
| --- | --- |
| 上下文窗口 | 1,048,576（1M，实测） |
| 单次输出上限 | 16,384 token（实测） |
| 输入模态 | 纯文本，不支持图片附件 |
| 工具调用 | 支持 |
| 流式 | 支持，思考内容在 `reasoning_content` |

模型走 Kado 的 OpenAI Chat Completions。Magpie 负责调用统计，以及其他客户端协议（Anthropic Messages、Responses、Gemini）的转换。

## 配置

插件没有必须手写的配置项。429 自动更换的开关用「插件选项」（`options`）设置；改 API 根地址或某个模型的声明在 `config` 里写，插件会保留你写的值：

```json
{
  "plugins": [
    {
      "spec": "magpie-kado@latest",
      "options": { "rotateOn429": false }
    }
  ],
  "config": {
    "provider": {
      "kado": { "api": "https://your-proxy.example/v1" }
    }
  }
}
```

## 已知限制

| 项目 | 限制 |
| --- | --- |
| 请求体 | 2 MiB（`2,097,152` 字节），超出返回 HTTP 413 |
| 非流式长输出 | 约 60 秒后可能被 Cloudflare 502 截断，建议使用流式 |
| 额度查询 | Kado 不提供剩余额度接口，用量卡片只显示规则，不显示剩余量 |

## 开发

```sh
git clone https://github.com/Phoeky/magpie-kado.git
cd magpie-kado
npm test                 # 单元测试（node --test）
magpie plugin add .      # 把当前目录装进 Magpie 调试
```

在 Magpie 里改动生效：应用内把插件关掉再打开；终端里每条 `magpie` 命令都会重新加载目录。

## License

[MIT](./LICENSE)
