# Kira AI · Magpie 插件

给 [Magpie](https://usemagpie.ai) 和 OpenCode 用的 **Kira AI**（[kiraai.vn](https://kiraai.vn)）订阅插件：
登录、模型列表、对话与多模态、每日签到、额度与余额，全部按 Magpie 的插件接口实现。

装了它，Kira 的模型在 Magpie 里就是 `kira/<模型 id>`，和内置订阅一样可以路由、限额、看用量。

---

## 安装

```bash
# 从本仓库装（本地路径也可以）
magpie plugin add https://github.com/yuexian7/magpie-kira-auth

# 或者装了源码之后按路径装
magpie plugin add ./magpie-kira-auth
```

装完在 **Providers → Kira AI** 里登录。`magpie plugin rm kira` 卸载，`magpie plugin on|off kira` 开关。

> 如果之前手写过 Kira 的自定义 provider，请先删掉它，避免和插件抢同一个 `kira` id。

## 登录：三种方式，能力不一样

| 方式 | 怎么用 | 对话 / 图片 / 语音 | 用量看板 | 每日签到 | 自动续期 |
| --- | --- | --- | --- | --- | --- |
 | **邮箱 + 密码** | 插件里直接填 Kira 邮箱和密码 | ✅ | ✅ 完整 | ✅ | ✅ 对话用永不过期 API Key；JWT 静默续 |
 | **浏览器登录** | 在你平时的 Chrome 里打开 Kira，自动取令牌（不另开浏览器，不关窗口） | ✅ | ✅ 完整 | ✅ | ✅ 对话用永不过期 API Key；JWT 从浏览器捡新票 |
| **API Key** | 填控制台生成的 `kira_…` | ✅ | ✅ 额度与余额 | ❌ | — 不需要 |

**浏览器登录不需要你复制任何东西，也不用手动取令牌，更不会另开一个独立的浏览器。**

1. Chrome 开着 → 直接在**你正在用的 Chrome 里开一个 Kira 标签页**；Chrome 没开 → 拉起你平时那个 Chrome
   （`--start-maximized`，最大化打开）；
2. 插件从 Chrome 自己的 Local Storage 里读 Kira 的令牌（就是你平时登录留下的那份），
   向 `/api/auth/me` 验一次就完成——**通常连登录都不用**；
3. 没登录的话在页面上登录一下（邮箱密码或 Google 都行），插件会接着把新令牌读走；
4. **窗口永远不关**，成功也好、超时也好，都留给你自己关。

之所以能这样，是因为读的是落盘的 Local Storage（leveldb）：正在运行的 Chrome 插件是插不进去的，
但它的数据在磁盘上，读得出来。登录用的就是 Chrome 默认那个 profile，没有插件专属目录。

 前两种登录除了拿到账号令牌（JWT）之外，还会自动铸造一把**永不过期的 API Key**（`magpie-kira-auth`，`expires_at` 为空）专门跑对话：
 JWT 只剩 7 天，只留给用量看板和签到；对话走 API Key，**不需要每 7 天重新登录**。Kira 的签到和用量接口只认 JWT，所以**只有这两种能自动签到和看完整用量**。
 API Key 能用全部模型，但 Kira 侧拒绝签到时，插件会在用量卡上直接写明原因，不会装作签到了。手动填 API Key 登录同理：能对话、能看额度余额，不能签到。

 - 账号令牌（JWT）7 天过期，Kira **既不发刷新令牌，也不做滑动续期**（`/api/auth/me` 只回用户资料，不回新票）。所以插件用 **`auth.refresh`** 自己续，两条路都在令牌快到点前 **1 小时**开始试：
   - **邮箱 + 密码登录**：密码留在登录记录里，静默重新登录换一张新票（API Key 不变）。
   - **浏览器登录**：没有密码，但浏览器的 Local Storage 本来也是发令牌的地方——只要你在 Chrome 里重新登录过 kiraai.vn，那里就有一张更新的票，插件直接捡回来接着用，并复用原来的永不过期 API Key。**你在网页上登录一次，Magpie 这边就不用再登。**
 - JWT 续期失败**不会**影响对话：Magpie 继续用永不过期的 API Key 跑模型，只是用量和签到暂时读不到，卡上会写「登录令牌已过期，长期 API Key 仍可对话」。事后在浏览器里登录一次，下一次续期就能把用量救回来。
 - 升级前用浏览器登录、还没拿到长期 API Key 的老凭据，用量卡上仍会显示「登录令牌：还剩 N 天」；重新登录一次（或等插件从浏览器捡到新票续期时自动铸造）之后就不再显示，对话也永不过期。想立刻升级，用「邮箱 + 密码登录」或「浏览器登录」重新登一次即可。
- 三种方式拿到的都是同一个账号的额度，免费额度不会因为换登录方式翻倍。

## 模型

`provider.models` 每次都会拉 `https://kiraai.vn/api/v1/models`，**列表就是接口返回的那一份**，不做本地拼凑：

- 新上架的模型直接加进来；**下架的、接口里不再返回的模型会被删掉**，不会一直挂在列表里。
- 模型的免费标记、价格、折扣、上下文等**所有标注都以实时数据为准**，不再沿用插件内置或上一次缓存的旧值。
- 真正的来源只有接口；`catalog.mjs` 的内置快照只在**完全拉不到接口**（离线、接口抖动）时兜底，避免断网空表。
- 插件自带的 `kira-transcribe`（语音转写）是合成的模型，接口里不会返回，始终保留。

- **对话**：Claude / GPT / Gemini / DeepSeek / Qwen / GLM / Kimi / Grok / MiniMax / MiMo 等
- **图片**：`modalities.output = ["image"]`，带 `provider.npm`，走 Magpie 的 `/v1/images/generations`
- **视频**：`modalities.output = ["video"]`，走 Magpie 的 `/v1/videos`（提交 + 轮询，插件内部等结果）
- **语音合成（TTS）**：`output = ["audio"]`，走 `/v1/audio/speech`
- **语音转写（STT）**：id 带 `transcribe`，输入 `["audio"]`、输出不写（不是对话模型）
- **决策 / 判别**：`jev-1.14` 标了 `decides`，provider 声明 `decide: true`，可作为分类器参与 System One

### 媒体模型在四个分类里

Magpie 把模型按**能产出什么**分到四栏（Providers → 生成模型），插件按它的规则标注，选进去就能用：

| 分类 | 设置项 | 插件里选中哪个 |
| --- | --- | --- |
| 图像模型 | `imageGen` | `kira/kira-3.0-image` 等 `output = ["image"]` 的 |
| 视频模型 | `videoGen` | `kira/kira-3.0-video` 等 `output = ["video"]` 的 |
| 语音转文字 | `speechToText` | `kira/kira-transcribe` |
| 文字转语音 | `textToSpeech` | `kira/kira-3.0-flash-tts` 等 id 带 `-tts` 的 |

TTS 和 STT **不会**出现在 Agent 的对话模型列表里（插件把它们的输出标注成非对话）。图像 / 视频模型在
Magpie 0.1.5916 里**同时**留在 provider 的模型列表里——Magpie 目前就是这样收插件模型的
（`pluginTalks` 保留 image / video，好让「图像 / 视频」那两栏选得到，issue #2792），插件这边关不掉。
不想要它们出现在 Agent 的模型列表里，在 Providers → Kira AI 的模型选择里点**不暴露（Select none）**
即可：四栏照样能用，Agent 列表里就只剩你挑的对话模型。

### 免费模型与额度

Kira 用 `is_free` 标记免费模型，插件把它原样映射成 Magpie 的 `free: true`——**「免费」这个标记由 Magpie 自己显示，
插件不再在模型名后面重复写一次**。价格是 0 但 Kira 没标免费的模型，不会被当成免费。

**额度是分家的，别混用：**

| 额度 | 只能用来跑 |
| --- | --- |
| **Free Model Tokens** | **只能跑免费模型**，跑付费模型不扣它 |
| **Kira Model Tokens** | **只能跑 Kira 模型**，跑免费模型不扣它 |
| **Wallet Balance** | 兜底：前两者都不够时，按量从钱包扣（越南盾记账） |

所以免费额度再多，也换不成付费模型的调用次数。

免费名单完全跟 Kira 接口实时走：接口把某个模型标成 `is_free`，插件就把它显示成免费；
接口不再返回它，它就从列表里消失。插件**不内置免费名单**，也不会拿旧数据一直显示。
（以 2026-12-04 的接口为准，当时没有任何免费模型；早先的 `deepseek-v4.1-flash-1017-free` 已下架。）

### 价格

Kira 的价目单位是 **VND / 1M tokens**，Magpie 的 `cost` 是 **US$ / 1M tokens**。
插件按 `vnd_per_usd`（默认 `26300`）换算，只影响显示的成本，不影响计费——真正扣费始终在 Kira 那边。

## 用量与余额

Kira 把额度分成三种，插件分别显示（名字沿用 Kira 网页上的叫法）：

| 额度 | 从哪来 | 怎么消耗 |
| --- | --- | --- |
| **Free Model Tokens** | 新号赠送、每日签到、活动 | 按天刷新，先用它；用光才轮到钱包 |
| **Kira Model Tokens** | 购买标准 / 专业 / 企业订阅送的 | 不按天刷新 |
| **Wallet Balance** | 钱包充值（站内以越南盾记账） | 按量付费 |

另外 Kira 还有很多 token 包、次数包，插件**只显示账户真的买过的那些**。

数据来源：`GET /api/user/usage`（数字在 `summary` 里，额度分档在 `freeLimitSettings` 里）、
`GET /api/auth/me`（`token_balance` / `vnd_balance`）、`GET /api/auth/public-settings`（分档阈值）、
`GET /api/user/my-packages`（买过的套餐）。

 - **Free Model Tokens（今日）** —— 已用 / 每日上限，按越南时间（UTC+7）零点翻页；不限量时直接写「不限量」。**只在 Kira 没有把免费模型全部关掉时才显示**：接口的 `hasActiveFreeModels` 为 `false`（或公开设置 `has_active_free_models: false`、`free_limit_default` 为 0）时官网整块隐藏，插件也不再显示这一行
- **Kira Model Tokens** —— 订阅额度余额，有到期时间就一起显示；没有就不显示这一行
- **钱包余额** —— 钱包按**美元**显示（Kira 站内是越南盾，按 `vnd_per_usd` 换算）
- **今日用量** —— 今天一共用掉多少 token（固定排在最后一行，紧挨着底部的总余额）
 - **签到** —— 活动开着时显示「今日已签到 +N tokens」/「今日未签到」；活动没开就只显示「暂无签到」，不会先报「未签到」再算失败

 免费额度的今日上限直接用接口给的 `summary.freeDailyLimit`（它已经包含签到加成，官网看板也是这么显示的）；接口没给这个数时才按钱包余额分档推算：没钱是账户默认档，有钱更高，到达最高档则不限量。分档阈值全部读实时设置，不写死数值。

 卡片底部的**总余额只报一个 token 数** = Free Model Tokens 剩下的 + Kira Model Tokens（签到加成已经含在今日上限里，不再加第二遍；没有免费额度时就只有后者），
 不写括号明细，也不把钱包折算进去；钱包有单独一行，按美元显示。所以官网没有免费额度时，总余额就是你账户里的 Kira Model Tokens（例如 240,000 tokens），不会再多出凭空的每日额度。
用在哪种额度上，套餐标签就显示「免费套餐 / 订阅套餐 / 按量付费」。

Kira 的 `discount_percent` 是真实的打折幅度，插件在模型标签上写「X% 折扣」；
它不是积分倍率——Kira 按 token / 次数直接计价，没有倍率这回事，所以插件不再输出 `rate`。

模型列表里也**不写上下文长度**：`limit` 交给 Magpie，1M 之类的标注由 Magpie 自己加。

## 每日签到

`auth.checkin` 每天（北京时间）跑一次。结果按 Magpie 的语义返回：

- 领到了 → `claimed`，带上这次给的 token 数
- 今天已经签过 → `done`（Kira 回 2xx 且 `already_checked_in`，不算失败）
- 当前是 API Key 登录 → `ineligible`，并说明要换成账号登录
 - 官网没有开签到/免费活动 → `inactive`，只显示「暂无签到活动」，不去盲目领取
- 真出错 → `failed`，当天会再试

## 错误怎么说

Magpie 的规矩是**非 2xx 原样回传**（好让网关换账号或换 provider），401 才算登录失效。
插件遵守这条，只做一件事：**Kira 只给错误码的时候，补一句人话**。

- 状态码保持不变，`error.code` / `error.type` 保持不变
- `error.message` 变成「Kira 原话（中文原因；错误码）」
- 已经认识 22 个错误码：`vnd_balance_exhausted`、`unauthorized_video_api`、`invalid_api_key`、`jwt_required`、`model_not_found`、`rate_limit_exceeded`、`context_length_exceeded`、`content_filter` 等

不想要这层解释，就把 `error_style` 设成 `"raw"`，厂商原话一字不改：

```bash
magpie plugin options kira '{"error_style": "raw"}'
```

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `通过邀请码注册`（`referral`） | 开 | 开：登录页用带邀请码的地址打开；关：用普通的 Kira 首页 |
| `error_style` | `explain` | `explain` 补中文原因，`raw` 原样透传 |
| `vnd_per_usd` | `26300` | 只用来把 VND 价目换算成 US$ 显示 |

```bash
magpie plugin options kira '{"referral": false}'   # 关掉邀请码
magpie plugin options kira off                       # 回到默认
```

## 并发

`maxConcurrency: 4`：Magpie 允许给这个 provider 单独设账号并发，上限是 4。
免费额度账号不建议调高，Kira 会对高频请求压速。

## 已知限制

- **Kira 没有语音转写（STT）接口**：`POST /api/v1/audio/transcriptions` 回 404。
  插件提供 `kira-transcribe` 模型，把音频交给能听音频的对话模型（默认 `gemini-4-neon`）逐字转写，
  所以 Magpie 的 `/v1/audio/transcriptions` 能正常用，但计入对话模型的 token。
- **视频要权限**：没有视频权限的账号，Kira 回 `403 unauthorized_video_api`，插件原样带出并补上中文说明——
  这不是插件的问题，充值开通后即可用。
- **图片 / 视频 / TTS 花的是 VND 钱包**，余额为 0 时会得到 `vnd_balance_exhausted`，插件会说明原因。
- **决策模型也是付费模型**，`jev-1.14` 同样要余额。
 - 登录令牌（JWT）7 天过期且 Kira 没有刷新令牌接口，但它现在只影响用量和签到：对话走登录时自动铸造的永不过期 API Key，JWT 掉了也不会断对话。邮箱密码登录靠存下的密码静默换 JWT，浏览器登录靠从 Chrome 里捡新票；两者都换不到时重新登录一次 Kira 即可恢复用量。
- 浏览器登录需要有 Chromium 内核浏览器（Chrome / Edge / Brave）；没有的话用邮箱密码或 API Key 登录。

## 开发

```bash
 node --test index.test.mjs browser.test.mjs     # 不需要联网
```

- `index.mjs` —— 插件入口（config / auth / provider hooks）
- `api.mjs` —— Kira 接口、错误码翻译
- `models.mjs` —— Kira 模型记录 → Magpie Model
- `catalog.mjs` —— 内置模型快照（生成文件）

## 隐私

插件只和 `kiraai.vn` 通信，只把登录凭据交给 Magpie 自己的凭据存储。
除了你请求的内容，不往别处发任何数据，也不做统计上报。

## License

MIT
