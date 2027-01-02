# 夸克 Kbot for Magpie

把夸克浏览器 / Kbot 里的模型接入 Magpie，供 Magpie、OpenCode、Claude Code 等走
OpenAI 兼容接口的 Agent 使用。

- 通过夸克浏览器扫码登录授权，不需要 API Key。
- 支持 Qwen3.8-Flash / Max、DeepSeek-V4、GLM-5.3、Kimi-K2.7-Code、MiniMax-M2.5。
- 额外的 `kbot-agent` 模型可以执行 Kbot Agent 网页任务（需要原生浏览器登录）。
- 支持多账号、登录状态卡片。
- 平时**不需要常驻浏览器窗口**：插件按需短暂启动无头夸克取签名参数，其余请求都
  由插件自己用普通 HTTP 发出。

> Kbot 没有公开 API，每个请求都要带夸克内核生成的 `kps_wg` / `sign_wg` 和 WSG
> 签名。登录时会出现一个扫码窗口；登录成功后插件关闭该窗口。之后聊天走**直接
> HTTP**：签名参数由 `chrome.publicParamsPrivate.ucParams` 和
> `chrome.quarkWirelessSecurityGuardPrivate.sign` 提供，插件会让无头夸克在需要时
> 短暂启动一次，把参数缓存起来复用（约 2 分钟刷新一次），平时不保留浏览器进程。
> 协议细节见 [docs/kbot-protocol.md](docs/kbot-protocol.md)。

### 为什么还需要夸克二进制

试过完全绕开浏览器直接 HTTP：

- 只带 Cookie 请求 `/api/v2/chat`：`403 EX015 签名错误`；
- 带上夸克原生 `ucParams`（`kps_wg` / `ut` / `mt` / `xs`）和请求签名：
  可以 200 直接返回 SSE；
- 但 `ucParams` 和签名来自夸克内核，且会轮换，浏览器关掉后原有参数很快失效。

签名来自 `chrome.quarkWirelessSecurityGuardPrivate.sign` 和
`chrome.publicParamsPrivate.ucParams`，是夸克内核的私有安全模块，无法在 Node
里复刻。所以插件不重写签名，而是让夸克**短时无头运行**，从原生 API 取到签名
参数（以及 `session_id`），再由插件自己拼请求、发请求、解析 SSE——不显示窗口，
也不用一直保留夸克进程。

## 安装

```bash
magpie plugin add github:Johorion/magpie-quark-kbot
```

安装后 provider 名为 `quark`，模型 ID 形如 `quark/qwen3.8-flash`。

## 登录

在 Magpie 界面的 Quark 账号卡片里选择登录方式，或用 CLI：

```bash
magpie plugin login quark 1   # 打开夸克浏览器扫码登录（推荐，支持 Agent）
magpie plugin login quark 2   # 复用本机夸克浏览器（需先完全退出夸克）
```

### 1. 打开夸克浏览器登录（推荐）

插件打开一个夸克窗口并自动点开「会员中心 / 扫码登录」。每次都会新建一个**全新、
未登录**的夸克配置目录（并清掉可能残留的 Cookie），所以窗口不会一打开就是上次
那个账号，可以反复用这个方式添加不同账号。用夸克 App 扫码后：

- 自动读取登录态并保存；
- 关闭扫码窗口，之后聊天走直接 HTTP，只在需要签名时短暂启动无头夸克；
- 保留这个夸克配置目录，签名参数和原生登录下次 Magpie 启动可直接复用；
- 支持普通模型和 `kbot-agent`。

### 2. 复用本机夸克浏览器

读取 `%LOCALAPPDATA%\Quark\User Data` 里已登录的 Cookie。

- 需要先**完全退出夸克浏览器**（运行中 Cookie 数据库被锁定）。
- 导入的是 Web Cookie，没有夸克原生账号，**不支持 `kbot-agent`**。

### 3. 扫码 / 手机号登录（纯 HTTP，本地登录页）

插件起本地登录页（`lib/up/login-page.mjs`），
浏览器打开后可用夸克 App 扫码或手机号 + 短信验证码登录；拿到 `serviceTicket` 后用
`basicInfoByTicket` 取账号信息。之后聊天/额度走纯 HTTP harness 通道（`lib/up/harness.mjs`），
不需要启动夸克浏览器。

### 4. 从本机导入（夸克浏览器扩展日志）

读取本机夸克浏览器的扩展本地存储日志
（`<User Data>/Default/Local Extension Settings/<扩展>/*.log`），解析出已登录账号的
`nickname / uId / utdId / kps_wg / sign_wg / vcode / service_ticket`，直接走纯 HTTP harness 通道。

- 需要本机夸克浏览器里登录过 Kbot（扩展日志里要有这些字段）。
- 可批量导入：日志里所有账号都会加入 Magpie；重名时用「昵称 + uid 后 6 位」区分。
- 续期 = 重读扩展日志，不发网络请求。


## 模型

