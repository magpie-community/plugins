# Magpie 远程透传

在手机或其他电脑上使用本机 Magpie 的模型。开启远程透传后，点击“复制连接信息”，把地址和独立的透传 Key 填入客户端。要限制可用模型，打开“仅允许所选模型”，勾选后点击“保存模型筛选”。

插件通过 Cloudflare Quick Tunnel 提供临时 HTTPS 入口，Magpie 的 LAN API Key 留在本机。

## 安装和启用

	git clone https://github.com/Rayree/magpie-plugin-remote-tunnel.git
	magpie plugin add ./magpie-plugin-remote-tunnel

安装后在 Magpie 的插件页面组中打开“远程透传”。点击“开启远程透传”，插件会验证本机 Magpie 的 LAN API，启动本机回环鉴权代理和 Cloudflare Quick Tunnel，再用 6 位短 ID 向 abc-tunnel.us/api/tunnel/register 注册临时地址。页面会通过公网短地址请求模型列表，收到本机代理预期的未认证响应后显示“运行中”。验证请求不携带 Key。若一分钟内未能验证，页面显示“公网入口待确认”，打开页面时会继续检查。页面打开时，正常情况下约每 5 秒复查公网入口。首次验证或出现故障后的第一分钟内，失败后约 2 秒再次检查，实际间隔还取决于网络响应和页面轮询。

Cloudflare Quick Tunnel 是临时入口，可能因重启或网络变化换 URL。插件会定期读取 Cloudflared 日志并在地址变化时重新注册短地址。页面会显示状态、模型数量、URL，并提供关闭、显示 Key 和复制连接信息。已经开启过的隧道会在插件服务恢复时尝试续接，新安装默认关闭。

首次启动时，申请隧道或注册短地址遇到临时网络故障，插件会分别等待 2、5、10、20 秒后重试，页面显示重试进度。点击“关闭远程透传”可取消重试。启动失败或手动关闭后，下一次开启会复用本机保存的短地址 ID。

## 连接状态与恢复

- 插件默认让 cloudflared 自动选择传输协议。可通过宿主环境变量 `TUNNEL_TRANSPORT_PROTOCOL` 或插件选项 `tunnelTransportProtocol` 指定 `auto`、`quic` 或 `http2`。续接已有进程时沿用其实际协议，配置在新进程启动时生效。
- 插件每秒检查一次本机回环指标端口的 `/ready`。HTTP 503 表示未就绪，即使返回的连接数仍大于零。找不到指标端口时才用日志判断。读取指标失败时暂停显示“运行中”，不会仅凭一次读取失败切换入口。
- 连接断开时，页面显示“正在恢复隧道”。插件先等待 cloudflared 自行重连。明确断开持续约 12 秒或进程退出后，插件使用同一个本机代理准备备用连接。备用连接须先就绪，并通过无需 Key 的公网模型接口验证。原连接在注册前恢复时，插件取消替换。
- 短地址注册超时后可能已经生效。插件会保留两个连接并退避重试。原连接恢复时优先确认原映射，切换成功后通常保留旧连接 60 秒再清理。手动关闭会取消恢复，保留原短地址、独立 Key 和模型筛选。
- 隧道就绪后，页面还会单独验证公网入口。收到预期的 401 响应后才显示“运行中”。Quick Tunnel 可能短时断连，注册传播和客户端 TLS 握手也可能失败。状态反映本机最近一次探测，不能保证每个客户端持续可用。插件不会自动重发生成请求。

## 客户端

在“远程透传”页面选择“显示 Key”，使用显示的 URL 和 API Key 配置 OpenAI-compatible 客户端。点击“复制连接信息”可将 URL 和 Key 分两行写入剪贴板，复制时不必展开 Key。系统限制自动复制时，点击“显示并选中连接信息”，按 ⌘C 或 Ctrl+C 复制。按 Esc 或移开焦点会清空并隐藏这两行。默认 URL 为 https://r{shortId}.abc-tunnel.us/v1，Key 是插件生成并保存在本机的独立透传 Key。

### 批量筛选模型

1. 打开“仅允许所选模型”。如果只想开放少数模型，先在完整列表中点“取消全选”。
2. 按名称或 ID 搜索，多个关键词用逗号分隔，也可粘贴多行。命中任一关键词的模型都会显示。可再按来源和已选、未选状态缩小范围。
3. 全选、取消和反选只作用于当前结果。“显示全部”清除查找条件并保留选择。当状态为“全部模型”时，可先点一行，按住 Shift 再点另一行来批量勾选或取消连续多行。
4. 核对总计已选数量，点击“保存模型筛选”或按 ⌘ / Ctrl + Enter 生效。“撤销更改”恢复上次保存的选择。启用筛选并保存空列表会禁止全部模型。

