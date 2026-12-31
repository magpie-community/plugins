# magpie-x

把 X（Twitter）做成 MCP 并接入 [Magpie](https://github.com/magpie-community) 的插件。非浏览器路线：插件 service 拉起上游 Python MCP（[x-twikit-mcp](https://github.com/yxiy171866-boop/x-twikit-mcp)，基于 twikit Cookie 会话），对外暴露 `/mcp` JSON-RPC 入口，agent 直接调用。

## 功能

- **15 个只读工具默认开**：`search_tweets`、`get_tweet_by_id`、`get_tweet_replies`、`get_tweet_quotes`、`get_user_info`、`get_user_tweets`、`get_user_followers`、`get_user_following`、`get_trends`、`get_notifications`、`get_mentions`、`get_bookmarks`、`get_priority_accounts`、`get_priority_timeline`、`read_direct_messages`
- **15 个写工具默认全关**：发帖、回复、引用、删帖、点赞、转发、收藏、关注、私信等。关着时不出现在 `tools/list`，直接调用也被拒绝；在插件页逐个开关。
- **凭证本地保存**：`auth_token` / `ct0` 只经插件页表单提交，存 `data/credentials.json`（权限 0600），永不回显明文，只显示掩码尾 4 位。
- **页面对齐 Magpie 本体**：使用 bridge 注入的 `--magpie-*` 主题变量，跟随明/暗主题；含连接状态、凭证表单、写工具开关、只读测试台和 Agent 接入说明。

## 安装

需要：Magpie、Python 3.10+、Bun（Magpie 自带运行时）。

```bash
git clone <本仓库> magpie-x
cd magpie-x
./install.sh        # 建 .venv、装上游依赖、magpie plugin add .
# 重启 magpie 后，侧边栏「插件页面 → X」
```

手动安装：

```bash
python3 -m venv .venv
.venv/bin/pip install -r vendor/x-twikit-mcp/requirements.txt
magpie plugin add .
```

## 一键登录（推荐，免粘贴）

配套 Chrome 扩展 `extension/`：点一下授权，把已登录 x.com 的会话 Cookie 直接发给本机插件，走免费 Cookie 路线全部功能，不用官方 API。

1. Chrome 打开 `chrome://extensions`，开启「开发者模式」，点「加载已解压的扩展程序」，选本仓库的 `extension/` 文件夹
2. 确认已在 Chrome 登录 x.com，点扩展图标 →「授权登录到 magpie-x」
3. 显示登录成功后，去 magpie「X」页面看状态

Cookie 只发到本机 `127.0.0.1:34772`，不经过任何服务器。

## 手动填凭证

在已登录 x.com 的 Chrome 里：开发者工具 → 应用（Application）→ Cookie → `https://x.com`，复制 `auth_token` 和 `ct0` 的值，粘到插件「X」页面对应输入框，点「保存凭证」。

- `ct0` 也可在 x.com 控制台用 `copy(document.cookie.match(/ct0=([^;]+)/)[1])` 复制。
- `auth_token` 是 HttpOnly，控制台读不到，只能在应用面板复制。
- 两个值等同登录会话，不要发到聊天或提交到仓库。

## Agent 接入

插件 service 监听 `127.0.0.1:34772`，MCP 入口 `POST /mcp`（JSON-RPC：`initialize`、`notifications/initialized`、`tools/list`、`tools/call`）。经 Magpie 打开页面时，页面上会显示经 Magpie 转发的 MCP 地址。

```bash
curl -s http://127.0.0.1:34772/health
curl -s -X POST http://127.0.0.1:34772/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

把 MCP 注册进 Magpie 库、发给 agent（插件本身只注册页面，这步不能省）：

```bash
magpie library mcp add x http://127.0.0.1:34772/mcp --local
magpie library mcp agents x codex   # 换成你的 agent 名，多个用逗号分隔
magpie library sync
```

可选环境变量：`MAGPIE_X_PYTHON`、`MAGPIE_X_SERVER` 覆盖 Python 与上游 server.py 路径；插件 options 可改 `port` / `python` / `server`。

## 结构

```
index.mjs                  host 入口：模块加载时启动 service（Magpie 只转发、不启动）
service.js                 Bun service：/health、/api/*、/mcp 桥、静态页面、CORS
page/index.html + boot.js  launcher：等 bridge 就绪后跳转到 service 提供的界面
page/ui.html + app.js      插件界面（CSP connect-src 'none' 下页面内无法 fetch，故由 service 提供）
page/style.css             对齐 Magpie 设计令牌
vendor/x-twikit-mcp/       上游 MCP（MIT，原件未改）
test/service.test.js       门控/掩码/无凭证测试：bun test
```

## 已知事项

- 插件页框架 CSP 为 `connect-src 'none'` 且 Origin 为 `null`，所以界面由 service 提供、响应带 CORS 头（放行 `null` 与本机来源）。若经自有域名反代访问界面且需要跨源，把该域名加进 `service.js` 的 CORS 白名单。
- 页面请求用 `text/plain` 简单请求免预检（部分中继对 OPTIONS 预检返回 500）。
- Cookie 会话可能过期或触发 X 风控；失效时重新复制两个值保存即可。写工具开启后请自行评估账号风险。

## 许可证

MIT。`vendor/x-twikit-mcp` 为上游项目原件（MIT），见其 `LICENSE`；底层 twikit 使用 unclecode 分支。
