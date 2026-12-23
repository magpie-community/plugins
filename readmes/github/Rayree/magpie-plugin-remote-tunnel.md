# Magpie Remote Tunnel

此插件在运行它的 Magpie 上启动 Cloudflare Quick Tunnel，把本机 Magpie 模型 API 暴露为 HTTPS 入口。远程客户端使用插件生成的独立透传 Key，LAN API Key 留在本机。

## 安装和启用

	git clone https://github.com/Rayree/magpie-plugin-remote-tunnel.git
	magpie plugin add ./magpie-plugin-remote-tunnel

安装后在 Magpie 的插件页面组中打开“远程透传”。这是一个 magpie-page 页面插件，不再伪装成供应商，也不需要登录或输入 ENABLE。页面里的“开启远程透传”按钮会验证本机 Magpie 的 LAN API，启动本机回环鉴权代理，再启动 Cloudflare Quick Tunnel。插件按 9router 当前上游 decolua/9router 的实现使用 6 位短 ID，向 abc-tunnel.us/api/tunnel/register 注册临时地址。注册成功后页面先显示“运行中”，短地址的 Cloudflare 路由传播在后台继续进行。

Cloudflare Quick Tunnel 是临时入口，可能因重启或网络变化换 URL。插件会定期读取 Cloudflared 日志并在地址变化时重新注册短地址。页面会显示状态、模型数量、URL，并提供关闭、显示 Key 和复制连接信息。已经开启过的隧道会在插件服务恢复时尝试续接，新安装默认关闭。

## 客户端

在“远程透传”页面选择“显示 Key”，使用显示的 URL 和 API Key 配置 OpenAI-compatible 客户端。默认 URL 为 https://r{shortId}.abc-tunnel.us/v1，Key 是插件生成并保存在本机的独立透传 Key。

远程透传页面可以启用“仅允许所选模型通过远程入口”并保存模型白名单。启用后，GET /v1/models 只返回所选模型，带 model 字段的 JSON 请求和 /models/{id} 请求会在代理端校验。未启用筛选时所有模型保持可用，升级前没有筛选配置的安装也按此方式工作。筛选配置单独保存在 remote-tunnel/model-filter.json，保存后立即作用于支持筛选的新版代理。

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
- 插件宿主正常退出时，会同步向仍由当前插件实例持有的 Cloudflared 与代理子进程发送 SIGTERM。服务恢复后会根据私有状态文件重新建立已经开启的隧道。
- 启动隧道会向 Cloudflare 和 TryCloudflare 服务建立出站连接。Quick Tunnel 由 Cloudflare 托管并使用动态公网 URL。

## 开发测试

	node --test test/*.test.mjs
