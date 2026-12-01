# Kira AI · Magpie 插件（社区版）

给 [Magpie](https://usemagpie.ai) 和 OpenCode 用的 **Kira AI**（[kiraai.vn](https://kiraai.vn)）订阅插件：
登录、模型列表、对话与多模态、每日签到、额度与余额，全部按 Magpie 的插件接口实现。

装了它，Kira 的模型在 Magpie 里就是 `kira/<模型 id>`，和内置订阅一样可以路由、限额、看用量。

---

## 安装

```bash
magpie plugin add @magpie-community/opencode-kira-auth
```

装完在 **Providers → Kira AI** 里登录。`magpie plugin rm kira` 卸载，`magpie plugin on|off kira` 开关。

> 如果之前手写过 Kira 的自定义 provider，请先删掉它，避免和插件抢同一个 `kira` id。

## 登录：三种方式，能力不一样

| 方式 | 怎么用 | 对话 / 图片 / 语音 | 用量看板 | 每日签到 |
| --- | --- | --- | --- | --- |
| **邮箱 + 密码** | 插件里直接填 Kira 邮箱和密码 | ✅ | ✅ 完整 | ✅ |
| **浏览器登录** | 打开 Kira 登录页，把登录令牌粘回来 | ✅ | ✅ 完整 | ✅ |
| **API Key** | 填控制台生成的 `kira_…` | ✅ | ✅ 额度与余额 | ❌ |

前两种拿到的是账号令牌（JWT），Kira 的签到和用量接口只认它，所以**只有这两种能自动签到**。
API Key 能用全部模型，但 Kira 侧拒绝签到时，插件会在用量卡上直接写明原因，不会装作签到了。

- 账号令牌 7 天过期（Kira 不发刷新令牌），过期后重新登录一次即可；插件会把过期时间交给 Magpie，到点提示重新登录。
- 三种方式拿到的都是同一个账号的额度，免费额度不会因为换登录方式翻倍。

## 模型

`provider.models` 每次都会拉 `https://kiraai.vn/api/v1/models`，把新上架的模型直接加进来；
拉不到（离线、接口抖动）就沿用上一次的列表，插件里还内置了一份当前目录作兜底，所以断网也不会空表。

- **对话**：Claude / GPT / Gemini / DeepSeek / Qwen / GLM / Kimi / Grok / MiniMax / MiMo 等
- **图片**：`modalities.output = ["image"]`，带 `provider.npm`，走 Magpie 的 `/v1/images/generations`
- **视频**：`kind: "video"`，走 Magpie 的 `/v1/videos`（提交 + 轮询，插件内部等结果）
- **语音合成**：`capabilities.output.audio`，走 `/v1/audio/speech`
- **决策 / 判别**：`jev-1.14` 标了 `decides`，provider 声明 `decide: true`，可作为分类器参与 System One

### 免费模型

Kira 用 `is_free` 标记免费模型，插件把它原样映射成 Magpie 的 `free: true`，这样界面才会显示「免费」。
**不靠价格猜**：价格为 0 但 Kira 没标免费的模型不会被当成免费。

### 价格

Kira 的价目单位是 **VND / 1M tokens**，Magpie 的 `cost` 是 **US$ / 1M tokens**。
插件按 `vnd_per_usd`（默认 `26300`）换算，只影响显示的成本，不影响计费——真正扣费始终在 Kira 那边。

## 用量与余额

用量卡读 `GET /api/v1/user/profile`（两种登录都行），账号登录再叠一份 `GET /api/user/usage`：

- **免费模型额度（今日）** —— 已用 token / 每日上限，按越南时间（UTC+7）零点翻页；Kira 给 `-1` 时显示「不限量」
- **VND 钱包** —— 余额（`aside`，用光也不挡免费模型）
- **Token 余额** —— 预付包余额，有到期时间就一起显示
- **签到加成 / 累计用量** —— 只在账号登录、接口给得出的时候出现

卡片按钮：**打开 Kira 充值**、**注册 Kira 账号**。

## 每日签到

`auth.checkin` 每天（北京时间）跑一次。结果按 Magpie 的语义返回：

- 领到了 → `claimed`，带上这次给的 token 数
- 今天已经签过 → `done`（Kira 回 2xx 且 `already_checked_in`，不算失败）
- 当前是 API Key 登录 → `ineligible`，并说明要换成账号登录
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
  插件提供 `kira-speech-to-text` 模型，把音频交给能听音频的对话模型（默认 `gemini-4-neon`）逐字转写，
  所以 Magpie 的 `/v1/audio/transcriptions` 能正常用，但计入对话模型的 token。
- **视频要权限**：没有视频权限的账号，Kira 回 `403 unauthorized_video_api`，插件原样带出并补上中文说明——
  这不是插件的问题，充值开通后即可用。
- **图片 / 视频 / TTS 花的是 VND 钱包**，余额为 0 时会得到 `vnd_balance_exhausted`，插件会说明原因。
- **决策模型也是付费模型**，`jev-1.14` 同样要余额。
- 登录令牌 7 天过期，没有刷新令牌可换。

## 开发

```bash
node --test index.test.mjs     # 36 个用例，不需要联网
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
