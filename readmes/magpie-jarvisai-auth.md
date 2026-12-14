# 贾维斯公益站 · Magpie 插件（magpie-jarvisai-auth）

[jarvisai.to](https://jarvisai.to/register?aff=4ZLDWGNA83Q3)（贾维斯公益站）的独立 Magpie 插件，兼容 Agent2API 的「提供商插件」搜索安装与远程安装。

- 浏览器一键登录（自带临时 Chrome/Edge，自动处理 Turnstile 与 OAuth）
- 网页令牌登录（`auth_token` / `refresh_token`，自动续期）
- 多 API 密钥选择、多账号去重
- 每日签到 + 可选自动开补给箱（Mark I / II / III）
- 余额、Astra 每日额度、今日消耗、多用返还、补给箱、签到状态展示
- Codex Responses 网关模型自动拉取（`gpt-6.3-astra` / `gpt-6-astra` / `gpt-6.1-sol`）

## 安装

在 Agent2API 的「提供商插件」搜索 **贾维斯公益站** 安装，或使用 GitHub 仓库地址安装：

```text
hooweiwei/magpie-jarvisai-auth
```

也可粘贴完整地址：

```text
https://github.com/hooweiwei/magpie-jarvisai-auth
```

本地开发时可直接导入本目录，无需打包。

## 登录方式

### 1. 浏览器登录（推荐）

点击「贾维斯公益站浏览器登录」，默认会：

1. 在系统默认浏览器中打开站点登录页；
2. 登录完成后，在弹窗里粘贴网页令牌（见下一节的获取方式）。

如果你更希望插件自动读取登录态，可以在插件设置里关闭 `useDefaultBrowser`：插件会启动一个独立的临时 Chromium 窗口，在窗口内完成登录后会通过 CDP 自动读取会话、处理密钥选择，然后关闭窗口并清理临时配置目录。

> 自动模式使用独立临时 `--user-data-dir`，不会读写你日常使用的浏览器配置。默认浏览器模式只打开登录页，不会读取你浏览器的任何数据。

### 2. 网页令牌登录

在站点页面按 `F12` → Application → Local Storage → `https://jarvisai.to`，复制：

| 字段 | 说明 |
| --- | --- |
| `auth_token` | 必填，访问令牌 |
| `refresh_token` | 可选，填写后会话过期会自动续期 |

支持直接粘贴原始令牌、`Bearer xxx`、整段 JSON，或 `auth_token=...; refresh_token=...` 形式的 Cookie 串。

### 3. API Key 登录（仅接口调用）

只填写 `sk-...` 密钥。此方式无法签到、查询余额，仅用于模型对话。

> 贾维斯公益站只接受 **Codex(GPT) 分组** 的密钥，且仅支持 Responses 协议（`wire_api = "responses"`，必须流式）。Claude Code 或走 Chat Completions 的客户端不可用。

## 签到与补给

- 插件每天按北京时间（UTC+8）刷新签到状态，自动领取当日签到额度；
- 连签阶梯：第 1 天 $300 起，连签每天 +$20，第 7 天起 $420；
- 「签到后自动开补给箱」默认开启：当天用满 $50 / $200 / $500 各得一箱，插件会顺带把账号已有补给箱开掉并累加到本次签到收益；
- 如需保留箱子自己开，在插件设置中关闭 `openBoxes`。

签到结果会以 `claimed` / `done` / `ineligible` / `captcha` / `failed` 反馈；遇到站点要求人机验证时会提示前往 <https://jarvisai.to/perks/> 手动完成。

## 插件设置项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `openBoxes` | `true` | 签到后自动开启账号已有的补给箱 |
| `autoCreateKey` | `true` | 添加账号时若没有可用密钥，自动在 Codex(GPT) / OpenAI 分组创建一把并立即启用 |
| `useDefaultBrowser` | `true` | 浏览器登录时使用系统默认浏览器并粘贴令牌；关闭后改为独立 Chromium 窗口自动读取登录态 |

### 添加账号自动创建密钥

登录（浏览器或网页令牌）成功后，插件会按以下顺序处理密钥：

1. 读取账号已有的 API 密钥；
2. 有多把可用密钥 → 优先自动使用 Codex(GPT) 分组的密钥；无法判断时提示你粘贴带 `api_key` 的 JSON / Cookie 串来指定；
3. 只有一把可用密钥 → 直接使用；
4. **没有任何可用密钥 → 自动在 Codex(GPT) 分组创建 `agent2api-jarvisai` 并立即启用**（可关闭 `autoCreateKey`）。

分组选择优先 `platform=openai` 且名称含 Codex，其次任意 OpenAI / GPT 分组，并跳过生图、Claude、Gemini、embedding 等非对话分组。创建失败时登录会明确报错，不会留下「登录成功但密钥为空」的账号。

站点确实没有可用分组时，错误信息会直接提示到面板手动创建。之后即使账号已保存但密钥缺失，`loader` 在首次请求时也会再尝试自动创建一次并写回凭据。

## 余额与用量

- **账户余额**：站点用户余额（USD）
- **Astra 今日额度**：`gpt-6.3-astra` / `gpt-6-astra` 共用日额度，每天按昨天 `gpt-6.1-sol` 用量的 30% 计算（最低 $20），次日 0 点重置
- **今日消耗 / 多用返还**：当天消费与「每满 $100 返 $50」进度
- **补给箱**：当前持有数量
- **每日签到**：今日是否已签、连续天数、本月天数、明日可领
- **订阅**：账号有生效订阅时展示每日/每月用量窗口

## 模型

| 模型 | 说明 |
| --- | --- |
| `gpt-6.1-sol` | 日常主力，使用账户余额 |
| `gpt-6.3-astra` | 最强档，思考档位 low～max，独立的 Astra 日额度 |
| `gpt-6-astra` | 上一代强模型，与 6.3 共用 Astra 日额度 |

插件登录后会尝试通过 `GET /v1/models?format=codex` 同步站点实际模型列表；接口不可用时回退到内置模型。

## 常见问题

**提示「仅 API Key 模式」？**
API Key 无法访问站点签到与余额接口。请改用浏览器登录或网页令牌登录。

**签到一直提示人机验证？**
站点启用了 Cloudflare Turnstile。请在浏览器中打开 <https://jarvisai.to/perks/>，手动完成验证并签到一次。

**会话过期？**
插件会在 401 时自动用 `refresh_token` 续期。若刷新令牌也失效，重新登录即可。

## 开发

```bash
cd magpie-plugin-jarvisai
node --test test/jarvisai.test.mjs
```

零运行时依赖，仅使用 Node 内置模块与 `fetch` / `WebSocket`。

## License

MIT