| 模型 ID | 说明 |
| --- | --- |
| `quark/qwen3.8-flash` | 默认，千问多模态，1M 上下文 |
| `quark/qwen3.8-max` | 千问旗舰 |
| `quark/deepseek-v4-pro` | DeepSeek V4 Pro |
| `quark/deepseek-v4.1-flash-1017` | DeepSeek V4.1 Flash |
| `quark/glm-5.3` | 智谱 GLM-5.3 |
| `quark/kimi-k2.7-code` | Kimi K2.7 Code |
| `quark/MiniMax-M2.5` | MiniMax M2.5 |
| `quark/kbot-agent` | Kbot Agent（网页操作 / 任务），需要浏览器扫码登录 |

所有模型都按 Magpie 的 OpenAI 兼容接口暴露，支持流式输出。Kbot 的聊天接口本身
不暴露原生 function calling，因此模型不会返回 OpenAI 工具调用；需要工具时请让
上层 Agent 用文本/命令方式完成。

`kbot-agent` 的任务由 Kbot 服务端异步执行，通常十几秒完成；体验版账号在额度或
并发受限时可能排队。插件在 2.5 分钟后返回超时错误（Magpie 网关本身在 3 分钟
取消），此时任务可能仍在夸克窗口里继续执行。

## 多账号

Magpie 会自动把第一个账号存为 `quark`，后续账号存为 `quark#xxxxxx`。每个账号
有独立的夸克配置目录和 Cookie，切换账号时插件会切换到对应的无头会话。

建议第二个账号也使用「打开夸克浏览器登录」，这样两个账号都保留原生登录，Agent
都能用。

## 用量卡片

`auth.usage` 会显示账号名（原生登录时是夸克昵称）以及真实订阅额度。额度来自
夸克自己的「设置 → 个人中心 → 额度管理」页（`chrome://quark-settings`）：

- **可用额度**：例如 `2,000 可用`（体验额度 / 套餐剩余）；
- **5 小时限额**、**7 天限额**：各窗口剩余百分比和重置/计时说明。
- **套餐名**：`member_name` 为空或含宿主免费套餐字样（`free` / `trial` / `免费` / `试用` / `体验`）时
  上报「积分用户」，其它套餐名原样上报。宿主 `provider.FreePlan()` 遇到这些字样会把席位当免费套餐
  （显示「免费 · 不花额度」并隐藏额度条），而 Kbot 每次调用实际扣 5 小时 / 7 天积分。

采集方式：插件按需短暂启动一个无头夸克，新开一个 `chrome://quark-settings` 标签页，
点开「额度管理」读取渲染后的数字（背后的 `agent-member` 接口是 wg 加密的，直接调
需要原生签名，所以读取页面更稳），读完关闭标签页。结果缓存 5 分钟，避免频繁启动
浏览器；首次打开账号卡片可能多等几秒。

> 早期版本只读 Kbot 聊天状态里的 `qk-search-bar-model-state.totalRemaining`，体验版
> 该值是 `-1`，所以显示不到额度；现已改为读上面的额度管理页。

查看卡片：

```bash
magpie quota quark --json
curl -s http://127.0.0.1:3425/v1/magpie/quotas
```

## 常用命令

```bash
magpie plugin list              # 确认 quark 已安装/已登录
magpie provider test quark      # 用默认模型跑一次聊天
magpie plugin logout quark      # 退出账号
```

插件还提供两个命令（在支持命令的 Magpie 界面中可用）：

- `quark-status`：查看登录状态和当前账号；
- `quark-models`：列出模型。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 提示找不到夸克 | 安装夸克浏览器，或设置环境变量 `QUARK_PATH=D:\Quark\quark.exe` |
| “夸克浏览器正在运行，无法读取登录数据” | 完全退出夸克后重试，或改用「打开夸克浏览器登录」 |
| 登录过期 / 401 | `magpie plugin logout quark` 后重新登录 |
| 聊天没有响应 | 确认账号是「打开夸克浏览器登录」添加的（直接模式需要原生登录来签名）；查看 Magpie 日志 |
| `kbot-agent` 返回登录卡片 | 该账号是 Cookie 导入的，改用浏览器扫码登录重新添加 |
| 页面白屏 / 停在 `/quarkchat` | 插件会自动拦截该路由并留在 `/work`；如果手动打开过 Kbot，关闭多余标签页后重试 |

## 开发

```bash
# 抓包：启动临时夸克配置并记录 Kbot 的 API/SSE
node scripts/capture-kbot.mjs --browser quark --timeout 1800 --keep-open

# 用已登录的原生配置重抓聊天 + Agent（含 chat/snap 轮询）
node scripts/recapture-api.mjs

# 在已登录的调试页面里发一条消息并打印原始帧
node scripts/cdp-work-poll.mjs --port 9333 --text "你好，只回复 ok"

# 直接验证会话 / OpenAI 兼容层（不经过 Magpie）
node scripts/test-session.mjs
node scripts/test-loader.mjs "" qwen3.8-flash "你好"
node scripts/test-plugin.mjs qwen3.8-flash "你好"          # 走插件 loader
node scripts/test-plugin.mjs kbot-agent "打开 example.com"  # Agent 任务

# 抓 Agent 的 snap / req-detail 请求（校准直接 HTTP 的 Agent 流程）
node scripts/capture-agent.mjs
```

`scripts/`、`tmp/` 只用于开发，不会打进插件包。
