# magpie-freepi-bridge

> 作者：[duruoxian](https://github.com/duruoxian) · 有问题请开 [Issue](https://github.com/duruoxian/freepi-magpie-bridge/issues)

**简体中文** · [English](README.en.md)

把 [FreePi](https://freepi.ai) 的免费额度接进 [Magpie](https://usemagpie.ai)，让 Claude Code、Codex、opencode 等任何 agent 都能选到 FreePi 的模型。

```
agent ──► Magpie ──► 本地桥 127.0.0.1:18442/v1 ──► api.freepi.ai/v1
```

> [!WARNING]
> **FreePi 的服务条款不允许这样用。** 它的免费推理由自家 CLI 里的广告支撑，条款 §2/§6 禁止用技术手段绕过广告、用量控制或终端 harness，也禁止通过未授权的 API、代理或逆向端点直接取推理。本桥正是直接调用它的 API、不上报广告展示，**可能让账号被降级到 abuse 档（回注入指令/只给通知）或被封禁**。请自行确认你有权这样使用；商用或公开分发前应先取得 FreePi 的书面许可。
>
> FreePi 的条款还说明它会用会话轨迹训练模型，并可能共享或出售这些数据。选择免费模型前请知悉这一点。

- 插件负责两件事：**随 Magpie 启停本地桥**，并**声明 FreePi 供应商**——装好即已登录，不用手工 `magpie provider add`。
- 桥的访问密钥由插件生成、存在 Magpie 数据目录，只交给 Magpie；桥除 `/health` 外每条路由都校验它，并拒绝非回环 `Host` 和任何带 `Origin` 的请求——浏览器页面和本机其它程序都用不了你的额度。
- 桥每次请求都从 free-pi-cli 的登录态现读 token：**重新登录后自动生效**，插件里不需要填任何密钥。
- 只监听 `127.0.0.1`，不对外暴露；请求体和响应（流式、`tool_calls`、`reasoning_content`）原样透传。

## 需要什么

| 依赖 | 说明 |
| --- | --- |
| Node.js ≥ 22.19 | `node -v` |
| Magpie | 已安装并能打开设置页 |
| free-pi-cli | 已登录：`npx -y free-pi-cli@latest`，能进对话即可 |

## 安装

```bash
magpie plugin add github:duruoxian/freepi-magpie-bridge
# 或从 npm：magpie plugin add magpie-freepi-bridge
```

打开 Magpie 设置页，`FreePi` 供应商已经出现并显示「已登录」，模型目录由桥自动拉取。

## 验证

```bash
magpie providers                       # 应看到 FreePi
magpie provider freepi                 # 9 个模型，状态 signed in
magpie provider test freepi            # 真实发一条 chat 请求
```

给某个 agent 用：

```bash
magpie opencode freepi/deepseek-v4.1-flash
magpie claude freepi/glm-5.3-flash
```

## 模型

默认只列**每日免费额度**内的模型（以 `magpie provider freepi` 为准，模型会变）。
需要积分的模型（例如 `kimi-k3.1-pro`）默认不列出，直接请求会返回 `403 model_requires_credits`。
想连积分模型一起列出，在插件环境里设：

```bash
FREEPI_BRIDGE_INCLUDE_PREMIUM=1
```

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
| 桥返回 `503 free-pi 未登录` | free-pi-cli 没有登录态 | 跑一次 `npx -y free-pi-cli@latest` 登录 |
| `401 invalid or expired token` | 登录过期 | 同上，重新登录后桥会自动用新 token |
| 桥返回 `401 缺少或错误的访问密钥` | 请求没带 bridge.key | 用插件安装；手动调用时带上 `Authorization: Bearer <bridge.key>` |
| 桥返回 `403 拒绝非回环 Host` / `拒绝带 Origin` | 浏览器页面或反代在调桥 | 这是有意的：只允许本机 Magpie 直连 |
| `403 model_requires_credits` | 该模型要积分 | 换 flash 系列免费模型 |
| `403 image_input_not_allowed` | FreePi 只收纯文本 | 去掉图片、附件 |
| Magpie 连不上 18442 | 桥没起来 | 确认插件是 on（`magpie plugin list`），或手动 `node bridge.mjs` |
| 模型列表里没有想要的 | 供应商没勾选 | `magpie provider models freepi +模型名` |

## 说明

- **服务条款**：本桥绕过了 FreePi CLI 的广告与 harness，直接调用其 API，这违反 FreePi 条款（§2、§6）。账号可能被降级或封禁，风险自负；公开分发前请先取得 FreePi 的书面许可。
- **数据**：FreePi 条款说明会使用会话轨迹训练模型，并可能共享或出售这些数据。
- 账号额度、条款、数据处理规则都以 FreePi 为准：<https://freepi.ai>。
- 桥读的是你本机的 `~/.free-pi/agent/credentials.json`，等同密码，别提交、别外发。

## License

MIT
