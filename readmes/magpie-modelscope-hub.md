# magpie-modelscope-hub

魔搭（ModelScope）的 magpie 插件。装一个包，得到两个 provider：

| provider | 站点 | 能做什么 |
| --- | --- | --- |
| `modelscope-cn` | `modelscope.cn` | 聊模型、画图（文生图 / 图生图改图）、魔粒用量卡、每日签到 |
| `modelscope-ai` | `modelscope.ai` | 同上；账号要先在站点绑定阿里云，否则一律 403 |

模型目录、上下文窗口、图片能力、思考档位、魔粒倍率，全部来自仓库根目录的
`catalog.json`，由 `scripts/sync-catalog.mjs` + `scripts/measure-rates.mjs` 探测生成；
用户主动点「获取模型 / 重新获取模型」时，插件会对目录里还没见到的模型探测一次，并把结果
永久写进 `learned.json`——但**只有旧版本探测留下的结论（没有 `probeV` 标记）会被重测一次**，
测过就不再探。源码里没有手写的模型表。画图模型（`/v1/models` 不列）同样靠免费的公开
接口发现，结果缓存在 learned 的 `media` 里（带 `version` 发现版本号），见下文。

## 📌 登录什么、怎么登录、存哪里、有哪些模型

- **登录什么**：魔搭（ModelScope）国内站 `modelscope.cn` / 国际站 `modelscope.ai` 的访问令牌（形如 `ms-…`），两站令牌互不通用；国际站账号需先绑定阿里云。
- **怎么登录**：`magpie plugin login modelscope-cn` / `magpie plugin login modelscope-ai`，粘贴站点个人中心生成的令牌；同一 provider 可放多个账号，各自独立签到与查余额。
- **登录信息存哪里**：令牌由 magpie 保存在配置目录（`~/.config/magpie` 或 `$XDG_CONFIG_HOME/magpie`）的 `plugin-auth.json`（权限 600，格式与 OpenCode 的 `auth.json` 相同）；插件不另外保存令牌，只把探测结论写进 `learned.json`。
- **有哪些模型**：两站 `/v1/models` 的聊天模型（`catalog.json` 补齐上下文、模态、档位、倍率；当前主要来自 deepseek-ai、Qwen、MiniMax、moonshotai、ZhipuAI、stepfun-ai、mistralai、XingChen-AGI 等），加动态发现的开源画图模型（Qwen-Image、Z-Image、FLUX.2 等）；具体 id 以 `catalog.json` 和账号实际权限为准。

## 安装

```powershell
magpie plugin add magpie-modelscope-hub@latest     # 从 npm（推荐）
magpie plugin add github:BangShou1st/magpie-modelscope-hub   # 从仓库
magpie plugin add "D:\magpie-plugin\magpie-modelscope-hub"    # 本地目录，改源码时
```

本地目录装的插件不走 `magpie plugin update`，改完源码重启 magpie 即可。

## 登录

令牌在各自站点的个人中心生成，形如 `ms-…`。两个站的令牌互不通用。

```powershell
magpie plugin login modelscope-cn
magpie plugin login modelscope-ai
```

同一个 provider 下可以放多个账号。每个账号的签到和余额各自独立，模型列表共用一份。

---

## 模型目录

`provider.models` 每次被调用都会现问一次厂商的 `/v1/models`（不做缓存，没有过期）。
但这个接口只回 id——上下文多大、收不收图、是不是思考模型、能不能调、一次扣多少
魔粒，一个都没有。这些全在 `catalog.json` 里。

模型显示名只留模型名（如 `DeepSeek V4.1 Flash 1214`），不带厂商前缀。为了不让
Magpie 在名字后面再补灰色的原始 id（它的 `rawId()` 在名字不包含模型 id 的字母数字时
会补上原始 id），插件给 Magpie 的模型 id 只取上游 id 的最后一段
（`DeepSeek-V4.1-Flash-1214`），发给上游时再用 `api.id` 换回完整的
`deepseek-ai/DeepSeek-V4.1-Flash-1214`；`catalog.json` 和 `learned.json` 仍按完整 id 存。
不同厂商撞出相同尾段时只保留一个（优先可用状态、再优先厂商名与模型名一致的）。
上下文窗口里 1048576（1 MiB）这类和整百万差不到 5% 的值会规整为十进制 1M，
Magpie 的徽章统一显示 `1M` 而不是 `1.0M`。

