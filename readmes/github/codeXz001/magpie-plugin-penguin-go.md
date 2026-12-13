# magpie-plugin-penguin-go

Agent2API / Magpie 的 **Penguin Go**（`https://go.penguin.ooo`）独立脚本插件。

## 功能

- **MMSP ↔ OpenAI 协议转换**：在 `auth.loader.fetch` 内自动将 OpenAI Chat Completions 请求转换为 Penguin Go 的 MMSP（`POST /api/v1/stream`），并实时还原 SSE 流与非流式响应（含 `reasoning_content`、`tool_calls`，以及 Gemini `thought_signature` / DeepSeek `encrypted_content` `fidelity` 缓存回放）。
- **Gemini 工具参数兼容转换**（`lib/google-schema.mjs`，仅对 `gemini-*` 模型生效）：展开本地 `$ref` 并移除 `$defs` / `definitions`；消除 `type` + `anyOf` 共存冲突；`oneOf` → `anyOf`、数组型 `type` → `nullable` / `anyOf`、`const` → `enum` 或说明；非字符串 `enum` 写入 `description`；`exclusiveMinimum/Maximum` 只转 `minimum`/`maximum`（不生成 Google 拒绝的 `not`/`allOf`）。外部引用、缺失引用与循环引用抛明确错误并由插件返回 HTTP 400。
- **三种登录方式**（已屏蔽临时邮箱一键建号渠道）：
  1. **浏览器登录（推荐）**：启动独立临时配置目录的 Chrome / Edge 打开 `https://go.penguin.ooo/login`，完成登录/OAuth 后自动捕获网页会话 Cookie 并读取或创建可用的 `ep_` API Key。
  2. **网页 Cookie 登录**：粘贴已登录页面的 Cookie 字符串，支持自动读取/创建 `ep_` API Key，完整解锁余额与签到。
  3. **API Key 登录**：直接粘贴 `ep_...` 密钥接入对话与模型列表。
- **Token 自动续期**：
  - 接入 `auth.refresh` 与 `refreshLead`，支持 `qying.site` `authCookie` 静默 SSO 续期、邮箱池重收验证码重登（自动过滤历史旧信），以及 `usage` / `checkin` 遇到 `401` 时的会话与 `ep_` 密钥自愈。
- **余额与每日签到**：
  - `auth.usage`：查询通用余额、`Google` 专用额度与今日签到状态。
  - `auth.checkin`：自动获取 CSRF Token 并触发 `POST /api/me/daily-checkin`。
- **模型目录**：从 `GET /api/v1/models` 动态同步可用对话模型，结合 `@prismshadow/mmsp` 官方规格补齐上下文长度、视觉输入与推理档位。
## 分享与安装方式

### 方式一：分享单文件压缩包（最省事，推荐离线发朋友）

把 `magpie-plugin-penguin-go-0.1.0.tgz` 发给对方，对方拿到后保存到本地（例如 `D:\\magpie-plugin-penguin-go-0.1.0.tgz`）：

1. 打开 **Agent2API → 插件 → 安装插件 / 在线地址或本地路径**；
2. 填入 `file:D:/magpie-plugin-penguin-go-0.1.0.tgz`（或直接把 `.tgz` 路径粘贴进去，带不带 `file:` 前缀都可以）；
3. 在弹出的信任确认框点击确认安装即可使用，**不包含任何个人账号或密钥**。

> 如果是整包文件夹（或对方解压了 `.zip`），同样填入 `file:<解压后的文件夹路径>`（目录内需有 `package.json`）即可。

### 方式二：托管到 GitHub（最适合公开发布与后续自动更新）

1. 在 GitHub 建一个公开仓库，把插件目录（`package.json`、`index.mjs`、`icon.svg`、`lib/`、`README.md`）推到 `main` 分支；
2. 别人只需在 Agent2API 的 **插件** 页输入 `github:codeXz001/magpie-plugin-penguin-go`（或完整仓库 URL）即可一键在线安装并接收后续更新；
3. 如果给仓库加上 `magpie-plugin` / `agent2api` 标签并发布 Release，也方便社区索引。

## 本地测试

```bash
node --test
```
