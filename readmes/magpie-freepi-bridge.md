# magpie-freepi-bridge

> 作者：[duruoxian](https://github.com/duruoxian) · 有问题请开 [Issue](https://github.com/duruoxian/freepi-magpie-bridge/issues)

**简体中文** · [English](README.en.md)

把 [FreePi](https://freepi.ai) 的免费额度接进 [Magpie](https://usemagpie.ai)：装好插件，Claude Code、Codex、ZCode、opencode 等 agent 直接选 FreePi 的模型。

---

## 三步用上

### 1. 装 Node.js 22.19+

到 [nodejs.org](https://nodejs.org) 装 LTS 版，一路下一步。装完**重启 Magpie**（否则它看不到 `node.exe`）。

### 2. 登录 FreePi（只需一次）

打开 PowerShell / 终端：

```powershell
npx -y free-pi-cli@latest
```

首次依次：接受条款 → 浏览器登录（GitHub / Google / 邮箱都行）→ 回到终端能对话即成功。然后 `Ctrl+C` 退出。登录态存在 `~\.free-pi\agent\credentials.json`，以后不用再登。

### 3. 在 Magpie 里安装本插件

1. Magpie → 顶部「**插件**」→「**发现**」
2. 滚到页面底部「**已有想装的？**」
3. 输入框填：`magpie-freepi-bridge`
4. 点「**安装**」，等提示「已安装」
5. 切到「已安装」，确认它是「**开启**」

> 不要用搜索框找——npm 搜索索引对新包有延迟。直接填包名最稳。也可以填 `github:duruoxian/freepi-magpie-bridge`。

装好后打开「**供应商**」：**FreePi 已经出现，显示「已登录」，自动带出当前账号的免费模型**。不需要 `magpie provider add`，也不用填任何 key——插件自己声明供应商、自己生成并保管本机密钥。

### 4. 给 agent 选模型

- **ZCode**：Magpie →「Agent」→ ZCode → 选 `freepi/deepseek-v4.1-flash`；重启一次 ZCode，在它的模型列表里选同一项。
- **Claude Code / Codex / opencode**：同样在 Magpie 的「Agent」页点选，或 `magpie claude freepi/glm-5.3-flash`。

在 agent 里发一句话，能回就通了。

---

## 验证

```bash
magpie providers        # 应看到 FreePi
magpie provider freepi  # 显示已登录和模型列表
magpie provider test freepi   # 真实发一条请求
```

## 需要什么

| 依赖 | 说明 |
| --- | --- |
| Node.js ≥ 22.19 | `node -v` |
| Magpie | 已安装并能打开设置页 |
| free-pi-cli | 已登录：`npx -y free-pi-cli@latest` |
| agent（可选） | ZCode、Claude Code、Codex、opencode 等 |

## 模型

默认只列**每日免费额度**内的模型（以 `magpie provider freepi` 为准，模型会变）。需要积分的模型默认不列，直接请求会返回 `403 model_requires_credits`。想连积分模型一起列出，在插件环境里设 `FREEPI_BRIDGE_INCLUDE_PREMIUM=1`。

免费通道是**账号级 5 次请求/小时**；对 agent 来说很紧，长期用建议 `/buy-credits`。

## 配置

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `FREEPI_BRIDGE_PORT` | `18442` | 桥监听的端口 |
| `FREEPI_BASE_URL` | `https://api.freepi.ai` | 上游地址 |
| `FREEPI_BRIDGE_MODELS` | 空 | 逗号分隔的模型 id，设置后不再自动取目录 |
| `FREEPI_BRIDGE_INCLUDE_PREMIUM` | 空 | `1`：连需要积分的模型一起列出 |
| `FREEPI_BRIDGE_INCLUDE_DEFENSE` | 空 | `1`：列出 defense 分组的模型 |
| `FREEPI_BRIDGE_CREDENTIALS` | `~/.free-pi/agent/credentials.json` | 登录态文件位置 |
| `FREEPI_BRIDGE_KEY` | 自动生成 | 桥的访问密钥；不设则读/生成 `FREEPI_BRIDGE_KEY_FILE` |
| `FREEPI_BRIDGE_KEY_FILE` | 日志同目录的 `bridge.key` | 密钥文件（权限 0600） |
| `FREEPI_BRIDGE_LOG` | 插件数据目录下的 `bridge.log` | 日志文件 |

## 手动运行（不装插件也能用）

```bash
git clone https://github.com/duruoxian/freepi-magpie-bridge
cd freepi-magpie-bridge
node bridge.mjs
# 首次运行会生成 bridge.key；请求要带 Authorization: Bearer <那个 key>
```

窗口关掉桥就断，适合临时调试。要用在 Magpie 里，就装插件——它会自动配好供应商和密钥。

## 排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 供应商页没有 FreePi | 插件没开 | 插件页确认「开启」，重启 Magpie |
| 桥返回 `503 free-pi 未登录` | free-pi-cli 没有登录态 | 跑一次 `npx -y free-pi-cli@latest` 登录 |
| `401 invalid or expired token` | 登录过期 | 同上，重新登录后桥会自动用新 token |
| `401 缺少或错误的访问密钥` | 请求没带 bridge.key | 把插件关一下再开；仍不行就重装插件 |
| `403 拒绝非回环 Host` / `拒绝带 Origin` | 浏览器页面或反代在调桥 | 这是有意的：只允许本机 Magpie 直连 |
| `403 model_requires_credits` | 该模型要积分 | 换 flash 系列免费模型 |
| `403 image_input_not_allowed` | FreePi 只收纯文本 | 去掉图片、附件 |
| `429 hourly_ceiling` | 免费通道 5 次/小时用完了 | 等一小时，或 `/buy-credits` |
| ZCode 里选不到 freepi | ZCode 启动时读模型列表 | 重启 ZCode；在 Magpie 供应商页确认模型没被取消 |
| Magpie 连不上 18442 | 桥没起来 | 确认插件是 on，或手动 `node bridge.mjs` |

## 说明与风险

- **服务条款**：本桥绕过了 FreePi CLI 的广告与 harness，直接调用其 API，这违反 FreePi 条款（§2、§6）。账号可能被降级到 abuse 档或封禁，风险自负；公开分发或商用前请先取得 FreePi 的书面许可。
- **数据**：FreePi 条款说明会使用会话轨迹训练模型，并可能共享或出售这些数据。
- **本机密钥**：桥除 `/health` 外每条路由都要 `Authorization: Bearer <bridge.key>`，并拒绝非回环 Host 和任何带 Origin 的请求；浏览器页面和本机其它程序用不了你的额度。密钥在 `~/.config/magpie/freepi/bridge.key`（0600），别外发。
- **登录凭证**：`~/.free-pi/agent/credentials.json`，等同密码，别提交、别外发。

## License

MIT