魔搭 `/v1/models` 现在还会给模型额外返回带 API-Provider 后缀的别名（如
`deepseek-ai/DeepSeek-V4.1-Flash-1214:auto`）。`:auto` 只是“自动选提供方”，不是新模型，
插件和 `sync` 都会丢掉带 `:auto` 后缀的条目：只保留原 id，不重复显示、不把别名当新模型
探测；只存在 `:auto` 形式的模型没有魔粒额度（调用回 409），也不列出。

### catalog.json 的字段从哪来

| 字段 | 怎么测 | 花魔粒 |
| --- | --- | --- |
| `id` 列表 | `GET /v1/models` | 免费 |
| `modality`（收不收图） | 模型页 `/api/v1/models/<id>` 的 `Data.Tasks` pipeline 标签 + 模型卡 `ACCEPTS_VISION` | 免费 |
| `ctx`（声明窗口） | 仓库 `config.json` 的 `max_position_embeddings` | 免费 |
| `ctxReal`（真实上限） | 发一个超长请求，读报错里的 `Range of input length should be [1, 258048]`；被拒的请求不计费 | 免费 |
| `status`（能不能调） | 一次 chat：同步脚本先用统一探针（带非法 `reasoning_effort`），400 枚举即判思考模型且免费；探针回 200 的模型才真跑一次 | 0（400 枚举）或 1 次 |
| `reasoning`（是否思考） | 400 枚举 → 是；200 → 看响应里有没有 `reasoning_content` / `reasoning_tokens` | 0，复用上面 |
| `efforts`（档位） | 统一探针 `reasoning_effort: "__probe__"`，网关 400 回各家格式的枚举 | 免费 |
| `rate`（魔粒倍率） | 最小请求 + 当天账单 `SPEND_CONFIRM` 里 `model_tier` 的 count 差值 | 1 次调用 |

### 状态：什么算「下架」

| status | 含义 | 进兜底列表 |
| --- | --- | --- |
| `ok` | 探活通过 | ✅ |
| `limited` | 429，能用但此刻被限流 | ✅ |
| `unknown` | 探测没有结论（例如只出图的模型） | ✅ |
| `blocked` | 401/403、`bind your Alibaba Cloud account`、本账号无权限 | ❌ |
| `gone` | 404、`does not exist`、`Invalid model id` | ❌ |
| `unsupported` | `has no provider supported`、`Service route not found` | ❌ |
| `error` | 探测本身出错，没有结论 | ❌ |

`blocked` 单独留一档，是因为它是**账号层**的：换一把令牌、或者给账号绑上阿里云就能
用。标成下架会让用户换了账号之后仍然看不见这个模型。只有 `gone` 和 `unsupported`
才是模型侧真的没了。

兜底列表（未登录或 `/v1/models` 拉不到时用的那份）只收 `ok` / `limited` / `unknown`，
再加上画图模型。

### 画图模型（文生图 / 图生图）

魔搭 `/v1/models` 只列聊天模型（外加一两个老图生图模型），真正的文生图模型
（Qwen-Image、Z-Image、FLUX.2 等）不在里面。插件用三个**公开、免费**的接口动态发现：

| 接口 | 用途 |
| --- | --- |
| `PUT {site}/api/v1/dolphin/models`（任务筛 `text-to-image-synthesis` / `image-to-image`，限定 API-Inference 可用） | 按热度拿候选 |
| `GET {site}/api/v1/inference/list_model_providers?ModelId=<id>` | `EstimatedMagicGrainCost`（每次几魔粒）、`CostTier` |
| `GET {site}/api/v1/inference/<id>/api_inference_example` | `InferenceType` 与示例里有没有 `image_url` → 是否支持图生图/改图 |

- 过滤掉 LoRA、Checkpoint、无标签的第三方转存；按热度最多取 12 个，加上 catalog
  里已知 `modality: "image"` 的模型（如 `/v1/models` 里的 `Qwen-Image-Edit`，不占 12 个名额）。
