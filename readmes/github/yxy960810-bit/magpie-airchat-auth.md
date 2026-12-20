# 智能助手 for magpie

这是一个非官方 magpie 供应商插件，把 AirChat / 智能助手接入 magpie，让模型选择器可以直接使用智能助手积分下的模型。

插件使用的供应商 ID 是 `airchat`，显示名是“智能助手”。默认提供 `dfmodel`（DeepSeek-Flash）等兜底模型；登录后会读取上游模型目录。

## 安装

从 npm 安装（发布后）：

```sh
magpie plugin add magpie-airchat-auth
magpie plugin login airchat
```

也可以直接从 GitHub 安装：

```sh
magpie plugin add github:yxy960810-bit/magpie-airchat-auth
magpie plugin login airchat
```

在仓库目录开发时运行：

```sh
magpie plugin add .
magpie plugin login airchat
```

插件提供两种登录方式：

1. **钉钉扫码登录**（默认）：Magpie 会打开一个只监听本机 `127.0.0.1` 的临时登录页，页面显示智能助手登录接口生成的钉钉二维码。用钉钉扫码并在手机上确认后，插件直接在后台完成凭证交换并保存登录状态，不依赖浏览器回调或官方跳转页面。
2. **导入本机智能助手账号**：如果本机已经打开并登录了智能助手桌面客户端，选择这一项即可读取客户端最近一次 Web 登录保存的完整登录令牌并换取模型访问凭证，无需再次扫码。

如果浏览器没有自动打开，可以在 Magpie 的登录状态中点击“打开登录页 / Open again”。二维码过期或页面关闭时，重新发起登录即可。

“导入本机智能助手账号”会优先读取智能助手 Chromium 磁盘缓存中的最近登录地址，因为客户端日志里的 `tokdn` 是脱敏值，不能用于换取模型凭证。插件只接受由三段组成的 JWT 登录令牌，并校验其中的账号与过期时间；不会读取或解密浏览器 Cookie，也不会复制整份日志。若提示未找到登录态或登录已过期，请先在智能助手客户端重新登录一次再重试。默认在 macOS 上读取 `~/Library/Application Support/AirChatData`；需要自定义客户端数据目录时可以设置 `AIRCHAT_DATA_DIR`（也可使用 `AIRCHAT_HOME`）。

### 旧版服务账号凭据

新的登录入口只提供钉钉扫码和本机导入，不再显示服务账号选项。如果此前已经保存过服务账号凭据，插件仍会在访问令牌过期时使用保存的服务账号密钥重新交换令牌，不需要重新登录；相关环境变量与内部兼容逻辑也仍然保留。

支持 `SERVICE_ACCOUNT_KEY` 和 `AIRCHAT_SERVICE_ACCOUNT_KEY` 两个环境变量；后者优先。

## 使用

```sh
magpie provider test airchat
magpie models
```

在模型列表中选择 `airchat/dfmodel`，或选择上游目录中的其他模型。

供应商卡片会显示当前账号的剩余积分，也可以单独刷新或读取：

```sh
magpie quota refresh airchat
magpie quota airchat --json
```

额度来自智能助手 H5 的 `POST https://ai-group.roombox.xdf.cn/v1/agent/usage/balance`，使用登录时保存的 Web 登录令牌（请求头 `token`）。`remainingCredits` 为数字或数字字符串时显示剩余积分，为 `null` 时显示“无限积分”；接口返回 `401`/`403` 会把登录标记为失效。服务账号密钥没有对应的 Web 登录令牌，因此不读取额度，卡片会说明需要改用钉钉扫码或导入本机账号。

钉钉扫码登录和本机导入都会使用智能助手的 Bearer 访问凭证读取模型目录和发起对话；此前保存的服务账号凭据继续使用 Qoder 兼容的 COSY 请求封装。这些方式都会把上游的流式内容、工具调用和 `usage.credit` 转换回 Magpie。

