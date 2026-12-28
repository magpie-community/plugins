# Magpie Link

用 **自己的公网云服务器** 充当极简、**零配置** 的中继，把多台电脑上的 Magpie 网关互相打通：

- 中继服务不需要配置任何设备、token、白名单或数据库——启动就完事；
- 每台电脑的 Magpie 安装本插件后，只需要写一个**自定义分组名 `group`**；
- 两端 Magpie Link 写同一个 `group` 就自动进入同一“房间”、互相发现并打通；
- 调用方用 Magpie **内置的「Remote magpie」供应商** 指向插件的本地回环端口（默认 `http://127.0.0.1:3426`），就能在家的电脑上调用公司电脑的模型 / 路由组 / 额度 / 图片 / 向量等全部网关 API；
- 自带 **Magpie Link 页面**（`magpie.page`，默认本机 `127.0.0.1:3427`）：直观看到中继连接、分组、本机设备 ID、专用网关密钥状态与同组设备在线/离线/已绑定状态，并对每台在线设备提供 **「一键绑定 Provider」**（自动在本机 Magpie 里创建指向对端的 Remote magpie 供应商），也可按需复制手工配置命令。

不依赖 Tailscale、ngrok、frp、Cloudflare Tunnel 等任何现成隧道/反代服务。

---

## 一、调研结论：有没有现成的可以复用？

### 1. Magpie 的插件能力（已核对源码与官方文档）

| 能力 | 运行位置 | 能做什么 | 对本需求是否够用 |
| --- | --- | --- | --- |
| 供应商插件（OpenCode v1 插件 / pi 包） | 插件宿主：独立 **Bun** 进程（`internal/plugin/host.js`），随 Magpie 常驻 | 注册供应商、签名、发请求；插件函数会被调用一次，**可以在里面常驻 Bun 服务 / WebSocket / 定时器**（社区插件 `page-chat`、`page-fleet` 都这么跑本地 HTTP 服务） | ✅ 用它做隧道客户端 + 本地回环监听 |
| 网关中间件（`*.middleware.js`） | Magpie 主进程内的 moejs 引擎 | 改请求/响应、限流、改写模型名等；**没有 fetch、没有定时器、没有 Node API** | ❌ 不能做隧道 |
| 网关异步钩子（`*.hooks.js/ts`） | Bun 插件宿主，逐请求调用 | 请求前补上下文、回复后通知、登录通知；有 1–30 秒超时预算 | ❌ 不适合做常驻隧道 |
| 页面插件（`magpie.page`） | 窗口内的沙盒 iframe（`connect-src 'none'`） | 只能通过 `postMessage` 和窗口通信；若要联网必须由插件宿主起本地服务 | ✅ 已用：落地页通过 bridge 跳到插件宿主起的本机服务（默认 `127.0.0.1:3427`），提供状态面板与一键绑定 |

关键结论：**Bun 插件宿主里的常驻插件是唯一合适的位置**，它能长期持有到 VPS 的出站连接、开本地服务，而且无需改 Magpie 源码。

### 2. Magpie 已经内置、可以直接复用的部分

- **Remote magpie 供应商**（`preset=remote-magpie`）：一台 Magpie 把另一台 Magpie 当成供应商，模型、路由组、图片/视频、embedding、rerank、TTS/STT、System One、额度与用量都会同步过来；支持 `http://127.0.0.1:<port>` 以及**带路径前缀**的地址（`http://127.0.0.1:3426/<设备ID>`）。
  - 所以 **不需要写供应商插件** 去转发模型请求，复用内置的 Remote magpie 即可。
  - 它只缺“两台内网机器如何互相可达”这一层网络，正是本项目补的。
- **Gateway keys**（`magpie gateway-key add <name>`）：给每台设备单独发 key，可限制模型、额度、并发、用量归属——端到端的真正鉴权靠它，中继不需要接触 key。
- **Answer tunnels on this computer**（`magpie lan tunnels on`）：Magpie 原生逻辑：带代理标记（`Via`/`X-Forwarded-For` 等）到达回环地址的请求，按“来自另一台机器”处理，**必须携带有效网关 key**；同时网关仍只监听 `127.0.0.1`，不用打开局域网共享。
- 反向代理/隧道检测（`internal/gateway/lan.go` 里的 `proxied()` / `tunnelKeyed()`）：插件转发时带上 `Via: 1.1 magpie-link` 即可触发上述校验，防止同中继、同分组里的其他设备绕过 key 直接访问本机回环网关。
- 不采用：`magpie lan on`（会把网关监听到局域网）、`magpie mtls`（需要客户端证书且仍是直连）、内置的 Cloudflare Tunnel / Tailscale Funnel / ngrok 接入（用户明确排除）。

### 3. 社区里的类似插件（已检索 163 个插件市场条目 + GitHub `magpie-plugin` 主题 + 社区仓库源码）

