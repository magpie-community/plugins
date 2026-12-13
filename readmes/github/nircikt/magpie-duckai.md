# magpie-duckai

把 [Duck.ai](https://duck.ai)（DuckDuckGo AI Chat）接进 magpie 的供应商插件。

## 功能

- **免登录匿名通道**：6 个免费对话模型 + 1 个生图模型（宿主模型列表里共 7 条；GPT-6 Luna、GPT-5.4 mini、Claude Haiku 5.5、Mistral Small 4、gpt-oss 120B、Gemma 4 31B），不用注册、不用 API key。
- **订阅账号登录**：粘贴 Duck.ai 的 access token（可选附 refresh cookie 自动续期），解锁 Plus/Pro 付费模型（GPT-6.1 Terra、Claude Sonnet 5.5、GPT-6.2 Sol、Claude Opus 5.5）。
- **多匿名账号**：重复启用可创建多个匿名账号，配合不同代理分散出口额度。
- **流式与非流式对话**：OpenAI 兼容 `chat.completion` / `chat.completion.chunk`，带 usage 估算。
- **联网搜索**：透传 duck.ai 的 WebSearch 工具（`web_search: true` 或 tools 里带 `web_search`）。
- **思考档位**：`reasoning_effort`（none / low / medium）按模型能力自动夹取，不支持的档位不发。思考轨如实回传：上游 `role:"reasoning"` 的增量摘要聚合进 `reasoning_content`（流式逐帧下发、非流式给完整摘要），不再被静默丢弃；流式与非流式同源——整段思考只有末尾完整摘要、没有有效增量时，流式也补发摘要，不会一路 200 一路误报 502「空回答」。
- **图像生成**：`POST /v1/images/generations`，一次一张，返回 base64（回包 `data[].size` 是按图片字节头实测的真实像素，当前上游实测 1254×1254 JPEG）。上游不接受尺寸参数：`size` 只允许省略或 `auto`，传具体尺寸会明确 400。`prompt` 与对话同一套输入预算：超过 19000 字符自动夹取（保头保尾、带省略标记），不再撞上游 `ERR_INPUT_LIMIT`。`model` 可省略，前缀归一化与对话一致（`duckai/`、`duck.ai/`、`duckduckgo/` 大小写不敏感都剥）。
- **动态模型目录**：启动后自动读取上游 `/duckchat/v1/models`，读不到时回退内置静态表。`GET /v1/models` 列表与 `GET /v1/models/{id}` 单模型查询（OpenAI `models.retrieve`）都实现：已知模型回 200 model 对象，未知回 404 `model_not_found`（id 带 `duckai/` 前缀或裸 id 均可）。
- **额度与活动权益**：账号卡片显示订阅计划、付费模型解锁数、官方额度窗口（6 小时 / 日 / 周 / 月）与活动赠送余额；匿名账号显示免费额度说明（每日 00:00 UTC 重置）。
- **每日签到**：`auth.checkin` 钩子——每天确认当日额度已刷新并记录连续天数，结果直接显示在用量页账号卡片上（自动：设置 → 用量 → 插件 → Daily check-in）。
- **卡片操作**：打开 Duck.ai、订阅与活动页、刷新模型目录。
- **自动抗风控**：内置 x-vqd 滚动挑战求解（jsdom 执行上游下发脚本）+ Chrome TLS/H2 指纹传输（curl_cffi 持久 worker，进程内 Session 复用连接，每请求省 ~0.9–3.4s）；挑战链按出口隔离；遇到 418 挑战失败自动换新挑战重试一次；429/地区限制/出口风控给出明确错误指引；额度耗尽 fail-fast 换号不空转。
- **交互式组件如实归因**：天气/位置类问句（「今天天气如何」「我附近有什么餐厅」）上游会回 `location-permission-prompt` 交互组件索要位置权限、不给正文。本文本通道无法渲染该组件，回 `422` 并提示「在问题里直接写明地点」（实测「北京今天天气如何」即正常作答），不再误报成「空回答 / IP 风控 / 换代理」。

## 前置依赖

对话通道需要两个运行时组件（登录、额度、签到、模型目录不需要）：

```bash
# 1. python 3.9+ 且装了 curl_cffi（提供 Chrome 指纹）
pip install curl_cffi
```

插件会自动探测 `py -3` / `python` / `python3` 和 Windows 常见安装目录；也可以在插件选项里指定：

```json
{ "python": "C:\\Python312\\python.exe", "proxy": "http://127.0.0.1:7897" }
```

`proxy` 留空时按环境变量 `HTTPS_PROXY` / `HTTP_PROXY` 走。没有可用解释器时，对话请求会返回明确错误提示，其余功能不受影响。

## 安装

```bash
magpie plugin add github:nircikt/magpie-duckai
```

然后在供应商列表里选 Duck.ai：

- 免费模型：点「免登录 · 直接启用」。
- 付费模型：点「订阅账号 · Token 登录」，粘贴 access token（登录 duck.ai 后 DevTools → Network 里任意 `/duckchat/v1/` 请求的 `Authorization: Bearer`，复制 JWT 部分）；填 `ddg_auth_refresh_token` cookie 可自动续期，不用每 4 小时重登。

## 模型

| 模型 | 通道 | 思考档位 | 联网 |
|---|---|---|---|
| GPT-6 Luna | 匿名 / 订阅 | none · low | ✅ |
| GPT-5.4 mini | 匿名 / 订阅 | none · low · medium | ✅ |
| Claude Haiku 5.5 | 匿名 / 订阅 | none · low | ✅ |
| Mistral Small 4 | 匿名 / 订阅 | — | — |
| gpt-oss 120B | 匿名 / 订阅 | low | — |
| Gemma 4 31B | 匿名 / 订阅 | none · low | ✅ |
| GPT-6.1 Terra | Plus / Pro | none · low · medium | ✅ |
| Claude Sonnet 5.5 | Plus / Pro | none · low | ✅ |
| GPT-6.2 Sol | Pro | none · low · medium | ✅ |
| Claude Opus 5.5 | Pro | none · low · medium | ✅ |
| GPT Image 2.5（生图） | 匿名 / 订阅 | — | — |

目录会跟随上游动态更新，模型名以实际返回为准。

> **关于看图 / PDF**：上游模型在 duck.ai 网页里支持图片与 PDF 上传，但本插件的对话通道目前只转发文本——inline base64 图片实测被上游拒（400），也没有可用的独立上传端点。因此模型能力诚实声明为不支持图片/PDF 输入（`attachment:false`），不会虚假宣称「能看图」。生图（输出图片）走 `/v1/images/generations`，正常可用。

## 每日签到说明

Duck.ai 的免费/订阅额度在 **UTC 0 点**重置。插件的「签到」= 每天探活上游状态、确认当日额度已刷新，并累计连续天数；上游没有独立的签到发放接口，所以第一次与当天再点都返回 `done`（不虚报 `claimed`），上游 429 时返回 `failed` 并标记重试时间。签到结果展示在用量页，不做任何绕过验证的操作。

## 请求参数

上游 `/duckchat/v1/chat` 只认「消息数组 + 模型 + 思考档 + 联网开关」，OpenAI 那套采样旋钮它一个都没有。插件的处理是**诚实忽略**而不是假装生效：

| 参数 | 处理 |
| --- | --- |
| `model` | 生效；未知模型 404（不打上游），可用列表在错误文案里给出 |
| `messages` | 生效；按 4 字符/token 折算进 15000 token 上下文窗口，超窗从**头部**丢轮次（丢了多少会在回包里给截断信号） |
| `stream` / `stream_options.include_usage` | 生效；`include_usage` 默认开，显式传 `false` 才不发 usage 帧 |
| `reasoning_effort` | 生效；按模型能力夹取，不支持的档位不发给上游 |
| `max_tokens` / `stop` / `temperature` / `top_p` / `frequency_penalty` / `presence_penalty` / `n` / `logprobs` | **上游不支持，收到即忽略**（不会报错，也不会假装生效）。需要限长请自己在提示词里写 |
| `tools` / `tool_choice` | 上游不支持函数调用；模型表里 `tool_call`/`toolcall` 均为 false，宿主据此不下发工具 |
| 生图 `size` | 只接受 `auto`（或省略）；上游自己决定尺寸，回包里给出**实测**宽高（解 base64 头得到，不编造） |
## 自检

```bash
# 这两个命令要一份完整克隆：npm 包按 files 字段只发运行期文件，
# 装出来的包里没有 tests/ 与 scripts/（在 node_modules 里跑 npm test 会找不到用例）。
npm test            # 311 个离线单测（走 scripts/test.mjs：先隔离宿主代理/出口变量再跑，
                    # 否则设了 HTTPS_PROXY 的机器上注入 fetchImpl 的用例会假红）
npm run check       # 75 项契约体检：manifest / 插件契约（config、auth、loader、cardActions）
                    # / 源码级不变量（指纹同源、控制标记、编码卫生）/ 密钥扫描 / 环境
```

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| 对话报「找不到可用的 python 解释器」 | 装 python3 并 `pip install curl_cffi`，或设置 `DUCKAI_PYTHON` |
| 对话报「curl_cffi 传输进程退出」 | curl_cffi 缺失或过旧：`pip install -U curl_cffi` |
| 连续 418 | 出口节点被风控：换一条代理线路；插件已自动处理单次挑战失败 |
| 429 | 当日/周额度用完：等 UTC 重置，或多个匿名账号+多代理分散 |
| 付费模型 404 | 未登录订阅 / token 过期：重新登录 |
| 地区限制（403） | 当前出口地区不可用：换线路 |

## License

MIT。挑战求解器 `src/challenge.mjs` 移植自 [duckai-cpa](https://github.com/LandmineHQ/duckai-cpa)（MIT），许可证见 [`LICENSES/duckai-cpa-LICENSE`](LICENSES/duckai-cpa-LICENSE)。

本项目与 DuckDuckGo 无隶属关系，是非官方的互操作层，仅供学习与个人使用。

