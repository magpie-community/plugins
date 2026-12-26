<p align="center">
  <img src="assets/portal-hub.png" width="128" alt="Portal Hub · 鹊枢 logo">
</p>

<h1 align="center">Portal Hub · 鹊枢</h1>

**把本机 Magpie 网关安全地交给手机、外部 Agent 和第三方 OpenAI 兼容客户端。**

Portal Hub 是 Magpie 的一个**供应商类型插件**。它不提供模型，而是在本机 Magpie 网关（`127.0.0.1:3425`）前面加一层反代（`3486`），再用 Cloudflare 隧道、局域网或可选的 Gradio 实验隧道把反代暴露出去。反代负责固定密钥鉴权、模型白名单和请求日志——外部客户端拿到的是一个带鉴权的 OpenAI 兼容端点，而不是裸奔的网关。

---

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
  <a href="https://www.npmjs.com/package/magpie-portal-hub"><img src="https://img.shields.io/npm/v/magpie-portal-hub.svg" alt="npm"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Node%20%7C%20Bun-lightgrey" alt="Platform">
  <img src="https://img.shields.io/badge/Magpie-provider%20plugin-6e6e73" alt="Magpie">
</p>

> 徽章说明：本项目尚无 CI workflow，因此**不提供构建状态徽章**；npm 徽章取自 registry，License 徽章指向仓库根目录的 `LICENSE`（MITNC-1.0）。

> **1.1.1 更新**：需求端访问时只暴露面板勾选的模型（`/v1/models` 列表与单模型详情均按白名单收窄）；此前版本新增了 Gradio 实验隧道与「仅所选」筛选。详见 [CHANGELOG.md](CHANGELOG.md)。

## 打开控制面板（最便携）

不用记端口、不用找 URL：打开 Magpie 的 **用量** 页，在 **Portal Hub 卡片** 右下角点 **「打开控制面板」**。

<p align="center">
  <img src="assets/usage-card.png" width="560" alt="Magpie 用量页卡片：右下角「打开控制面板」">
</p>

> 该入口只出现在 **用量页卡片 / 菜单栏面板**；供应商详情页没有这个按钮。面板启动后也可以直接访问 `http://127.0.0.1:3455`（占用则 `3456`）。
>
> ⚠ **版本要求：Magpie ≥ 0.1.5169** 才支持 usage card actions。低于 0.1.5169 的 Magpie 不会显示「打开控制面板」，也不会调用 `auth.action`；此时请直接用上面的面板地址访问。

## 特性

- **双模隧道** — 填永久域名即直接激活（不拉临时隧道）；留空则自动拉起 `cloudflared` 临时隧道并从日志轮询 `trycloudflare.com` 地址。临时隧道以 detached 模式运行，Magpie 热重载/重启不会杀掉它，下一任宿主按命令行收养，**临时地址保持稳定**。
- **Gradio 实验隧道（可选）** — 面板可切到 Gradio 公共中继（`gradio.live`），地址随机、约1周失效，仅作临时备用；默认不启用。
- **固定密钥（`ph-…`）** — 插件自签发，密钥固定不变，只有点「重新生成」才换，旧密钥立即失效。每个密钥=一个客户端身份，用于日志归属与调用计数。
- **模型白名单** — 面板扫描 Magpie 已启用模型（带 免费/倍率/上下文 徽标），勾选哪些模型允许走隧道；反代对推理端点强制校验，未在白名单 → `403`；`/v1/models` 也只返回勾选的模型。
- **Magpie 原生开关叠加收窄** — 供应商卡片 → *Plugin options* 的「只允许免费模型」「只允许路由组」在白名单之上再收窄，改动实时生效（每次校验实时读取，无需重启）。
- **请求日志** — 反代记录每个请求（时间 / 客户端密钥 / 模型 / 状态 / 耗时 / 来源 IP / 路径 / User-Agent），面板「日志」模块限高 420px 可滚动、可一键清空。
- **局域网共享** — 面板内嵌 LAN 控件：总开关、网关密钥、LAN 地址、加入链接。
- **二维码** — 面板为隧道调用地址生成二维码，手机扫码即填。
- **降级优于崩溃** — 反代 / 隧道 / 面板 / 健康探测四个子系统各自独立 try/catch，任一失败只关掉该子系统并标记 `degraded`，不影响其余功能，也不影响 Magpie 宿主。

