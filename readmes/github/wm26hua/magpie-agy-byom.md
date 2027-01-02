# magpie-agy-byom

Magpie 插件。它在 Google Antigravity 的模型选择器里加入本机 Magpie 网关的模型，原生 Gemini 模型、Google 登录和配额照常保留。

发往 Google Cloud Code 的请求由 Go 1.27 编译的小转发器发出，TLS 指纹和 HTTP/1.1 行为与原生 Antigravity 一致；共享模型的请求直接发往本机 Magpie。

## 安装

在 Magpie 打开 **Plugins → Discover**，留空搜索框，点击 **Have one in mind? → Install**，填 `wm26hua/magpie-agy-byom`。

插件运行在 Magpie 的 Bun 宿主里，由 Magpie 启动和停止本机服务，不需要单独安装 Node.js 或 Go。

## 启用

先完全退出 Antigravity，并启动本机 Magpie 网关。

1. 在 **Settings → Plugins → magpie-agy-byom** 启用插件。插件自动把 `CLOUD_CODE_URL` 指向本机服务：Linux/macOS 写入登录配置和交互式终端配置，Windows 写入当前用户环境变量。
2. 打开 **Agents → magpie-agy-byom → Magpie**，勾选要共享的模型，点击 **Connect**。
3. 首次启用时插件在后台下载当前平台的 Go 转发器，下载结束后重启 Antigravity，新建对话，模型选择器里应同时出现 Magpie 模型和原生 Gemini 模型。终端里的 `agy` 需要新开终端。

日常使用：先启动 Magpie，再打开 Antigravity。本机服务默认监听 `127.0.0.1:3426`，Magpie 网关默认 `127.0.0.1:3425`。

## 模型来源

模型清单来自 Magpie 写入的 `~/.config/magpie-agy-byom/agent-state.json`，只开放你在 Agents 里勾选且校验通过的模型；取消勾选后，下次请求就撤销。插件不读写 Antigravity 的 `settings.json`，只设置 `CLOUD_CODE_URL`。

## Go 转发器

仓库不提交二进制。缺少对应版本时，插件从 GitHub Release 下载 `checksums.txt` 和当前平台压缩包，核对 SHA-256 后安装到 `~/.config/magpie-agy-byom/bin/`，支持 linux、darwin、windows 的 x64 和 arm64。

- 转发器下载中或不可用：发往 Google 的请求返回 `502`，原生模型列表暂时加载失败，等几秒重试。
- 关闭自动下载：启动 Magpie 前设 `MAGPIE_AGY_BYOM_NO_DOWNLOAD=1`，并用 `MAGPIE_AGY_BYOM_GO_HELPER=/path/to/helper` 指定已有程序。
- 自行编译（需 Node.js 22+、Go 1.27+）：运行 `npm run build:transport` 后重载插件；`npm run build:transport -- --check` 打印当前文件的 SHA-256。

## 排障

- **Google 模型加载失败**：转发器还没下载完或启动失败，等几秒重试。
- **某个 Magpie 模型没出现**：在 Agents 里确认已勾选该模型，重新打开模型选择器。
- **提示 `Unknown or unavailable Magpie model`**：对话引用了已取消共享的模型，重新选择一个。`magpie/` 前缀的未知模型在本机返回 `400`，不会发给 Google。
- **Antigravity 没走本机服务**：确认插件处于启用状态、Magpie 在运行，然后重启 Antigravity；`agy` 需新开终端。

## 开发与测试

```sh
npm test                                # Node 测试（host、ops、protocol、server、transport）
cd native-src && go test -race ./...    # Go 转发器测试（Go 1.27+）
```

模块划分、协议和内部契约见 [DESIGN.md](./DESIGN.md)。

## 说明

第三方集成：会转发带 Google 认证信息的请求并改写模型列表。使用前请核对适用的服务条款与组织政策，插件不保证账号安全或长期兼容。

## 许可证

[MIT](./LICENSE) © 2027 wm26hua
