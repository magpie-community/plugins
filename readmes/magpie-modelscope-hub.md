# magpie-modelscope-hub

魔搭（ModelScope）的 magpie 插件。装一个包，得到两个 provider：

| provider | 站点 | 能做什么 |
| --- | --- | --- |
| `modelscope-cn` | `modelscope.cn` | 调模型、魔粒用量卡、每日签到 |
| `modelscope-ai` | `modelscope.ai` | 同上；账号要先在站点绑定阿里云，否则一律 403 |

模型目录、上下文窗口、图片能力、思考档位、魔粒倍率，全部来自仓库根目录的
`catalog.json`，由 `scripts/sync-catalog.mjs` + `scripts/measure-rates.mjs` 探测生成；
用户主动点「获取模型 / 重新获取模型」时，插件会对没见过的新模型探测一次，结果永久
写进 `learned.json`。源码里没有手写的模型表。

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

### catalog.json 的字段从哪来

| 字段 | 怎么测 | 花魔粒 |
| --- | --- | --- |
| `id` 列表 | `GET /v1/models` | 免费 |
| `modality`（收不收图） | 模型页 `/api/v1/models/<id>` 的 `Data.Tasks` pipeline 标签 + 模型卡 `ACCEPTS_VISION` | 免费 |
| `ctx`（声明窗口） | 仓库 `config.json` 的 `max_position_embeddings` | 免费 |
| `ctxReal`（真实上限） | 发一个超长请求，读报错里的 `Range of input length should be [1, 258048]`；被拒的请求不计费 | 免费 |
| `status`（能不能调） | 一次 `max_tokens: 16` 的 chat | 1–2 魔粒/个 |
| `reasoning`（是否思考） | 同一次 chat 里有没有 `reasoning_content` / `reasoning_tokens` | 0，复用上面 |
| `efforts`（档位） | 传 `reasoning_effort: "__probe__"`，网关 400 回 `must be one of: …` | 免费 |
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

兜底列表（未登录或 `/v1/models` 拉不到时用的那份）只收 `ok` / `limited` / `unknown`。
当前规模：国内站 40 个条目、20 个进兜底；国际站 38 个条目、13 个进兜底。

### 用户点「获取模型」时才探测

平时自动列模型（启动、定时刷新、保存供应商等）只拉免费的 `/v1/models` 再合并
`catalog.json` + `learned.json`，**不发 chat、不探档位、不轮询账单，0 魔粒**。

只有用户在 Magpie 里点「获取模型 / 重新获取模型」（宿主传 `refresh: true`）时，
对 catalog 里没有、且 `learned.json` 里没有 `testedAt` 的模型做一次探测：

- 模型页的 pipeline、仓库的 `config.json` 窗口（两个免费 GET）；
- 一次 `max_tokens: 4` 的 chat（1–2 魔粒），确认能不能调、是不是思考模型；
- 只有这次 chat 返回 HTTP 200 才把 `testedAt` 和结果永久写进 `learned.json`；
  超时、断网、401/429/400/5xx 不算测过，下次手动获取模型还会再试；
- 同一笔 chat 前后读账单算出倍率（免费 GET）；
- 思考模型再发一次非法 `reasoning_effort` 拿网关的 400 枚举（不扣费），模型卡只当兜底。

**每个模型只测一次**：写过 `testedAt` 后，无论之后再点多少次「获取模型」都不会重测；
catalog 里已有的模型永远不在运行时探。没有任何过期、定时重试或冷却时间。

不只是「获取模型」：如果新模型在模型旁「测试」或正常对话里真实拿到了 HTTP 200
（同样扣了魔粒），插件也会立刻记成已测并写入 `testedAt`，再免费补窗口、模态、
思考能力、倍率和档位；之后点「获取模型」不会对它再发一次 chat。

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
| `image` | pipeline `image-to-image` | 只出图；`output.text: false`，从聊天列表摘掉，只在画图入口出现 |

**不要用「发张图试试」判断。** 给纯文本的 `XingChen-AGI/Xing4.1-Preview` 发一张
32×32 红图，它返回 200 并正常聊天，只是完全没看图——网关不校验，模型也不报错。

## 推理强度

`reasoning` 和 `efforts` 都只信实测。档位是从网关的 400 里读出来的：传一个不存在的
值，它会把该模型的合法枚举原样列出来。每个模型还不一样——`Qwen3.8-Flash-Next` 是 7 档
（没有 `off`），`Qwen4` 是 8 档，`Qwen3.5` 系是 6 档。

档位用 OpenCode 的写法 `{ <档位>: { reasoningEffort: <档位> } }`，由
`@ai-sdk/openai-compatible` 发成 `reasoning_effort`。没有枚举、模型卡也没写的 id 不猜：
`variants` 留空、`reasoning` 不写 true。填了上游不认的档位，用户选「high」实际还是
默认档——比没有更糟。

## 魔粒倍率

官方只给三档价：轻量 0.5、主流 1、旗舰 2 魔粒/次，但没有「哪个模型属于哪档」的接口。
模型详情里没有价格字段，页面上那句「预计消耗魔粒」是前端算的。

所以这张表也是测出来的：打一次 `max_tokens: 1` 的最小请求，读当天账单，看哪个
`model_tier` 的 `count` 加了 1，`total_amount / count` 就是单价。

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

## 用量卡

- **今日发放**：今日到账 / 今日已花，带 `resetsAt`
- **长期魔粒**：钱包窗口（`balance`），不画进度条
- **合计**：`balance` 钱包窗口，参与路由；余额归零时停用到下一个北京时间 00:35，签到到账后自动恢复
- **过期提示**：只挂在合计的 `runsOutAt` 上，不重复堆叠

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

签到节奏由 magpie 调度（每个账号每个北京日一次），插件不加节流，也不处理验证码。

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

36 个用例。单元测试覆盖北京时间换算、账单汇总与分桶、用量卡三种形态、状态映射、窗口
优先级、档位顺序（网关枚举与模型卡两条路）、倍率差值归因、learned 合并、兜底筛选和两个
provider 的钩子形状；另有 1 个 catalog 完整性检查，以及 4 个端到端（本地假站点，跑通
签到→到账→用量卡→模型列表、只有 200 才算测过、模型旁测试/正常对话成功也记为已测，
和 401 标记过期）。

## 排错

| 现象 | 原因 |
| --- | --- |
| 模型列表比预期少 | `catalog.json` 缺失或太久没同步，跑一次 `npm run sync` |
| 某个模型点了 401/403 | 这把令牌没被授权，`catalog.json` 里是 `blocked`；换账号或重扫 |
| 卡片只有「合计」，没有今日发放 | 账单读不到（风控或网络），余额是好的 |
| 签到报「被魔搭风控拒绝（HTTP 403）」 | 站点风控；`failed` 半小时后重试，别频繁手动点 |
| 国际站整站 403 | 账号没绑阿里云，去 `modelscope.ai/my/settings/account` 绑一下 |

## 不做的事

- 不自动注册账号、不绕过验证码、不破解风控
- 不读取或修改其他插件的凭据
- 不把 `/v1/models` 里的条目当成「一定能调用」——40 个条目里 20 个调不动，就是实测出来的反例