## 架构

<p align="center">
  <img src="assets/architecture.svg" width="720" alt="Portal Hub 架构图：客户端经 Cloudflare 隧道或 LAN 进入 3486 反代，再转发 Magpie 3425">
</p>

反代五步：① 校验 `ph-` 密钥 → ② 校验模型白名单 → ③ 剥掉真实 IP 头 → ④ 流式转发 → ⑤ 写入请求日志。

反代与面板都只监听 `127.0.0.1`，**只有反代被隧道指向**，面板永远不经过公网。

## 快速开始

**前置依赖**

| 依赖 | 用途 | 必需？ |
|---|---|---|
| Magpie（本机运行，≥ 0.1.5169） | 上游网关 `3425`、模型数据源；用量卡片动作需 Magpie 0.1.5169+ | 是 |
| Node.js ≥ 18 或 Magpie 的 Bun 宿主 | 运行插件（纯 `node:*` API，无 npm 依赖） | 是 |
| `cloudflared` | 临时隧道模式 | 临时隧道时必需；**面板支持一键安装**（官方 release + SHA256 校验）；永久域名 / 纯 LAN 模式不需要 |

**安装（npm，推荐）**

```bash
magpie plugin add magpie-portal-hub
```

也可以锁定版本，或从 Git / 本地目录安装：

```bash
magpie plugin add magpie-portal-hub@0.2.6
magpie plugin add github:likou123/magpie-portal-hub
magpie plugin add ./magpie-portal-hub
```

安装后在 Magpie → 供应商 → **Portal Hub · 鹊枢** → 点击 **启用 Portal Hub（一键）**（OAuth 形态一键启用，不弹浏览器、不需要输入任何东西）。

插件依次启动：加载配置 → 反代 `3486` → 固定密钥（首次自动签发一个「默认客户端」）→ 隧道 → 健康探测 → 面板 `3455`/`3456`。

> 安装命令以你的 Magpie 版本为准；如果 CLI 不支持某一种来源，也可以在 Magpie 的插件管理界面里添加。

## 登录、凭据与模型

- **登录什么**：Portal Hub 不登录任何第三方厂商，只连接本机 Magpie 网关 `127.0.0.1:3425`，通过 Cloudflare 隧道或 LAN 对外提供 OpenAI 兼容端点。
- **怎么登录**：在 Magpie 供应商卡片点「启用 Portal Hub（一键）」即可；外部客户端使用面板签发的 `ph-…` 固定密钥（`Authorization: Bearer ph-…`、`x-api-key` 等均可）。
- **凭据存哪**：`~/.cache/magpie/portal-hub-keys.json`（含明文与 sha256，敏感）；面板列表只显示头尾掩码，明文只在创建/重新生成弹窗显示一次。
- **有哪些模型**：插件不登记自己的模型目录；通过面板「供应商列表」勾选 Magpie 已有模型，作为白名单对外中转。列表显示完整 `provider/model` ID。

**打开面板**

| 入口 | 位置 |
|---|---|
| 卡片动作「打开控制面板」（需 Magpie ≥ 0.1.5169） | Magpie **用量页账号卡片** / **菜单栏面板**（用本机默认浏览器打开） |
| 直接访问 | `http://127.0.0.1:3455`（3455 被占用时插件自动回退 `3456`） |

> 「打开控制面板」**不会出现在供应商详情页**；插件也**不会自动弹浏览器**——Magpie 会频繁热重载宿主，自动打开会反复弹窗。卡片动作只返回面板 URL。

## 面板说明