- 全程 0 魔粒，不硬编码 id。结果写进 `learned.json` 的 `sites.<id>.media`：
  `{ version: DRAWER_VERSION, scannedAt, drawers: [{ id, kind, edit, rate, tier, tasks }] }`。
  改过筛选/读取逻辑就抬 `DRAWER_VERSION`，旧记录会在下次列模型时自动重新发现一次。
- 普通列模型：已经有当前版本记录就直接用；没有就后台发现并最多等 4.5 秒，超时先返回
  `catalog.json` 里的预缓存（`sites.<id>.drawers`）。新用户第一次访问模型列表就会触发。
- 用户点「重新获取模型」（`refresh: true`）：画图模型和聊天模型探测一起重跑，最多等 12 秒，
  仍然免费。老用户升级后不需要额外操作，点一次「重新获取模型」或第一次列模型就会补上。
- 画图模型以 `capabilities.output = { text: false, image: true }` 报给 Magpie，只进画图
  入口；`tag` 标「文生图 / 文生图/改图 / 图生图/改图」，`rate` 是发现时读到的每次魔粒。

发图 / 改图时 Magpie 会打插件的 `loader.fetch`（`/images/generations` JSON 或
`/images/edits` multipart，`model` 已被换成上游完整 id）：

1. 把请求翻成魔搭 API-Inference：`POST {base}/images/generations`，带
   `X-ModelScope-Async-Mode: true`，body 只留 `model` / `prompt` / `size`（非 auto 时）/
   `image_url`（改图，图片转 data URL 数组）。魔搭不认 `n`，要几张就串行建几次任务。
2. 启动响应哪怕写 `task_status: SUCCEED` 也不一定有图，继续轮询
   `GET {base}/tasks/{task_id}`（`X-ModelScope-Task-Type: image_generation`），直到
   `output_images` / `images[].url` 出现或 FAILED。
3. 同一账号同时只收一个画图任务（`user queue is full` / 429），按站点 + 令牌串行，
   忙时 3s / 8s / 15s 退避，轮询间隔 2s，单任务最长 10 分钟。
4. 返回 OpenAI 形状 `{ data: [{ url }], usage: { credit: 单张成本 × 张数 } }`，失败返回可读
   JSON 错误；401/402/403/429 沿用登录/余额/限流状态标记。

### 用户点「获取模型」时才探测

平时自动列模型（启动、定时刷新、保存供应商等）只拉免费的 `/v1/models` 再合并
`catalog.json` + `learned.json`，**不发 chat、不探档位、不轮询账单，0 魔粒**。

只有用户在 Magpie 里点「获取模型 / 重新获取模型」（宿主传 `refresh: true`）时，
才对「catalog 里没有、且 learned 里没有当前 `probeV` 标记」的模型并发探测——每个
模型只发**一次** chat，统一探针：带一个非法的 `reasoning_effort: "__probe__"`，看
网关怎么回：

| 探针结果 | 说明 | 花魔粒 | reasoning | 推理档位 |
| --- | --- | --- | --- | --- |
| 400 + 档位枚举 | 网关认 `reasoning_effort`、拒了非法值（没走到推理） | 0 | true | 枚举（过滤掉 `ultra`） |
| 200 | 网关忽略该字段，真跑了一次推理（`max_tokens: 4`） | 最多 1 次 | 看响应里有没有 `reasoning_content` / `reasoning_tokens`（含流式 `delta` 与 `completion_tokens_details`） | 拿不到枚举 → 模型卡兜底，没有就留空 |
| 500 / 超时 / 401 等 | 没有结论 | — | 不写标记 | 下次点「获取模型」再试 |

- 400 枚举认各家文案：`must be one of: '…'`、星尘的 `reasoning_effort仅支持"…"`、
  pydantic 的 `Input should be '…'`、MiniMax 的 `(allowed: …)`；`ultra` 一律不收
  （Magpie 会把 ultra 折成 max 发给上游）。
- 只有明确结论（200，或 400 且解析出档位枚举）才写 `testedAt`；200 的模型顺带用
  前后账单差值算倍率（免费 GET），同时补模型页 pipeline 和 `config.json` 窗口。
