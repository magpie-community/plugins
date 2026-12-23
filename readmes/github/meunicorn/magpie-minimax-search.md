# MiniMax M Plan Search for Magpie

[在 Magpie 中查看 / Open in Magpie](https://usemagpie.ai/p/github/meunicorn/magpie-minimax-search) · [中文说明](#中文说明) · [English guide](#english-guide)

`github:meunicorn/magpie-minimax-search`

## 中文说明

这是独立开发的 Magpie 网页搜索插件。它使用 MiniMax M Plan 订阅密钥，提供中国区和海外区两个搜索入口。无需登录 MiniMax Code，无需额外运行 MCP 服务器，不改变对话模型。

| 搜索项 | 选择依据 | 请求域名 |
| --- | --- | --- |
| MiniMax M Plan (中国区) | [中国区 M Plan 订阅 Key](https://platform.minimax.cn/docs/m-plan/mcp-guide) | `api.minimax.cn` |
| MiniMax M Plan (Global) | [海外 M Plan 订阅 Key](https://platform.minimax.io/docs/m-plan/mcp-guide) | `api.minimax.io` |

中国区已用订阅 Key 实测。海外区已通过模拟测试，尚未使用真实海外订阅验证。

### 安装与测试

1. 在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」中找到 **MiniMax M Plan Search**，核对作者为 `meunicorn` 后安装。也可以从 GitHub 下载源码并解压，在 Magpie 的插件管理中添加包含 `package.json` 和 `index.mjs` 的文件夹。Docker 用户需选择容器内能读取的持久化路径。首次使用插件时，Magpie 可能需要下载 Bun。
2. 打开「设置 → 模型 → 联网搜索 → 搜索 API」。选择与订阅平台一致的搜索项，只在 Magpie 中填写对应区域的订阅 Key。密钥由 Magpie 管理，插件不会从其他模型配置中读取。
3. 点击单项测试，再根据需要调整顺序。测试及正常搜索均可能消耗订阅额度。只使用一个区时，保持另一个区未配置。区域取决于订阅平台，与搜索词语言无关。
4. 如需同时配置两区，请为每个入口单独提供 Key。插件不会识别粘贴错误的 Key 属于哪个区域。若在 Magpie 启用混搜或顺序回退，同一个查询可能分别发给两区。
5. 本地覆盖升级时保留插件目录名和原路径，避免重复安装。若改用新的仓库安装，请在新搜索项中重新配置密钥。中国区 ID 仍为 `m-plan-cn`。卸载时先移除联网搜索里的对应条目，再移除插件。

### 数据与错误处理

每次调用只向所选域名的 `/v1/coding_plan/search` 发送 HTTPS POST 请求。查询词放在请求体的 `q` 字段，订阅 Key 放在 Authorization 请求头。不会跟随重定向，也不会自动改区或访问结果链接。插件不记录请求正文和密钥。Magpie、调用方和 MiniMax 各有独立的数据处理策略，请勿用敏感信息作为查询词。

结果包括标题、链接、摘要和日期。插件排除缺少标题的条目、含登录凭据的链接、非 HTTP(S) 地址，以及包含当前完整 Key 的结果。该过滤只针对当前调用的 Key，无法识别所有隐私信息。搜索结果是外部内容，请自行核实来源。

- 认证失败时核对区域、订阅状态和搜索权限。普通 API Key 未必具有此接口的权限。
- 无结果时返回空列表。限流、额度不足和超时交给 Magpie 处理。单次请求上限 15 秒，插件自身不重试。
- 如果新版本加载失败，恢复上一个可用目录并重新加载插件，检查两个搜索项的状态。

## English guide

This independent Magpie plugin adds two web search providers for MiniMax M Plan. No MiniMax Code sign-in or separate MCP process is required. It does not change your chat model.

1. Open the [Magpie listing](https://usemagpie.ai/p/github/meunicorn/magpie-minimax-search), confirm the author is `meunicorn`, then install. Alternatively, download and extract the repository. In Magpie, add the directory containing `package.json` and `index.mjs` as a local plugin. For Docker, use a persistent path inside the container. Magpie may install Bun on first use.
2. Open **Settings → Models → Web search → Search APIs**. Choose **MiniMax M Plan (Global)** for a [Global M Plan key](https://platform.minimax.io/docs/m-plan/mcp-guide) or **MiniMax M Plan (中国区)** for a [China M Plan key](https://platform.minimax.cn/docs/m-plan/mcp-guide).
3. Enter the corresponding subscription key in Magpie and test that entry. Search and test calls may consume your plan allowance. Leave unused regions unconfigured. Keys are managed by Magpie. The plugin cannot detect a key pasted into the wrong entry.
4. To upgrade a local installation, keep the directory name and path. The China provider retains its original ID. Switching installation sources may require entering the key again. Keep only one copy enabled. Remove the search entries before uninstalling.

The selected provider sends the query as JSON field `q` and the key as a bearer token over HTTPS to `/v1/coding_plan/search` on `api.minimax.io` (Global) or `api.minimax.cn` (China). It does not log requests, follow redirects, visit returned links, or retry in a different region. Magpie can send the same query to multiple providers when mixing or falling back. Avoid private queries. Treat external results as untrusted.

The plugin returns titles, links, snippets and dates. It drops results containing the exact current key and excludes non-HTTP(S) links and links with embedded credentials. Authentication errors, quota limits, rate limits, empty results and timeouts are handed back to Magpie. Individual requests have a 15-second timeout.

### Development

No runtime dependencies. Run the offline suite with Node.js 24.

```sh
node --test test.mjs
```

Version 1.1.0 was tested with mocked HTTP responses under the [Magpie 0.1.7042 search hook](https://github.com/yetone/magpie/blob/v0.1.7042/docs/subsystems/plugin-tools.md#L62-L73). Global service access still needs verification with a Global subscription. The endpoint follows the [MiniMax M Plan MCP implementation](https://github.com/MiniMax-AI/MiniMax-Coding-Plan-MCP/blob/main/minimax_mcp/server.py).

### Feedback / 反馈

[Issues](https://github.com/meunicorn/magpie-minimax-search/issues) · 请提供 Magpie 版本、区域和错误码。请勿上传密钥、个人查询词、完整日志或配置文件。

Include the Magpie version, region and error code. Keep API keys, private queries, full logs and configuration files out of public reports.

## 许可证 / License

[MIT](LICENSE) © 2026 meunicorn
