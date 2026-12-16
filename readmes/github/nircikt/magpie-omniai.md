# magpie-omniai

OmniAI（[sub.omniai.cc](https://sub.omniai.cc)，Sub2API 网关）provider 插件，当前版本 **0.4.3**。用站点 API Key 反代 `https://sub.omniai.cc/v1`，**只走 Responses API**（`/v1/chat/completions` 已停用）。不向 agent 暴露 MCP 工具（不返回 `tool` 钩子）；签到/兑换等包内工具仅面板可用。

安装（顺序不能反：先登录，再开 provider）：

```powershell
magpie plugin add github:nircikt/magpie-omniai#<sha>
magpie plugin login omniai
magpie provider on omniai
```

登录三选一：**API Key**（聊天 + 纯 Key 额度 `/v1/usage`；无订阅窗口/签到）、**站点账号**（邮箱+密码，持 JWT，解锁订阅窗口、自动签到与签到/兑换面板；启用 TOTP 2FA 请改用 Key）、**导入浏览器站点登录**（Chrome/Edge 已登录，只读会话并校验 Key 归属，保留原 Key）。

能力：额度卡片合并纯 Key `/v1/usage`、站点订阅窗口与 Key 额度；自动签到走 magpie 原生 `auth.checkin` 钩子，纯 Key 登录返回 `ineligible`（不是失败、不清登录态）；模型目录 `GET /v1/models` 动态拉取、按 Key 隔离、失败保留 last-good，未登录 0 个模型、不编造 id；SSE 行状态机兼容 CRLF / CR / LF，错误帧走错误通道、不阻塞首字。provider 卡片「每日签到与兑换」面板仅站点账号可用（`uiPort` 改端口、`ui:false` 关闭），兑换历史 `omniai_redeem_history` 用于核对歧义提交是否已入账。

Plugin options：`autoCheckin`（默认关；开启后 magpie 常驻期间每 10 分钟巡检，多账号用 `checkinAccount:"omniai#槽位"` 固定）、`proxy:"direct"`（本插件所有 fetch 直连，绕开站点地区封锁）。设置示例：`magpie plugin options magpie-omniai '{"autoCheckin":true}'`（JSON 选项值，保留其他已有选项）。

开发：`npm test`（离线测试）+ `npm run check`（契约/编码/运行时自检）；发布门 `node scripts/verify-release.mjs .`（工作区干净、tag==HEAD、版本一致、Release 已发布、装机与 provider on）。CI 为 Windows runner + Node 22/24 矩阵。不发布 npm，安装一律 `github:nircikt/magpie-omniai#<sha>` 或本地路径。
