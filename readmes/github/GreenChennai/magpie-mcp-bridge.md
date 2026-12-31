# Magpie MCP Bridge

**把本机 [Magpie](https://github.com/yetone/magpie) 的 MCP 路由安全开放给 Google Gemini 及任意云端 Agent 的独立页面插件。**

通过集成 **IPv6 DDNS-GO + Cloudflare + Caddy 鉴权网关 + 分类 MCP 一键挂载**，让你只需在独立设置界面填入 Cloudflare API Token 与域名，即可在公网 IPv6 环境下稳定、安全地远程控制本机电脑。

## 核心功能

1. **公网 IPv6 实时解析（集成 DDNS-GO）**
   - 支持 **启动 / 停止 / 重启** DDNS-GO，实时查看进程 PID 与运行日志。
   - 若本机未安装 `ddns-go`，支持一键从 GitHub Releases 自动下载。
   - 支持 Windows PowerShell `RouterAdvertisement + Preferred` 公网 IPv6 精准筛选命令、指定网卡自动读取、或公网探测接口。
2. **Cloudflare + Caddy 多模式鉴权网关（默认兼容 Google Gemini）**
   - **Gemini 默认模式（推荐）**：`随机隐藏路径 + Cloudflare 边缘代理头校验 (CF-Ray & CF-Connecting-IP)`。适配 Gemini 网页端 MCP 仅支持 URL / OAuth 2.0 而不支持静态 Bearer Header 的限制，同时防止扫描器绕过 Cloudflare 直连 IPv6 源站。
   - **直连隐藏路径模式**：适用于关闭 Cloudflare 小黄云（`proxied=false`）的场景。
   - **标准 Bearer Token 模式 / 严格双重鉴权模式**：适用于 Claude Desktop、Cursor、Cherry Studio 等支持自定义 Header 的 MCP 客户端。
   - 自动读取 Magpie 的 `caller-keys.json` 与网关端口，反向代理至 `127.0.0.1:3425/mcp/magpie/hub`，支持一键轮换随机路径与配置热重载。
3. **兼容并一键导入本机已有配置**
   - 可自动扫描本机已有的 `ddns-go.yaml`、`Caddyfile` 与 Magpie 网关密钥，一键平滑接入插件统一管理。
4. **分类 MCP 快捷部署与 Magpie MCP 路由深度联动**
   - 直接调用 `magpie library mcp` 与 Magpie MCP Router (`/mcp/magpie/hub`) 联动，**不是独立孤岛**。
   - 内置 **「一键部署 Gemini 控机 5 件套」**（`desktop-commander`、`git`、`cua`、`chrome-devtools`、`serena`）以及按场景分类的精选推荐：
     - **本地电脑与系统控制**：`desktop-commander`（本地一键部署）、`cua`（本地一键部署）、`filesystem`
     - **浏览器与网页自动化**：`chrome-devtools`、`playwright`、`fetch`
     - **代码仓库与开发智能**：`git`、`serena`（本地一键部署）、`context7`、`deepwiki`
     - **思维、记忆与效率工具**：`sequential-thinking`、`memory`、`time`

## 安装方式

### 在 Magpie 中安装（推荐）

方式一：打开 Magpie → **Plugins → Discover** 搜索 `magpie-mcp-bridge` 安装。

方式二：使用 Magpie CLI 直接从 GitHub 安装：

```bash
magpie plugin add github:GreenChennai/magpie-mcp-bridge
```

安装完成后，在 Magpie 左侧栏 **Plugins** 分组下即可看到 **「MCP 公网桥接 / MCP Bridge」** 独立设置页面。

### 独立运行调试

```bash
git clone git@github.com:GreenChennai/magpie-mcp-bridge.git
cd magpie-mcp-bridge
node serve.mjs
```

启动后在浏览器打开本机 `127.0.0.1:3489` 即可访问独立管理面板。

## 快速上手（3 分钟接入 Gemini）

1. 在 Cloudflare 控制台创建一个具备 `Zone:DNS:Edit` 权限的 API Token。
2. 打开 Magpie 插件页 **MCP 公网桥接 → Cloudflare 与鉴权设置**：
   - 填入 **Cloudflare API Token** 并点击「校验」。
   - 填入绑定域名（开启小黄云代理，Cloudflare SSL/TLS 建议设为 **Full**）。
   - 点击 **「保存并热重载服务」**。
3. 在 **总览与服务控制** 中启动 **DDNS-GO** 与 **Caddy 鉴权网关**，点击 **「测试本机 Hub 连通」** 确认连通。
4. 在 **MCP 快捷部署与路由** 中开启 Magpie MCP 路由并一键挂载所需 MCP。
5. 复制总览页生成的 **Endpoint URL**，粘贴到 Google Gemini 的自定义 MCP 服务器设置中即可开始使用。

## 界面操作说明

- **服务总览**只显示当前可执行的动作：停止状态下提供启动，运行中提供重载、重启与停止，只有检测到外部同类进程时才显示接管入口。
- **设置页**把随 Magpie 启动的托管开关单独放置，点击整行或右侧开关都能切换；高级参数默认折叠，底部保存栏固定在当前视口内。
- **MCP 配置弹窗**会随 `stdio` / `http` 自动弱化不适用的字段；取消、点击遮罩或按 `Esc` 均可关闭。保存时先备份原生配置与 `library.json`，任一文件写入失败会恢复已改写的原生配置。

## MCP 更新说明

「检查更新」只比对版本，不会修改本机软件。确认「一键更新」后，插件按**当前挂载方式**刷新对应缓存或安装源，例如 `npx` 使用 `--prefer-online` 刷新缓存、`uvx` 使用 `--refresh`，不会额外切换到另一套全局安装。更新完成后会重启已挂载的 MCP（如果 Magpie CLI 可用）。

## 安全说明

- 所有运行期敏感配置（Cloudflare Token、随机路径、Magpie Caller Key）仅保存在本机 `~/.config/magpie/magpie-mcp-bridge/config.json`，不会写入插件代码目录。
- 插件本地管理服务仅监听 `127.0.0.1`，并校验 `Host` 头与每次启动随机生成的 `x-mcp-bridge-token` 会话令牌。

## License

MIT