面板采用 Magpie 风格的配色与排版（960px 宽、1px 细线卡片），支持**浅色 / 深色主题**（右上角太阳 / 月亮按钮切换，选择保存在浏览器本地）。按以下顺序组织五个模块：

### ① 隧道

- 状态点 + 当前隧道地址 + 「复制地址」「立即探测」按钮；模式铭牌（临时隧道 / 永久隧道）。
- 未检测到 `cloudflared` 时，面板顶部会显示提示：可「一键安装 cloudflared」（自动下载并部署，默认经 gh-proxy 加速，SHA256 校验），或改用永久域名；安装完成需重启 Magpie。
- 元信息行：在线状态 · 重启次数 · 上次探测结果 · 反代端口与运行状态。
- **调用地址（OpenAI 兼容）**：`<隧道地址>/v1`，可「复制地址」或「刷新地址」；右侧二维码即扫即用。
- **永久域名**：填入已在 Cloudflare 配好的域名 →「启用永久隧道」即停掉临时隧道、直接激活，铭牌同步变为「永久隧道」；「改用临时隧道」清空后隧道自动重拉。
- **实验隧道（可选）**：面板「实验隧道」可启用 Gradio 公共中继（`gradio.live`），不需要 cloudflared；地址随机、约1周失效，且经第三方中转，仅建议临时测试；启用前会弹窗确认限制。

### ② 固定密钥

- 签发新密钥（可填客户端名称，如「手机」）。
- 列表显示：图标、名称（点击重命名）、**掩码密钥**（只显示头尾，中间打星）、调用次数。
- 行内操作：**换图标**、**重新生成**、**删除**。

> ⚠ **明文只在创建 / 重新生成的弹窗里显示一次，且只能复制一次**（复制后弹窗内的明文即被替换为「已复制，密钥已隐藏」，关闭后无法再次查看）。列表里只有掩码，**没有行内复制完整密钥的按钮**。弄丢密钥只能重新生成（旧密钥立即失效）。

### ③ 供应商列表（模型白名单）

- 列出 Magpie 已启用的模型，**显示完整 `provider/model` ID**（客户端配置时直接照抄），带 免费 / 倍率 / 上下文 徽标。
- 快捷筛选：**全选/全不选/只选免费**，以及 **仅所选**（只显示已勾选的模型）；勾选后点「保存」。
- **强制白名单** 复选框：关 = 放行全部（初次上手友好）；开 = 严格按勾选放行。
- 右键（或长按）模型条目可复制模型 ID。

> Portal Hub **不是模型供应商**，它只中转 Magpie 里已有的模型。因此插件**不登记供应商模型列表**——Magpie 卡片上会显示「未暴露模型」，这是有意设计，不是故障（Magpie 的 per-agent 模型勾选没有 per-provider 白名单字段，且本插件不实现 `fetch`，把模型列进 Magpie 会让 Agent 选中后请求失败）。

### ④ 局域网共享

- 总开关（关闭 / 开启）。
- LAN 地址（OpenAI 兼容）：`http://<LAN IP>:3425/v1`，可「复制地址」或「刷新地址」。
- 网关密钥：输入框**只读显示当前密钥**；「复制密钥」复制明文，「重置密钥」清空后由后端生成新的随机密钥。
- 加入链接：`http://<LAN IP>:3425/join`，可复制 / 刷新；是否已设置加入密码会在下方提示。
- 「允许地址 (CIDR)」白名单：面板**只读展示**，需在 Magpie 主设置里维护。

> ⚠ 开关/密钥写入配置后，若局域网仍连不上，**需要重启 Magpie** 使监听地址生效（面板会明确提示，不假装能热改一切）。

### ⑤ 日志

- 最近请求（最多 100 条），窗口限高 **420px**、可滚动，顶部有「清空日志」（带二次确认，不可撤销）。
- 每条显示：时间 · 客户端密钥名 · 模型 · 状态码（2xx/3xx 绿、4xx/5xx 橙）· 耗时；第二行是来源 IP、请求路径、User-Agent。
- 面板每 5 秒刷新状态、每 8 秒刷新日志。

