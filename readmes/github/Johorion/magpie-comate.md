<div align="center">

<img src="assets/icon.svg" width="112" alt="文心快码 Comate">

# 文心快码 Comate for magpie

### 百度文心快码的 Zulu agent 通道：公开模型 id 映射、OpenAI 兼容流式、积分卡片与搭子每日积分。

[![version](https://img.shields.io/badge/version-0.1.3-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-account_catalog-6ea8fe)](#模型目录)
[![channel](https://img.shields.io/badge/channel-Zulu%20agent-2f81f7)](#通道)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与百度 / 文心快码 Comate 没有隶属或合作关系。

把 [magpie](https://usemagpie.ai) 接到百度文心快码（Comate）：用 SaaS 的 Zulu agent 协议聊天，
模型目录走账号的 `/api/v2/api/models/available`，客户端身份 `CLIENT.pluginVersion = 4.13.0`。
登录后账号目录优先于随包的内置静态目录（`src/models.mjs`，按指纹合并 DeepSeek 重复行）；默认登录入口是
浏览器一键登录，自动带 Cookie 与积分。

## 通道

- 入口：Comate SaaS（`https://comate.baidu.com`）。插件把上游 host 伪装成虚拟 base
  `https://comate.baidu.com/magpie-comate/v1`，由插件自己的 `fetch` 拦截 `/models` 与
  `/chat/completions`；其它路径返回 `501 not_implemented`。
- 鉴权：License 就是凭据，没有 token 交换、没有签名。请求头带 `login-name` / `Uuap-login-name`、
  `X-Source: COMATE`、`plugin-version: zulucli-4.13.0`、`x-skip-fcnap: yes` 与桌面 Chrome UA
  （不发 `magpie/...`）；请求体带 `{ username, ide: "zulucli", ideVersion: "1.7.16", pluginVersion: "4.13.0" }`。
- 用到的端点：
  - `GET /api/key/valid/{license}` —— License 校验（`status: FORBIDDEN` 视为无效）。
  - `GET /api/v2/api/models/available` —— 账号可用模型目录（`type=ZULU&loopVersion=v2&zuluVersion=4.13.0&source=plugin`）。
  - `POST /api/aidevops/autocomate/rest/autowork/v2/{conversation,task,execute}` —— Zulu agent 的会话、任务与
    SSE 执行；另有 `…/autowork/v1/file/upload` 上传请求轮次中的图片。
  - `GET /api/user` —— 用百度网页 Cookie 换 License 与显示名（Cookie 登录用）。
  - `GET /api/user/agent/balance` —— 积分卡片（席位 / 增购 / 赠送 / 独立积分包四桶）。
- 对话：流式与非流式都支持；上游 SSE 事件翻译成 OpenAI `chat.completion(.chunk)`，响应 `model` 恒为请求的
  公开模型 id，`reasoning_content` 与 `reasoning` 双写，`stream_options.include_usage` 支持用量帧，末尾 `[DONE]`。
- 工具桥：默认用 XML 文本约定（`tool_call_call` 块，兼容多种常见写法）；选项 `mcp_tool_mode` 打开后把客户端
  工具暴露为虚拟 MCP 服务器 `client_tools`；Comate 内置 IDE 工具在提示里禁用，Comate 原生工具调用会映射回
  调用方的 `tool_calls`。一次请求内最多 3 轮原生 `execute`。
- 多轮会话复用：同一对话的后续请求按消息链哈希识别续轮，只发送新增消息与工具结果（内存缓存，TTL 30 分钟、
  最多 200 条）；复用任务失效且未产生输出时回退为新建会话并发送完整 transcript。
- 请求韧性与错误：首事件先预读（输出前失败走 HTTP 状态码）；流式错误帧带 `code` + `status` + 中文 `hint`；
  401 只用于登录失效，404 只用于模型不存在，不支持端点 `501`，超时落 `503/504`；所有错误文本经
  `src/redact.mjs` 脱敏。
- 超时与冷却：JSON 请求 30 秒；SSE 等待响应头 60 秒、空闲 300 秒；非流式总超时 600 秒。
  429 按 `Retry-After`（缺省 60 秒）、402 冷却 30 分钟、403 风控指数退避（30 秒起、封顶 10 分钟）——
  冷却期内本地回 `429 rate_limited` + `Retry-After`，不发上游。每账号 2 并发 / 全局 4 并发 / 起点间隔
  500ms + 抖动；`maxConcurrency: 2`。

## 模型目录

登录后 `provider.models` 拉账号的 `GET /api/v2/api/models/available`，目录缓存 10 分钟、last-good 60 分钟、
single-flight、失败不缓存；未登录或读取失败回退 `src/models.mjs` 的 `STATIC_MODELS_RAW` 内置静态目录。
下表列出内置静态目录按 `profileOf` / `modelEntry` 规则导出的公开条目；登录后以账号目录为准。

| 公开 id | 显示名 | 上下文 / tag | 倍率 | 看图 | 思考档 |
|---|---|---|---|---|---|
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | 1,000,000（1M，无 tag） | 0.3x | 是 | low / high / max（默认 max） |
| `ernie-5.5-flash-preview` | ERNIE 5.5 Flash Preview | 1,000,000（1M，无 tag） | 0.1x | 是 | 思考开（无档位） |
| `glm-4.7` | GLM-4.7 | 200,000（tag `200K`） | 0.5x | 否 | 思考开（无档位） |
| `glm-5-turbo` | GLM-5-Turbo | 200,000（tag `200K`） | 1x | 否 | 思考开（无档位） |
| `glm-5.1` | GLM-5.1 | 256,000（tag `256K`） | 1x | 否 | 思考开（无档位） |
| `glm-5.2` | GLM-5.2 | 1,000,000（1M，无 tag） | 1x | 否 | 思考开（无档位） |
| `glm-5.3` | GLM-5.3 | 1,000,000（1M，无 tag） | 1x | 否 | low / high / max（默认 max） |
| `glm-5.3-flash` | GLM-5.3-Flash | 1,000,000（1M，无 tag） | 0.3x | 是 | low / high / max（默认 max） |
| `glm-5.4` | GLM-5.4 | 1,000,000（1M，无 tag） | 1x | 是 | 思考开（无档位） |
| `glm-5v-turbo` | GLM-5v-Turbo | 200,000（tag `200K`） | 0.3x | 是 | 思考开（无档位） |
| `kimi-k3` | Kimi K3 | 1,000,000（1M，无 tag） | 1x | 是 | 思考开（无档位） |
| `kimi-k3.1-pro` | Kimi K3.1 Pro | 1,000,000（1M，无 tag） | 1x | 是 | 思考开（无档位） |
| `kimi-k2.6` | Kimi-K2.6 | 256,000（tag `256K`） | 1x | 是 | 思考开（无档位） |
| `minimax-m2.5` | MiniMax M2.5 | 200,000（tag `200K`） | 0.3x | 否 | 思考开（无档位） |
| `minimax-m3` | MiniMax M3 | 512,000（tag `512K`） | 0.3x | 是 | 思考开（无档位） |
| `minimax-m2.7` | MiniMax-M2.7 | 200,000（tag `200K`） | 0.3x | 否 | 思考开（无档位） |

- **DeepSeek 行去重**：Comate 上游写着 `Deepseek V4 Flash`、`Deepseek V4 Pro`、`Deepseek V4.1 Flash` 的目录行
  对应同一个真实底模，倍率却标 0.3x / 1x；上游按 token 计费，倍率标签不反映在扣费上（标 1x 的
  `deepseek-v4-pro` 与标 0.3x 的 `deepseek-v4.1-flash` 同价）。只保留倍率标签最低（0.3x）的 canonical 行
  `deepseek-v4.1-flash`（支持看图与思考档），公开 id/显示名映射为 `deepseek-v4.1-flash-1214` /
  `DeepSeek V4.1 Flash 1214`；`/v1/models`、响应 `model` 回显、usage `served` 同步对齐。`DROPPED_MODELS`
  把另外两个模型（`deepseek-v4-flash`、`deepseek-v4-pro`）从公开列表移除（不再解析）。上游换部署（hash 变）时，
  `VERIFIED_MODELS` 覆盖自动失效，回到上游名，需要重跑指纹。
- **上下文**：上游 `maxContextWindow` 单位是 K token（×1000）。`>= 1,000,000` 的模型统一写
  `limit.context = 1,000,000`（UI 显示 `1M`）且不写上下文 tag；不足 1M 的保留真实值并写
  `Math.round(context / 1000) + "K"` tag（如 `200K`、`256K`、`512K`），与原有 tag 合并为 `K值 · 原tag`，
  总长 ≤16 个 UTF-16 单元，按码点截断不拆代理对。输出上限上游未声明，**不写 `limit.output`**。
- **思考档**：内置静态目录中只有 `deepseek-v4.1-flash-1214`、`glm-5.3`、`glm-5.3-flash` 带
  `effortConfig.levels`（`low` / `high` / `max`，默认 `max`）并生成 `variants`；其余模型 `reasoning: true`
  但没有档位。`switchable` 为真时才发 `thinkingEnabled`，有 levels 时才发 `effort`。
- **公开 id 与 `api.id`**：上游 `modelId` 带部署后缀（如 `_<hash>`），只用于 `api.id` / `apiId` 与发给上游的
  `modelKey`；公开 id 默认由 `displayName` 做 slug（小写、空格转 `-`）生成，经指纹核对的条目由
  `VERIFIED_MODELS` 覆盖，重复时回退去后缀 `rawBase`，再冲突加 `-2`。请求可用公开 id、raw id 或去后缀
  rawBase 查找；响应 `model` 恒为公开 id。
- 目录里 `requestType === "COMATE_DEFAULT_MODE"` 的 `auto` 与禁用 / 不可用条目被 `filterUsable` 过滤，
  过滤为空才回退未过滤列表；`free` 固定 `false`，倍率来自上游 `ratio`，不从倍率反推免费；`cost` 全 0。

## 登录与续期

- **浏览器一键登录（推荐，自动带 Cookie 与积分）**：插件打开一个隔离的临时 Chromium 窗口（不碰日常浏览器
  数据），直接显示百度账号登录页
  （`https://login.bce.baidu.com/?redirect=https%3A%2F%2Fcomate.baidu.com%2Fzh%2Fuser`，不带 `from=oa_dumate`，
  页面没有百度搭子品牌，也不会跳到搭子站点）；一次扫码/登录由这个页面自己同时写好 `.baidu.com` 的 `BDUSS` 与
  `.bce.baidu.com` 的 `bce-sessionid` / `bce-login-accountid` / `bce-user-info`，然后回跳 `comate.baidu.com/zh/user`。
  插件等这两套 Cookie 都出现后用 `GET /api/user` 换出 License 并校验，把 License + 全部 Cookie 一起存进账号，
  然后**自动关闭窗口**。一次登录即同时具备聊天、积分卡片、搭子每日积分与风控心跳。
- 界面只提供浏览器一键登录入口，不提供粘贴 License、粘贴网页 Cookie、官网设备授权按钮；设备授权三步流程
  保留导出（见 `src/auth.mjs`）。
- **续期**：Comate 没有 refresh 端点；License 被重置、吊销或 Cookie 过期时，上游返回 401 / FORBIDDEN，
  插件标记账号登录失效并提示重新登录。登录态由 magpie 账号槽保管，仓库、日志与测试不保存明文凭据；
  账号显示名只用上游返回的显示名或 `"Comate"`，`uid` 是 License 的 SHA-256 前缀，不暴露 License。

## 额度与每日积分

- **积分卡片**：用百度 Cookie 读 `GET /api/user/agent/balance`，合并 `seatPoints` / `addonPoints` /
  `giftPoints` / `standalonePackPoints` 四桶成一个「积分」窗口（used / limit / 百分比 / 重置时间来自
  `seatPointsNextUpdate` 的北京时间），另给 `balance` 余额与 `plan`（`Comate · 席位 N 分/月`）。
  成功缓存 60 秒、失败缓存 5 秒；过期成功值先返回再后台单飞刷新。没有 Cookie（License-only）时卡片不请求
  上游、也不显示报错（空窗口）；Cookie 失效标 `signIn: "expired"`。
- **搭子每日积分（checkin 流水线）**：移植自 `magpie-dumate-plus`，复用同一份百度 Cookie，按序执行
  **新号福利 → 双端签到 → 零成本任务 → 抽奖 → 补抽**；单步失败不阻断后续步骤，全部走完才标记该号完成；
  任务只做零成本项，不消耗积分；遇到验证码如实报 `captcha`，不代解。`auto_tasks` 与 `auto_draw` 控制任务与
  抽奖是否顺手执行。
- **浏览器一键登录后自动可签到**：登录同时存入 License 与百度 Cookie（含 `bce-sessionid`）；只贴 License 的账号
  `auth.checkin` 不发任何请求，直接返回 `outcome: "ineligible", credit: 0` 并提示重新用浏览器一键登录。设备指纹
  默认按账号生成独立虚拟设备；`device_mode` 打开才用本机官方客户端同设备链。
- **风控心跳**：每次签到成功路径按 `risk_beacon`（默认开） fire-and-forget 发一轮官方 banti + ztbox 风控心跳
  （每账号每小时最多一轮、8 秒超时、失败静默、无定时器，关闭则零出站）。

## 插件选项

6 个布尔选项在 `package.json` 的 `magpie.providers.comate.options` 与 `auth.options` 同时声明，按使用点
读取 `ctx.magpie.option("comate", key)`；切换开关后刷新模型列表即生效，不重跑插件工厂。

| 选项 | 作用 | 默认 |
|---|---|---|
| `session_reuse` | 同一对话的后续轮次复用 Comate 会话，只发送新增消息与工具结果，省上游上下文 | 开（`true`） |
| `mcp_tool_mode` | 把客户端工具暴露为一个虚拟 MCP 服务器（实验；关闭时用 XML 文本约定） | 关（`false`） |
| `auto_tasks` | 领搭子每日积分时顺手完成零成本任务并领奖（不消耗积分） | 开（`true`） |
| `auto_draw` | 领搭子每日积分时顺手抽掉可用的免费抽奖次数 | 开（`true`） |
| `risk_beacon` | 按官方客户端节奏发送 banti/sofire 风控心跳，保持设备指纹活跃 | 开（`true`） |
| `device_mode` | 关闭：每账号独立虚拟设备指纹；开启：`machine` 模式，与本机官方客户端同设备 | 关（`false`） |

## 安装与测试

在插件根目录或命令行安装：

```bash
magpie plugin add github:Johorion/magpie-comate
```

包名 `magpie-comate`；provider id `comate`；模型前缀 `comate/<公开模型 id>`。装好后在供应商列表选择
**文心快码 Comate**，点「浏览器一键登录（推荐，自动带 Cookie 与积分）」即可。

验证命令（在插件根目录运行）：

```bash
npm test                 # node --test（离线测试）
npm run check            # node scripts/check.mjs（形状 / 选项 / 文档事实 / 敏感模式）
npm run doctor           # node scripts/doctor.mjs（只读体检）
npm run probe            # node scripts/probe-live.mjs（默认 dry-run，经 3426 shim）
node scripts/check-error-codes.mjs .
node scripts/check-ua.mjs .
node scripts/privacy-scan.mjs
```

> 参考：[docs/protocol.md](docs/protocol.md)（协议事实、端点、execute body、SSE 帧、超时、冷却、积分与 checkin）·
> [docs/parity.md](docs/parity.md)（社区实现与重做标准的对照与未做项）· [CHANGELOG.md](CHANGELOG.md)

## 目录结构

```text
index.mjs                  插件钩子装配（config / auth / provider；工具模式与会话开关按使用点读取）
src/constants.mjs          主机、BASE、CLIENT 身份、UA、超时、TTL、冷却、图标等固定字面量
src/errors.mjs             12 个冻结错误码、classifyUpstream、中文 hint、错误体与流式错误帧
src/models.mjs             模型目录字段解析、公开 id、1M 归一 / K tag、effort、STATIC_MODELS_RAW
src/catalog.mjs            按账号目录缓存（TTL / last-good / 上限 / single-flight / stale-while-revalidate）
src/comate.mjs             Comate HTTP 客户端：鉴权头、校验、目录、会话/任务、上传、execute SSE、超时
src/auth.mjs               浏览器一键登录（含百度登录页直开）、Cookie 换 License、License 校验、账号成功对象与脱敏身份（设备授权三步保留导出，不在登录 UI 暴露）
src/usage.mjs              积分卡片：/api/user/agent/balance 四桶归一 + 缓存 / 后台刷新
src/options.mjs            6 个插件选项声明与默认值、使用点读取
src/sessions.mjs           Comate 会话复用：消息链哈希、增量构建、claim-on-use 内存存储
src/translate.mjs          OpenAI ⇄ Comate 协议翻译：systemReminder、transcript、工具桥、原生调用收集
src/toolcalls.mjs          流式 XML / DSML / DeepSeek 特殊 token 工具调用提取（改编自 httpdone/magpie-comate）
src/handler.mjs            Chat Completions 处理：目录查找、冷却、节流、轮次、SSE 与错误出口
src/echo.mjs               reasoning 双写与 OpenAI usage 形状
src/redact.mjs             凭据与个人数据脱敏（精确秘密 + 正则 + 控制字符净化）
src/cooldown.mjs           账号级冷却（429 / 402 / 403 风控指数退避）
src/pacing.mjs             账号 / 全局并发与起始间隔节流
src/dumate/                从 magpie-dumate-plus 移植的搭子每日积分流水线（checkin / routine / tasks /
                           newuser-benefit / device / token / console-api / cookie / credential / risk 等；
                           风控心跳由 index.mjs 调用）
vendor/device_info.node    百度官方设备指纹 addon（原样携带，版权归百度，非 MIT）
vendor/banti/*.js          百度官方 banti SDK 原件（风控心跳用，原样携带，非 MIT；SHA-256 见 vendor/SHA256SUMS.txt）
scripts/                   check-error-codes.mjs / check-ua.mjs / privacy-scan.mjs / check.mjs / doctor.mjs / probe-live.mjs
docs/protocol.md           协议事实、端点、execute body、SSE 帧、超时、冷却、积分与 checkin
docs/parity.md             本插件 vs 两个社区实现 vs 16 插件重做标准的对照与未做项
assets/icon.svg            README 与插件图标（与 package.json 的 magpie.icon 同源）
tests/                     离线测试（tests/unit、tests/contract）
```

## 已知限制

- **桌面端凭据复用**：不支持自动复用本机 Comate / 搭子桌面端凭据与 Cookie 刷新钩子。
- **搭子侧依赖控制台 Cookie**：界面不提供粘贴网页 Cookie 的登录路径；每日搭子积分 / 心跳依赖登录页写入的
  `bce-*` Cookie；BDUSS 出现后最多等 8 秒控制台 Cookie，拿不到时也能完成 Comate 登录。登录结果在 License
  校验通过后立即返回，积分/目录预热与搭子每日流水线在后台执行，不会卡住登录读取。
- **积分卡片提示**：只有 License、没有 Cookie 的账号积分卡片为空且不报错，每日签到的 `checkin` 返回 `ineligible`
  并提示重新用「浏览器一键登录」。
- **上下文与输出**：上下文只来自上游 `maxContextWindow`（K token）；`>=1M` 归一 1,000,000，`<1M` 保留真实值
  并带 K tag。输出上限上游未声明，不写 `limit.output`；`execute` 也不接受 `temperature` / `top_p` /
  `max_tokens`，插件不发送。
- **模型 id**：上游 `modelId` 带部署后缀，公开 id 由 `displayName` 生成（slug），两者不同；`api.id` 与
  `modelKey` 保留 raw。slug 碰撞时回退去后缀 `rawBase` 或 `-2`。静态兜底为 `src/models.mjs` 内置目录；
  登录后以账号目录为准，目录接口失败会回退静态目录或 last-good 缓存。
- **会话与工具**：会话复用只在进程内存（30 分钟 TTL、最多 200 条），不跨进程持久化；复用的服务端任务失效且
  未产生输出时回退为新建会话并全量发送；不做 `rollbackMessageId` / 服务端压缩。默认 XML 文本工具约定，
  `mcp_tool_mode` 虚拟 MCP 服务器为实验能力。
- **图片**：只处理请求消息链中最后一条 user 消息里的 `data:` 图片（png / jpeg / gif / webp），上传后作为 IMAGE
  上下文；上传失败静默丢弃该图；不下载远程图片 URL。
- **积分与签到**：使用「浏览器一键登录（推荐，自动带 Cookie 与积分）」；只粘贴 License 的账号 `checkin`
  返回 `ineligible` 且 `usage` 返回空窗口（不报错、不发请求）。搭子任务 / 抽奖受账号资格与上游状态影响；
  遇到人机验证码只报告 `captcha`，不代解。
  `device_mode` 默认关闭（每账号独立虚拟设备），开启后使用本机设备链与 `vendor/device_info.node`。
- **凭据**：仓库、日志与测试不含 License / Cookie 明文；错误与日志统一经 `src/redact.mjs` 脱敏。

> 更新记录：[CHANGELOG.md](./CHANGELOG.md)

## 许可与来源

MIT，正文见 [LICENSE](LICENSE)；完整第三方声明见 [NOTICE.md](NOTICE.md)，仓库来源见 [PROVENANCE.md](PROVENANCE.md)。

| 来源 | 用在哪 |
|---|---|
| [httpdone/magpie-comate](https://github.com/httpdone/magpie-comate)（MIT） | `PROTOCOL.md` 协议笔记；`src/toolcalls.mjs` 改编自其 `lib/toolcalls.mjs`；`src/translate.mjs`、`src/sessions.mjs` 的协议翻译与会话复用思路 |
| [DaBinBinah/baidu-comate-bridge](https://github.com/DaBinBinah/baidu-comate-bridge)（MIT） | `comate-auth.mjs` 的官网设备授权三步流程、Cookie 登录页与 Cookie 换 License |
| [magpie-dumate-plus](https://github.com/MYCF711/magpie-dumate-plus)（MIT） | `src/dumate/**` 搭子每日积分流水线移植；检查脚本与文档模板结构 |
| 官方公开分发客户端 `@comate/comatecli` 2.0.0 / `@comate/zulu` 1.7.x / `BaiduComate.comate` 4.8.0 | Zulu agent 与模型目录协议结论（仅观察，不随包携带） |

MIT。
