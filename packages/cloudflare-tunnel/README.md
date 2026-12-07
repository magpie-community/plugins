# Cloudflare Tunnel

Share a local port from [magpie](https://usemagpie.ai)'s window. By default you get a random `https://<words>.trycloudflare.com` address in a few seconds, with no Cloudflare account at all. When you want an address that stays the same, point your own hostname at the port instead. Everything else `cloudflared` can do from a terminal — named tunnels, ingress rules, DNS, private routes, run and origin settings, logs — is on the same page.

在 magpie 窗口里把本地端口分享出去：默认几秒内拿到一个随机的 `https://<words>.trycloudflare.com` 地址，不需要 Cloudflare 账号；想要固定地址时，用自己的域名指向同一个端口。命名隧道、入口规则、DNS、私有网络、运行与来源参数、日志，`cloudflared` 命令行能做的事都在同一个页面里。

![Overview](https://raw.githubusercontent.com/magpie-community/plugins/main/packages/cloudflare-tunnel/docs/overview.png)

![Tunnels](https://raw.githubusercontent.com/magpie-community/plugins/main/packages/cloudflare-tunnel/docs/tunnels.png)

## 安装

```sh
magpie plugin add @magpie-community/page-cloudflare-tunnel
```

装好后侧边栏 Plugins 下出现 **Cloudflare Tunnel**（Cloudflare 隧道）标签页。页面语言跟随 magpie（zh / zh-TW / en / ja）。

需要本机装有 `cloudflared`（`brew install cloudflared`，或从 [Cloudflare 的发布页](https://github.com/cloudflare/cloudflared/releases) 下载）。插件不会自动下载它；找不到时设置页会提示，也可以在设置里直接填可执行文件的路径。

## 两种分享方式

- **随机域名（默认）** — `cloudflared tunnel --url http://127.0.0.1:8088`。不用登录，地址形如 `https://amber-river-1234.trycloudflare.com`，进程结束就失效，重启会换一个。适合给人看一眼、临时联调、给自己手机打开本地开发页。
- **自定义域名** — 命名隧道 + 一条 CNAME。需要 `cloudflared tunnel login` 一次（浏览器授权），以及一个在 Cloudflare 上托管、处于 active 状态的域名。地址固定，进程重启也不变。分享随时可以从随机域名一键转换过来，目标地址和参数都保留。

## 页面里有什么

**概览** — 运行中的分享数、本机管理的隧道、已保存端口；一个直接填端口就分享的表单；最近几个分享；以及「上次退出时还在运行，现在启动吗」的提示条。

**分享** — 每个分享一张卡：本地目标、地址、运行状态、DNS 状态，启动 / 停止 / 重启 / 打开 / 日志 / 编辑 / 删除。新建分享的向导先选方式（随机或自定义），再选端口或手填地址，运行参数和来源参数折叠在下面，默认值来自设置页。

**端口** — 保存常用的本地端口和备注，一键分享，一键探测是否真的有服务在听。还能列出本机正在监听的端口，挑一个存进来。

**隧道** — 完整的命名隧道控制台，每个隧道七个标签页：

- **入口规则** — 按顺序匹配的 hostname / path → service 列表，上移下移调整顺序，单条启用或停用，加规则前用 `cloudflared tunnel ingress validate` 校验，用 `ingress rule` 测试某个 URL 会命中哪一条。
- **运行参数** — 协议（auto / QUIC / HTTP2）、region、边缘 IP 版本与绑定地址、重试次数、优雅退出时间、日志级别、传输连接池大小、`--url` 之外的启动行为等。
- **来源参数** — `originRequest` 全量：连接超时、TLS 超时、keep-alive、HTTP/2 来源、no-TLS-verify、HTTP Host 头、origin server name、CA 池、禁用分块编码、连接池等。
- **隧道设置** — 凭据文件路径、本地配置或 Cloudflare 远程配置、兜底规则（默认 `http_status:404`，可带 hostname）、是否随 magpie 启动；查看 Token、保存 Token、读写远程配置、生成配置、查看连接器、清理陈旧连接、删除隧道。
- **DNS** — 给隧道加 CNAME，覆盖已有记录前会确认。
- **日志** — 该隧道进程最近的输出。
- **配置** — 生成的 `config.yml` 全文，可复制。

**DNS** — 用 API Token 列出 Zone 与记录，新建 CNAME、修改内容与代理开关、删除记录。

**私有网络** — 把内网 CIDR 通过隧道交给 WARP 客户端；虚拟网络用于让重叠的 CIDR 共存，可增删改。

**诊断** — 入口规则校验、URL 命中测试、`cloudflared tunnel diag` 诊断包。

**设置** — 启动策略、默认分享方式、受管隧道名、cloudflared 路径、日志保留行数、崩溃自动重启、API Token、Cloudflare 登录状态、默认运行与来源参数、重置插件数据。

## 启动与退出

`launchMode` 默认是 `ask`：magpie 启动时如果上次退出还有分享在跑，概览页出现一条提示，由你决定这次是否启动。也可以改成 `auto`（标记为「随 magpie 启动」的分享直接起来）或 `off`（从不自动启动）。标记为自动但没在跑的分享，随时可以在分享页手动启动。

插件只管理自己启动的进程：pid 记录在数据目录的 `run/` 下，启动前还会核对命令行里的标记。你自己在终端里跑的 `cloudflared`、以及已经在跑的 `oj-4310`、`translate-panel` 这类隧道，插件不会去动。

## 数据与安全

- 数据目录：`CLOUDFLARE_TUNNEL_DIR` 优先，否则 magpie 给插件的配置目录下的 `cloudflare-tunnel/`（单独运行时是 `~/.config/magpie/cloudflare-tunnel/`）。
- `state.json` 存端口、分享、隧道设置与参数；`secrets.json`（0600）存 Cloudflare API Token 和隧道 Token。Token 永远不会整段回显给页面，只显示掩码。
- **不碰** `~/.cloudflared/config.yml`：插件为自己的隧道在数据目录里生成独立的配置文件，只把 `credentials-file` 指过去。也**不读取、不保存** `cert.pem` 和凭据 JSON 的内容，只检查它们是否存在。
- 本地服务只监听 `127.0.0.1`（默认端口 **3498**，可用插件选项 `port` 改）。每次启动生成随机口令，注入首页，`/api/*` 全部要求带口令；同时校验 `Host` 与 `Origin`（防 DNS 重绑定），响应按沙箱框架给 CORS 与 CSP。页面本身在 magpie 里是 `sandbox="allow-scripts"` 的不透明源，所以口令同时出现在页面 meta 和查询串里。
- 除 `cloudflared` 本身和（可选的）`api.cloudflare.com` 之外，插件不发起任何对外连接，也不上报任何遥测。

### Cloudflare API Token 是可选的

没有 Token 也能用：随机域名、命名隧道、CNAME（走 `cloudflared tunnel route dns`）、私有路由、日志、配置生成都不需要它。Token 只补上命令行做不到的部分：列出 Zone、读取和修改/删除 DNS 记录、读写远程托管隧道的配置。建议权限：Zone 读取、DNS 编辑；要管远程隧道再加 Tunnel 编辑。

## 边界

- **不修改系统或已有的 `cloudflared` 配置**，也不接管别的工具启动的隧道。
- **Access 策略、WARP 路由规则、Gateway、账单**不在这个页面里；这些请去 Cloudflare Dashboard（页面里有链接）。
- **不会自动下载 `cloudflared`**。
- **随机域名的可用性取决于 Cloudflare**。部分网络下 Cloudflare 会对 quick tunnel 返回 429 或直接拒绝，页面会把错误原文显示出来；这时自定义域名是可靠的选择。
- **远程托管隧道**的入口规则和来源参数保存在 Cloudflare 上，插件只能通过 API Token 读写它们；本地表单改的是本地生成的 YAML。
- **删除隧道**会真的从 Cloudflare 账号里删掉，需要输入隧道名确认；可以取消勾选「同时从 Cloudflare 删除」只删本地设置。

## 开发

```sh
cd packages/cloudflare-tunnel
bun test          # 47 个测试，用 test/fixtures/fake-cloudflared.mjs 代替真实 CLI
node server.mjs   # 不开 magpie，直接看界面：http://127.0.0.1:3498/
```

测试用 `CLOUDFLARED_BIN` 指向假 CLI，用 `CLOUDFLARE_API_BASE` 把 API 请求指到关闭的端口，所以不会碰真实账号，也不会联网。

```
index.mjs            magpie 的宿主入口：启动本地服务
server.mjs           本地 HTTP 服务：静态界面 + /api/*
lib/cloudflared.mjs  cloudflared 命令封装与输出解析
lib/supervisor.mjs   进程生命周期、自动启动、日志
lib/config.mjs       config.yml 与 ingress 生成
lib/store.mjs        state.json / secrets.json
lib/schema.mjs       运行与来源参数字段、校验
lib/cloudflare-api.mjs  Token 能做的事
page/                magpie 里显示的启动页，跳到本地服务
app/                 界面（无构建步骤，原生 JS）
```

MIT © Sam5440