### 代理行为

启用筛选后，GET /v1/models 只返回所选模型，带 model 字段的 JSON 请求和 /models/{id} 请求会在代理端校验。未启用筛选时所有模型保持可用，升级前没有筛选配置的安装也按此方式工作。筛选配置单独保存在 remote-tunnel/model-filter.json，保存后立即作用于支持筛选的新版代理。打开页面时，本机模型清单约每 15 秒刷新一次。模型数量按本机当前可用模型和已保存筛选的交集计算。

Cloudflare Quick Tunnel 把请求转发到插件的回环代理。代理只放行 `/v1`、`/v1beta`、`/api/v1`、`/api/v1beta`、`/responses` 和 `/codex` 模型 API 路径，校验透传 Key 后替换为本机 LAN Key，再流式转发 HTTP 和 SSE 响应。

通过 query string 传入的 `key` 会在鉴权后从代理转发 URL 中移除。跨域流式消费接口的特殊处理仍由 Magpie 网关自身负责。

## 设置

- Magpie 的局域网服务必须已开启，默认网关端口为 3425。插件优先读取 `MAGPIE_PORT`，再读取 `MAGPIE_ADDR` 中的端口，最后使用 3425。
- LAN API Key 默认从 Magpie 配置目录的 `settings.json` 读取 `lanKey`。如果 Magpie 使用了自定义配置目录，请让插件宿主继承同一个 `XDG_CONFIG_HOME`。
- 透传 Key 由首次启用时随机生成，保存于 `~/.config/magpie/remote-tunnel/remote-key.json`，目录权限为 0700，文件权限为 0600。插件不会把 LAN API Key 写入状态文件。
- Tunnel Worker 可通过 `MAGPIE_REMOTE_TUNNEL_WORKER_URL` 指定基础 HTTPS 地址。默认使用 9router 的 `https://abc-tunnel.us`，注册请求发送至 `/api/tunnel/register`，公开地址为 `https://r{shortId}.abc-tunnel.us`。部署私有 Worker 时，它需要实现相同的注册接口和短地址转发规则。
- 如果 `cloudflared` 已在 PATH 中，插件直接使用它。否则插件只从 Cloudflare 官方 GitHub release 下载固定版本并校验 SHA-256。插件宿主也可以通过调用参数提供 `cloudflaredPath`、`dataDir` 或 `autoInstallCloudflared`，这些参数用于嵌入式宿主和测试。

## 安全行为

- Quick Tunnel 只转发到插件代理的 `127.0.0.1` 临时端口，代理再连接 `127.0.0.1:<gatewayPort>`，不会把管理面板暴露到公网。
- 公网代理只绑定 `127.0.0.1`，不监听局域网或公网网卡。当前代理未支持 WebSocket 协议升级，HTTP、SSE 与请求体流式转发可用。
- 公网模型请求先由代理用独立透传 Key 鉴权，再由代理用 Magpie LAN API Key 调用本机网关。请求查询参数中的 `key` 会在转发前移除。
- 远程 Key 配置、代理配置、隧道状态和 Cloudflared 配置限制为用户私有权限。状态文件不保存 Key，连接信息只在用户手动点击时返回。
- 插件复用 9router 的公共 Tunnel Worker 服务。该 Worker 可将短地址映射到 Cloudflare 临时地址，因此短地址注册数据会由该服务暂存。
- 部署私有 Worker 域名时，`MAGPIE_REMOTE_TUNNEL_WORKER_URL` 可指向其 HTTPS Worker 入口，`MAGPIE_REMOTE_TUNNEL_DOMAIN` 设置为短地址域名后缀，插件会构造 `https://r{shortId}.{MAGPIE_REMOTE_TUNNEL_DOMAIN}`。
- 关闭隧道前会分别核对保存的 PID、Cloudflared 的代理目标端口以及代理脚本与配置文件路径，只终止匹配的子进程。
- 插件宿主正常退出时，会向本次由它启动且仍持有的 cloudflared 和代理子进程发送 SIGTERM。下次接管时会核对已保存的进程信息，复用可用的代理和隧道，并清理属于该实例的多余连接。
- 启动隧道会向 Cloudflare 和 TryCloudflare 服务建立出站连接。Quick Tunnel 由 Cloudflare 托管并使用动态公网 URL。

## 开发测试

	node --test test/*.test.mjs