- **旧版探测逻辑**（靠 200 响应里有没有 `reasoning_content` 判断，写下的记录没有
  `probeV`）留下的结论不可信：用户升级后**第一次点「获取模型」会按新探针重测一次**；
  当前版本写下的记录带 `probeV: 2`，之后无论再点多少次都不重测。
- 不只是「获取模型」：新模型在模型旁「测试」或正常对话里拿到 HTTP 200 也算测过
  （`noteSuccessfulCall`），写 `probeV: 2` 并免费补窗口、模态、倍率和档位（思考模型
  再发一次档位探针）；之后点「获取模型」不会对它再发 chat。
- catalog 里已有的模型永远不在运行时探。没有任何过期、定时重试或冷却时间。

一次点击会并发探测所有未测的新模型，不设每次几个的上限；完成一个立刻落盘一个。
即使超过 Magpie 约 20 秒的等待，剩余探测也会在插件进程里继续跑完，下次列模型自动
带上，用户不需要再点一次。

补出来的字段写进 `%LOCALAPPDATA%\magpie-modelscope-hub\learned.json`
（可用 `MAGPIE_MODELSCOPE_LEARNED` 改路径，设成 `off` 关闭落盘）。重启后自动合并，
catalog 已有的字段优先，学到的只补空。没测到的一律按纯文本、128K 先列出来，
不声明图片能力，也不编档位——将来上线的视觉模型仍然能收到图，不会被本地网关
先挡掉。

### 手动同步

```powershell
npm run sync                                  # 两站；7 天内测过的沿用，只补新的
npm run sync -- --fresh                       # 全部重测
npm run sync -- --free                        # 只拉免费属性，不花魔粒
npm run sync -- --cn                          # 只扫国内站（--ai 只扫国际站）
node scripts/sync-catalog.mjs --only-drawers  # 只刷新 catalog.json 里的画图模型预缓存（免费）
node scripts/sync-catalog.mjs --only "Qwen/Qwen4-35B-A3B" --fresh

npm run rate                                  # 只测 status=ok 且还没有 rate 的模型
npm run rate -- --all                         # 全部重测倍率（换账号/怀疑旧值）
npm run rate -- --only "Qwen/Qwen4-35B-A3B"   # 只测指定模型
node scripts/measure-rates.mjs --ai           # 国际站，参数同上
```

sync 每测完 3 个模型落盘一次，rate 每测成一个就写回；中途中断都不会丢掉已经花掉的
魔粒。`ctx <= 131072` 的模型跳过实测——config 一直准，而 SQL 类小模型吃十几万字符的
探针要跑好几分钟。国内站全量大约 5 分钟。`npm run rate` 是独占的批处理窗口：每个模型
打一次最小请求 + 读账单，失败的模型会留空，下次再补。

---

## 上下文窗口

优先级是 **实测 > 仓库声明 > 128K**。

| 模型 | config 声明 | 实测 |
| --- | --- | --- |
| `Qwen/Qwen3.5-*` 全系 | 262144 | 258048 |
| `Qwen/Qwen3.8-*`、`Qwen4-35B-A3B` | 262144 / 1048576 | 983616 |
| `deepseek-ai/DeepSeek-V4-Pro-0813` | 1048576 | 1000000 |
| `MiniMax/MiniMax-M1-80k` | 10240000 | 81920（按名字里的 `-80k`） |

差几千无所谓，差一个量级很要命：dsh 按「窗口 − 72K」算压缩阈值，把 1M 的模型报成
128K，一条 66K 的对话就会「压缩失败、切不过去」。

名字里带 `-80k` 这类尾缀时以名字为准，因为 config 经常填的是外推位置。输出上限没有
按模型的可靠来源，统一 8192。

## 图片能力

`/v1/models` 给不了这个。在 magpie 里 `image: false` 不是「未知」，而是**明说不支持**，
网关会先把图片描述成文字，视觉模型也用不上自己的眼睛。所以分三种：

| modality | 依据 | 声明 |
| --- | --- | --- |
| `vision` | pipeline `image-text-to-text`，或模型卡写 accepts images | 收图，出文本 |
| `text` | pipeline `text-generation` | 只说自己是文本模型，不硬写「不收图」 |
| `image` | catalog `modality: image` 或画图模型发现结果 | 只出图；`output.text: false`。发现结果带 `input.image: true`（能改图）时也收图，否则只收文字提示词 |