如果 Magpie 配置了本地代理（例如 `127.0.0.1:7890`）但代理没有启动，插件会在连接被拒绝时对智能助手域名自动改用直连，并在下一次请求继续优先使用代理。这样代理临时退出不会让已登录的智能助手模型无法使用。

## 凭据与刷新

- 钉钉扫码登录和本机导入都会把 Web 登录令牌保存为 `refresh`，把用于模型调用的 `vpcToken` 保存为 `access`。
- `access` 接近过期或模型列表/对话返回 `401`、`403` 时，插件会用保存的 Web 登录令牌重新换取 `vpcToken`，更新 magpie 凭据后重试一次。
- 此前保存的服务账号凭据会把服务账号密钥作为 `refresh`，在需要时重新调用服务账号交换接口。
- 令牌不会写入 `accountId`、日志或错误消息；插件会对已知凭据做脱敏。

## 安全说明

- 不要把服务账号密钥、Web 登录令牌、模型访问凭证或组织/用户信息提交到仓库、Issue、日志或截图中。
- 本地登录页面只绑定回环地址 `127.0.0.1`，使用随机路径，并设置只允许本地资源的内容安全策略；页面只显示二维码与登录状态，不包含任何令牌。
- “导入本机智能助手账号”只在用户选择该方式时只读扫描智能助手客户端的缓存目录与最近日志，不复制整份文件，不会把令牌、登录地址或本机路径写入错误消息。
- 代理连接失败后的直连回退只用于本插件的智能助手请求，不会改动 Magpie 的全局代理设置，也不会绕过请求超时或取消。
- 请只登录已获授权的智能助手账号；如果凭据可能泄露，请立即在智能助手侧撤销并重新登录。
- 上游接口是内部兼容接口，可能随智能助手客户端变化；如果模型列表或对话接口变更，需要同步更新插件。

## 兼容性

- 需要 Node.js 20 或更高版本。
- 使用固定上游地址：
  - 扫码登录会话：`https://api.roombox.xdf.cn`
  - 扫码二维码与状态：`https://e2api.staff.xdf.cn`
  - Web 登录与模型凭证交换：`https://ai-group.roombox.xdf.cn`
  - 服务账号交换：`https://roombox-openapi.vpc.qoder.com.cn`
  - 模型目录与对话网关：`https://roombox-gateway.vpc.qoder.com.cn`

## 开发

```sh
npm test
```

测试不会访问真实上游，只使用 mock `fetch` 和临时日志夹具验证钉钉扫码与本机导入登录方式、扫码会话、二维码获取与轮询、登录回调与凭证交换、本地二维码页面和取消清理、Bearer 模型目录/对话、模型过滤、401 刷新重试、旧版服务账号凭据刷新、流式回答、usage/credit 转换、积分额度解析、积分接口 401/403 与凭据脱敏。

本地二维码页面测试会临时监听 `127.0.0.1`；如果测试环境禁止回环端口监听，请在非沙箱环境运行 `npm test`。

## 发布

这个包不是 `magpie-community` 的官方包，因此不能提交到社区仓库的 `packages/` 或 `registry.json`。按 magpie 的规则，个人插件应发布到 npm，并给 GitHub 仓库加上 `magpie-plugin` topic，之后会出现在 Plugins 页的 “Unofficial, on GitHub” 下。

```sh
npm login
npm publish --access public
```

然后在 GitHub 仓库 `yxy960810-bit/magpie-airchat-auth` 的 Topics 中添加 `magpie-plugin`。`opencode.mjs` 是 OpenCode 1.x 和 magpie 的入口，`opencode2.mjs` 是社区仓库提供的 OpenCode 2.x 适配器。

## 许可证

MIT。`vendor/opencode-qoder-auth.mjs` 是 Qoder 协议实现的固定副本；`vendor/qrcode-generator.cjs` 是 `qrcode-generator` 1.4.4 的固定副本。授权信息见 `THIRD_PARTY_NOTICES.md`、`vendor/LICENSE-CLIProxyAPI` 和 `vendor/LICENSE-qrcode-generator`。