## 客户端接入

任一 OpenAI 兼容客户端（手机 App、Agent 框架、第三方客户端）填三项：

| 项 | 值 |
|---|---|
| Base URL | `<隧道地址>/v1`（或 `http://<LAN IP>:3425/v1`） |
| API Key | 创建 / 重新生成密钥时弹窗里复制的 `ph-…`（仅显示一次） |
| Model | 面板「供应商列表」里勾选并保存的 `provider/model` ID |

**curl**

```bash
curl -sS "$PORTAL_HUB_BASE_URL/chat/completions" \
  -H "Authorization: Bearer $PORTAL_HUB_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "<provider/model>",
    "stream": true,
    "messages": [{ "role": "user", "content": "你好" }]
  }'
```

**OpenAI SDK（Python）**

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url=os.environ["PORTAL_HUB_BASE_URL"],  # 例如 https://<你的域名>/v1
    api_key=os.environ["PORTAL_HUB_KEY"],        # ph-...
)

stream = client.chat.completions.create(
    model="<provider/model>",
    messages=[{"role": "user", "content": "你好"}],
    stream=True,
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="", flush=True)
```

**OpenAI SDK（Node.js）**

```js
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: process.env.PORTAL_HUB_BASE_URL, // https://<你的域名>/v1
  apiKey: process.env.PORTAL_HUB_KEY,       // ph-...
});

const stream = await client.chat.completions.create({
  model: "<provider/model>",
  messages: [{ role: "user", content: "你好" }],
  stream: true,
});
for await (const chunk of stream) process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
```

> 环境变量请自行设置占位值，不要把真实密钥写进脚本或提交到仓库。

**密钥传递方式**：反代兼容多种客户端习惯，任选其一即可 —— `Authorization: Bearer ph-…`、`Authorization: ph-…`、`x-api-key: ph-…`、`x-goog-api-key: ph-…`、或 URL 查询参数 `?key=ph-…`。

## 配置

**环境变量**（隔离测试 / 高级用法，全部可选）

| 变量 | 默认 | 作用 |
|---|---|---|
| `PORTAL_HUB_PROXY_PORT` | `3486` | 反代监听端口 |
| `PORTAL_HUB_PANEL_PORT` | `3455`（占用则 `3456`） | 面板端口；设置后只尝试该端口 |
| `PORTAL_HUB_GATEWAY_PORT` | `3425` | 上游网关端口（仅作转发目标，插件不监听） |
| `PORTAL_HUB_NO_TUNNEL` | — | `=1` 不拉任何隧道（纯反代 / 隔离测试） |
| `PORTAL_HUB_NO_OPEN` | — | `=1` 硬开关：点「打开控制面板」也不真的开浏览器（测试用） |
| `PORTAL_HUB_CF_BIN` | — | 指定 `cloudflared` 可执行文件路径 |
| `PORTAL_HUB_CF_PROXY` | `https://gh-proxy.org/` | 一键安装的 GitHub 加速前缀；设为空字符串则只直连 |
| `PORTAL_HUB_CF_API` | GitHub API 最新 release | 一键安装的元数据地址（测试 / 高级用法） |
| `PORTAL_HUB_FRPC_BIN` | — | Gradio 模式使用的 `frpc` 路径（默认自动查找 / 下载） |
| `PORTAL_HUB_FRPC_URL` | Gradio CDN | `frpc` 下载地址（测试 / 镜像） |
| `PORTAL_HUB_GRADIO_API` | `api.gradio.app/v3/tunnel-request` | Gradio 隧道元数据地址（测试） |
| `PORTAL_HUB_CF_LOG` | `~/.cache/magpie/portal-hub-tunnel.log` | cloudflared 日志路径 |
| `PORTAL_HUB_CF_TAG` | `portal-hub-tunnel.log` | 进程匹配标记（隔离测试防误杀其他 cloudflared） |