**不要用「发张图试试」判断。** 给纯文本的 `XingChen-AGI/Xing4.1-Preview` 发一张
32×32 红图，它返回 200 并正常聊天，只是完全没看图——网关不校验，模型也不报错。

## 推理强度

`reasoning` 和 `efforts` 都只信实测。档位是从网关的 400 里读出来的：传一个不存在的
值，它会把该模型的合法枚举原样列出来。每个模型还不一样——`Qwen3.8-Flash-Next` 是 7 档
（没有 `off`），`Qwen4` 是 8 档（含 `ultra`，但插件不收 ultra），`Qwen3.5` 系是 6 档，
星尘 `Xing4.0` 是 7 档（`none…max`，无 `xhigh`），`MiniMax-M1-80k` 是 5 档（`low…max`）。

档位用 OpenCode 的写法 `{ <档位>: { reasoningEffort: <档位> } }`，由
`@ai-sdk/openai-compatible` 发成 `reasoning_effort`。没有枚举、模型卡也没写的 id 不猜：
`variants` 留空。对 200 的模型（网关忽略 `reasoning_effort`，它们多半把思考写在
`content` 里）即便模型卡写了档位也不画——填了上游不认的档位，用户选「high」实际还是
默认档——比没有更糟。

## 魔粒倍率

官方只给三档价：轻量 0.5、主流 1、旗舰 2 魔粒/次，但没有「哪个模型属于哪档」的接口。
模型详情里没有价格字段，页面上那句「预计消耗魔粒」是前端算的。

所以这张表也是测出来的：sync 时用统一探针的前后账单差值算，`measure-rates.mjs` 打一次
`max_tokens: 1` 的最小请求，读当天账单，看哪个 `model_tier` 的 `count` 加了 1，
`total_amount / count` 就是单价。

运行时 `enrich` 会复用新模型那次探活的调用，前后读两次账单把倍率一起读出来；
批量补测用 `npm run rate`。没测到（401、`unsupported`、并发导致账单归因不了）的
模型不给 `rate`，新上架还没测的也不显示倍率——不是免费。magpie 的选择器会把它
画成 `2×` 这样的小标签。

## 逐笔魔粒

厂商不提供逐笔归因：响应里只有 token 用量，账单只按 (天, 档位) 聚合。但按次计费、
单价已知，所以插件把这一笔的魔粒补进响应的 `usage.credit`，magpie 的账本本来就收这个
字段，GUI 的用量页和 `magpie usage --csv` 的 `credits` 列都能逐条看到。

- 非流式：直接改响应 JSON 的 `usage`
- 流式：补 `stream_options.include_usage`，改最后那块 usage
- 只写 2xx；没测过单价的模型留空，不猜
- 画图任务按次计费：成功返回里写 `usage.credit = 每次成本 × 张数`（成本来自发现接口，
  不额外记账）

## 用量卡

- **今日发放**：今日到账 / 今日已花（`aside`）；只报今天这份的用量，不带 `resetsAt`
- **长期魔粒**：钱包窗口（`balance`），有当日发放时为「总可用 − 今日剩余」，包含历史长期批次；不画进度条
- **合计**：有余额时是 `balance` 钱包窗口；余额归零时改报 `used:100`，不写 `resetsAt`（等下一次签到到账后自动恢复）；参与路由
- **过期提示**：只挂在合计的 `runsOutAt` 上（取账单里当日发放的 `expire_at`），不重复堆叠

ModelScope 不公布固定的每日刷新时刻：每日 200 的 `daily_active`（以及绑定阿里云的 50）是在
网页登录（`login/info`，即签到）成功时到账，账单的 `expire_at` 是到账后 24 小时。所以插件
不写任何 `resetsAt`，也不把本机调度时刻（旧版曾硬编码北京时间 00:35）当成厂商刷新时间。

余额和当日账单各按自己的时钟刷新；两次读之间用插件亲眼看见的调用做估算，每笔按旗舰档
2 魔粒算，只会高估消耗——最坏是提前问一次厂商，不会「以为还有、实际见底」。