| 插件 | 做法 | 为什么不直接复用 |
| --- | --- | --- |
| [`Rayree/magpie-plugin-remote-tunnel`](https://github.com/Rayree/magpie-plugin-remote-tunnel) | 页面插件在插件宿主里起回环鉴权代理，再拉起 `cloudflared` Quick Tunnel，把本机 Magpie 暴露成公网 HTTPS（单向） | 依赖 Cloudflare Quick Tunnel；只做单向 expose，没有设备间分组组网、没有自建 VPS 中继。**它的“插件宿主里起本地代理 + 独立透传 key”思路本项目有借鉴** |
| [`@magpie-community/page-fleet`](https://github.com/magpie-community/plugins/tree/main/packages/page-fleet) | 多设备配置同步看板 + Bun 本地服务（3431 端口） | 要求设备间能直接访问（LAN/公网 HTTPS），解决不了 NAT 穿透；偏配置同步 |
| [`@magpie-community/page-chat`](https://github.com/magpie-community/plugins/tree/main/packages/chat) | 插件宿主启动本地 HTTP 服务供页面跳转访问 | 证明 Bun 宿主可以起常驻服务；与远程互通无关 |

**结论：没有找到「自建零配置 VPS 中继 + 分组名配对 + 两端 Magpie 插件」的现成插件。** Magpie 的插件宿主 + 内置 Remote magpie + gateway key + 隧道识别机制已经提供了所有积木，只需要补：
1. 一个极简、零配置自建中继（按分组名分房间，管理 WebSocket、按设备转发）；
2. 一个 Magpie Bun 插件（两端各装一个，填相同分组名即自动配对；既暴露本机网关、又把对端映射到本机回环端口）。

---

## 二、架构与配对流程

```
        公司电脑 B（内网，无公网 IP）                       公网云服务器                          家里电脑 A
 ┌──────────────────────────────────┐          ┌───────────────────────────┐        ┌──────────────────────────────────┐
 │ Magpie 网关 127.0.0.1:3425        │          │  magpie-link-relay        │        │ Magpie                           │
 │  ↑ Via + 有效 gateway key 强制校验│          │  零配置启动                │        │  Remote magpie 供应商             │
 │ magpie-link 插件                  │  出站     │  /ws（WSS）+ /healthz      │  出站   │  地址 http://127.0.0.1:3426       │
 │  group="my-team"  ══WSS════════▶ │ ───────▶ │  按 group 分房间            │ ◀───── │ magpie-link 插件                  │
 │  deviceId 自动生成                │          │  按 deviceId 在同组转发     │        │  group="my-team"                  │
 │  回环监听 127.0.0.1:3426          │          │  不配置设备、不落盘          │        │  deviceId 自动生成                 │
 └──────────────────────────────────┘          └───────────────────────────┘        │  回环监听 127.0.0.1:3426          │
                                                                                    └──────────────────────────────────┘
```

### 配对流程（只要分组名）

1. **中继**：`bun relay/server.mjs` 直接启动，不需要任何设备/token/白名单配置（可选环境变量只用于换监听地址或 TLS 证书）。
2. **两台电脑的插件**：都只填 `relayUrl` + 相同的 `group`。插件会自动生成并持久化各自的 `deviceId`（形如 `dw-tx93dqr95l-7561`，不需要手填）。
3. **自动组网**：两端连上中继后，带着同一个 `group` 进入同一个房间；中继在 `welcome` / `presence` 里互相告知在线设备，插件日志会打印“组内在线对端：xxx”。
4. **调用**：
   - 组内只有一台其他在线设备时，本地回环端口 `http://127.0.0.1:3426` 的任意路径**自动路由**给那台设备；
   - 组内有多台设备时，用 `http://127.0.0.1:3426/<设备ID>` 指定对端（Remote magpie 的地址支持带路径前缀，会自动拼成 `/<设备ID>/v1/...`）；
   - 也可以随时用 `curl http://127.0.0.1:3426/__magpie_link/status` 查看当前分组、本机设备 ID 和在线对端。
5. **一键绑定（可选，推荐）**：插件启动时自动在 Magpie 的 Gateway keys 里注册一把专用密钥（名称 `magpie-link`，形如 `mlk_…`），随中继协议 3 的 `hello`/`key` 消息只共享给同组在线设备；打开 Magpie 里的 **Magpie Link** 页面，点击对端卡片上的「一键绑定 Provider」即可在本机 Magpie 中创建指向 `http://127.0.0.1:3426/<对端设备ID>` 的 Remote magpie 供应商（内部调用 `magpie provider add remote-magpie …`）。

请求链路（A 调 B）：

1. A 的 Magpie 把请求发给 `http://127.0.0.1:3426`（内置 Remote magpie，请求头带 B 的网关 key）。
2. A 的插件按规则选出对端设备 `company`，把请求分片、base64 后经 WebSocket（A 主动连 VPS）发给中继，标注 `to: "company"`。
3. VPS 中继在 A 所在分组里找到 `company` 的 WebSocket，把请求转发过去（**双方都是出站连接，天然穿透 NAT**）。
4. B 的插件把请求转给 `http://127.0.0.1:3425`，并加上 `Via: 1.1 magpie-link`、`X-Forwarded-For: magpie-link`、`X-Magpie-Link-From: home`，保留 `Authorization` / `x-api-key` 等原始头。
5. B 的 Magpie 因 `magpie lan tunnels on` 把该回环请求视为“经隧道而来的外部请求”，**必须**携带有效网关 key；校验通过后正常回答，响应按 SSE/流式分块沿原路返回。
6. A 的 Magpie 收到的就是标准 OpenAI/Anthropic 等 API 响应，与直连 B 的网关完全一致。

### 关键设计点

- **不再有 token / 白名单 / 逐设备端口配置**：配对状态就是两端相同的 `group`；中继只在内存中按 `group → device → WebSocket` 维护房间，不落盘。
- **不加新供应商**：A 侧复用内置 `remote-magpie`，模型发现、API 翻译、额度/用量展示等全部继承官方实现。
- **原始 HTTP 透传**：路径、查询串、请求头、状态码、响应头、请求体/响应体都原样转发；SSE 逐块到达，不整体缓冲；支持任意网关路径（不只是模型 API，也可以访问 `/mcp/...` 等 HTTP 路径）。
- **一条 WebSocket 多路复用**：每个请求有独立 id；中继为每条路由生成 relay id 并映射回原 id，避免不同设备之间 id 冲突/伪造。
- **回环监听默认只绑 `127.0.0.1`**：本地映射端口不暴露到局域网；对端插件也不会改本机 Magpie 配置。
- **一键绑定走官方 CLI**：插件不直接改写 `providers.json` / 网关密钥存储，添加/更新/删除 provider 与注册网关密钥都调用当前 Magpie 可执行文件（`$MAGPIE_EXE`）的 `magpie provider add|set|rm`、`magpie gateway-key add`，运行中的 Magpie 能立即感知配置变化；`providers.json` 仅用于判断是否已绑定和避让 provider id 冲突。
- **安全兜底**：
  - 中继无鉴权，**分组名就是“房间口令”**——请使用不容易被猜到、不公开的分组名（见安全说明）；
  - 本机网关鉴权始终由 Magpie 的 gateway key 完成；B 侧插件强制加代理标记，使 Magpie 对隧道请求启用 key 校验；没有有效 key 会被 Magpie 返回 401（已实测，见下文）；
  - 用于一键绑定的专用网关密钥只保存在本机（`0600` 权限）、只在同组在线设备内存中转发、不写入中继磁盘、不出现在状态日志与页面 `/api/status` 中；页面 `/api/reference` 仅在本机页面携带随机令牌请求时才按需返回含密钥的手工命令。

---

## 三、目录结构

```
magpie-link/
├── README.md                     # 本文件（调研结论、部署与使用）
├── package.json                  # Magpie 插件清单（仓库根目录即插件包，main 指向 ./index.mjs）
├── index.mjs                     # 插件入口（启动隧道、密钥准备、绑定器与页面服务）
├── lib/link.mjs                  # 隧道客户端核心（分组配对、WS 多路复用、分片流式、自动选路、回环监听、取消传播）
├── lib/magpie.mjs                # 与 Magpie 本体交互：调用 CLI、专用网关密钥管理、一键绑定 Remote magpie provider
├── lib/page-service.mjs          # 插件本机页面服务（127.0.0.1:3427，令牌/CORS/CSP/Host 校验 + 面板 API）
├── lib/paths.mjs                 # Magpie 配置目录解析
├── page/                         # Magpie 页面落地页（bridge 跳转到页面服务）
├── ui/                           # 面板前端（纯静态 HTML/CSS/JS，无构建步骤、无第三方依赖）
├── docs/PLUGIN.md                # 插件安装与配置说明
├── relay/
│   ├── server.mjs                # 零配置公网中继（单文件 Bun，仅 WebSocket + /healthz，按 group 分房间）
│   ├── Caddyfile.example         # Caddy HTTPS/WSS 反向代理示例（推荐）
│   └── magpie-link-relay.service # systemd 单元示例
└── test/
    ├── link.test.mjs             # 隧道端到端测试（假 Magpie 网关 + 真中继 + 真插件核心）
    └── app.test.mjs              # 密钥共享、一键绑定、页面服务 API/安全与插件入口测试
```

---

## 四、部署：公网 VPS 上的中继（零配置）

要求：一台有公网 IP 的 Linux 云服务器；安装 [Bun](https://bun.sh) ≥ 1.3（`curl -fsSL https://bun.sh/install | bash`）。中继只有一个 `.mjs` 文件、零 npm 依赖、**不需要任何设备配置**。

### 方式 A（推荐）：中继只监听回环，由 Caddy 自动申请 HTTPS 证书并反代 WebSocket

1. 在仓库目录直接运行（或配好 systemd）：

   ```sh
   bun /opt/magpie-link/relay/server.mjs
   # [relay] Magpie Link 中继已启动：ws://127.0.0.1:8787/ws
   # [relay] 无需任何设备配置：客户端填相同分组名（group）即自动组网
   ```

   默认监听 `127.0.0.1:8787`，仅支持环境变量 `RELAY_HOST` / `RELAY_PORT` 覆盖。

2. `/etc/caddy/Caddyfile`（完整示例见 `relay/Caddyfile.example`）：

   ```
   relay.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

3. 插件里填的地址就是：`wss://relay.example.com/ws`。

systemd 示例见 `relay/magpie-link-relay.service`（不再需要任何配置文件）：

```sh
sudo cp /opt/magpie-link/relay/magpie-link-relay.service /etc/systemd/system/
sudo systemctl enable --now magpie-link-relay
```

### 方式 B：中继自己直接监听 443/8443 并提供 TLS（不依赖 Caddy）

```sh
RELAY_HOST=0.0.0.0 RELAY_PORT=8443 \
RELAY_TLS_CERT=/etc/letsencrypt/live/relay.example.com/fullchain.pem \
RELAY_TLS_KEY=/etc/letsencrypt/live/relay.example.com/privkey.pem \
bun /opt/magpie-link/relay/server.mjs
```

不提供证书时中继默认只监听 `127.0.0.1:8787`（明文 ws），适合本机测试或放在 Caddy/Nginx 后面；**公网切勿明文暴露**。

### 只有公网 IP、没有域名？

完全可以，直接用 `IP + 端口`：

1. 在腾讯云服务器上让中继监听公网网卡（默认只监听 `127.0.0.1`）：

   ```sh
   RELAY_HOST=0.0.0.0 RELAY_PORT=8787 bun /opt/magpie-link/relay/server.mjs
   # [relay] Magpie Link 中继已启动：ws://0.0.0.0:8787/ws
   ```

2. 在腾讯云控制台放行入站端口：
   - 轻量应用服务器：**防火墙 → 添加规则 → TCP 8787，来源 0.0.0.0/0**；
   - 云服务器 CVM：**安全组 → 入站规则 → 允许 TCP 8787**；
   - 如果系统里开了 `ufw` / `firewalld`，同样放行 `8787/tcp`。
3. 验证：`curl http://你的公网IP:8787/healthz`，应返回 `{"ok":true,...}`。
4. 两端插件填（`IP:端口` 会按 `ws://` 处理，不用写协议）：

   ```sh
   magpie plugin options magpie-link '{
     "relayUrl": "你的公网IP:8787",
     "group": "my-private-group"
   }'
   ```

   也可以写完整形式 `ws://你的公网IP:8787/ws`。

> ⚠️ 没有域名时默认是**明文 `ws://`**：分组名、网关 key、请求/响应内容在公网上不加密，只适合先跑通或可信网络；正式使用建议二选一：
> - 给这个公网 IP 申请 **IP 证书**（普通域名证书不能直接用于 IP），然后按下面的“方式 B”配置 `RELAY_TLS_CERT` / `RELAY_TLS_KEY`，插件填 `wss://你的公网IP:端口/ws`；
> - 以后有域名了再换成 Caddy 自动 HTTPS（`wss://relay.你的域名/ws`）。
>
> 另外：国内地域的 80/443 端口通常需要域名备案，纯 IP 建议用 `8787` 这类高位端口（注意公司/家庭网络是否限制非 443 出站端口；若只能用 443，就必须配 TLS）。

### 验证中继

```sh
curl https://relay.example.com/healthz
# 纯 IP 明文部署：curl http://你的公网IP:8787/healthz
# {"ok":true,"service":"magpie-link-relay","groups":0,"online":0}
```

> 可选：`bun build --compile relay/server.mjs --outfile magpie-link-relay` 可以尝试打单文件可执行文件部署（免装 Bun）；本机沙盒环境限制未能验证该编译产物运行，直接用 `bun` 运行已验证可用。

---

## 五、两台电脑上的配置

前提：两台电脑都要装 Magpie（版本支持 `magpie lan tunnels`、Remote magpie 与插件页面；本机验证版本 `v0.1.7909`），并且 **Magpie 本体要一直运行**（桌面端应用打开，或服务器上 `magpie serve` / `magpie daemon install`）。插件宿主是 Magpie 的子进程，Magpie 退出则隧道断开。

> ⚠️ **升级到 v0.2.0（带页面与一键绑定）时请同步更新中继**：一键绑定依赖中继协议 3（在 `welcome`/`presence` 里转发同组设备的专用网关密钥）。旧版 `relay/server.mjs` 仍可正常转发请求，但不会下发密钥，页面会提示“对端尚未上报专用网关密钥”；把 VPS 上的 `relay/server.mjs` 更新为仓库最新版并重启中继（`sudo systemctl restart magpie-link-relay` 或重启 `bun relay/server.mjs`）即可。**两端电脑的插件也要更新到 v0.2.0**（`magpie plugin update` 或重新 `magpie plugin add ...`）。

### 1. 安装插件（两台都做）

仓库根目录就是插件包（`package.json` 的 `main` 指向 `./index.mjs`），可以直接从 GitHub 安装：

```sh
# 仓库已公开，直接用 github: 短写安装（旧版本 private 时期可用 git+ssh://git@github.com:blankPen/magpie-link.git）
magpie plugin add github:blankPen/magpie-link
```

或者本地 clone 后在仓库根目录安装（原地加载）：

```sh
git clone git@github.com:blankPen/magpie-link.git
cd magpie-link
magpie plugin add "$PWD"
```

> 注意：
> - 通过 `github:` / `git+ssh://` / npm 安装时，下文命令里的插件名直接用 `magpie-link`（如 `magpie plugin options magpie-link '<JSON>'`）。
> - 以**本地目录**安装时，`magpie plugin options` 的 `<name>` 要写**同一个目录路径**（实测 `magpie plugin options magpie-link …` 会提示找不到插件，而 `magpie plugin options "$PWD" …` 生效）。

### 2. 两端插件：写相同的分组名

配对只需要 `relayUrl` 和 `group` 两项（`group` 自己起，两端写一样即可）：

```sh
magpie plugin options magpie-link '{
  "relayUrl": "wss://relay.example.com/ws",
  "group": "my-private-group"
}'
```

其余全部可省略，自动填默认值：

- `deviceId`：自动生成形如 `dw-tx93dqr95l-7561`（主机名 + 4 位随机后缀），保存在 Magpie 配置目录 `plugin-data/magpie-link/device-id`，重启不变；
- `listenPort`：默认 `3426`（监听 `127.0.0.1:3426`）；
- `localGatewayUrl`：默认按 `MAGPIE_ADDR` 推导，否则 `http://127.0.0.1:3425`。

设置后 Magpie 自动重启插件宿主。日志里应出现类似：

```
[magpie-link] 已监听 http://127.0.0.1:3426（分组 "my-private-group"，本机设备 "dw-tx93dqr95l-7561"）
[magpie-link] 已连接中继 wss://relay.example.com/ws，分组 "my-private-group"，本机设备 "dw-tx93dqr95l-7561"；组内在线对端：company-auto-id
[magpie-link] 本机映射已就绪：127.0.0.1:3426；组内当前只有一台其他在线设备，Remote magpie 地址可直接填 http://127.0.0.1:3426（自动指向 "company-auto-id"）；多台设备时用 http://127.0.0.1:3426/<设备ID>
```

也可以随时在本机查看配对状态：

```sh
curl -s http://127.0.0.1:3426/__magpie_link/status
```

### 3. 公司电脑 B（被调用方：暴露自己的网关）

```sh
# 1) 允许本机回环上的代理/隧道请求。网关仍只监听 127.0.0.1，不暴露局域网
magpie lan tunnels on

# 2) 给家里的电脑发一个网关 key（记下输出的 sk-magpie-key-…；按需限制模型/额度/并发）
magpie gateway-key add home-laptop

# 3) 插件填中继地址和分组名（与 A 相同）——deviceId / listenPort 都不用填
magpie plugin options magpie-link '{
  "relayUrl": "wss://relay.example.com/ws",
  "group": "my-private-group"
}'
```

> 为什么必须 `magpie lan tunnels on`：插件把中继来的请求转发到 `127.0.0.1:3425` 时会带上 `Via` / `X-Forwarded-For`，Magpie 会按“经代理/隧道而来”处理（即使共享关闭）。只有打开这个开关（或 `magpie lan on`），Magpie 才会接受这类请求，并且要求携带有效网关 key。没有开时会返回 403 和明确提示。如果你的 Magpie 本来就开了 `Share on local network`（`magpie lan on`），也可以不额外开 tunnels。

### 4. 家里电脑 A（调用方：访问 B 的网关）

```sh
# 插件填相同分组名（relayUrl 相同）
magpie plugin options magpie-link '{
  "relayUrl": "wss://relay.example.com/ws",
  "group": "my-private-group"
}'
```

先手动验证链路（把 `<B 的网关 key>` 换成 B 上第 3 步输出的 key）：

```sh
# 组内只有 B 一台其他在线设备：根地址自动路由到 B
curl -s http://127.0.0.1:3426/v1/models -H "Authorization: Bearer <B 的网关 key>" | head -c 300
```

然后像使用局域网里的另一台 Magpie 一样，把它加为 **Remote magpie** 供应商：

```sh
# 组内只有一台其他在线设备时，直接填根地址（自动指向它）
magpie provider add remote-magpie <B 的网关 key> url=http://127.0.0.1:3426 id=company
magpie models | grep company/    # 应能看到 company/... 的模型
```

- 如果分组内**有多台其他在线设备**，根地址会返回 `400 ambiguous_peer` 并列出在线设备；这时把 Remote magpie 地址写成 `http://127.0.0.1:3426/<B的设备ID>`（B 的设备 ID 看 B 的启动日志或 `curl http://127.0.0.1:3426/__magpie_link/status`）。
- 也可以在 Magpie 应用里：**Providers → ＋ Add provider → Remote magpie**，地址填上面的 URL，key 填 B 的网关 key。
- 之后在 Claude Code / Codex 等 agent 的模型列表里选择 `company/...` 即可。A 自己本机的供应商和 agent 配置完全不受影响；B 的网关负责实际调用模型。

### 5. 可选：反向调用（B 调 A）与多设备

- 反向调用不需要额外配置插件：B 的本地端口 `3426` 同样可以访问同组其他设备（组内只有 A 时根地址自动指向 A；多台时用 `http://127.0.0.1:3426/<A的设备ID>`）。A 只需同样执行 `magpie lan tunnels on` + `magpie gateway-key add ...`，B 上 `magpie provider add remote-magpie <A的key> url=http://127.0.0.1:3426 id=home`。
- 三台及以上设备：所有设备写同一个 `group`；互相访问时在地址里加 `/<对端设备ID>` 前缀即可。
- 如果两台电脑默认生成的主机名恰好相同（很少见），或想固定一个可读的设备 ID，可在插件选项里显式加 `"deviceId": "company"`（注意不能使用 `v1`、`mcp` 等保留名）。

### 6. 在 Magpie 里打开「Magpie Link」页面：查看状态与一键绑定

两端都更新到 v0.2.0、且中继已更新重启后，Magpie 侧边栏 / 插件页面里会出现 **Magpie Link** 页签（`magpie.page`）：

- **连接状态**：中继是否已连接、分组名、本机设备 ID（可一键复制）、中继地址、本机映射地址（默认 `http://127.0.0.1:3426`）、专用网关密钥是否已在 Magpie 中注册（失败时可点「重试」，会显示具体错误）；
- **同组设备**：列出同组在线与曾在线设备，显示在线/离线、是否已绑定及对应 provider id；每张在线卡片提供：
  - **「一键绑定 Provider」**：自动在本机 Magpie 中创建 `Remote magpie` 供应商，指向 `http://127.0.0.1:3426/<对端设备ID>`，密钥使用对端共享的专用网关密钥。provider id 默认取对端设备 ID（冲突时自动加 `link-` 前缀或数字后缀），名称形如 `Magpie Link · <对端设备ID>`。重复点击是幂等的（已绑定则不会重复添加）；若对端更换了密钥/地址，插件创建过的绑定会自动 `provider set` 同步；
  - **「复制配置参考」**：生成并复制等价的 `magpie provider add remote-magpie <key> url=… id=…` 手工命令（含专用网关密钥，请勿外传），也可以展开在卡片下方手动复制；
  - **「解除绑定」**（仅对插件创建/管理的绑定显示）：两步确认后调用 `magpie provider rm <id>` 移除。手工在 Magpie Providers 里添加的 Remote magpie 供应商不会被一键绑定页面接管删除。

注意事项：

- 对端卡片提示“尚未上报专用网关密钥”时：确认对端插件已是 v0.2.0 且在线，并确认 VPS 中继已更新到最新版 `relay/server.mjs` 并重启；
- 专用网关密钥由插件在启动时自动注册到本机 Magpie（名称为 `magpie-link`，保存在 `<Magpie 配置目录>/plugin-data/magpie-link/gateway-key`，权限 `0600`），无需手动执行 `magpie gateway-key add`；如你之前手动给对端发过 key 或手工加过指向同一对端的 provider，页面会识别为已绑定并在绑定时避让 id；
- 一键绑定本身要求对端已开启 `magpie lan tunnels on`（见上一节），否则调用对端网关时 Magpie 会返回 403/401；
- 页面服务默认监听 `127.0.0.1:3427`，只接受带随机令牌（由 Magpie 页面服务端注入）的本机页面请求；如端口被占用，可在插件选项里加 `"pagePort": 3437`（任意未占用端口）。

### 7. 插件选项字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `relayUrl` | ✅ | 中继地址，如 `wss://relay.example.com/ws`；也支持纯 IP 端口写法 `1.2.3.4:8787`（按 `ws://1.2.3.4:8787/ws` 处理）；`https://` / `http://` 会自动转 `wss://` / `ws://`，裸地址默认补 `/ws` |
| `group` | ✅ | 配对分组名（1–64 个字符）；两端写一样的就进入同一组，等价于“房间口令”，请勿外泄 |
| `deviceId` | ❌ | 本机设备 ID（字母、数字、`.`、`_`、`-`，1–64 位，不能是 `v1`/`mcp` 等保留名）；不填自动生成并持久化 |
| `listenPort` | ❌ | 本机回环监听端口，默认 `3426`；不能与本机 Magpie 网关端口相同 |
| `localGatewayUrl` | ❌ | 本机 Magpie 网关地址；默认从 `MAGPIE_ADDR` 推导，否则 `http://127.0.0.1:3425` |
| `listenHost` | ❌ | 本地监听地址，默认 `127.0.0.1`（只允许回环地址；确需监听其它网卡要同时设 `allowNonLoopbackListen: true`，不建议） |
| `allowNonLoopbackListen` | ❌ | 解除 `listenHost` 的回环限制，默认 `false` |
| `pagePort` | ❌ | Magpie Link 页面本机服务端口，默认 `3427`（仅监听 `127.0.0.1`）；一般不用填，端口被占用时 Magpie 会把新端口注入选项，也可手动指定 |

修改选项后 Magpie 重启插件宿主，新连接在同一分组内接管旧的 `deviceId` 连接（旧连接收到 4001 后不再重连）。

---

## 六、安全说明

1. **分组名就是唯一的加入凭据**：按你的要求，中继不做任何配置、不需要密码，任何能访问中继地址并知道 `group` 的人都会进入同一组，并能访问组内设备本地端口暴露的路径。因此：
   - 使用**足够长、随机、不公开**的分组名（例如 `openssl rand -hex 8` 生成的 `3f9a…` 或自定义的冷门名称），不要用 `home`、`test`、`default` 这类易猜名字；
   - 需要“换密码”时，两端同时改成一个新的 `group` 即可；
   - 中继地址本身建议只通过 TLS（`wss://`）提供服务。
2. **真正的 API 能力仍锁在 Magpie gateway key 上**：即使别人混进了同一分组，要调用 B 的模型仍然需要 B 认可的网关 key。B 的插件转发时强制加上 `Via: 1.1 magpie-link` 和 `X-Forwarded-For: magpie-link`，让 Magpie 按“来自另一台机器”处理。**必须**在 B 上开启 `magpie lan tunnels on`（或 `magpie lan on`）。实测（本机 Magpie v0.1.7909）：
   - 直连 `127.0.0.1:3425/v1/models`（无 key）→ `200`（本机应用正常使用不受影响）；
   - 经插件隧道不带 key → `401 "no API key was sent…"`；
   - 经隧道带错误 key → `401 "…is not an enabled magpie gateway key…"`。
   - 在隔离沙盒的 `magpie serve`（`magpie lan tunnels on`、局域网共享关闭、网关只监听回环）上也验证过：直连 `200`；带 `Via`/`X-Forwarded-For` 无 key `401`；带代理头 + 沙盒生成的 gateway key `200`。
3. **给 B 的 gateway key 最小权限**：可在 Gateway → Gateway keys 里限制可用模型、每日/每月 token 或金额上限、并发数；不再需要时 `magpie gateway-key remove <id>` 立即失效。
4. **一键绑定的专用网关密钥共享（请重点留意）**：为了实现“点击即绑定”，每台设备启动时会自动在 Magpie 里注册一把名为 `magpie-link` 的专用网关密钥（`mlk_…`），并随中继协议 3 共享给**同组在线设备**。这意味着：
   - **分组名现在不仅决定“谁能把流量转发到你的回环端口”，也决定“谁能拿到这把专用网关密钥并调用你的网关”**。请继续把分组名当作口令，使用足够长、随机、不公开的值；不要把分组名发给不信任的人；
   - 专用密钥只用于 Magpie Link 一键绑定，不会出现在日志、`/__magpie_link/status`、页面 `/api/status`/HTML 中；只有本机页面携带随机令牌调用 `/api/reference` 时才会按需返回含它的手工命令；
   - 中继只在内存中转发密钥（不落盘），但在明文 `ws://` 下中继及链路可见；正式部署请用 `wss://`；
   - 如不再需要跨设备一键绑定，可在 Magpie 的 Gateway → Gateway keys 里停用/删除 `magpie-link` 这把 key（或直接不使用页面绑定）；也可在 Gateway keys 里为它单独设置模型/额度/并发上限。
5. **中继可信边界**：TLS 在中继终结，中继进程能看到请求/响应明文（包括协议 3 的专用网关密钥）；它是你自己的 VPS，不写磁盘、不存数据库。模型 API key、订阅 token 仍在两台电脑的 Magpie 里。
6. **本地端口只绑回环**：`3426`（隧道）与 `3427`（页面服务）默认仅 `127.0.0.1`，局域网其他机器直接访问不到；请勿改 `listenHost` 或设 `allowNonLoopbackListen`。页面服务还有独立的 Host/Origin 校验与每次启动随机生成的页面令牌（`x-magpie-link-token`），防止其它网站通过 DNS rebinding 或跨源请求调用本机绑定接口。
7. **插件信任**：Magpie 官方提醒 Bun 插件拥有宿主权限，只安装可信插件；本插件代码完全可见（`index.mjs`、`lib/`、`page/`、`ui/`，无第三方依赖）。

---

## 七、限制与已知问题

- **两端 Magpie 必须在线**；公司电脑休眠/断网/Magpie 退出后，A 侧会得到 `502`（`error.code` 为 `peer_offline` 或 `relay_disconnected`），恢复后自动重连。
- **根地址自动路由只在“组内恰好一台其他在线设备”时生效**；多台在线时根地址返回 `400 ambiguous_peer`（会列出在线设备），请使用 `/<设备ID>/...` 显式前缀。离线对端若之前见过，会识别为 `502 peer_offline`。
- 设备 ID 不能与 Magpie 网关常见路径前缀冲突（`v1`、`v1beta`、`api`、`mcp`、`healthz`、`responses`、`codex`、`oauth` 为保留名）。
- 支持普通 HTTP/SSE 流式响应（包括长时间推理的 SSE、大响应体分片）；**不支持 WebSocket 升级的端点**（Magpie 的 Remote magpie 自身也是走 HTTP/SSE，不是 WebSocket）。
- 请求体在插件内存中完整接收后再转发，单请求上限 **64 MiB**；响应流式转发，无全量缓冲；单 WebSocket 帧 96 KiB 原始数据（base64 后约 128 KiB）。
- 不是完整 HTTP 反向代理：不转发 Upgrade（WebSocket）、不处理 HTTP/2 专属特性；常见方法、查询串、常见头部、多值 `Set-Cookie` 都支持（有测试覆盖）。
- 页面与一键绑定需要两端插件和 VPS 中继都为 v0.2.0+（中继协议 3）；旧版中继/旧版对端仍可正常隧道转发，但页面会提示对端未上报专用网关密钥，无法一键绑定（仍可使用「复制配置参考」配好后手动添加，或在升级后重试）。
- 插件宿主找不到 Magpie 可执行文件（`MAGPIE_EXE` 未设置且常见安装路径不存在）时，专用网关密钥注册失败并会在页面与日志里显示错误；此时自动绑定不可用，需要从 Magpie 桌面端/正常安装环境运行插件。
- 页面服务默认端口 `3427` 若被其他程序占用，插件会记录告警但不影响隧道本身；请在插件选项里设置 `"pagePort"` 换一个端口。
- 公司网络若限制出站连接，需要能出站访问 VPS 的 443（WSS）；如果必须经企业 HTTP 代理，当前 WebSocket 客户端未显式支持代理环境变量（Bun WebSocket 直连），可能需要用允许直连的网络或后续加代理支持。
- 同一台电脑开多个不同 `deviceId` 的实例不受支持（插件宿主每个 Magpie 实例只启动一份）；同一分组内同一 `deviceId` 重连采用“新连接接管旧连接”。
- 本机回环监听端口在宿主重启的极短时间内可能仍被旧宿主占用（旧宿主还在收尾请求时），插件会每秒重试绑定，无需手工干预。
- 中继对每个分组最多允许 64 台设备同时在线（防滥用）。

---

## 八、测试与验证

### 自动化测试

```sh
# 全部测试：40 pass / 0 fail（17 个隧道端到端 + 23 个密钥共享/一键绑定/页面服务/入口测试）
bun test
# 也可只跑单个文件
bun test test/link.test.mjs
bun test test/app.test.mjs
# 用 Magpie 自带的 Bun 运行时（路径换成你机器上 magpie-bun 的实际位置）
~/.config/magpie/runtimes/bun/1.5.0/magpie-bun test
```

覆盖：
- URL 规范化；分组名校验；最简配置（只给 `relayUrl` + `group`）自动生成并持久化 `deviceId`、默认 `listenPort=3426`；非法/保留 `deviceId`、端口冲突、非回环监听限制；
- 中继零配置 `loadConfig({})`、`/healthz`、非法 hello 被拒（4002）、同组互见、不同分组隔离；
- 同组同一 `deviceId` 新连接接管（旧连接 4001）、插件级接管后旧实例不再重连；
- 端到端配对：只写相同 `group`；根路径自动路由；`/<设备ID>/...` 显式前缀；状态接口 `/__magpie_link/status`；不同分组完全隔离；
- 多设备分组：根路径 `400 ambiguous_peer` 提示在线设备；显式前缀选路；离线对端识别为 `502 peer_offline`；只剩一台在线时自动回退根路由；
- 方法、路径、查询串、鉴权头、自定义头、`Via`/`X-Forwarded-For`/`X-Magpie-Link-From`；
- SSE 流式逐块送达（首块提前到达，不是整体缓冲）；
- POST 二进制请求体（~350 KiB，跨分片）完整往返、大响应体（~400 KiB）分片返回；
- 12 路并发请求多路复用互不串响应；
- 204 / 302 / 401 / 500 状态码与响应头、多 `Set-Cookie` 透传；
- 对端离线返回 `502 peer_offline`，同组同设备重新上线后自动恢复；
- 客户端中断请求后取消信号经中继传到对端网关（对端观察到 abort）；
- 畸形 JSON / 未知类型消息不会拖垮中继。
- 中继协议 3：同组在线设备间转发 `gatewayKey`、`key` 更新/清空、离线清理、不同分组隔离、旧客户端兼容；`startLink.setGatewayKey`/`peers()` 同步与撤销，status 不含密钥明文；
- 专用网关密钥管理：随机 `mlk_` 密钥、`0600` 落盘、调用 `gateway-key add --key`、重复注册（`already has key`）视为成功、失败冷却与强制重试、非法旧文件重建；
- 一键绑定：`snapshot` 不泄露密钥、在线/离线/托管/外部 provider 识别、`provider add/set/rm` 参数与调用、重复点击幂等、并发点击串行只添加一次、provider id 冲突避让、对端未上报密钥/离线/未连接/自己/非法 ID 的错误码、CLI 失败 502 与已存在兜底、解除绑定仅限托管项、`reference` 按需生成含密钥命令；
- 页面服务：令牌注入与随机令牌校验、Host 防 DNS rebinding、Origin/CORS 预检（`Origin: null` 沙盒 frame、拒绝其他网站）、CSP 安全头、静态资源、`/api/status|bind|reference|unbind|retry-key` 全流程、方法/Content-Type/JSON 校验、端口占用报错；
- 插件入口 `startApp` 与 manifest：`pagePort` 传递、密钥准备同步到 link、页面 API 驱动绑定、端口占用不阻塞隧道、`package.json` 的 `magpie.page` 声明与落地页 bridge 跳转；
- 用真实 Magpie CLI 在**隔离临时配置目录**（`XDG_CONFIG_HOME` 指向临时目录）验证过命令形态：`gateway-key add magpie-link --key <mlk_…>` 写入 `caller-keys.json`（重复添加输出 `Another gateway key already has this key`）；`provider add remote-magpie <key> url=… id=… name=…` 生成的 provider 字段为 `chat/responses/decide = <url>/v1`、`anthropic = <url>`，`provider set`/`provider rm` 均可正常更新/移除（未改动本机真实 Magpie 配置）；
- 用无头 Chrome 对页面做了交互冒烟：一键绑定、复制配置参考、两步解除绑定、中英文与深浅主题渲染均正常，无控制台错误（CSP 无违规）。

### 真实 Magpie 验证

- 在**隔离配置目录**（`XDG_CONFIG_HOME=/tmp/ml-sb5 HOME=/tmp/ml-sb5-home`）里用真实 Magpie v0.1.7909 的插件宿主加载插件，插件选项只填：
  ```json
  {"relayUrl":"ws://127.0.0.1:28787/ws","group":"sandbox-group"}
  ```
  日志确认：自动生成并持久化设备 ID（`dw-tx93dqr95l-7561`）、默认监听 `127.0.0.1:3426`、自动连上中继并发现同组在线对端 `company`。**未改动本机现有 Magpie 配置。**
- 用当前分组版插件代码 + 真实本机 Magpie 网关（v0.1.7909，`127.0.0.1:3425`）做只读冒烟：
  - 直连 `/v1/models` → `200`；
  - 经分组隧道根路径 `/v1/models`（无 key）→ `401 "no API key was sent…"`；
  - `/__magpie_link/status` 返回分组、设备 ID、在线对端与监听端口。
- 在隔离沙盒的 `magpie serve`（`magpie lan tunnels on`、共享关闭、仅监听 `127.0.0.1`）验证过安全模型：直连 `200`；带 `Via`/`X-Forwarded-For` 无 key `401`；带代理头 + 沙盒生成的 gateway key `200`（该机制未随分组配对改动）。
- 说明：真实的两台电脑完整模型调用请部署 VPS 后按第五节命令验证。

---

## 九、后续可以做的增强

- 在页面里直接编辑分组名 / 中继地址等插件选项（目前改选项仍通过 `magpie plugin options` 或 Magpie 插件设置页）；
- 中继增加端到端加密（插件间 E2E，中继只看密文）；
- 对 WebSocket 升级类端点提供隧道支持；
- 多设备 provider 模型列表/额度状态在页面上展示。

---

## 十、参考

- Magpie 源码（`yetone/magpie`）文档：`docs/subsystems/gateway-middleware.md`、`gateway-request-hooks.md`、`plugin-runtime.md`、`provider-plugins.md`
- 官方文档：<https://usemagpie.ai/docs/plugins>、<https://usemagpie.ai/docs/remote>
- 社区插件仓库：<https://github.com/magpie-community/plugins>
- 关键源码位置：`internal/plugin/host.js`（Bun 插件宿主加载逻辑）、`internal/plugin/host.go`（宿主启动/环境变量）、`internal/gateway/lan.go`（`proxied()` / `tunnelKeyed()` / gateway key 校验）、`internal/provider/remote_magpie.go`（Remote magpie 端点与请求头）
- 类似插件参考：<https://github.com/Rayree/magpie-plugin-remote-tunnel>
