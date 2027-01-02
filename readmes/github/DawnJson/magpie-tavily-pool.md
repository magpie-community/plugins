# Magpie Tavily Pool

在 Magpie 中集中管理 Tavily API Key，让本机的多个 Agent 共用一个 MCP 地址。更换密钥时，只需在插件里改一次。

Windows-only community plugin for Magpie. Share one local MCP endpoint across agents and manage your own Tavily API keys in one place. This project is independent of Tavily and Magpie.

## 安装 / Quick start

需要 Windows、支持页面插件的 Magpie 和自己的 Tavily API Key。使用 Magpie 启动时不需要另外安装 Node.js 或执行 `npm install`。

1. 打开 Magpie → **插件 → 发现 → 非官方插件 · GitHub**，搜索 `Tavily Pool` 并确认安装。也可以下载本仓库的 ZIP，解压到固定目录，在含有 `package.json` 的目录中打开 PowerShell，执行下方命令。使用本地安装时请保留该目录。

   Install **Tavily Pool** from the unofficial GitHub section in Magpie’s plugin browser. Alternatively, extract the repository ZIP, open PowerShell in the directory containing `package.json` and run:

   ```powershell
   magpie plugin add "$($PWD.Path)"
   ```

2. 打开 Magpie → **Tavily 密钥池 / Tavily Pool** → **添加密钥**。粘贴自己的 Key，多把可用换行分隔。初次安装密钥池为空。

   Open Tavily Pool in Magpie, add your keys (one per line) and copy the MCP URL.

3. **一键配置 Agent**：点击 MCP 地址旁的按钮，勾选 Claude Code、Codex、OMP、Pi 或 AGY / Antigravity，也可全选。核对本次接入、解除的名单，点击「确认配置」。重启相应客户端后，可以让它“用 Tavily 搜索 Magpie 文档”。

   Select **一键配置 Agent** (Configure agents), choose your clients, confirm, and restart those clients. AGY and Antigravity share one selection. Only a local MCP connection is assigned, not your API keys.

4. 再次打开面板可修改选择，或点击「解除全部」并确认。解除只移除插件创建的 `tavily-pool` 资源库条目，保留密钥。更换插件端口前请先解除，重启后重新配置。

5. **手动接入**：没有 Magpie CLI 或客户端不在列表中时，复制页面显示的地址，作为 Streamable HTTP 服务添加，不填写密钥。不要同时使用自动和手动两种接入方式。

   Alternatively, copy the displayed MCP URL to your HTTP client. Keep Magpie running.

   ```json
   {
     "mcpServers": {
       "tavily": {
         "type": "http",
         "url": "http://127.0.0.1:3438/mcp"
       }
     }
   }
   ```

6. 刷新客户端工具列表。客户端仅支持 stdio 时需自行配置 HTTP 桥接。若端口冲突，在插件设置中修改 `port` 后重启，以页面显示的地址为准。

## 一键配置的范围

- 需要 PATH 中的 `magpie.com`。打开面板只读取 Magpie 资源库摘要与目标条目，只有确认后才调用 `magpie library mcp add / agents / rm`。新增的服务标记为本机专用，不同步到其他设备。配置由 Magpie 分发，遵循现有 MCP 路由设置；请只选用实际需要的客户端。
- 检查范围是 Magpie 报告的 MCP 列表和已识别的 Agent 条目。检测到其他 Tavily 名称、同地址或同名的手工配置时会停止写入。非标准名称、项目专属或未被 Magpie 发现的配置请手动检查。
- 管理记录位于密钥文件同目录的 `agents.json`，仅保存本机地址和 Agent 标识。记录丢失或外部更改条目后，请在资源库内管理。插件不直接改写 Agent 配置文件。

## 转发与调度