**Magpie 原生开关**（供应商卡片 → *Plugin options*）

| 开关 | 效果 |
|---|---|
| 只允许免费模型 | 在面板白名单基础上再收窄：只放行 `providers-state.json` 中 `free: true` 的模型 |
| 只允许路由组 | 只放行 `auto/`、`group/` 开头的路由组模型，不直接暴露单品模型 |

两个开关都在每次校验时实时读取，**改动立即生效，无需重启**。即使面板关掉了「强制白名单」，这两个开关依然生效。

**运行态文件**（全部在 `~/.cache/magpie` 与 `~/.config/magpie`，**绝不写插件目录**——Magpie 监听插件目录热重载，往里写文件会触发重载风暴）

| 文件 | 用途 |
|---|---|
| `~/.cache/magpie/portal-hub-config.json` | 模型白名单 + 强制开关 + 永久域名 |
| `~/.cache/magpie/portal-hub-keys.json` | 固定密钥（**敏感**，含明文与 sha256 哈希） |
| `~/.cache/magpie/portal-hub-requests.jsonl` | 请求日志（追加写） |
| `~/.cache/magpie/portal-hub-state.json` | 隧道运行态（地址 / 存活 / 重启次数） |
| `~/.cache/magpie/portal-hub-tunnel.log` | cloudflared 日志（每次拉起前清空） |
| `~/.config/magpie/settings.json` | LAN 开关 `lan` / 网关密钥 `lanKey`（面板读写） |
| `~/.config/magpie/join.json` | 加入密码状态（面板只读） |
| `~/.config/magpie/icons/` + `plugin-icons.json` | 客户端自定义图标落地 |

## 安全说明

**鉴权边界在反代，不在网关。** 客户端带 `ph-` 密钥访问隧道 → 反代校验 → 通过后裸转发到 `3425`（网关在 `127.0.0.1` 上不要求鉴权）。反代转发时**不带任何网关密钥**，也**不把自己的密钥透传给网关**。

- **密钥只显示一次**：明文仅在创建 / 重新生成弹窗中出现一次，且只能复制一次；列表只有头尾掩码，没有行内「复制完整密钥」入口。密钥以明文 + sha256 哈希存放在 `portal-hub-keys.json`，请按敏感文件对待（不要提交到任何仓库 / 云同步目录）。
- **剥掉真实 IP 头再转发**：反代在转发前会删除 `X-Forwarded-For`、`X-Real-IP`、`CF-Connecting-IP`、`True-Client-IP`、`X-Client-IP`、`Forwarded`、`CF-Pseudo-IPv4`。原因：Magpie 看到这些头会把请求判定为外部请求并额外索要网关 Key，导致隧道流量被拒。Portal Hub 已完成鉴权，所以统一剥掉，让上游按本机回环处理。**Portal Hub 自己的请求日志仍保留真实来源 IP**（取自 socket `remoteAddress`）。
- **模型白名单是硬门**：反代对 `chat/completions`、`completions`、`messages`、`embeddings` 端点校验请求体 `model` 字段，未放行直接 `403`。请求体上限 5 MB。
- **面板只在 `127.0.0.1` 监听**，不暴露到隧道，且面板自身不需要鉴权——因此不要把面板端口转发到公网。
- **健康检查端点** `/portal-hub/health` 无需鉴权，仅返回 `{ ok, ts }`，不含任何密钥或配置。
- **面板 API 无鉴权**：`/api/keys/create`、`/api/keys/regenerate`、`/api/lan/key-secret` 等接口会返回明文密钥。因为面板只监听 `127.0.0.1`，风险限于本机用户——但请勿把面板端口转发到公网，也勿在不受信任的机器上启用本插件。
- **隧道不是密钥的替代品**：临时 `trycloudflare.com` 域名是公开可访问的 URL，安全性完全取决于 `ph-` 密钥强度与白名单范围。建议长期使用配好鉴权的**永久域名**。
- **一键安装的信任边界**：只从 `cloudflare/cloudflared` 官方 release 下载，SHA256 取自 GitHub API；默认经 `gh-proxy.org` 加速（可用 `PORTAL_HUB_CF_PROXY` 改或清空）。下载失败或校验不符会删除临时文件，不会执行。
- **Gradio 实验隧道**：经 Gradio/Hugging Face 公共中继，地址随机且约1周失效；Gradio 的 share 机制面向其应用演示，本插件仅把它作为临时备用，不保证可用性。

