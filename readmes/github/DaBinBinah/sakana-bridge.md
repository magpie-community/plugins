# sakana-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

> **非官方 / Unofficial**：本插件通过 Sakana AI（[chat.sakana.ai](https://chat.sakana.ai/)）私有网页接口通信，与 Sakana AI 官方无关，使用本项目带来的账号限制或封禁风险由用户自行承担。  
> Unofficial provider plugin using Sakana AI's (`chat.sakana.ai`) private web endpoints. Your account is at your own risk.

把 **Sakana AI（Fugu Max / Namazu，256K 上下文）** 直接接入 **Magpie / OpenCode**，纯 HTTP 直连，**零浏览器自动化依赖、零外部 runtime 依赖**；同时附带独立的 OpenAI 兼容本地代理 CLI。

协议与流解析参考并融合了开源项目 [akasakariko/SakanaAIproxy](https://github.com/akasakariko/SakanaAIproxy) 与 [kardeiro/sakanaproxy-v2](https://github.com/kardeiro/sakanaproxy-v2)。

---

## 功能特性

- **纯 HTTP 直连**：仅需 `sakana-chat` 会话 Cookie，无需 Playwright / Chrome / 公网隧道。
- **支持模型（256K 上下文）**：
  - `sakana/fugu-max` — **Fugu Max** 编排器（需已登录账号的 Cookie）
  - `sakana/namazu-v6.3` — **Namazu**（默认开启思考模式）
  - `sakana/namazu-v6.3-no-thinking` — **Namazu（关闭思考）**
- **完整流式与非流式兼容**：将 Sakana NDJSON 流（含 `\u0000` 填充清理、原生 `reasoning` 与 `<think>` 标签拆分）转换为标准 OpenAI SSE / JSON。
- **工具调用桥接（`tool_bridge`）**：内置流式 `<tool_call>` 解析器（支持 JSON 与 Hermes XML `<parameter>` 格式、跨分片标签防误截断、历史悬挂调用修复），适配 Claude Code、Codex、OpenCode、Cherry Studio 等客户端。
- **动态插件选项**：在 Magpie 界面中可实时切换 `tool_bridge`、`web_search`（Sakana 原生联网）与 `auto_cleanup`（请求后自动清理临时网页会话）。
- **Bun / Cloudflare 403 兜底**：遇到 Cloudflare HTML 403 时自动回退到 `node:https` HTTP/1.1 流式连接。
- **独立本地代理 CLI**：提供 `sakana-bridge-api`（默认仅监听 `127.0.0.1:28192`，带严格 Host/Origin/Content-Type/API Key 校验）。

---

## 安装与使用（Magpie）

### 1. 安装插件

```bash
# 从 GitHub 安装
magpie plugin add github:DaBinBinah/sakana-bridge

# 或从本地目录安装测试
magpie plugin add /path/to/sakana-bridge
```

### 2. 获取 `sakana-chat` Cookie

1. 在浏览器打开 [https://chat.sakana.ai/](https://chat.sakana.ai/) 并登录账号（邮箱或 Google）。
2. 按 `F12` 打开开发者工具 → **Application** → **Cookies** → `https://chat.sakana.ai`。
3. 复制 `sakana-chat` 的值（支持直接粘贴 **UUID**、完整 **`sakana-chat=...` Cookie 头**，或 Cookie 扩展导出的 **JSON 数组**）。

### 3. 在 Magpie 中登录

在 Magpie 渠道页选择 **Sakana AI (Bridge)** → **粘贴 Sakana Cookie 登录（sakana-chat）**，粘贴上一步复制的值即可（插件会自动调用 `/api/user` 校验登录态并拒绝匿名会话）。

---

## 独立本地 OpenAI 代理（可选）

如果你希望在不启动 Magpie 的情况下单独跑一个本地 OpenAI 网关：

```bash
# 1. 交互式保存并校验 Cookie（保存到 ~/.config/sakana-bridge/creds.json，权限 0600）
npm run login

# 2. 启动本地代理（默认 http://127.0.0.1:28192/v1）
npm run api

# 如需暴露非回环地址，必须设置 --api-key
node bin/sakana-bridge-api.mjs --host 0.0.0.0 --port 28192 --api-key your-secret-key
```

---

## 开发与测试

```bash
# 使用隔离 HOME 运行全部单元测试与集成测试
HOME=$(mktemp -d) npm test
```

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/sakana-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/sakana-bridge/issues)。

## License

MIT
