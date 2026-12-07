# magpie-plugin-today · Today AI（国内站 + 国际站）

[中文](#快速上手3-步用上) · [English](#english)

将 **Today AI 国内站**（[todayai.cn](https://todayai.cn)）与 **Today AI 国际站**（[today.ai](https://today.ai)）同时接入 [magpie](https://usemagpie.ai) 与 [OpenCode](https://opencode.ai)（兼容 OpenCode 1.x 与 2.x）。

一包双端，两个站点拥有完全独立的 provider ID、鉴权域名、会话隔离与模型目录：

| Provider ID | 站点 | API / Auth 域名 | 登录方式 |
| --- | --- | --- | --- |
| `today` | Today AI 国内站（`todayai.cn`） | `api.todayai.cn` / `auth.todayai.cn` | **浏览器一键登录**、手机号短信验证码、粘贴 Cookie / Bearer |
| `today-global` | Today AI 国际站（`today.ai`） | `api.today.ai` / `auth.today.ai` | **浏览器一键登录**（支持 Google / Apple / 邮箱）、邮箱验证码（Email OTP）、粘贴 Cookie / Bearer |

> 注意：本插件为**非官方，风险自负**（模拟桌面客户端身份接入）。若同时启用了 `magpie-providers-hub` 的 `hub-today` / `hub-today-intl`，两端共用同一 Today 账号套餐额度池。

---

## 快速上手（3 步用上）

### 1. 安装插件
- **Magpie 桌面版（推荐，无需敲命令）**：打开 Magpie → 顶部「**插件**」→「**发现**」→ 搜索 **`Today AI`**（或输入 `magpie-plugin-today`）→ 点「**安装**」。
- **命令行安装**：
  ```sh
  magpie plugin add magpie-plugin-today
  # 或从 GitHub / 本地目录安装：
  # magpie plugin add github:HQ-YYK/magpie-plugin-today
  ```

### 2. 登录账号
打开 Magpie「**供应商**」页（首次在「来自插件 / 添加供应商」里找到 **Today AI** 或 **Today AI Global**）：
- 推荐使用 **「浏览器一键登录」**：弹出独立临时 Chrome / Edge 窗口完成官方登录（国际站可直接点 Google / Apple），完成后自动关窗并保存可自动续期的会话 Cookie；
- 无桌面浏览器时也可直接选 **手机验证码（国内站）** / **邮箱验证码（国际站）** 或 **粘贴 Cookie**。

命令行等价操作：
```sh
magpie plugin login today         # 国内站（todayai.cn）
magpie plugin login today-global  # 国际站（today.ai）
```

### 3. 给 Agent 选模型
打开 Magpie「**Agent**」页，选择要用的客户端（Claude Code / Codex / OpenCode / ZCode 等），模型选 `today/<模型>` 或 `today-global/<模型>` 即可开始使用（命令行用户可执行 `magpie providers` / `magpie provider today` 核对）。

---

## 核心特性（与现有方案的区别）

相比社区汇总包 `magpie-providers-hub` 里的 `hub-today` / `hub-today-intl`（仅支持粘贴 Cookie、共享主会话、国际站未实现邮箱验证码、不支持图片附件），本独立插件提供：

- **双端浏览器一键登录**：调用本机 Chrome / Edge / Chromium / Brave 独立临时窗口完成官方登录，通过本机 `127.0.0.1` CDP `Storage.getCookies` 提取 HttpOnly 会话 Cookie（国际站可直接 Google / Apple 登录），用完自动关窗并删除临时目录；
- **双端原生验证码登录**：国内站支持手机号短信验证码（`code` 字段）；国际站支持邮箱验证码（`email-otp`，`otp` 字段），同时两端支持 Cookie 自动续期与并发换票去重；
- **按会话任务隔离与首轮 `system` 保留（默认开启）**：每个 magpie session 映射独立的 Today task conversation，首轮自动带入 `system` / `developer` 指令，不污染主会话（可用 `isolation: "main"` 关闭）；
- **思考过程透传**：将 Today 返回的思考过程自动透传为标准 `reasoning_content`（流式与非流式均支持，可用 `reasoning: false` 关闭）；
- **图片附件上传**：仅接受 `data:image/*;base64,...` 数据 URL 上传至 `/v1/files`（绝不拉取远程或局域网 HTTP URL，彻底杜绝 SSRF）；
- **实时模型目录与可靠切档（v2 + v1 双协议兼容）**：优先从 `/v1/model-services/catalog` 与 `/v1/model-services/selection` 拉取账号全部官方及自定义模型（自动兼容国际站 `today.ai` v2 目录，不可用时无缝回退 `/v1/pricing/status`）；按账号持锁串行完成「切档 `PUT` → 发消息 `POST`」，消除并发串模，切档被拒时直接报错不静默顶替；限流 `429` 自动透传 `Retry-After`；
- **全平台与双端合规导出**：纯 Node ESM 零运行时依赖，拆分 `opencode.mjs`（OpenCode 1.x / magpie）与 `opencode2.mjs`（OpenCode 2.x）。

---

## 支持平台与宿主

本插件为纯 Node ESM 实现（0 运行时依赖、无平台原生二进制或系统钥匙串命令），跨平台通用：

| 平台 / 宿主 | 支持情况 | 浏览器一键登录自动检测路径 |
| --- | --- | --- |
| **macOS**（Apple Silicon / Intel） | 支持 | Google Chrome、Microsoft Edge、Chromium、Brave（`/Applications` 与 `~/Applications`） |
| **Windows** | 支持（已实机验证） | Google Chrome、Microsoft Edge、Brave（`Program Files` / `LocalAppData`） |
| **Linux** | 支持 | `google-chrome`、`chromium`、`microsoft-edge`、`brave-browser`（含 `/snap/bin/chromium`） |
| **Magpie 桌面版 & CLI** | 支持 | 插件市场一键安装，或 `magpie plugin add magpie-plugin-today` |
| **OpenCode 1.x / 2.x** | 支持 | 自动适配 `opencode.mjs`（1.x）与 `opencode2.mjs`（2.x） |

> 浏览器安装在自定义路径时可用环境变量 `TODAY_BROWSER` 指定；无桌面浏览器环境（如纯 SSH / 无头 Linux）可直接使用手机/邮箱验证码或粘贴 Cookie 登录。

---

## 安全与隐私说明

- **不碰系统钥匙串，不读已有浏览器配置**：浏览器一键登录始终通过全新临时目录（`--user-data-dir`）启动独立的 Chrome / Edge 窗口，绝不读取你日常浏览器的 Cookie 数据库或 OS Keychain / DPAPI；登录完成或取消后立即关闭窗口并删除临时目录。
- **严格域白名单与本机回环**：CDP 调试端口仅绑定 `127.0.0.1` 随机端口，Cookie 提取严格校验目标站点域白名单（拒绝 `nottoday.ai` 等伪造后缀），仅提取官方会话 Cookie。
- **不隐藏对话历史**：绝不调用 `message-deletions` 抹除用户的消息记录；默认通过独立的 Today 任务会话实现隔离，所有记录在账号内清晰可查。
- **零第三方请求**：除 Today 官方域名（`todayai.cn` / `api.todayai.cn` / `auth.todayai.cn` 与 `today.ai` / `api.today.ai` / `auth.today.ai`）外，不向任何第三方发送数据。

---

## 插件选项与环境变量

```sh
magpie plugin options today '{"isolation":"task","attachments":true,"reasoning":true,"contextWindow":200000}'
magpie plugin options today-global '{"isolation":"task","attachments":true,"reasoning":true,"contextWindow":200000}'
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `isolation` | `"task"` | `"task"` 为每 session 独立任务会话（首轮自动带入 `system` 指令）；`"main"` 共用账号主会话 |
| `attachments` | `true` | 是否上传 `data:image/*` 附件并声明图片输入能力 |
| `reasoning` | `true` | 是否将 Today 思考过程透传为标准 `reasoning_content`（流式与非流式均支持） |
| `contextWindow` | `200000` | 声明给 agent 的上下文窗口（Today 单条消息硬限 1 MiB） |

环境变量覆盖（可选）：
- 国内站：`TODAY_CN_API_BASE`、`TODAY_CN_WEB_BASE`、`TODAY_CN_AUTH_BASE`（兼容旧名 `TODAY_*`）
- 国际站：`TODAY_GLOBAL_API_BASE`、`TODAY_GLOBAL_WEB_BASE`、`TODAY_GLOBAL_AUTH_BASE`
- 浏览器：`TODAY_BROWSER`（指定 Chrome/Edge 可执行路径）、`TODAY_BROWSER_PROFILE`（可选专属隔离配置目录，默认留空使用用完即删的临时目录）

## 开发与测试

```sh
npm test       # 离线单元 + 契约 + 双端端到端测试（40 项）
npm run probe  # 对 todayai.cn 与 today.ai 真 API 探测端点与验证码字段语义（无需账号）
```

## 致谢

本项目的协议梳理、双端组织与社区规范参考并致敬以下开源项目：

- [Souitou-iop/magpie-plugin-today-auth](https://github.com/Souitou-iop/magpie-plugin-today-auth)：Today AI（`todayai.cn`）canonical 消息协议、设备注册、任务会话隔离、图片附件上传、额度窗口映射与手机号验证码登录实现。
- [magpie-community/plugins · workbuddy](https://github.com/magpie-community/plugins/tree/main/packages/workbuddy)：Magpie 社区一包双端（国内站 + 国际站）插件架构、OpenCode 1.x / 2.x 兼容入口及社区合规实践。

---

## English

**Unofficial, at your own risk.** Dual-site Today AI provider plugin for [magpie](https://usemagpie.ai) and [OpenCode](https://opencode.ai) (1.x & 2.x):

- **`today`** — Today AI China (`todayai.cn` / `api.todayai.cn` / `auth.todayai.cn`)
- **`today-global`** — Today AI International (`today.ai` / `api.today.ai` / `auth.today.ai`)

### Quick start (3 steps)
1. **Install**: In Magpie Desktop open **Plugins → Discover**, search **Today AI**, and click **Install** (or run `magpie plugin add magpie-plugin-today`).
2. **Sign in**: Open **Providers**, pick **Today AI** / **Today AI Global**, and use **one-click browser sign-in** (launches a fresh isolated temporary Chrome/Edge profile on `127.0.0.1` CDP, never reads your OS keychain or existing browser profile, and deletes the temp profile immediately after login). Phone OTP (CN), Email OTP (Global), and Cookie/Bearer paste are also supported.
3. **Select a model**: In **Agents**, choose any `today/<model>` or `today-global/<model>` model discovered live from `/v1/model-services/catalog` (with `/v1/pricing/status` fallback).

### Highlights
- Cross-platform pure Node ESM (0 runtime dependencies): macOS, Windows (verified), and Linux.
- Real WebSocket streaming with HTTP polling fallback, per-session task isolation (no `message-deletions`), first-turn `system` prompt preservation, `reasoning_content` passthrough, `data:image/*`-only attachments (no remote URL SSRF), serialized per-account model switching (`PUT` + `POST` lock), `429 Retry-After` forwarding, and full quota breakdown reporting.
- Shares the same account quota pool with `hub-today` / `hub-today-intl` if `magpie-providers-hub` is also installed.

## License

MIT
