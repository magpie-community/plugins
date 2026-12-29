# RouterPlus（支持 RouterPlus Pass）

Magpie / OpenCode 供应商插件，将 [RouterPlus](https://app.routerplus.com) 网关（默认 `https://api.routerplus.com/v1`，Provider ID：`routerplus`）接入 Magpie，优先支持 **[RouterPlus Pass](https://app.routerplus.com/pass)**（`deepseek/deepseek-v4.1-flash-1214`），同时支持动态调用 RouterPlus 目录中的其他对话模型。无 npm 运行时依赖。

## 登录方式

执行 `magpie plugin login routerplus` 或在 Magpie 界面登录，支持三种方式：

1. **API key**：直接粘贴 RouterPlus 控制台签发的 `tm_vk_…` 密钥（推荐，兼容所有区域与环境）。
2. **浏览器 OAuth 2.0 PKCE（`S256`）**：通过本地回环回调自动完成浏览器授权并签发密钥。
3. **自定义区域 / 网关 URL**：配合 `tm_vk_…` 密钥接入独立区域网关（如 `https://api-in.routerplus.com/v1`）。

## 凭据存储与隐私

- 密钥交由 Magpie 自身的 `plugin-auth.json` 管理，插件不自行落盘保存密钥。
- 插件不内置任何 API key 或 OAuth 凭据，不添加自定义遥测或请求内容日志。
- 请求发往上游前会自动剥离内部 `x-magpie-*` 请求头；对话及工具内容按 Magpie 与 RouterPlus 隐私政策处理。

## 支持模型与选项

- **置顶主模型**：`routerplus/deepseek/deepseek-v4.1-flash-1214`（标记 `Pass`，上下文 `1,040,000`，默认输出上限 `163,840`，流式总超时 `1,830s`）。
- **动态模型发现**：并行拉取 `GET /v1/models` 与 `GET /api/models.json`（缓存 10 分钟），过滤 `rp-*` 别名及非对话模型，按协议自动分发至 `/v1/messages`（Anthropic）、`/v1/responses`（OpenAI Responses）和 `/v1/chat/completions`（DeepSeek 及其他对话模型）。
- **可选开关**：
  - `pass_only`（默认 `false`）：仅暴露 `deepseek/deepseek-v4.1-flash-1214` 并在本地拦截发往其他模型的请求，避免误扣预付余额。
  - `disable_auto_cache`（默认 `false`）：发送 `x-tm-auto-cache: off`，关闭 Claude 路由上的自动提示词缓存。
- **RouterPlus Pass 注意事项**：使用 Pass 的 API key 不能开启 **Use credit only**，也不能绑定 routing policy；付费 server tools 与 batch 请求始终走预付余额（插件默认不附加 `x-tm-tools`）。公开 API 暂不返回 Pass 剩余月度金额，插件会将预付余额窗口标记为 `aside: true` 以避免余额为 `$0` 时误判账号耗尽，并展示近期 Pass 活动。
- **其他特性**：三层超时保护（首包 `60s`、SSE 空闲 `90s`、普通请求 `630s` / Pass 流式 `1,830s`）、客户端取消透传、上游透传 `401` 重映射为 `502`、Cloudflare 非 JSON `502`/`504` 错误规范化与安全重试。

## 安装与使用

### 直达链接

在浏览器打开即可唤起 Magpie 插件详情弹窗（需用户手动确认安装）：

- <https://usemagpie.ai/p/github/bluenight91/magpie-plugins>

### 命令行安装

```sh
magpie plugin add github:bluenight91/magpie-plugins
```

登录、开启仅 RouterPlus Pass 模式并测试：

```sh
# 登录（可选 API key / 浏览器 OAuth / 自定义区域 URL）
magpie plugin login routerplus

# 可选：仅启用 RouterPlus Pass 模型，避免误扣预付余额
magpie plugin options magpie-plugins '{"pass_only": true}'

# 测试模型连通性
magpie provider test routerplus deepseek/deepseek-v4.1-flash-1214

# 查看额度与限额
magpie quota
```

## 更新

推送新提交后，在 Magpie 里运行：

```sh
magpie plugin update
```

或在插件页选择更新。

## 目录

```text
index.mjs                   Magpie 远程安装入口
package.json                Magpie 远程安装清单
LICENSE                     MIT 许可证
opencode-routerplus-auth/   RouterPlus 插件实现、测试与中英文文档
```

## 详细文档与许可证

- 中文文档：[opencode-routerplus-auth/README.md](opencode-routerplus-auth/README.md)
- English：[opencode-routerplus-auth/README.en.md](opencode-routerplus-auth/README.en.md)
- 来源与合规：[opencode-routerplus-auth/NOTICE.md](opencode-routerplus-auth/NOTICE.md)
- 许可证：[MIT LICENSE](LICENSE)