## 端口与限制

| 端口 | 归属 | 本插件行为 |
|---|---|---|
| `3425` | Magpie 主网关 | **只读引用**（转发目标），插件从不监听 |
| `3486` | Portal Hub 反代 | 监听 `127.0.0.1`，隧道指向这里 |
| `3455` / `3456` | Portal Hub 面板 | 监听 `127.0.0.1`；3455 被占用则自动回退 3456，仍失败则每 1.5s 重试（最多 5 次） |

**已知限制**

- 反代端口 `3486` 是本项目相对红线登记端口（`3426`）的**例外**：实测 `3426` 已被其他插件占用，红线禁止抢占他人端口，故改用 `3486`（已在代码注释中记录）。可用 `PORTAL_HUB_PROXY_PORT` 覆盖。
- 端口被占用时**降级退出该功能，不抢占、不 kill 占用进程**；反代在 `EADDRINUSE` 时每 1.5s 重试（最多 10 次 ≈ 15s），以容忍 Magpie 热重载期间新旧宿主短暂抢端口。
- **请求体会被缓冲**（为了读 `model` 做白名单校验），上限 5 MB；响应流式直传不缓冲，SSE 不受影响。
- **日志里的 Token 用量目前恒为 0**：反代只记录状态码、耗时与元信息，流式响应无法在转发侧拿到 usage（面板仍会显示 tokens 字段）。
- **模型列表只暴露白名单内的模型**：`GET /v1/models` 会被反代过滤，客户端只会看到面板勾选的模型；`GET /v1/models/{id}` 对白名单外的模型返回 `404`。「强制白名单」关闭或一个都没勾选时不收窄，原样透传全部。
- **白名单按「去掉 provider 前缀后的裸 ID」比对**，因此 `provider/model` 与裸 `model` 两种写法都能命中。
- **临时隧道地址可能因 Cloudflare 限流而变化**：短时间内反复创建临时隧道会触发 IP 级 429，插件会进入长退避（60s / 180s / 600s）。根治办法是在面板填永久域名。
- **本机可能解析不了 `trycloudflare.com`**（国内网络常见），所以临时隧道模式**不靠公网探测判活**，而用「cloudflared 进程存活 + 日志出现 `Registered tunnel connection`」判活，避免误杀好隧道。永久域名模式才走公网探测。
- **LAN 监听地址需要重启 Magpie 才生效**；CIDR 白名单面板只读。
- **加入密码**面板不代写（涉及 Magpie 内部 PBKDF2 落库），请在 Magpie 主设置里设置。
- **图标 / Agent 分类接口**（`/api/agent/icon`、`/api/agent/rename`）已实现但面板未接线，当前只能通过 API 调用。
- 目前只在 **Windows** 宿主上验证；进程探测依赖 `wmic`，非 Windows 平台的临时隧道收养逻辑可能不可用（永久域名 / 纯 LAN 模式不受影响）。
- 一键安装支持 Windows（x64）与 Linux（x64 / arm64）；**Windows ARM64 与 macOS 暂不支持一键安装**，请手动安装 cloudflared。
- **Gradio 实验隧道**：地址随机、约1周失效、依赖 Gradio/HF 公共中继，可能被限流（HTTP 503）；首次使用会尝试从 Gradio CDN 下载 `frpc`（可用 `PORTAL_HUB_FRPC_BIN` 指定已有文件）。