- 直接连接 [Tavily 官方远程 MCP](https://docs.tavily.com/documentation/mcp)。工具列表、参数和结果由上游提供，不重新实现 Search、Extract、Map、Crawl 或 Research，也不替换 Magpie 自带的联网搜索。
- 插件在上游请求中使用池内 API Key，不代理 OAuth 登录。支持 SSE、MCP 会话、`DEFAULT_PARAMETERS` 和 `X-Human-Id`。请求体上限 64 MiB，等待响应头最长 120 秒。
- **均衡轮换**按顺序分配无状态工具请求和新会话；**按序使用**优先选第一把可用密钥。已绑定的会话沿用原密钥。停用、替换或移除密钥后，关联的客户端可能需要重连。
- 对未绑定会话的请求，收到 HTTP 401、429 或 432 后暂时停用该密钥并尝试其他可用密钥。不会重试工具结果中的错误、5xx、网络中断或已经开始的响应流，以减少重复执行。
- 请求计数不等于消耗的额度。管理页可见时自动查询启用的密钥，约每 5 分钟更新一次，可点击「刷新额度」立即更新。多个页面共用查询缓存。
- 优先显示账户套餐已用量、上限和剩余额度。同一账户的多把密钥共享套餐，请勿相加。找不到套餐用量时单独标注「单密钥」；缺少上限时不推算剩余量。超过套餐上限时保留实际用量，进度条显示为满。套餐用尽不代表密钥失效：如已启用按量计费，继续请求可能产生费用。此提示不改变调度策略。

## 请求与错误明细

- 顶部按已转发的客户端消息计数，换密钥重试不重复计入。搜索只指 `tools/call` 中的 `tavily_search`，其他工具包含提取、地图、抓取、研究等。握手包括初始化及初始化通知，其他协议包括工具发现、心跳、连接探测和会话结束。批量请求按消息拆分，未识别的请求不当作搜索。额度刷新不计入 MCP 请求。
- 点击每行的数字即可查看该密钥的上游尝试次数（包含重试）、分类和最近 20 次错误。HTTP 405 仅在 GET 探测及 DELETE 结束会话时不算失败，仍原样转发；客户端主动断开不算上游故障。切换成功时，前一把密钥上的错误仍会保留。
- 错误按上游请求计数，展示本地时间、操作、HTTP / RPC / 网络错误码及归类原因。对成功的 POST 响应仅旁路检查前 128 KiB 内完整的 JSON 或 SSE 消息，识别 RPC 错误和工具错误；不会解析超出上限的完整大响应。没有明确错误码时用类型标记。统计保存在内存中，重启后重新计数。

## 隐私与使用范围 / Privacy

**仅适用于可信的单用户电脑。** 本地服务仅监听 `127.0.0.1`，没有独立的本机客户端身份验证。同机其他进程也可访问管理页或消耗额度。不要对外开放、转发端口或共享 Magpie Web 登录。

- 密钥由 Windows 当前用户的 DPAPI 加密后写入 `%LOCALAPPDATA%\MagpieTavilyPool\pool.dpapi`，不存放在插件目录内。加解密使用系统自带的 Windows PowerShell。
- 工具请求发往 `https://mcp.tavily.com/mcp/`，自动和手动额度查询发往 `https://api.tavily.com/usage`。插件不持久化查询和结果，无遥测，不从其他 Agent 导入凭据。
- Only use on a trusted, single-user PC. Other local processes can access the pool. Never expose the port to a network. Keys are encrypted with Windows DPAPI; requests are sent to Tavily.

## 卸载 / Uninstall

先在「一键配置 Agent」中解除全部接入，手动配置的 MCP 条目请自行移除。若需清除已保存的密钥，先在插件中移除所有密钥。卸载插件本身不会删除加密配置。通过市场安装的用户，在 Magpie 插件页卸载即可。通过本地目录安装的用户，在原安装目录执行：

```powershell
magpie plugin rm "$($PWD.Path)"
```

## 开发

在源码仓库中使用 Node.js 22+ 运行 `npm test`（本地模拟上游）。如需单独调试，可运行 `node index.mjs`，然后打开 `http://127.0.0.1:3438/`。避免与 Magpie 同时启动同一密钥池。

`node test/live.mjs` 对照官方工具定义（需联网）。Windows 集成测试需要 Python、Playwright、Chrome 和 Magpie，在 PowerShell 中运行 `$env:TEST_WEB=1; python test/magpie.py`，会使用隔离的临时用户目录。

界面内置 Public Sans 字体，许可见 [ui/OFL.txt](ui/OFL.txt)。
