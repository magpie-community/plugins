# Agnes-Code
> **Canonical 副本在 monorepo**：`magpie-plugins/agnes-code`（`C:/Users/JY806/.skills-monorepo/magpie-plugins/agnes-code`）。本仓用于 GitHub 发布与提 PR，功能/测试改动必须同步回 canonical；两份不一致时本机 `task-health` 会报 `repo-sync` FAIL。


把 **Agnes Code 桌面端** 的账号额度接入 [magpie](https://usemagpie.ai/) 与 [OpenCode](https://opencode.ai/)：复用桌面端登录态（会话文件解密），直连云端 OpenAI 兼容网关，agent 以 `agnes/<model>` 使用它的模型；支持「每日登录送积分」自动观测与积分余额显示。

## 与 `agnes`（Agnes AI 国际版）的区别

Agnes 在 registry 里有两个入口，都保留（[#614](https://github.com/magpie-community/plugins/issues/614)）：

| | 本包（`agnes-code`） | [agnes](packages/agnes)（`agnes`） |
| --- | --- | --- |
| 登录 | 复用日常 Edge/Chrome 已登录的 Agnes 网页账号；或浏览器登录（全新 profile，可多账号）；或读 Agnes **Code 桌面端**已保存的会话（Windows，DPAPI + safeStorage）；或粘贴 `accessToken` | 在 Chrome 里登录 Agnes AI 国际版网页（agnes-ai.com），不需要桌面端 |
| 服务 | Agnes Code 编码产品：`api-agnes-code.agnes-ai.com/v1`（chat completions，编码模型目录） | Agnes AI 国际版的文本模型、Token/Agent Plan 用量与美元余额 |
| 每日额度 | 本产品的每日积分（`api/v2/subscription/credits-balance`） | 该产品自己的套餐与余额读数 |
| 平台 | 桌面端解密仅 Windows，其余平台走粘贴 | 有 Chrome 即可 |

两者是 Agnes 同一个账号体系下的**两个不同产品**：各自读各自产品的余额读数，装的模型与端点也不同，装两个不会重复也不会互相替代。

English: two entries serve Agnes. This one signs in to Agnes Code four ways —
borrowing the already signed-in Edge/Chrome session (read-only copy, no login
needed), a dedicated browser window on a fresh profile (multi-account), the
Agnes Code desktop's saved session (Windows, including the 2.x client), or a
pasted `accessToken` / web token — and calls the Agnes Code gateway; China-site
accounts are routed to the `agnes-code-cn` provider. The `agnes` entry signs in
to Agnes AI international in Chrome and meters that product's plans and USD
balance. Same account system, different products: neither entry replaces the
other.

## 登录什么

四种方式（登录时四选一）：

1. **复用浏览器登录态（最快，不用登录）**——直接在日常 Edge/Chrome 里登录过 [app.agnes-ai.com](https://app.agnes-ai.com)，插件就把那份登录态借过来：只读拷贝日常 profile 里除缓存外的部分（`Default` 下的 Cookie/存储，约几十 MB）进临时 profile，读出 Agnes 网页会话、用模型目录校验后入库，**不用在窗口里做任何事**，日常浏览器也一个字节都不写。日常浏览器里没有已登录的 Agnes 账号时会退回下一条（在这个窗口里登录一次）。
   - 借用走的是「拷贝 profile 再读」，不直接读日常浏览器的 Cookie 库：Edge/Chrome 运行时那个库被独占锁住，新版还有 App-Bound 加密，读不出来；拷贝出来的会话随临时 profile 一起删。
2. **浏览器登录（多账号）**——插件拉起一个专用浏览器窗口（Edge 优先，找不到用 Chrome）：每次登录都用全新 profile，等价无痕，不读也不碰你日常浏览器的登录态；窗口里登录 [app.agnes-ai.com](https://app.agnes-ai.com/login)，登录成功后插件从页面 `localStorage`、网络请求和 Cookie 收割会话、用模型目录校验，然后自动关窗并删掉 profile。换账号只需再登一次，每个账号在 magpie 里各占一格。可配 `AGNES_CODE_BROWSER` 指定浏览器可执行文件、`AGNES_CODE_BROWSER_PROFILE` 改 profile 根目录（默认 `%LOCALAPPDATA%\magpie\agnes-code\browser-profiles`）。
   - 调试通道用 `--remote-debugging-port`（随机端口、仅绑 127.0.0.1），不用 `--remote-debugging-pipe`：后者会让页面 `navigator.webdriver === true`，Google 账号登录被判「此浏览器或应用可能不安全」直接拒登（2026-12-02 A/B 实测）。
3. **读取 Agnes Code 桌面端登录态**——本机装有 Agnes Code 桌面版（含新版 2.x「爱思办公」）并登录过即可，不用填任何东西。没装/没登录时这一步会给出 [Agnes Code 官网页](https://agnes-ai.com/agnescode) 链接并自动等待：装好登录后自动完成，不用回来点按钮。本机已有数据但读不出来（登录已过期、DPAPI 解不开、会话里没有 token）会直接说明原因，打开桌面端登录或修好后同样自动完成。插件按 Chrome 同款方案解出会话（DPAPI 包裹的 AES 主密钥 → AES-256-GCM），只在本机、当前 Windows 用户下可解，凭据不外传：
   - 1.x：`%APPDATA%\AgnesCode\Local State` + `code-auth-session.v1`
   - 2.x：`%APPDATA%\AgnesCode\electron\Local State` + `agh\account\*.enc`（base64 包着的同一套 v10 帧，可多账号）
   - 中国站账号（记录里 `environment` 是 `agnes-ai.cn`）会自动归到 `agnes-code-cn` 供应商，走 `api-agnes-code.agnes-ai.cn` 网关；国际站仍在 `agnes-code` 下。
   - macOS/Linux 走不到 DPAPI，用粘贴方式。会话 JWT 过期会提示打开桌面端重新登录后重试（续期由桌面端负责）。
4. **粘贴 accessToken / 网页 token**——桌面端会话里的 JWT，或网页登录后 `app.agnes-ai.com` 的 `token` Cookie 值（JWT 形状），两者都按 Bearer 用；可选填用户名便于区分账号。

每个账号登录一次即得一个 magpie 账号，可多账号故障切换。凭据保存在 magpie 的 `plugin-auth.json`（权限 600），不上传。

## 模型

供应商 id `agnes-code`。目录**按账号实时拉取**（`GET /v1/models`，读取不计费）。2026-11 实测目录：

| modelId | context | 备注 |
| --- | --- | --- |
| `agnes-3.0-flash` | 512k | 免费，思考 |
| `agnes-2.5-flash` | 512k | 免费，思考 |
| `agnes-2.5-pro` | 512k | 免费，思考 |
| `gpt-6.1-sol` | 1M | 会员 |
| `gpt-6-astra` | 1M | 会员 |
| `grok-4.7` | 500k | 会员 |
| `claude-opus-5-5` | 1M | 会员 |
| `deepseek-v4.1-flash` | 1M | 会员，思考 |
| `deepseek-v4-pro` | 1M | 会员，思考 |
| `glm-5.3` | 1M | 会员 |
| `kimi-k3` | 1M | 会员 |

带 `thinking_toggle` 的模型标为推理模型；会员专属模型照常列出，免费账号调用会得到上游透明的 403（`subscription_required`），不影响登录态。

## 每日签到

免费档「每日登录送 600 积分」由服务端随当日会话自动发放，没有领取接口——插件的 `auth.checkin` 每天做一次账号会话活跃（只读请求），再按状态等发放：轮询余额（最多 4 次、间隔 1.5s），余额一涨就收工记已领取（`+N`，实测 600）；等不到就记「未观测到新发放」，不谎称已签到（宿主把 done 渲染成「今日已签到」，那是没发生的断言）。

## 用量

显示真实积分余额（`GET /api/v2/subscription/credits-balance`，读取不计费）：积分总额、限时积分、永久积分（有则显示）。401/403 会把账号标记为需要重新登录。

## 协议与上游

- 模型调用：`POST https://api-agnes-code.agnes-ai.com/v1/chat/completions`（OpenAI chat 协议，`Authorization: Bearer <accessToken>`，思考在 `reasoning_content`）。
- 模型目录：`GET https://api-agnes-code.agnes-ai.com/v1/models`。
- 积分：`GET https://api.agnes-ai.com/api/v2/subscription/credits-balance`。
- 中国站账号把以上 host 换成 `api-agnes-code.agnes-ai.cn`（积分同为该 host 的 `/api/v2/subscription/credits-balance`）；`.cn` token 打 `.com` 网关会 401。

## 风险提示

非官方集成，凭据与协议来自桌面客户端逆向，上游随时可能变更；共享登录态的自动化使用可能违反 Agnes Code 服务条款，账号风险自担。请勿用于批量/滥用场景。

## 安装与开发

```
magpie plugin add ./Agnes-Code
magpie plugin login agnes-code              # 选「读取 Agnes Code 桌面端登录态」
magpie provider test agnes-code agnes-3.0-flash
```

测试（零依赖，Node ≥18 或 Bun）：

```
npm test          # = node --test
# 或 bun test
```

提 PR 前跑交付自检（node --test + bun test + TZ 矩阵 + 质量门禁）：

```
node scripts/delivery-check.mjs
```

自检清单与「改坏就红」的变异自检表见 [`docs/review-checklist.md`](docs/review-checklist.md)。
