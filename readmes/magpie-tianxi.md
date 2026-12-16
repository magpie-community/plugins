# magpie-tianxi

magpie / OpenCode 供应商插件：把「天禧AI」（联想天禧个人智能体，`claw.tianxi.cn` / `laa.lenovomm.com`）的 AI 网关反代进 magpie。

## 它做什么

- **登录态**：自动扫描本机浏览器与天禧客户端 Local Storage 的 `ai_access_token` / `access_token`；支持粘贴 accessToken；支持新开干净浏览器登录天禧网页端后自动读取。
- **额度**：总能量、订阅能量、永久能量、云主机台数、今日签到状态，显示在用量卡片。
- **自动签到**：`auth.checkin` 每日一次；卡片「立即签到」按钮随时补签。
- **自动任务**：读取 `api/m/energy/task/*`，可自动执行/完成（任务模板可配置）。
- **超能模式**：`cloud-ai-supermode` 的 `cycle-claim/status` + `claim`，卡片按钮一键领取。
- **云主机**：读取云主机列表并计入额度卡片。
- **风控心跳**：所有请求串行 + 随机间隔（官方桌面端节奏 1.2–2.8s），夜间 0–6 点放大到 3.6–8s，UA 仿官方 `tianxi_pc/4.6.0.11275`。

## 登录方式

1. **本机浏览器/客户端登录态（推荐）**：先在浏览器登录 `https://claw.tianxi.cn`，或打开天禧客户端登录，再执行登录。
2. **粘贴 accessToken**：客户端 DevTools → Network → 任一 `laa.lenovomm.com` 请求 → Copy as cURL，取 `Authorization: Bearer` 后的整段粘贴。
3. **新开干净浏览器**：插件打开 `https://claw.tianxi.cn/pages/clawchat/index`，登录完成后自动读取并关闭。

> 天禧的签名由客户端原生 SDK 的 RSA 私钥完成，前端没有内置私钥。纯 HTTP 直连若被接口拒绝（`401/签名失败`），请用「粘贴 accessToken」，或把完整 cURL 里的 `sign`/`nonce` 一并贴进来——插件会原样复用。

## 安装

> magpie 插件宿主在中文路径下编译会失败，请放纯 ASCII 路径。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
magpie plugin login tianxi
magpie quota
magpie provider test tianxi
```

## 接口（已从前端逆向）

| 用途 | 接口 |
| --- | --- |
| 签到 | `POST https://laa.lenovomm.com/api/m/energy/checkin` |
| 签到信息 | `POST .../api/m/energy/checkin/getInfo` |
| 任务 | `POST .../api/m/energy/task/get`、`task/action`、`task/finish` |
| 能量 | `POST .../api/m/energyuser` |
| 超能模式 | `POST https://ai.lenovomm.com/cloud-ai-supermode/api/cycle-claim/status`、`/claim` |
| 云主机 | `POST https://cloud-rest.lenovomm.com/api/m/ai-space/v1/agent/list` |

## 许可

MIT