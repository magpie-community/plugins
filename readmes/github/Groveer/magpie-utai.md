# magpie-utai

UT 账号（`https://ai.uniontech.com`）的 magpie 供应商插件。

一个账户 = 服务上的一个 UT 路径，各带自己的 API Key：

```
https://ai.uniontech.com/UT000001/v1    ← 账户 UT000001 的 Key
https://ai.uniontech.com/UT000002/v1    ← 账户 UT000002 的 Key
```

magpie 可以同时保存任意多个账户，每个账户的请求都发到它自己的地址、带它自己的
Key；每个地址会**自动扫描可用端点**，因此模型列表里只出现这个账户真的能调的模型。

## 安装

```sh
magpie plugin add ./magpie-deepin     # 本地目录
magpie plugin add magpie-utai         # 或已发布到 npm 时
```

装好后在 magpie 的供应商里选 **UT 账号平台** 登录。

## 登录一个账户

| 提示 | 填什么 |
| --- | --- |
| UT 账号或账户地址 | `UT000001`，或完整地址 `https://ai.uniontech.com/UT000001/v1` |
| 这个账户的 API Key | 该账户的 Key |

只填 `UT000001` 时地址按默认域名拼成 `https://ai.uniontech.com/UT000001/v1`。
登录时会先读一次模型列表做校验：Key 不对就直接说“API Key 无效或已停用”，不会
留下一个用不了的账户。

再登录一次就是再加一个账户；同一个账号地址（同一台主机上）会合并为一个账户，
不会重复。

## 批量导入账户

登录界面里的“导入”可以选一个文本文件，每行一个账户，Key 在前在后都行：

```
UT000001,sk-xxxxxxxxxxxxxxxx
sk-yyyyyyyyyyyyyyyy UT000002
UT000003	sk-zzzzzzzzzzzzzzzz
UT000004,sk-wwwwwwwwwwwwwwww,https://ai.uniontech.com/UT000004/v1
# 井号开头是注释，空行跳过
```

也支持 JSON：

```json
[
  { "account": "UT000001", "key": "sk-xxxxxxxxxxxxxxxx" },
  { "url": "https://ai.uniontech.com/UT000002/v1", "apiKey": "sk-yyyyyyyyyyyyyyyy" }
]
```

```json
{ "UT000001": "sk-xxxxxxxxxxxxxxxx", "UT000002": "sk-yyyyyyyyyyyyyyyy" }
```

导入时会逐个账户读一次模型列表校验，成功的留下，失败的报“第几行、什么原因”，
提示里不会出现完整的 Key。一次最多处理 100 条。

## 端点扫描

装好后每个地址会被读一次（结果缓存 10 分钟）：

| 端点 | 探测方式 |
| --- | --- |
| 模型列表 `/models` | `GET`，模型列表就来自这里 |
| 对话 `/chat/completions` | `POST` 一个最小请求 |
| Responses `/responses` | 同上 |
| 向量 `/embeddings` | 同上 |
| 重排 `/rerank` | 同上 |
| 图像 `/images/generations` | 同上 |
| 语音合成 `/audio/speech` | 同上 |
| 语音识别 `/audio/transcriptions` | 同上 |
| 内容审核 `/moderations` | 同上 |

探测用的 body 是“必然不合法”的最小请求，所以**不会真的产生一次调用**：端点存在
时会用自己的校验拒绝（400/415/422 之类），路径不存在则是 404/405。据此把每个
端点记成 ✓ 存在、✗ 不存在、? 说不准（5xx、超时等）。

扫描结果**不进用量页面**——它不是用量，服务也从没报过任何额度数字。想看的话，
点账户卡片上的动作 **重新扫描端点**：它立刻重扫（不等 10 分钟缓存），结果以一行
文字回报，例如：

```
对话 ✓ · Responses ✗ · 向量 ✓ · 重排 ✗ · 图像 ✓ · 语音合成 ✓ · 语音识别 ✓ · 内容审核 ?
```

## 两个开关（供应商设置里）

| 开关 | 默认 | 作用 |
| --- | --- | --- |
| 扫描可用端点 | 开 | 关掉后只读 `/models`，不探测端点，也就无从过滤 |
| 隐藏端点不支持的模型 | 开 | 端点扫描说不存在的模型不列出（例如没有 `/embeddings` 就不列向量模型） |

两个开关都会改变模型列表，所以改动后 magpie 会重新列出该账户的模型。

## 模型与请求

- 模型条目用 OpenAI 兼容的 `@ai-sdk/openai-compatible`，`api.url` 是**该账户的
  地址**，因此同一个供应商下不同账户的请求互不串门。
- 模型按 id/类型分类成对话、向量、重排、图像、语音合成、语音识别，能力位
  （是否支持图片输入、工具调用、推理等）随之给出；上下文窗口和最大输出取自
  模型列表里的 `context_length`、`max_output_tokens` 等字段。
- 每个请求都由插件亲手加上 `Authorization: Bearer <该账户的 Key>`；服务用 401/403
  拒绝时，响应会带上 `X-Magpie-Sign-In: expired`，magpie 会把该账户标成需要重新登录。

## 说明与边界

- 服务没有公开的用量/余额接口，所以卡片上没有任何额度、套餐或百分比数字：只显示
  账户地址和该账户的 Key 是否还能用（读一次 `/models`，被拒就提示重新登录），
  外加 **重新扫描端点** 这个动作。端点扫描的结果只在动作回报里出现。
- 地址必须是 `http(s)://`，不接受带查询参数或用户名密码的地址；自定义主机的账户
  以 `UT000001@主机` 区分，同名账号在不同主机上算两个账户。
- 只做了 OpenAI 风格的端点；如果服务另有关账路径不在上表里，扫描不会知道它。

## 开发

```sh
node --test test/*.test.mjs
```

测试全部对着本地 loopback 的假服务跑（`test/mock.mjs`），不需要真实 Key。

源码分工：

| 文件 | 内容 |
| --- | --- |
| `src/index.mjs` | 插件本体：登录、导入、loader、卡片、动作、模型钩子、两个开关 |
| `src/base.mjs` | 账户与地址的解析（UT 账号 ⇄ 地址）、保存到账户里的元数据 |
| `src/http.mjs` | 请求（超时、64 KiB 截断、错误措辞、Key 脱敏） |
| `src/scan.mjs` | 模型列表 + 端点探测、10 分钟缓存、读数的文字描述 |
| `src/models.mjs` | 模型分类、能力位、magpie 的模型条目 |
| `src/accounts.mjs` | 批量导入文件的解析（文本与 JSON） |
