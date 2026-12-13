# 喜鹊星驰长任务压缩 · 双宿主公开实验版

**v0.2.0 · MIT · Juptu · npm 与 Magpie 社区插件目录发布准备中。** 仓库：[Juptu/xingchi-turn-compaction](https://github.com/Juptu/xingchi-turn-compaction)。这是社区实验项目，不是 xingchi·API站、DSH 或 Magpie 的官方插件、官方推荐或配额扩容工具。
发布到 npm 后，可使用 `magpie plugin add npm:magpie-turn-compaction` 安装；发布完成前请继续使用 GitHub 或本地路径安装。

GitHub 仓库的 `magpie-plugin` topic 只是**非官方 GitHub 插件发现**方式，不代表已进入 Magpie 官方推荐列表。npm 发布也不自动代表官方市场收录。

**针对 xingchi·API站的长任务场景**：为其 `session_turn_limit_exceeded` 会话轮数上限错误设计，通过模型摘要缩短发送给上游的历史。启用后的默认策略为 **95 次 assistant 回复触发、保留最近 12 次回复**；喜鹊入口默认关闭，须先完成显式配置。**不修改 API 站账号配额，不保证解除服务端轮数限制，也未验证真实星驰超过 100 轮。** 其他服务商的兼容性不作承诺。

同一个仓库提供两个**不同机制**的入口。编程、工具调用和长任务用户优先使用 **DSH 原生子包**，不要在同一路径叠加两层压缩。

| 入口 | 安装对象 | 压缩发生在哪里 | 历史是否持久化 |
| --- | --- | --- | --- |
| **DSH 原生插件** | [dsh 子包](dsh/package.json)，`@juptu/dsh-turn-compaction` | DSH 官方 compaction 引擎，在会话可见历史达到阈值前处理 | 摘要写入 DSH 会话事件/压缩记录；保留原始日志及工具配对 |
| **Magpie 请求 Hook** | [根包](package.json)，`magpie-turn-compaction` | 仅改写发给上游的、符合条件的 Chat Completions 请求；摘要可走直接 Chat 接口或通过本机喜鹊网关走 Responses API | **不写回客户端历史**；只使用会话隔离的有界内存 TTL 缓存，重启丢失 |

两者都通过模型生成摘要，**有损、增加调用费用，也可能失败**。缩短请求历史不等于改变账号额度或解除服务端限制，尤其**不保证解决星驰按服务端状态累计计数的轮数上限**。

## 1. DSH：编程与工具场景的首选

### 安装

1. 下载/克隆本仓库，保留目录结构。
2. 在 DSH 插件管理器中使用本地包/文件夹安装入口，选择克隆目录下的 **`dsh` 文件夹**，即包含 [DSH 清单](dsh/package.json) 的目录。**不要选择仓库根目录**：根包是 Magpie 包，不是 DSH bundle。
3. 检查包名为 `@juptu/dsh-turn-compaction`，阅读权限、版本兼容与摘要成本后再启用。当前声明兼容 DSH `>=0.2.2-rc.5 <0.3.0-0`，实际 runtime 验证版本为 `0.2.2-rc.5`。

本文不臆造 DSH 安装 CLI 命令。若使用本地链接安装，使用期间不要删除或移动克隆目录。已有本地安装不会被本仓库自动替换；也不要在旧包仍启用时重复启用新包。

### 默认策略与边界

- 默认在可见历史达到 **95 次 assistant 回复**时调用 DSH 原生压缩，保留最近 **12 次回复及完整工具配对**；阈值可配置。
- 默认只匹配 `provider: magpie / model: imported-3/gpt-6.1-sol` 和 `provider: xing / model: gpt-6.1-sol`，其他路由不处理。请根据真实 provider/model 配置 `routes`，不要把两者拼成一个字符串。
- 使用独立隔离组中的官方 `dsh-compaction-basic` 后端，`auto: false`、摘要输出上限 `16384` token；原有 token 压力压缩策略和根 compaction 服务不被覆盖。
- 明确的上游轮数错误在同一步最多尝试一次压缩重试；其他错误不会由本插件触发重试。超长历史分批处理，单批不超过 96 次旧回复。
- 预请求压缩失败、取消或没有真正减少会话可见历史时，**阻止该次过限请求**，不静默删除历史；错误恢复失败保留原错误。此行为不同于 Magpie Hook 的 fail-open。
- DSH 摘要服务由 DSH 原生 compaction 路径决定，不使用下节 Magpie 的独立摘要配置。请确认 DSH 自身的模型、费用和隐私设置。

详见 [DSH 子包说明](dsh/README.md)、[策略实现](dsh/policy.mjs) 和 [Cordis 配置](dsh/cordis.patch.yml)。

## 2. Magpie：完整、纯文本 Chat 与无状态 Responses 历史

### 安装与发现

根包是 Magpie Hook 包。Git 安装示例：

```sh
magpie plugin add github:Juptu/xingchi-turn-compaction
```

下载/克隆后也可使用本地仓库路径安装：

```sh
magpie plugin add ./xingchi-turn-compaction
```

Windows 请使用对应的实际本地路径。安装后按你的 Magpie 版本在插件配置中编辑 options。安装语法与最低宿主要求应以所用版本的 `magpie plugin add --help` 为准。

GitHub 仓库的 `magpie-plugin` topic 只是**非官方 GitHub 插件发现**方式，不代表已进入 Magpie 官方推荐列表。npm 发布也不自动代表官方市场收录。npm 发布后可使用 `magpie plugin add npm:magpie-turn-compaction` 安装。

### 默认关闭；启用须显式确认外发

默认 `enabled: false`。以下是 **options 内容示例**，不是完整宿主配置文件。直接服务仅支持 Chat Completions 摘要。需要使用喜鹊内已配置的 Responses 供应商时，使用专用 gateway key：

```json
{
  "enabled": true,
  "models": ["your-exact-chat-model-id"],
  "summaryBaseUrl": "https://api.your-direct-provider.example/v1",
  "summaryModel": "your-summary-model-id",
  "apiKeyEnv": "TURN_COMPACTION_SUMMARY_API_KEY",
  "directSummaryEndpoint": true,
  "gatewayTimeoutMs": 30000,
  "maxAssistantMessages": 95,
  "retainAssistantMessages": 12
}
```
```json
{
  "enabled": true,
  "models": ["imported-3/gpt-6.1-sol"],
  "summaryBaseUrl": "http://127.0.0.1:3425/v1",
  "summaryModel": "imported-3/gpt-6.1-sol",
  "apiKeyEnv": "MAGPIE_SUMMARY_GATEWAY_KEY",
  "directSummaryEndpoint": false,
  "summaryProtocol": "responses",
  "magpieGateway": true,
  "gatewayTimeoutMs": 30000,
  "maxAssistantMessages": 95,
  "retainAssistantMessages": 12
}
```
该模式要求在 Magpie 创建仅限 `imported-3/gpt-6.1-sol` 的专用 gateway key，并通过环境变量 `MAGPIE_SUMMARY_GATEWAY_KEY` 提供。不要把 `imported-3` 的供应商 API key 复制给 Hook；Hook 不读取 Magpie 凭据库。Responses 摘要请求使用 `store:false`。摘要会发往星驰并产生隐私与费用影响。示例端口须与本机实际 Magpie listener 一致；本文示例 `3425` 已在当前机器观察到监听，但尚未验证 gateway key、插件宿主环境变量继承及端到端认证。

- `models` 必须是明确、非空的模型白名单，按请求的精确模型 ID 匹配；没有通配式自动覆盖。
直连 Chat 配置的说明如下：
- `summaryBaseUrl` 是 **HTTPS BaseURL，通常末尾为 `/v1`**，不是完整的 `/chat/completions` URL；插件自行追加 `/chat/completions`。不要放用户名、密码、查询参数或片段。
- `summaryModel`、`apiKeyEnv` 必须显式填写。你自行在 **Magpie 进程环境**设置该变量；插件只读取指定变量，**不读取登录文件、不自动查找或拿取宿主/第三方密钥**，也不提供真实密钥示例。
- `directSummaryEndpoint: true` 是对直接摘要服务的确认，不用于当前或远端 Magpie 网关。喜鹊网关模式须设置 `directSummaryEndpoint:false` 和 `magpieGateway:true`，仅允许 loopback URL 与本机标准网关端口 `3425`。不跟随重定向。
- 默认地址检查拒绝包含 loopback/私有 IP 在内的**所有 IP 字面量**（也包括公网 IP）、localhost 与看似本地域名；不跟随重定向。域名仍可能通过 DNS 指向私网，也可能实际是远端网关，**域名是否网关不能自动证明**；仍须你核实服务归属与网络目的地，不能把 URL 检查当作完整 SSRF 防护。
- `gatewayTimeoutMs` 接受 `27000..30000`，推荐 **30000 毫秒**。该值不是保证宿主真的给足 30 秒；Hook 内部采用 **25 秒截止**并组合 `ctx.signal` 取消，外层超时、断开或取消仍可能更早 **fail-open**。

### 首版支持范围：宁可透传，不猜结构

只处理 OpenAI 兼容 **Chat Completions** 或 **Responses** 的完整、纯文本历史：Chat 支持开头连续的 `system`/`developer` 后接 `user`/`assistant`；Responses 只支持 `input` 中仅含 `role`、纯字符串 `content` 的 `user`/`assistant` 消息数组。必须达到阈值且命中模型白名单。Responses 摘要提示单独通过 `instructions` 发送，历史数据通过 `input` 发送。

存在以下任意情况时，**整个请求原样透传，不部分裁剪、不发起摘要**：

- 历史消息中有 `tool_calls`、`function_call` 等工具/函数调用结构；`tool`/`function` 角色消息也不支持。请求顶层的 `tools`/`tool_choice` 声明不是工具调用历史，可以保留并原样传给上游；插件不改写这些声明。
- 多模态（包括内容数组、图片、音频、文件），或消息上 `role`/`content` 之外的未知字段。
- Responses 的 `previous_response_id`、`conversation`、对象/增量输入及其他未知字段；Chat 协议的 Responses 字段、非 Chat/Responses 协议，或未知/不完整结构。
- 配置不足、模型不在白名单、输入过大，或不能安全识别压缩范围。

不要靠删除工具字段强行绕过检查。编程代理应优先使用 DSH 入口。

### 缓存、失败与隐私

- 默认 95/12：首次摘要较旧的 83 次回复，保留最近 12 次及必要上下文；连续请求可复用相同历史前缀摘要，尾部仍可能保留超过 12 次回复，直到尾部再次达到阈值才滚动摘要，避免每轮付费。
- 仅在存在非空 `ctx.session` 时，按会话及调用身份、模型、摘要配置和历史前缀隔离缓存；**最多 32 条、TTL 30 分钟，纯内存，不落盘**。没有 session 时不跨请求复用；重启或过期后可能再次收费。缓存不能替代持久化会话历史。
- 额外限制包括最多 8 个进行中摘要、摘要输入不超过 256 KiB 且不超过 96 次旧 assistant 回复；冷启动已超出可处理范围的历史直接透传，不保证修复任意超长旧会话。
- 超时、取消、网络/服务失败、错误或不完整摘要均 **fail-open**：继续使用原请求，不擅自丢弃内容；因此上游原本会拒绝的请求仍可能失败。
- 摘要会将被压缩的历史文字发送给你配置的外部服务，可能包括代码、路径、商业信息、个人数据、以及先前摘要。**摘要外发有隐私风险、模型调用成本，而且会丢细节。** 请先确认授权、服务商政策与预算。
- 插件不记录请求内容、摘要或密钥；不写回客户端历史，不修改账号配额。宿主和服务商本身的日志策略不在本插件控制范围内。摘要被标为不可信历史数据，但这不构成完整的提示注入防护。

## 3. 开发与验证

无需生产服务或真实密钥的公开测试（Node.js 22/24）：

```sh
npm test
# 等价于：
node --test test/*.test.mjs dsh/test/policy.test.mjs
```

[CI](.github/workflows/test.yml) 在 Node.js 22、24 运行公开测试，**不运行依赖私有 DSH 安装的 runtime 测试**。

DSH 实际 runtime 验证需要本机已安装的 DSH，以及它的 `DSH_NODE_EXECUTABLE`（DSH 的 Node/Electron 可执行文件）和 `DSH_INSTALL_DIR`（DSH CLI 包目录）环境变量。不要把路径写进源码。在 DSH 工具环境中通常已有这些变量：

```powershell
pwsh -File ./dsh/test/electron.ps1
```

其他平台可在已正确设置两个变量的环境中执行：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" dsh/test/runtime.mjs
```

[Runtime 测试](dsh/test/runtime.mjs) 使用真实 Cordis、Session、projection、token meter 和 compaction 后端，只替换付费 LLM 摘要传输，验证 105 → 12 次回复、会话摘要事件及原根 compaction 服务未被覆盖。**不向外部服务发请求，也不证明真实服务商兼容性、磁盘重启恢复或上游轮数限制已解除。**

### Magpie 实际宿主验证

在 Windows 的 Magpie `0.1.6202`、Bun `1.4.2` 上运行了 [隔离宿主脚本](test/magpie-runtime.mjs)：实际加载根插件，默认关闭时 95 次回复原样；通过测试专用传输 wrapper 调用生产 `createHook`，将摘要请求接到本机模拟服务，验证 95 → 12 加摘要、system/保留尾部精确保留、工具声明不变、工具调用历史透传及摘要 HTTP 500 透传。该验证早于新增 gateway Responses 模式，不证明 gateway 嵌套请求或响应解析通过真实宿主。

此前脚本中的 `summaryDelayMs = 1200` 仅是模拟延迟参数；未保留可验证的通过断言，不能据此声称宿主 1 秒超时已被覆盖。当前公开测试覆盖 gateway Responses 请求构造及标准响应 JSON 解析，但未实际调用 Magpie 网关或真实星驰。

复现需 Windows 本机已安装 Magpie；按需设置 `MAGPIE_TEST_EXE` 后执行 `node test/magpie-runtime.mjs`。脚本使用独立 HOME/XDG/端口、假密钥、仅本地模拟上游，并清理自己启动的宿主。**没有验证真实外部 HTTPS 摘要服务、gateway key 创建/授权、真实星驰超过 100 轮，或其他版本/平台宿主兼容性。**

## 4. 发布状态与许可证

公开实验版 `0.1.3`；npm 未发布。安装、启用、发布和升级均需你主动执行；仓库不会修改你的 DSH 安装目录或现有本地插件。变更见 [CHANGELOG](CHANGELOG.md)，许可证见 [MIT License](LICENSE)。
