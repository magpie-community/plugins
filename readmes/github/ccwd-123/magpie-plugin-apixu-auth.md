# magpie-apixu-auth

> Magpie 插件（OpenCode provider plugin）：把 **API福利站（apixu.online）** 账号接进 [Magpie](https://usemagpie.ai)，用账号里的模型额度、看余额与签到进度、每个北京日自动签到，并在每晚 20:00 自动抽奖。

## 功能

| 能力 | 站点接口 | 说明 |
| --- | --- | --- |
| 浏览器网页登录 | `https://apixu.online/login` | 拉起临时 Chrome/Edge 窗口，在真实登录页登录，CDP 读取 `localStorage` 会话后自动关闭窗口 |
| 模型对话 | `https://apixu.online/v1`（OpenAI 兼容） | 用账号的 API Key（`sk-…`）动态拉 `/v1/models` 并转发对话 |
| 余额 / 签到进度 | `GET /checkin/api/status`、`GET /api/v1/auth/me` | 额度卡片显示 `$余额` 与「每日签到 今日已签到 +$3.00 · 连续 1 天 · 明日 +$6.00」 |
| 每日自动签到 | `GET /checkin/api/status` → `POST /checkin/api/claim` | 已签到直接返回「今日已签到」；未签到才领取，成功后记下金额与连签天数 |
| 每晚 20:00 自动抽奖 | `GET /lottery/api/status` → 先跑一次 `POST /v1/chat/completions`（`gpt-4o`，`max_tokens:1`）→ `POST /lottery/api/draw` | 每天 1 次，开抽前先跑一次真实模型调用满足「近 3 天有成功调用」条件；奖品由站点直接入账余额，不在 Magpie 用量卡片额外显示结果 |
| 自动续期 | `POST /api/v1/auth/refresh` | 有 `refresh_token` 的账号到期前 1 小时自动换新（令牌轮换并保存） |
| 自动管理 API Key | `GET/POST /api/v1/keys`、`GET /api/v1/groups/available` | 优先复用账号下名为 `Magpie` 的可用密钥；没有才新建一把 `Magpie` 并绑定倍率最高的分组（当前为 `15 gpt稳定版 0.097x`） |

登录状态过期（401）时，额度卡、模型列表、签到都会带 `signIn: "expired"`，Magpie 会提示该账号重新登录。

## 安装

### 方式 A：从 GitHub 安装

```powershell
magpie plugin add github:ccwd-123/magpie-plugin-apixu-auth
```

或在浏览器打开分享页，按提示在 Magpie 里点「安装」：

<https://usemagpie.ai/p/github/ccwd-123/magpie-plugin-apixu-auth>

> 仓库已打 `magpie-plugin` topic，会出现在 Magpie「插件 → 发现 → 非官方插件 · GitHub」里（按 Star 排序，0 star 可能比较靠后）。本包没有发布到 npm，所以插件页的搜索框搜不到，请用上面的命令或链接。

### 方式 B：本地文件夹安装（开发/自用）

把整个目录放进 Magpie 的文件目录（例如 `D:\magpie\magpie-apixu-auth`），然后：

```powershell
magpie plugin add "D:\magpie\magpie-apixu-auth"
```

插件会就地加载这个文件夹，**安装后不要删或移动它**；修改文件后重启插件宿主或重启 Magpie 生效。

## 使用教程

### 1. 登录第一个账号

1. 打开 Magpie，进入「插件」或供应商列表，找到 **API福利站 (apixu)**。
2. 点「登录 / 添加账号」，选择 **浏览器网页登录（推荐，自动续期 + 自动签到）**。
3. Magpie 会用独立的临时配置目录拉起本机 Chrome / Edge（优先 Chrome，否则 Edge），打开 `https://apixu.online/login`；不会影响你平时浏览器的登录状态。
4. 在弹出的窗口里正常登录（邮箱密码、邮箱验证码等都可以）。
5. 登录成功后插件自动：
   - 通过本地回环调试端口读取窗口 `localStorage` 里的 `auth_token`、`refresh_token`、`auth_user`；
   - 调 `/auth/me` 校验账号；
   - 查找账号下名为 `Magpie` 且「已启用、已绑定分组、未过期、额度未用完」的密钥，**有就复用**；
   - 没有才新建一把名为 `Magpie` 的密钥，并绑定 `rate_multiplier` 最高的分组（实测当前站点为 `gpt稳定版 0.097x`）；
   - 立刻关闭临时浏览器窗口并删除临时配置目录（**不保存密码**）。
6. 回到 Magpie，在模型选择里选 `API福利站 / apixu/<模型名>` 即可对话；终端可用下面命令自检：

```powershell
magpie plugin --json          # 可看到 apixu signedIn=true 与模型数量
magpie provider test apixu    # 用当前登录的账号实际发一条 chat 测试
```

### 2. 登录更多账号（多账号）

- 在同一个 **API福利站 (apixu)** 供应商下再点一次「登录 / 添加账号」，换另一个邮箱登录即可；账号按邮箱区分，各自独立保存令牌、API Key、余额与签到状态。
- 已有 `Magpie` 密钥的账号重新登录只会复用它，不会重复创建密钥。
- 某个账号的登录失效（过期/被登出）时，Magpie 会提示重新登录；重新走一遍浏览器登录即可。

### 3. 余额与每日自动签到

- Magpie 的供应商/账号额度卡片会显示账号 `$余额` 和当日签到状态/连签天数/明日奖励。
- 自动签到由 Magpie 调度：每个 **北京日** 对每个已登录账号调用一次 `auth.checkin`；如果当天已签到会直接返回「今日已签到」，不会重复领取。
- 确认 Magpie 里 **API福利站 → 每日签到** 开关是打开的（`~/.config/magpie/settings.json` 里 `pluginCheckins.apixu` 应为 `true`）。
- 实测站点签到接口：已签到时 `POST /checkin/api/claim` 返回 HTTP 409「今天已经签到过了，明天再来」，插件会识别为已完成。

### 3.1 每晚 20:00 自动抽奖

- 抽奖复用 Magpie 的每日签到调度（`auth.checkin`），每个账号独立抽：**先查 `/lottery/api/status`**。
- 20:00 前（`opened=false`）：本次不抽，插件把下次检查时间 `until` 设为北京时间当天 **20:00:30**，到点 Magpie 会再次调用 `checkin`。
- 20:00 后且 `drawn=false`：每次抽奖前先发一条真实模型调用 `POST /v1/chat/completions`（模型 `gpt-4o`、`max_tokens:1`），成功后再 `POST /lottery/api/draw`；奖品由站点直接加到账号余额。
- 当天已抽过（`drawn=true`）直接跳过，不会重复抽，也不会再额外跑模型调用。
- 抽奖与签到相互独立：即使签到处于维护/失败状态，抽奖仍会执行；抽奖结果不写进 Magpie 的用量/签到卡片，只体现在账号余额里。
- 需要 Magpie 里 **API福利站 → 每日签到** 开关保持打开（`pluginCheckins.apixu=true`）；Magpie 关闭期间到点的，会在下次启动后补抽当天那一次。

### 4. 备用登录方式：粘贴 API Key + 访问令牌

不想用浏览器登录时可用（**不自动续期**，令牌约 24 小时过期）：

1. API Key：登录 `https://apixu.online/keys`，新建或复制一把已绑定分组的 `sk-…` 密钥。
2. 访问令牌：浏览器打开并登录 `https://apixu.online`，F12 → Application → Local Storage → `https://apixu.online` → 复制 `auth_token`（JWT，以 `eyJ` 开头）。
3. 在 Magpie 选择方式 2，粘贴两项登录。到期后额度卡片会提示重新登录或重新粘贴。

### 5. 更新、卸载与查看状态

```powershell
magpie plugin update                     # 更新 git/社区插件到最新提交（本地文件夹插件直接改文件生效）
magpie plugin rm "D:\magpie\magpie-apixu-auth"   # 移除本地插件（按实际注册的 spec）
magpie plugin list                       # 查看插件列表
```

查看某账号当前用哪把密钥/分组：登录 `https://apixu.online/keys` 网页版即可，插件创建的密钥统一命名为 `Magpie`。

## 配置与数据位置

- Magpie 配置目录：`~/.config/magpie`（Windows 为 `C:\Users\<你>\.config\magpie`）。
- 登录凭据：`plugin-auth.json` 的 `apixu` / `apixu#*` 条目（仅当前用户可读）。浏览器登录保存 `refresh` / `access` / `apiKey`；粘贴方式保存 `key` 与 `metadata.token`。
- 临时浏览器配置目录：Windows 在 `%LOCALAPPDATA%\magpie\apixu-browser\login-*`，登录结束即删。
- 可选环境变量：`APIXU_BROWSER`（指定 Chrome/Edge 可执行文件路径）、`APIXU_PROFILE`（临时配置根目录）、`MAGPIE_BROWSER`（回退浏览器路径）。
- 模型列表与静态兜底模型在 `index.mjs`；模型上下文/推理标记按模型 id 推断（`gpt-6`/`gpt-5`/`o3` 等）。

## 常见问题

- **搜不到插件**：插件只上架到 GitHub 非官方插件区，未发布 npm；请用分享链接或 `magpie plugin add github:ccwd-123/magpie-plugin-apixu-auth`。
- **网页版看不到 `Magpie` 密钥**：现在每个已登录账号都会有一把名为 `Magpie` 的密钥（分组 15 `gpt稳定版 0.097x`）；如果曾手工删除或改名，重新登录一次会自动补建。
- **重复创建密钥？** 不会。找到可用的 `Magpie` 密钥就复用；只有列表读取成功且确实没有可用 `Magpie` 密钥时才新建。如果读取密钥列表本身失败，插件会直接报错，不会贸然新建。
- **403「API Key is not assigned to any group」**：站点要求密钥必须绑定分组才能调用 `/v1/models`；让插件自动创建或到网页版新建时选择分组即可。
- **登录窗口超时**：5 分钟内未完成登录会失败并关闭临时窗口，重新点登录即可。
- **找不到浏览器**：安装 Chrome/Edge，或设置 `APIXU_BROWSER` 指向浏览器 exe 等路径，再重试。
- **模型价格/倍率**：由站点分组决定，本插件只负责使用账号余额，不计算费用；账号 `$余额` 直接来自站点接口。

## 目录结构

```
magpie-apixu-auth/
├─ index.mjs       # 插件本体：供应商配置、登录方法、模型、用量、签到、每晚抽奖、续期、密钥管理
├─ browser.mjs     # 浏览器网页登录：临时配置启动浏览器 + CDP 读取 localStorage
├─ package.json    # magpie 插件元数据（名称、图标、简介）
├─ README.md
└─ LICENSE
```

## 安全说明

- 插件只保存站点令牌/API Key 到 Magpie 本地的 `plugin-auth.json`，**不保存账号密码**。
- 登录用临时浏览器配置目录，不触碰日常浏览器配置；登录完成/超时后自动关闭并删除。
- 所有请求只发往 `https://apixu.online`。

## License

MIT