## 故障排查

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 客户端 `401 无效或缺失的 Portal Hub 密钥` | 密钥未带 / 拼错 / 已被重新生成 | 面板核对密钥名；密钥丢了只能重新生成（旧密钥立即失效） |
| 客户端 `403 模型 … 未在 Portal Hub 白名单中` | 模型未勾选，或被 Magpie 原生开关收窄 | 面板「供应商列表」勾选并保存；检查供应商卡片的「只允许免费模型 / 只允许路由组」 |
| `502 转发到 Magpie 网关失败` | Magpie 网关未运行或端口不是 3425 | 确认 Magpie 在跑；如端口不同，设 `PORTAL_HUB_GATEWAY_PORT` |
| 面板打不开 | 3455 / 3456 都被占用 | 看 Magpie 日志里的 `[portal-hub] 面板已启动: http://127.0.0.1:<port>`；或设 `PORTAL_HUB_PANEL_PORT` |
| 面板顶部提示「未检测到 cloudflared」 | 临时隧道需要 cloudflared | 点「一键安装 cloudflared」；或装好并设 `PORTAL_HUB_CF_BIN`；或直接填永久域名 |
| 隧道频繁重启、地址变来变去 | Cloudflare 429 限流 | 面板填**永久域名**（根治）；插件会自动长退避，等待冷却 |
| 隧道流量被网关要求网关 Key | 真实 IP 头未被剥掉（不应发生） | 反代已固定剥掉 `X-Forwarded-For` / `CF-Connecting-IP` 等头；若仍出现，请附日志提 issue |
| LAN 客户端连不上 | 监听地址未生效 | 重启 Magpie；确认 CIDR 白名单没有拦掉客户端 |
| Magpie 日志出现 `the plugin host quit: exit status 1` | 宿主级崩溃（会影响全机插件） | 先在 `plugins.json` 把本插件条目设为 `"off": true`（**只改自己这一条**），再按下方开发与测试定位 |

**日志位置**：插件日志前缀 `[portal-hub]`，输出到 Magpie 宿主控制台 / Magpie 应用日志。

## 开发与测试

**项目结构**

```
index.mjs      插件入口：启动序列、卡片状态行、卡片动作、Plugin options
tunnel.mjs     隧道看护：双模启动、进程收养、健康探测、退避重排
proxy.mjs      反代：密钥校验、模型白名单、剥头转发、流式 pipe、请求记录
keys.mjs       固定密钥：签发 / 重新生成 / 掩码 / 校验
models.mjs     模型扫描（带徽标）+ 白名单校验 + 原生开关叠加
requests.mjs   请求日志 JSONL + Agent 图标 / 重命名
lan.mjs        局域网共享读写
panel.mjs      本地 Web 面板（页面 + /api/* 路由）
assets/        portal-hub.png（图标）、qrcode.js（MIT，二维码生成）
```

**语法检查**（提交前必做；注意：`node --check` 只查语法，**查不出未定义标识符**）

```bash
node --check index.mjs
node --check tunnel.mjs
node --check proxy.mjs
node --check keys.mjs
node --check models.mjs
node --check requests.mjs
node --check lan.mjs
node --check panel.mjs
```

**标识符双向核对**（本项目历史上两次宿主级崩溃都源于「调用了从未定义的函数」）

```bash
# 对本次新增 / 修改的每个函数名，确认同时能看到定义处与调用处
grep -rn "<函数名>" --include="*.mjs" .
```

**模块加载冒烟测试**（不建公网隧道、不开浏览器、端口可覆盖；仅 `import` 模块，**不会启动任何服务**，可安全重复执行）

```bash
PORTAL_HUB_NO_TUNNEL=1 \
PORTAL_HUB_NO_OPEN=1 \
PORTAL_HUB_PROXY_PORT=34860 \
PORTAL_HUB_PANEL_PORT=34550 \
PORTAL_HUB_GATEWAY_PORT=3425 \
node --input-type=module -e "import('./index.mjs').then(m => console.log(Object.keys(m)))"
# 期望输出：[ 'PortalHubPlugin' ]
```

