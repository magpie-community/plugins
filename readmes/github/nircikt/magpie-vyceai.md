# Vyce AI magpie provider 插件
把 [Vyce AI](https://vyceai.com) 接入 magpie 的 provider 插件。

## 生态调研与整合点

全网检索到的 Vyce AI 相关生态（2026-12-28）：

| 项目 | 类型 | 状态 / 可借鉴点 |
|---|---|---|
| `SunnyRx/opencode-vyceai-auth` | 唯一公开 magpie/OpenCode 插件 | API key + 控制台 Cookie 登录、余额/签到卡；对接的是改版前 `/user/balance`、`/user/daily-reward` 与 `session` cookie，当前面板已移除 |
| `cheeseonamonkey/pi-vyceai-provider` | Pi 扩展 | 静态模型表 + 人工抄录价格，2026-07 快照，模型已大批 `paused` |
| `susmnavorasem/Vyce-Proxy`、`WormAlien/hub-cc` | 本机代理 / 多 key 轮换 | 多 key 轮换思路 |
| `fffonion/yahu`、`etwicaksono/budgetmate`、`jhopan/PanRouter` | 用量统计 / 通用适配器 | OpenAI 兼容对接 |

本插件把这些经验重新整合、按 **2026-12-25 改版后的真实站点**重写：

1. **不再硬编码过时模型表**：`GET /v1/models` 动态目录 + 10 分钟缓存 / 30 秒失败退避 / 静态兜底，只暴露账号真正可用的模型（当前 `gpt-6-luna`、`deepseek-v4.1-flash-1214`），`paused` 模型自动消失。
2. **接入真实额度接口**：`/api/dashboard` + `vyce_session` Cookie，展示「今日额度 used / daily+extra」「UTC 零点重置」「20 req/min · 4 并发 · 32K 输出」。
3. **移除已不存在的签到**：站点已无美元余额与每日签到，插件显式 `checkin → inactive`，不谎报到账。
4. **双协议实测**：默认 OpenAI `/v1/chat/completions`，Anthropic `/v1/messages` 亦可用，可用 `magpie model api vyceai/<model> anthropic` 按需切换。
5. **精确错误映射**：`invalid_api_key` → 401（账号失效）；`model_disabled` → 404（只搁置该模型）；429 保留 `Retry-After`；非 `vyceai.com` 上游拒绝。
6. **凭据合规**：API key 落顶层 `key`，会话 Cookie 落 `metadata.cookieHeader`（宿主落盘白名单），兼容旧插件的 `metadata.cookie` / `session_cookie` / 顶层 `cookie`，Cookie 过期只 `signIn:"kept"`，不影响对话。

## 安装

```sh
magpie plugin add github:nircikt/magpie-vyceai#<sha>
magpie provider on vyceai
```

或用插件面板添加 `github:nircikt/magpie-vyceai`。

想用「浏览器扩展桥」时，装上插件后插件目录里的 `extension/` 就是随包发布的 MV3 扩展源码（加载步骤见「方式⑤」）。

## 登录

五种方式，按「要不要关浏览器 / 要不要装扩展」挑一个：

| 方式 | 需要关浏览器 | 需要装扩展 | 适合谁 |
|---|---|---|---|
| ① API key | – | – | 想最稳、手动建一把 |
| ② 读取本机浏览器登录 | **要完全退出** | – | 愿意关浏览器、想直接复用日常登录态 |
| ③ 受控浏览器登录 | 不用 | – | 浏览器开着、不想装扩展（推荐默认） |
| ④ 粘贴控制台 Cookie | 不用 | – | 手动复制 cookie 兜底 |
| ⑤ 浏览器扩展桥 | 不用 | 要 | 不关浏览器、也不想开小窗 |

`magpie plugin login vyceai` 也可以只走方式①：key 必填、控制台 Cookie 可选（只影响额度卡片，对话不受影响）。

### 方式②：读取本机浏览器登录（自动建 API Key）

浏览器里已经登录过 `vyceai.com` 时选这一项：插件直接读本机 Chrome / Edge / Brave / Chromium 里已登录的 vyceai 会话（`vyce_session`），自动创建 API Key。

**必须在浏览器完全退出后才有效**：Chrome 127+ 的 cookie 是 App-Bound Encryption（v20），浏览器运行中 cookie 文件还被独占锁定 —— 任何非管理员进程都读不到；把 profile 复制到别处 cookie 会全部失效。这是系统限制，不是插件 bug。

1. 不预检进程名：直接对每个候选 profile 起一个临时无头实例（随机端口、`--headless=new`）。
2. 起不来 / 端口不就绪 / 起来就退 → 记为「该 profile 被占用（浏览器可能还开着）」，继续试下一个候选 —— 不会因为 Edge 常驻后台就把整个流程判死。
3. 起来后用 CDP 读 cookie → 校验 `GET /api/me` → `POST /api/keys` 建一把名为 `magpie-vyceai` 的 Key。
4. 收尾用 CDP `Browser.close`，超时未退才按插件自己 spawn 的 PID 兜底结束。

浏览器关不掉（标签页太多）就改用下面的 **方式③** 或 **方式⑤**。

### 方式③：受控浏览器登录（不动日常浏览器，自动建 Key）

插件用自己的持久 profile（win32 `%LOCALAPPDATA%\magpie-vyceai`，其它平台 `~/.cache/magpie-vyceai`），完全不碰你日常浏览器的标签页：

1. 已有 `Network\Cookies` 时先无头静默读，命中就建 Key —— 通常第二次开始不用再登录。
2. 没有命中就开一个独立小窗（1000×780）让你在小窗里登录一次；每 800ms 轮询一次 cookie。
3. 拿到 `vyce_session` → 校验 → 建 Key → 自动关窗；上限 5 分钟。
4. 你手动关掉小窗会立刻报「登录窗口已关闭」，不会傻等 5 分钟。

### 方式④：粘贴控制台 Cookie（自动建 Key）

粘贴 `vyceai.com` 的 `vyce_session`（或整条 Cookie 头），插件校验 `/api/me` 通过后同样自动建 Key；Cookie 无效会直接报错，不会留下半截凭据。

### 方式⑤：浏览器扩展桥（推荐给不想关浏览器的人）

扩展的 `chrome.cookies` 权限由浏览器授权，能读 HttpOnly，也不受 App-Bound 加密影响 —— 这是唯一「不关浏览器、读真实本机 profile、不注入进程」的正规路线。

加载扩展（只需一次）：

1. 浏览器地址栏打开 `chrome://extensions`，打开右上角「开发者模式」。
2. 点「加载已解压的扩展程序」，选择 **插件目录下的 `extension/`**（登录时插件会把绝对路径写进提示里，直接照抄）。
3. 在浏览器里登录着 vyceai 的状态下，点工具栏的扩展图标「Vyce AI 登录态桥（Magpie）」→ 「发送 vyceai 登录态给 Magpie」。

扩展只做一件事：把 `vyceai.com` 域的 cookie POST 到本机 `127.0.0.1` 的 17999 / 17998 / 17997（第一个能连上的就用），**不上传任何第三方**；插件收到后校验 `/api/me` 并建 Key，最多等 120 秒。

若提示「Magpie 没在等」，说明插件还没进入等待状态：先在 Magpie 里点这一项登录，再点扩展按钮。

## 站点实测参数（2026-12-28）

| 项 | 值 |
|---|---|
| 每日额度 | `daily = 1,000,000` tokens，UTC 00:00 重置 |
| 一次性额外额度 | `extra = 1,000,000` tokens（新号首日合计 2M） |
| 速率 | 20 请求/分钟、4 并发、单 reply ≤ 32,000 tokens |
| 可用模型 | `gpt-6-luna`（1.05M）、`deepseek-v4.1-flash-1214`（1M）；`gpt-6.2-sol`、`qwen4-35b` 当前 `paused` |
| 邀请 | 每好友 +1M/日，需 3 天 + 2 万 token 且 14 天内活跃；**当前关闭** |

限额以服务器 `/api/dashboard` 为准，站点随时可能调整。

## 自检

```sh
node scripts/check.mjs
node --test tests/*.test.mjs
```

## 已知限制

- 站点没有 Claude 模型，Anthropic 协议入口会映射到站点实际提供的模型。
- 额度卡片依赖会话 Cookie（App-Bound 保护，需手动从浏览器复制），Cookie 过期需重新粘贴。
- 20 RPM / 4 并发是站点账号级硬限制，高并发 agent 需自行控制节奏；插件不绕过该限制。
- 站点历史上有整站停服与模型 `paused` 机制，不适合作为唯一上游。

## License

MIT
