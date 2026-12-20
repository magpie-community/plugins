# 腾讯 Marvis · magpie 供应商插件

把腾讯 Marvis 的免费模型接进 [magpie](https://usemagpie.ai)。不用 API key，用你的 QQ 或微信登录。

本仓库基于 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis) 修复 4100404。上游已停更，本仓库继续跟进。安装前必须准备一枚真设备指纹，见下方「设备指纹」。

这是非官方插件。Marvis 是腾讯的产品，本插件只是把它自己的模型网关接到 magpie 上，与腾讯无关。

## 它能给你什么

免费个人账号每天 1000 万计费 token。缓存读取免费，输入和输出各打五折，实际可用量约 2000 万到 5000 万 token。

| 能力 | 说明 |
| --- | --- |
| 模型 | 5 个免费账号可用模型。DeepSeek V4.1 Flash（主路由 + 防降级路由，都能识图）、DeepSeek V4 Flash、Hy3、HY-Vision 2.0 instruct |
| 流式 | SSE 逐 token |
| 思考 | `reasoning_content` 可见 |
| 工具调用 | 完整 function calling |
| 系统提示词 | 可替换首行 |

付费套餐模型（Claude Sonnet 4.6、Claude Opus 4.6、GPT-5.4）已从默认清单隐藏。免费账号调用它们会返回 4130001「无效模型id」。有套餐的用户可以在 magpie 里自行添加对应槽位。

## 装

```bash
magpie plugin add github:xuanyi883-sudo/magpie-marvis
```

装完在 magpie 里打开 **供应商 → 添加 → 腾讯 Marvis**，选登录方式：

- **QQ 登录** 或 **微信登录**：打开隔离浏览器窗口，授权完自动关闭。
- **从本机 Marvis 导入**：要求本机装了 Marvis 客户端并且登录过。
- **QQ / 微信登录（粘贴回调地址）**：用于没有浏览器或显示器的环境。在自己的浏览器里打开授权页，登录完把地址栏那条 `…marvis_oauth?...` 整条粘贴回 magpie。

## 设备指纹

**这一步是必需的。** 上游在 2026-11-18 加了 uskey 门禁。uskey 必须按每次请求现签，并且带一枚真的 qimei36。随机串一律返回 4100404。

插件已经实现了按请求现签 uskey。你要做的是准备一枚真 qimei36。本机没有 Marvis 客户端时，用 [Marvis-proxy-public](https://github.com/yy158358/Marvis-proxy-public) 的脚本申请：

```sh
python3 tools/qimei36_gen.py
```

脚本会打印一枚 36 位十六进制字符串。把它写到本机配置：

```json
// ~/.config/magpie-trae/marvis-qimei.json
{ "qimei36": "申请到的指纹" }
```

不要提交这个文件。每一枚指纹只给一台机器用。多处同时使用同一枚会被上游一起拒绝。

不配这个文件，或者格式不对，插件会退回按账号派生的合成值。合成值过不了门禁，仍然返回 4100404。

插件不用安装 Marvis 客户端，也不用任何 Windows DLL。可选：把 4 个原生文件放进插件目录的 `native/`，插件会优先用它们现签。这些文件不随本仓库分发。

## 计费 / 额度

计费公式：

```text
计费 token = 缓存读取 × 0 + （输入 + 输出）× 0.5
```

一次 10,000 token 的对话，如果缓存命中 6,000，实际扣 2,000 计费 token。

卡片上的数字来自 `POST /v3/marvis_get_wallet`：

| 字段 | 含义 |
| --- | --- |
| `total_tokens` | 总额度，计费 token |
| `used_tokens` | 已用，计费 token |
| `avail_tokens` | 上游给的可用额度 |
| `frozen_tokens` | 并发请求预扣，结算后释放 |

进度条用的是 `used_tokens / total_tokens`，所以数字越大表示用得越多。看剩余量以卡片文本里的 `X 可用 / 共 Y` 为准。

额度耗尽后上游返回 403。magpie 会按路由策略切到别的账号。

## 模型

| 显示名 | 实际模型 | 能力 |
| --- | --- | --- |
| deepseek-v4-1-flash-261017 | DeepSeek V4.1 Flash | 思考、工具、看图 |
| deepseek-v4-1-flash-261017-antidowngrade | DeepSeek V4.1 Flash 固定路由 | 思考、工具、看图，不受账号级改路由影响 |
| deepseek-v4-flash-ga-260731 | DeepSeek V4 Flash | 思考、工具 |
| hy3 | 上游实际路由到 hy4-flash | 思考、工具 |
| HY-Vision-2.0-instruct | HY-Vision 2.0 | 看图、OCR，不生图 |

后两个是腾讯自己的模型。`hy3` 的槽位名是三代，实测上游跑的是四代 flash。`HY-Vision-2.0-instruct` 是视觉理解模型，不支持工具调用，上下文 32,000。

## 首行改写

上游有时会拦 system 提示词的第一行。插件在供应商卡片里提供两个开关：

| 开关 | 默认 | 行为 |
| --- | --- | --- |
| 被上游拒绝时改写首行 | 开 | 403 时把首行换成你写的那句，重试一次 |
| 每个请求都改写首行 | 关 | 每个请求都换首行，打开时会先确认 |

设置写在一个 JSON 对象里：

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

填写位置是 magpie 的插件选项。开关点一下立刻保存，下一个请求就读到，不用重启。

换掉的只是 system 消息的第一行，第二行起原样。不要写任何 agent 产品名，那正是上游拦的东西。

## 检查账号是否被降级

auto 家族的槽位由服务端按账号路由。同一个槽位，不同账号可能得到不同模型。旧快照的名字不固定，别记名字，只看响应体里的 `model` 字段：

```bash
node scripts/probe-served-model.mjs
node scripts/probe-served-model.mjs --json
```

脚本绕开 magpie，直接用插件自己的请求头打上游，只读本机账号文件，不改配置。退出码 2 表示有账号被路由到别的快照。

被降级时用 `deepseek-v4-pro-external`，卡片上显示为 `deepseek-v4-1-flash-261017-antidowngrade`。它是固定映射，不受账号级改路由影响。

## 已知边界

- 非官方插件。Marvis 随时可能改协议。
- 登录态大约 30 天。插件会串行刷新 token。如果你在 Marvis 客户端里也登录同一个号，两边会互相打掉登录态。
- 模型网关 `/v1/chat/completions` 不需要 UAL 签名。那是 `/v3/*` 业务接口用的。把签名头加到模型网关会变成 401 登录态过期。
- 必须自己申请并配置真 qimei36。这是上游门禁，不是插件可选项。

## 开发

```bash
node scripts/check.mjs      # 合规检查
node --test                 # 语义测试
node tests/e2e-live.mjs     # 真实网关端到端，需要有效登录态
```

## 许可

MIT。详见 [LICENSE](./LICENSE)，归属说明见 [NOTICE.md](./NOTICE.md)。
