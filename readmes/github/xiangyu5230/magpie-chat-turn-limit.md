# magpie-chat-turn-limit

Magpie 100 轮自动压缩插件。

版本：**2.2.0** · [MIT 许可证](./LICENSE)

默认在同一 Codex 上下文窗口达到 **100 次普通模型请求**，或当前历史与新回复合计达到
**100 个原生模型输出项**时，向客户端发送上下文用量信号。两个条件任意一个达到即触发。
Codex 会在下一次普通模型采样之前执行原生压缩，然后在原聊天中继续任务。
工具跟进请求也算一次模型请求；一条回复中的多个 assistant 消息在请求计数中只计一次，
但每个助手消息、推理项、工具调用和条目引用分别纳入输出项保护。因此工具密集时会提前压缩。

连续正常请求会在下一次普通模型调用前压缩，最晚在第 100 次普通回复后发出信号。
若触发信号的回复已结束且用户没有继续输入，
默认在下次继续时压缩，不会单独后台启动 `/compact`。

## 安装

先安装 [Magpie](https://github.com/yetone/magpie)，并确保 `magpie` 命令可用，然后执行：

```sh
magpie plugin add github:xiangyu5230/magpie-chat-turn-limit
```

**默认对 ChatflowsAI、OmniAi、APIKEY、星驰启用 100 轮压缩保护。**
同一 Codex 上下文窗口达到 **100 次普通模型请求尝试**，或历史与当前成功回复累计达到 **100 个模型输出项**时，
插件发送压缩信号，Codex 在下一次普通模型采样前压缩并继续原聊天。工具密集时可能提前触发；100 轮不是 100 次用户发言。
服务商按下方列出的 ID 或完整 origin 匹配；其他地址或自定义范围可通过 `magpie plugin options` 配置。

插件需要同时加载请求计数 hook 和响应 middleware，请安装完整仓库，不要只添加单个 `.mjs` 文件：

- `package.json`：注册两个模块。
- `session-turn-limit.hooks.mjs`：Magpie 内置 Bun 执行的持久计数钩子。
- `session-turn-limit.middleware.mjs`：Magpie 网关内的响应信号与错误兼容处理。

安装后可检查注册状态：

```sh
magpie plugin list --json
```

无需 `npm install` 或单独启动后台服务。若之前安装过本地单文件版本，请先用
`magpie plugin rm <旧注册名或路径>` 移除旧注册，避免重复加载。以下命令使用包名
`magpie-chat-turn-limit`；如果你的 Magpie 版本显示了不同注册名，请使用 `plugin list` 列出的名称。

## 行为与计数

请求钩子按网关 key ID、thread ID 和 context window ID 分别计数。
默认保存在安装目录的 `state` 文件夹；文件名为 SHA-256，只保存版本号与次数，不保存会话正文。
原子写入和文件锁支持重启及并发。压缩完成后 Codex 推进 window ID，新窗口从 1 开始。

这里采用**请求尝试次数**作为保守计数：失败、取消和客户端重试不退回计数，同一窗口中经其他服务商的请求也计入。
Magpie 内部的服务商回退不会重新进入请求 hook，不单独计数。发生失败或混合路由时，成功回复次数可能少于 100。
压缩、prewarm、memory 请求不计数。

插件会自动校正旧会话：每次请求都按 `max(持久计数, 当前窗口历史回复组数) + 1` 记数，
补上首次安装、停用期间或计数遗漏的历史，不会每次重复累加相同历史。连续的助手消息、推理和并行工具调用合为一组，
遇到用户输入或工具结果再分组。标准 Codex 摘要及原生 compaction 项划分历史窗口，不将摘要之前的回复组重新计入。
历史只能估算，无法恢复所有失败请求或没有输入边界的独立模型采样；已有持久计数不会因历史变短而降低。

输出项保护独立检查实际完整 input 和当前成功 response.output，包括摘要之前仍原生保留的条目。
这用于应对按历史模型项限制的服务商；输出项和 HTTP 请求次数并不等价。
插件只发送成功响应的压缩信号，不裁剪正文、不重新封装原文，也不更换会话 ID。
已经超过上游硬上限、连一次普通成功响应都无法取得的旧会话，仍需客户端压缩或可用的摘要路由；插件不能保证事后恢复。
缺少稳定 thread/session 和 window 标识的非 Codex 请求不启用轮数计数。

默认仅在实际回复的服务商命中以下任一 ID 或 origin 时发出压缩信号或转换错误：

| 服务商 | Provider ID（含兼容别名） | Provider origin |
| --- | --- | --- |
| ChatflowsAI | `chatflowsai` | `https://ai.chatflowsai.com` |
| OmniAi | `omniai` | `https://sub.omniai.cc` |
| APIKEY | `apikey`、`https-apikey-casa-v1` | `https://apikey.casa` |
| 星驰 | `xingchi`、`xingchiapi` | `https://xingchiapi.com` |

ID 是 Magpie 中的本地配置名，可以由用户自定义；表中的兼容别名不要求站点提供官方 preset。
origin 是协议与主机（及非默认端口）部分，不包含 `/v1` 路径。自定义 ID 仍可通过表中的 origin 命中。
不会因为名称或 URL 中包含 `apikey` 等片段就启用，也不默认匹配未列出的其他子域名。

路由组也适用，判断依据是最终尝试的服务商。压缩请求不改写，避免重复压缩或错误删除历史。
内部计数标记在请求发送上游前移除；请求历史、工具、模型和会话 ID 保持原样。

## 配置

默认配置如下。只改轮数时，使用 `{"turnLimit":100}` 即可：

```json
{
  "turnLimit": 100,
  "modelItemLimit": 100,
  "historyRecovery": true,
  "signalTokens": 1000000000,
  "providers": [
    "chatflowsai", "omniai", "apikey", "https-apikey-casa-v1",
    "xingchi", "xingchiapi"
  ],
  "origins": [
    "https://ai.chatflowsai.com", "https://sub.omniai.cc", "https://apikey.casa",
    "https://xingchiapi.com"
  ],
  "off": false
}
```

例如：

```powershell
magpie plugin options magpie-chat-turn-limit '{"turnLimit":100}'
```

例如只对另一家服务商生效，将 `my-provider-id` 替换为 Magpie 中实际配置的服务商 ID：

```powershell
magpie plugin options magpie-chat-turn-limit '{"providers":["my-provider-id"],"origins":[],"turnLimit":100}'
```

`providers` 和 `origins` 是完整值匹配列表，两者是“或”关系；显式空列表不匹配该项。
完全自定义范围时同时填写这两项。`stateDirectory` 可设置持久计数目录，迁移目录时应保留已有计数文件。
`turnLimit` 必须为正整数，默认 100。计数达到阈值后，在符合条件的成功响应中发送信号，并非在第 100 次请求发出前压缩。
`modelItemLimit` 默认跟随 `turnLimit`，可设为独立的正整数；设为 `0` 仅关闭输出项保护。
`historyRecovery: false` 仅关闭历史补算，已有计数仍继续增长。默认两项保护均启用。
若希望仅按请求次数触发，可设置 `{"turnLimit":100,"modelItemLimit":0}`。
升级不会覆盖用户显式保存的旧选项；若之前设置过 90 或限定单个站点，需要相应更新这些选项。

自动压缩通过成功响应的 `usage.total_tokens` 触发，默认信号值高于客户端压缩阈值。
**Codex 显示的 total token 总数会包含这一人工信号值，不能再用它判断真实用量。**
现有输入、输出、缓存 token 字段不改写；上游完全省略 usage 时补齐解析器需要的输入/输出零值。
Magpie 在响应 middleware 之前记录上游用量。插件没有额外发起模型调用；摘要请求由 Codex 正常发起。

## 错误兼容与压缩排除

保留旧版的保护：目标服务商 `session_turn_limit_exceeded` 转为 `context_length_exceeded`，
支持 HTTP JSON 与 SSE，保留原始诊断和 request ID。该错误转换本身不能保证恢复，自动压缩依靠前述成功回复信号。

以下压缩请求不会改写错误或成功用量：

- `/responses/compact` 路径；
- `client_metadata["x-codex-turn-metadata"]` 中 `request_kind: "compaction"` 或 `compaction` 对象；
- 兼容直接 metadata；
- 外层 metadata 或嵌套 turn metadata 使用 JSON 字符串的情况；
- 最后一个 user input 以 Codex 标准 `CONTEXT CHECKPOINT COMPACTION` 提示语开头。

仅出现在请求头的压缩标记及没有 metadata 的自定义压缩提示，不能可靠识别。
仍需客户端启用自动压缩并由服务商接受摘要请求。

## 停用

```powershell
magpie plugin off magpie-chat-turn-limit
magpie plugin rm magpie-chat-turn-limit
```

只需临时停用时执行第一条；第二条移除注册。保留 `state` 可在重新启用时延续计数。

## 验证

单元测试仅需现代 Node.js（建议 22 或更新版本），无第三方 npm 依赖：

```sh
git clone https://github.com/xiangyu5230/magpie-chat-turn-limit.git
cd magpie-chat-turn-limit
npm test
```

`npm test` 覆盖 99/100 边界、持久化、并发、历史补算、模型输出项、
压缩排除、服务商范围、错误兼容及原文保持。

隔离网关测试还需要 Magpie；端到端测试另需 Python 3 和通过 npm 安装的 Codex CLI。
测试会在临时目录启动独立 Magpie/Codex 并连接 localhost 模拟上游，不使用现有服务商账号，
不会调用真实远程模型。已验证的环境为 Windows、Magpie 0.1.5691、Codex CLI 0.173.0。

如果 Magpie 和 Codex CLI 已可通过 PATH 找到，可直接运行；否则先设置实际可执行文件路径：

```powershell
# 仅在无法自动找到时需要，替换为你自己的安装路径：
$env:MAGPIE_TEST_BINARY = 'C:\path\to\magpie.exe'
$env:CODEX_TEST_CLI = 'C:\path\to\node_modules\@openai\codex\bin\codex.js'

npm run test:gateway
npm run test:codex -- --scenario fresh
npm run test:codex -- --scenario history-takeover
npm run test:codex -- --scenario model-items
```

网关测试覆盖 HTTP/SSE 错误兼容，并对 ChatflowsAI、OmniAi、APIKEY、星驰分别验证 99/100 边界。
三个 Codex 场景使用 ChatflowsAI 兼容 ID 和 localhost 上游，分别检查：

- `fresh`：第 100 次普通回复发出信号，第 101 次上游请求原生压缩，随后继续成功。
- `history-takeover`：前 99 次未安装插件，安装后补算历史并在边界触发压缩。
- `model-items`：将输出项阈值设为 10，每次回复两个助手项，第 5 次回复触发压缩信号。

三个场景均检查同一线程继续、压缩不增加计数、新窗口从 1 开始、记忆标记保留及无立即重复压缩。
可以追加 `--output test-results/fresh.json` 保存含源码 SHA-256 的本地报告；报告目录已从 Git 排除。

## 许可证

[MIT](./LICENSE)。

## 接口依据


- [Magpie middleware](https://github.com/yetone/magpie/blob/main/docs/subsystems/gateway-middleware.md)
- [Magpie 异步请求 hooks](https://github.com/yetone/magpie/blob/main/docs/subsystems/gateway-request-hooks.md)
- [Codex 压缩实现](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact.rs)
