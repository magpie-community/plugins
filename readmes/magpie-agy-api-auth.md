# Antigravity for Magpie

**`agy` 只需要安装在运行对话命令的客户端电脑上；加载本插件的 Magpie 宿主或服务端不需要安装、启动 `agy`。** 在 Magpie 中添加本插件、登录 Google 账号并选择模型后，在客户端使用 `agy` 开始对话。插件由 Magpie 加载，直接请求 Google Code Assist。

本插件为非官方社区软件，未获 Google、Antigravity/Google Code Assist 服务方或 Magpie 项目及其维护者认可或赞助。插件直接使用 Google Code Assist 接口；服务方可能限制第三方接入或暂停账号，使用者需自行评估风险。本插件不保证账号资格或服务可用性。

供应商图标使用 [Magpie Antigravity 图标](https://github.com/yetone/magpie/blob/main/site/public/icons/antigravity-color.svg)，由 Magpie 下载并缓存。图标版权与 MIT 许可见随包 `LICENSE`。

## 快速上手

1. 在用于对话的机器上安装 Antigravity CLI，并确认终端能找到 `agy`。
2. 在 Magpie 中添加插件：`magpie plugin add magpie-agy-api-auth`。
3. 在 Magpie 供应商列表中选择 **Antigravity (Code Assist API)**，用浏览器登录 Google。首次会显示内置模型；刷新模型列表后，可以使用账号实际提供的模型和思考档位。
4. 运行 `magpie agy <model>`，将 `<model>` 替换为从本插件选择的模型标识。然后打开一个新终端运行 `agy`。恢复原来的 `agy` 启动方式时运行 `magpie agy default`。

选择模型会修改 shell 启动文件，使 `agy` 通过 Magpie 网关运行。新终端才会加载修改；`magpie agy default` 会撤销这项设置。

### 从源码安装

在本机源码目录运行：

```sh
bun --no-env-file run build
magpie plugin add /absolute/path/to/plugin-source-directory
```

传入含 `package.json` 的目录，不要传单独的 `dist/index.js`。源码更新后，重新构建并重启 Magpie 宿主或网关。

## Magpie 非官方发现

源码仓库：[5iFish/magpie-agy-api-auth](https://github.com/5iFish/magpie-agy-api-auth)。公开 GitHub 仓库添加 `magpie-plugin` Topic 后，Magpie 可能会在 **发现 → 非官方** 中展示此插件。该栏目只表示自动发现，不代表 Magpie 社区审核、认可或推荐。

发现页在 npm 包的 `repository` 地址与 GitHub 仓库匹配时，会优先从 npm 安装；也可以直接运行 `magpie plugin add magpie-agy-api-auth`。无论通过哪种方式安装，上述账号风险均适用。

## 模型、额度和费用

日常打开模型列表时，插件读取本地缓存或内置模型，不会访问 Google。账号登录后，手动刷新列表可发现该账号的模型与思考档位；刷新失败后不会在后台自动重试。

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `auto-poll-usage` | 开 | 默认随 Magpie 额度读取与点击 `↻` 刷新图标实时查询额度（刷新频率由 Magpie 自身缓存与轮询间隔控制）。关闭时，额度卡片仅读本地缓存，并显示「刷新额度」按钮手动刷新；重置卡必须由用户主动兑换。 |
| `use-credits-fallback` | 关 | 允许符合条件的 Claude 模型在确认常规额度用尽且积分余额充足时，使用 Google One AI 积分重试一次。Gemini 不会自动触发付费重试。 |

推理、模型列表与额度查询默认均走 CCPA `v1internal`（与 CPA 默认一致；如需切换到 AICode `v1alpha`，可按 CPA 约定设置环境变量 `USE_AICODE=true`）。开启 `use-credits-fallback` 时会自动补充查询 AICode 积分余额。非图片 Gemini 模型支持 Google Search 联网搜索，插件同时注册了免 API Key 的 **Antigravity (Google Search)** 搜索服务（复用已登录账号与供应商代理）。插件默认不额外增加冷却限制（`pollCooldownMinutes: 0`），点击供应商或用量卡片的 `↻` 图标即强制刷新；如需限制插件自身最短查询间隔，可通过 `AGY_CPA_POLL_COOLDOWN_MINUTES`（分钟）配置。

## OAuth 登录配置

包内包含默认 OAuth client ID 和 client secret，默认即可登录。如需使用其他 OAuth client，可在**启动 Magpie 的进程环境**中设置：

- `AGY_CPA_OAUTH_CLIENT_ID`
- `AGY_CPA_OAUTH_CLIENT_SECRET`

环境变量覆盖包内默认值。不要把真实 OAuth access token 或 refresh token 放进插件配置、源码、shell 命令、日志或辅助状态文件。用户账号凭据由 Magpie 的凭据存储管理；插件辅助状态仅保存模型、额度和账号停止状态等必要数据。

登录方式包括 PKCE 浏览器登录和 OAuth JSON 导入。导入时需要 refresh token；插件会验证账号身份和项目资格，不会直接信任 JSON 中的账号或套餐信息。

## 账号保护

检测到可信的账号或服务暂停信息后，插件会保存停止状态，阻止后续推理、额度查询、模型刷新和重置操作。普通权限或模型访问错误只会终止当前请求，不会自动永久停用账号。

**Resume account** 操作会清除本插件本地记录的停止状态，但不会向服务端验证访问是否恢复。请先确认上游限制已解除，再手动恢复。

重置卡不会自动兑换。积分兜底默认关闭；开启后，符合条件的 Claude 模型在常规额度用尽时可能自动使用积分重试一次。发起付费重试前，插件会重新检查开关、账号、额度和模型状态。

## 宿主与许可证

插件兼容支持账号锁的新版本 Magpie，以及提供按账号凭据读取接口的旧版本。旧宿主下，请勿让多个 Magpie 进程同时使用同一凭据库。

本插件的 agy 模块源自 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)（MIT License），在此感谢原作者 Luis Pater、Router-For.ME 社区及所有贡献者。

本项目采用 MIT License。随包 `LICENSE` 保留所使用第三方 MIT 软件的版权及授权声明。

## 本地测试

```sh
bun --no-env-file run build
bun --no-env-file test
```

测试使用合成凭据、注入的请求函数或 loopback 服务，不会登录真实 Google 账号，也不会消耗真实额度。

## CLIProxyAPI v8.1.40 适配记录

当前修复版为 `0.1.10`。除适配 CLIProxyAPI v8.1.40 外，模型用量窗现在会向 Magpie 主仓传递池成员识别字段，让宿主可按本机请求记录估算整窗 token 和价格。适配基线为本机 CLIProxyAPI v8.1.40（tag commit `d7cf8b619c3f817540e4b9ec5761bf1eec1cf7b2`）。默认 Hub `User-Agent` 与其回退值逐字一致：`antigravity/hub/2.40.0 (aidev_client; os_type=darwin; arch=arm64; cl=1042482837)`。依赖注入提供的安全自定义 User-Agent 仍按既有优先级生效，控制字符值回退到默认值。

本次按 v8.1.40 的 Google 出站行为核对 URL、query、headers、JSON 字段和回放/重试规则，适配范围仍限于 Magpie 插件出站契约。

- Claude 历史工具调用和结果按轮次配对，只补缺失的 ID，保留已有非空字符串。生成、流式和计数共用同一套规则。
- 手动刷新后，Gemini 家族可从账号目录中的可用变体生成。请求中的 `thinkingLevel` 优先于宿主档位。合成家族缺少匹配档位时，依次选择 `high`、`medium`、`xhigh`、`low`、`max`、`minimal`、`tiered`。旧 ID 和有效别名通过 `former` 保留。目录中明确禁用的搜索能力在刷新、缓存和请求中均受约束。
- 处理 Gemini `generationConfig.imageConfig`、图片 MIME 类型和 SSE 错误帧。已开始的流保留原 HTTP 状态，错误码在事件内传递。默认 Hub UA 格式和回退值与 CLIProxyAPI v8.1.40 一致，并用于生成、流式、计数、模型发现、额度查询、loadCodeAssist 和带 scope 的 AICode token 刷新。普通 OAuth refresh-token 请求按 v8.1.40 的实现留空 UA，由 HTTP transport 提供默认值。CLIProxyAPI 还会尝试动态获取更新版本；插件仅使用 2.40.0 / CL 1042482837 回退值。格式一致不保证线上一定接受，也不构成账号安全保证。生成请求的 CCPA body 中，`userAgent` 为协议值 `antigravity`；计数请求按协议不包含该字段。Bun fetch 在 loopback parity fixture 中仍会自动加入 `Accept: */*` 等传输层默认头；CPA 的 Go client 不主动发送该头，插件无法通过 `Request` 完全控制 Bun 的默认传输头，测试将其与协议头分开记录。

- 默认浏览器登录使用 Unified OAuth client，并显式请求 CPA 的六项 scope。若授权码交换被 Google 以 scope / organization policy refusal 拒绝，会重试不含 `aicode` 的五项业务 scope；成功但省略 scope 的 Unified refresh 按 RFC 6749 §5.1 记录本次明确请求的 scope。保存 `oauth_client`、`scope`、`aicode_scope_granted` 和 `account_track` 元数据；旧凭据没有 Unified 标记时仍按原 OAuth client refresh，不重写其存储结构。
- Unified 推理的可信 Cloud Code `v1internal` 请求携带 `X-Aicode-Account-Track`，AICode 请求不携带该头。loadCodeAssist 的 discovery body 保持 `metadata.ideType=ANTIGRAVITY`、`mode=FULL_ELIGIBILITY_CHECK`；onboarding 使用经过校验的 Cloud Code endpoint，operation name 仍限制在 `operations/...` 路径。账号凭据仍由 Magpie 存储和账号锁管理，代理仍由宿主注入。
- Claude 5.6 structured-output schema 转成 systemInstruction 的 JSON 约束提示，并删除不兼容的 native schema 字段及强制工具模式。`systemInstruction` 仍由 JavaScript `JSON.stringify` 编码：值按 JSON 语义比较，回归测试同时确认 `<`、`>`、`&` 保持字面 wire 字节；没有为了模仿 Go writer 更换序列化器。
- Thought-signature replay 保留调用体/ID 的所有权校验，隔离 `toolCall` / `toolResponse` 上的 signature，并在相应工具类型 400 上清除当前 owner/session/model 的缓存。Gemini 每个连续 functionCall 组最多注入一个 skip sentinel；Claude 不接收 Gemini sentinel。
- Bun fetch 的传输层细节不能由插件完全控制：未显式设置 UA 的普通 OAuth token 请求会由运行时生成 `Bun/<version>`（loopback fixture 已验证），而 CPA Go `net/http` 会生成 Go transport UA；插件不伪造或另造传输 UA。对请求方法、URL、headers/body、手动重定向等应用层字段则以注入 fetch fixture 验证。自定义代理依然只由 Magpie host transport 注入。

授权沿用 Magpie 的账号锁和按需刷新。未引入代理服务器的后台调度、账号切换、跨账号签名复用或 OpenAI 图片接口。离线回归仅验证模拟响应及本地宿主契约，不代表真实服务已接受请求或账号具备相关权限。可将 `MAGPIE_SRC` 设为本地 Magpie 源码根目录，运行上述测试时一并加载其 `internal/plugin/host.js`。