## 签到

ModelScope 没有签到接口。`GET /api/v1/users/login/info` 本身就是一次网页登录，服务端
把它算作当天签到并发放（`daily_active` 200 + 绑定阿里云 50），一天一次。流程是：

1. 先读当日账单 —— 已有发放行 → `done`
2. 没有 → 用网页会话 `Cookie: m_session_id=<token>` 碰一次 `login/info`
3. 再读账单核对 → 有新增发放行 → `claimed`，带上到账魔粒数
4. 账本读得到但今天没有发放行 → `inactive`
5. 账本压根读不到 → `failed`，宿主半小时后重试

签到节奏由 magpie 调度（每个账号每个北京日一次），插件不加节流，也不处理验证码；宿主多久
重试一次、几点重试由本机调度决定（实测随进程启动时刻错开），插件不假设具体时刻。

## 账号名

`api` 类型的登录只有一把 key，magpie 默认显示成 `API key …a1b2`。读到站点用户名后用
`client.auth.set` 写回。优先 `/openapi/v1/users/me`（Bearer，无副作用），它答不出时才
碰 `login/info`——那个接口会顺带签到，不能当普通查询用。

## 环境变量

站点地址可以盖掉，测试或自建网关时用：

| 变量 | 作用 |
| --- | --- |
| `MODELSCOPE_CN_API_BASE` | 国内站 API-Inference |
| `MODELSCOPE_CN_SITE_URL` | 国内站网页接口 |
| `MODELSCOPE_AI_API_BASE` | 国际站 API-Inference |
| `MODELSCOPE_AI_SITE_URL` | 国际站网页接口 |

## 测试

```powershell
node --test
```

53 个用例。单元测试覆盖北京时间换算、账单汇总与分桶、用量卡三种形态、状态映射、窗口
优先级、档位顺序（各家 400 枚举格式与模型卡两条路）、倍率差值归因、learned 合并与
`probeV` 重测判定、`:auto` 别名归一与旧 learned 记录迁移、兜底筛选和两个 provider 的钩子形状；画图部分覆盖候选过滤、发现与成本
/改图识别、种子模型、`modelsFor` 合并与刷新、catalog 兜底、异步任务轮询与队列/退避、
`/images/edits` multipart 转 data URL、失败错误、画图缓存落盘与重启恢复；另有 1 个
catalog 完整性检查，以及 6 个端到端（本地假站点，跑通签到→到账→用量卡→模型列表 + 统一
探针并发探测且只花非思考模型的魔粒、`:auto` 别名去重不探测、500 不写标记下次再试、模型旁测试/正常对话成功也
记为已测、旧版 learned 记录升级后重测一次、401 标记过期）。

## 排错

| 现象 | 原因 |
| --- | --- |
| 模型列表比预期少 | `catalog.json` 缺失或太久没同步，跑一次 `npm run sync` |
| 画图模型没出现或没有 tag / 魔粒数 | 点一次「重新获取模型」免费重发现；仍是旧结果就查 `learned.json` 里 `media.version`，或跑 `node scripts/sync-catalog.mjs --only-drawers` 更新预缓存 |
| 画图报「user queue is full」/ 429 | 魔搭同一账号同时只收一个绘画任务，插件已串行并自动退避（3s/8s/15s）；多次并发提交时等前一张画完 |
| 画图任务一直在转圈 | 魔搭免费队列有时要排几分钟；插件最多等 10 分钟，客户端取消会中止轮询 |
| 某个模型点了 401/403 | 这把令牌没被授权，`catalog.json` 里是 `blocked`；换账号或重扫 |
| 卡片只有「合计」，没有今日发放 | 账单读不到（风控或网络），余额是好的 |
| 签到报「被魔搭风控拒绝（HTTP 403）」 | 站点风控；`failed` 半小时后重试，别频繁手动点 |
| 国际站整站 403 | 账号没绑阿里云，去 `modelscope.ai/my/settings/account` 绑一下 |

## 不做的事

- 不自动注册账号、不绕过验证码、不破解风控
- 不读取或修改其他插件的凭据
- 不把 `/v1/models` 里的条目当成「一定能调用」——40 多个条目里近一半调不动，就是实测出来的反例