> 仓库目前不含自动化测试脚本（无 `npm test`）。端到端验证需在真实 Magpie 宿主里进行：启用插件后确认 `[portal-hub]` 日志里出现「反代已启动」「面板已启动」，并在面板点「立即探测」看探测结果。

**改代码前请注意**（本插件与全机所有 Magpie 插件共用一个宿主进程）

- 任一未捕获异常会杀掉整个宿主（3425 返回 502），所以：init 整体 try/catch、所有回调体 try/catch、异步 IIFE 挂 `.catch`、日志函数永不抛错。
- 所有异步回调 / promise 必须收敛（`.catch` 或外层 try/catch）。
- 只使用本插件自己的端口，不抢占、不 kill 其他进程；不调用 `process.exit` / `process.abort` / `process.kill`。
- 运行态只写 `~/.cache/magpie` 与 `~/.config/magpie`，**不要往插件目录写文件**（会触发 Magpie 热重载风暴）。
- 修改 `~/.config/magpie/plugins.json` 时**只改本插件自己那一条**，改前先备份，改后验证 JSON 合法。

## 免责声明

- 本项目为第三方开源项目，与 Magpie、Cloudflare、Gradio、Hugging Face 均无隶属、合作或背书关系。
- **Gradio 实验隧道不是 Gradio 官方支持的使用方式**：它通过 Gradio/Hugging Face 公共中继转发本机流量，地址随机、约1周失效、可能被限流或随时停止；仅供临时测试，不保证可用性、连续性或安全性。请勿用于需要稳定地址的生产或长期客户端。
- 使用 Cloudflare 隧道、永久域名、LAN 共享或 Gradio 中继时，请自行遵守对应服务的条款与当地法律；不得用于违法、侵权、滥用或未经授权的访问。
- `ph-…` 密钥、网关配置与公网暴露风险由使用者自行保管和承担；请勿把控制面板端口转发到公网。
- 本软件按 **MITNC-1.0** 许可“按现状”提供，不附带任何明示或默示担保；作者与贡献者不对因使用或无法使用本软件造成的任何直接或间接损失承担责任。

## English

Portal Hub is a Magpie provider plugin that exposes your local Magpie gateway (`127.0.0.1:3425`) to phones, external agents and third-party OpenAI-compatible clients. It runs a local reverse proxy on `127.0.0.1:3486` with fixed `ph-…` keys, a model allowlist and request logging, then publishes it over a Cloudflare tunnel or LAN. A local web panel on `127.0.0.1:3455` (fallback `3456`) manages tunnels, keys, allowlists, LAN sharing and logs.

**Quick start:** place this folder in your Magpie plugins directory, enable *Portal Hub · 鹊枢* in Magpie, open the panel, then use `<tunnel>/v1` plus a `ph-…` key in any OpenAI-compatible client. The key is shown **once** — copy it before closing the dialog.

**Disclaimer:** This is an unofficial third-party plugin, not affiliated with or endorsed by Magpie, Cloudflare, Gradio, or Hugging Face. The Gradio tunnel is an experimental fallback that relays local traffic through third-party public infrastructure; its address is random and expires in about a week, and it may be rate-limited or unavailable. Use it for temporary testing only. The software is provided "as is" under the MIT + NO CLAUDE License (MITNC-1.0), without warranties of any kind; use at your own risk and comply with the terms of the services you use.

## License

本项目以 **MIT + NO CLAUDE License（MITNC-1.0）** 发布（`package.json` 的 `"license": "SEE LICENSE IN LICENSE"`）。

> 仓库根目录已包含 `LICENSE`（MITNC-1.0，SPDX：`LicenseRef-MITNC-1.0`），与 `package.json`、徽章一致。该协议对除 Anthropic, PBC 及其关联方之外的所有人提供 MIT 式授权，不是 OSI 认可的开源协议。

第三方：二维码生成使用 [qrcode.js](https://github.com/kazuhikoarase/qrcodejs)（Kazuhiko Arase，MIT），已随 `assets/qrcode.js` 分发。
