# magpie-frptunnel

**magpie 的「FRP 隧道」内置插件**：给 frp 隧穿开一个专用 API 网关——独立 API key、允许的模型、限量、并发；内嵌 frpc；自我检测；回滚。

> 这是 **magpie 源码 overlay**（`pluginrt` 内置插件）：实际功能来自 Go 源码，按下面的「安装」把 overlay 覆盖到 magpie 源码里重编即可。
> `index.js` 只是 GitHub `magpie-plugin` topic 列表的占位空插件入口（让列表能识别），不含功能。

## 作为 magpie 社区页面插件（侧边栏「插件」组）

本目录可以 `magpie plugin add <本目录>` 作为社区插件装进 magpie：`package.json` 的 `magpie.page` 指向 `page/index.html`，安装后**侧边栏「插件」分组**会显示「FRP tunnel」，点开就是设置页（`autoStart` / `checkEverySec` / `frpcConfig`，存在 magpie 插件 options 里）。该社区页只负责设置界面；真正的 frptunnel 网关功能要按上面的源码 overlay 重编。

## 功能

- **专用 API 网关**：`gateway.New().Handler()`（magpie 主网关 Handler 同进程复用）+ 插件自己的闸门：
  - 独立 API key：`sk-frp-…`（和 magpie gateway key 互不相通）
  - 每 key：`models` 模型白名单、`limit`（`maxRequests` / `maxTokens` / `maxCostUSD` + `window`）、`maxConcurrency`
- **按导入的 frpc 配置来**：读每个 `[[proxies]]` 的 `localPort`，在 `127.0.0.1:<localPort>` 开专用网关（**不改你的配置文件**）
- **内嵌官方 frp v0.72.1 frpc**：`plugins/frptunnel/bin/frpc_linux_arm64`、`frpc_windows_amd64.exe`（go:embed）
- **回滚**：应用失败 15s 自动回滚上一版；页面「回滚上一版」；停用插件即停 frpc/关 listener
- **自我检测**：`/api/frptunnel/selfcheck`（页面横幅提示）

## 目录

```
plugins/frptunnel/        # 插件本体（Go + manifest + tests + bin/frpc）
internal/pluginrt/http.go # Ctx.MountHTTP + HTTPHandler（插件挂自己的 API 用）
internal/gui/frptunnel_api.go # /api/frptunnel/ 路由
internal/gui/api.go        # 已加 frptunnelRoutes(mux)
internal/gui/assets/plugins/frptunnel/ # 页面 JS/CSS/i18n
internal/gui/assets/index.html / i18n.js # 已加脚本引用与四语言文案
plugins/all/all.go         # 已加 import
docs/MAGPIE-FRP-PLUGIN.md  # 完整设计与验收文档
```

## 安装（源码 overlay）

1. 把本仓库的 `plugins/`、`internal/` 覆盖到你的 magpie 源码根目录（`git status` 可见 7 个文件的改动，均为附加，不动 `internal/gateway`/`internal/access`）。
2. 重打 assets（如果用了 `packedassets`）：`go run ./build/assetpack internal/gui/assets internal/gui/assets.zip`
3. 编译：`go build ./...`（Pi: `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -tags "nogui packedassets" ...`）
4. 重启 magpie；Settings → Plugins → Built-in 会出现「FRP tunnel」（默认 active，`plugins.yml` preset all）。
5. 插件页：导入 frpc 配置 → preview → apply；API Key 区新建 `sk-frp-…`。

## GitHub 插件市场

仓库已打 **`magpie-plugin`** topic：magpie Plugins → Discover → **Unofficial, on GitHub** 会按权限显示这个仓库（标注“Its own words”未审核）。社区 `magpie-community/plugins` 的 README 明确只收它自己的 `packages/`，作者项目只能走 GitHub topic（npm 发布按同样规则）。
