# opencode-wps-lingxi-auth

连接 **WPS 灵犀 (`lingxi.kdocs.cn`)** WebSocket 智能体服务与多模型池的 [Magpie](https://github.com/yetone/magpie) / OpenCode Provider 插件。

通过本插件，你可以将自己已登录的 WPS 灵犀账号接入 Magpie 本地网关，供 **Claude Code、Codex、Gemini CLI、OpenCode、Kelivo、Cherry Studio、Chatbox** 等任意支持 OpenAI Chat Completions / Responses / Anthropic Messages 协议的客户端统一调用（由 Magpie 自动完成协议互转）。

---

## 功能特性

- **双模式登录**：
  1. **独立浏览器窗口扫码/登录（推荐）**：启动隔离 `--user-data-dir` 的本地 Chrome / Edge / Chromium / Brave 窗口打开灵犀官方单点登录页，支持微信扫码、WPS 扫码或手机号登录；跳转回灵犀首页后自动提取 Cookie 并关闭窗口，**不影响日常使用的浏览器，也不读取系统钥匙串**。
  2. **粘贴浏览器 Cookie 登录**：支持直接粘贴浏览器 DevTools 中的 `Cookie` 请求头（含 `wps_sid`、`kso_sid`、`cv`、`_ku=1` 等）。
- **双层 Cookie 自动续期 (`auth.refresh`)**：
  1. **纯 HTTP 无感续期**：基于 WPS Passport 官方接口 `POST https://account.kdocs.cn/passport/secure/api/grant_token`（`{"grant_type": "refresh_token"}`），在 `nexp` 窗口到期前自动滑动刷新并回写凭证。
  2. **无头浏览器兜底续期**：若使用独立窗口登录且 HTTP 续期失败，自动以 `--headless=new` 静默唤起原隔离 Profile 完成 SSO 续期。
- **每日自动签到 (`auth.checkin`)**：
  - 对接灵犀任务中心 `GET /api/public/v1/tasks` 与 `POST /api/public/v1/tasks/daily_check_in/claim`。
  - 在 Magpie GUI 中自动启用 **自动签到（Daily Check-in）** 开关与「立即签到」按钮，每天自动领取签到智点并展示连续签到天数。
- **智能会话复用与清理**：
  - 自动调用 `POST /api/aioffice/v1/cowork/sessions` 创建会话，支持按 `X-Magpie-Conversation` 或消息前缀指纹自动复用同一个灵犀 `session_id`，多轮对话增量发送，省智点且响应更快。
  - 自动识别并清理 Kelivo、Cherry Studio、Chatbox 等客户端在后台发起的「生成对话标题」一次性会话；也支持一键开启「0 残留」模式。
- **动态模型列表与智点额度 (`provider.models` & `auth.usage`)**：
  - 动态同步账号下全部可用模式与模型（`plan_pro`、`plan_max`、`auto`、`qwen4_max`、`GLM-5.4`、`deepseek-v4-pro-0813`、`deepseek-v4.1-flash`、`kimi-k3.1-pro` 等），自动映射推理强度（`low` / `high` / `max`）与智点倍率。
  - 在 Magpie 用量页面与 `magpie quota` 中实时展示智点余额、已消耗量与最早过期批次。
- **原生联网搜索与本地工具桥接**：
  - 纯对话请求保留灵犀原生联网搜索（`c_websearch`）与深度思考（`c_reasoning` → `reasoning_content`）。
  - 携带客户端本地 `tools`（如 Claude Code / Codex / OpenCode）时，自动通过 `<tool_call>` 协议桥接并流式输出标准 OpenAI `tool_calls`。

---

## 安装方式

### 方式一：在 Magpie GUI 中安装（推荐）
1. 打开 Magpie 桌面端，进入 **插件（Plugins） → 发现（Discover）**。
2. 在手动安装输入框（或 **Unofficial, on GitHub** 列表）中输入仓库地址并安装：
   ```text
   github:SenLief/lingxi-auth
   ```
3. 安装完成后，进入 **提供商（Providers） → WPS 灵犀** 点击登录按钮完成账号绑定。

### 方式二：通过 Magpie CLI 安装
```bash
# 从 GitHub 安装
magpie plugin add github:SenLief/lingxi-auth

# 登录 WPS 灵犀账号
magpie plugin login wps-lingxi

# 查看已加载模型与智点余额
magpie plugin
magpie quota

# 测试模型联通性
magpie provider test wps-lingxi plan_pro
```

登录完成后，即可在 Magpie 的 **智能体（Agents）**、**路由组（Routing）** 或第三方客户端中使用 `wps-lingxi/plan_pro`、`wps-lingxi/plan_max`、`wps-lingxi/qwen4_max`、`wps-lingxi/GLM-5.4` 等模型。

---

## 插件选项说明（GUI 原生开关）

在 Magpie 桌面端进入 **提供商（Providers） → WPS 灵犀**，下滑至模型列表下方的 **插件选项** 即可直接切换以下开关：

| 开关名称 | 默认值 | 说明 |
| --- | --- | --- |
| **自动清理标题生成会话** (`auto_delete_helper`) | `开启` | 自动识别并删除聊天客户端后台发起的「生成标题」等一次性临时会话，避免灵犀历史多出多余记录。 |
| **回复后删除历史会话（0 残留）** (`delete_after_reply`) | `关闭` | 每次回复完毕后立刻删除灵犀网页端产生的临时会话，实现 0 历史残留（多轮上下文仍由客户端完整携带，不会丢失记忆）。 |
| **隐藏客户端 System Prompt** (`hide_system_prompt`) | `关闭` | 纯对话模式下不将客户端自带的系统提示词拼入灵犀消息，仅发送你的提问正文。 |

*(注：若在纯聊天工具中希望触发灵犀自带的联网搜索，请关闭客户端侧自带的工具/MCP 开关，使请求以纯对话形式发送。)*

---

## 隐私与安全说明

- **零外部依赖**：仅使用 Bun / Node.js 内置模块，不引入第三方运行时依赖。
- **凭证本地存储**：登录后的 Cookie 仅保存在 Magpie 本地凭证文件（`plugin-auth.json`，权限 `600`）中，仅直连 `lingxi.kdocs.cn` 与 `account.kdocs.cn`，不经过任何第三方中转服务器。
- **无敏感日志**：插件代码不包含任何 `console.log` 或遥测上报，不会打印或收集用户的 Cookie 与对话内容。
- **隔离浏览器环境**：浏览器登录使用独立配置目录（默认 `~/.config/magpie/wps-lingxi-browser`），不触碰日常浏览器数据或系统钥匙串。

---

## 本地开发与测试

```bash
git clone https://github.com/SenLief/lingxi-auth.git
cd lingxi-auth
npm test
```

## 免责声明

本项目为个人开源学习与工具集成插件，与金山办公 / WPS 无关。请使用本人合法账号并遵守目标服务的使用条款，合理控制请求频率。

## License

[MIT](./LICENSE)
