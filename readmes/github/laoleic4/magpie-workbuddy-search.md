# magpie-workbuddy-search

把 **WorkBuddy 桌面端的联网搜索**（云端 agentic search，返回带引用来源的综述）
接入 [Magpie](https://usemagpie.ai) 的网页搜索列表。

装上之后，Magpie 的 `web_search` 就能用 WorkBuddy 账号的积分做多步联网检索，
不需要任何 API Key；同一个插件还导出一个 `workbuddy_search` 工具（OpenCode
tool hook），agent 可以直接调用。插件因此在 Magpie 里归为「工具（Tools）」，
搜索网页与工具调用共用同一套凭据和搜索逻辑。

本插件是 [`dsh-workbuddy-websearch`](https://github.com/arnen7000/DSH-Workbuddy-WebSearch)
（MIT，作者 XingLang 与 WorkBuddy）的 Magpie 移植版：

- 搜索请求、SSE 解析、综述清洗、来源提取、token 续期、区域绑定**原样沿用**；
- 凭据来源多了一层：优先复用 **Magpie 自己已登录的 WorkBuddy 账号**，
  没有时再回退读取 WorkBuddy 桌面端的登录态。

## 前置

只要求一条：**WorkBuddy 已登录**。二选一：

1. 在 Magpie 里已经装并登录了 `@magpie-community/opencode-workbuddy-auth`
   （`plugin-auth.json` 里有 `workbuddy` 或 `workbuddy-ai` 账号）——首选，无需解密；
2. 或者本机装了并登录了 WorkBuddy 桌面端（国内版 `WorkBuddy` 或国际版
   `WorkBuddy AI`，任一），凭据文件在：

   ```
   %LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\workbuddy-desktop.info
   ```

Magpie 与 WorkBuddy 桌面端都可以不在前台运行；插件只读磁盘上的登录态。

## 安装

在 Magpie 里装插件（任选其一）：

```sh
# 从 GitHub（main 分支，或固定到 v0.1.0）
magpie plugin add github:laoleic4/magpie-workbuddy-search
magpie plugin add github:laoleic4/magpie-workbuddy-search#v0.1.0

# 本地目录
magpie plugin add <本插件目录的绝对路径>
```

> Magpie 的插件搜索向 npm 问「<q> opencode」，因此要出现在它的
> “发现 / 搜索”列表里，需要把本包发布到 npm（`package.json` 的
> `opencode-plugin` 关键词已经配好）；只从 GitHub 安装则不需要发布。
> 发布：`npm login` 后在本目录执行 `npm publish`。

装好后打开 **设置 › 模型 › 网页搜索**，列表里会出现 **WorkBuddy 联网检索**，
打开开关、调整顺序即可。它不需要填 Key。

> 本地目录安装时，文件夹名就是插件短名；搜索 API 的完整 id 形如
> `magpie-workbuddy-search:workbuddy`（取决于目录名）。

验证过什么（本机，`magpie 0.1.4916` + 它自带的 `Bun 1.4.5`）：

- `tests/load.mjs`：按 host.js 的加载契约调用插件，确认导出一个函数、
  返回 `search.workbuddy` 与 `tool.workbuddy_search`、`keyOptional: true`；
- `tests/smoke.mjs`：真实跑一次 `agentic_search`，7–13 秒返回综述 + 来源页；
- 工具通道：真实调用 `tool.workbuddy_search.execute`，18 秒返回综述 + 来源。

若 Magpie 的插件命令不能装本地目录，可以手动放：

1. 把本目录复制到 `<Magpie 数据目录>\plugins\node_modules\magpie-workbuddy-search`；
2. 在 `<Magpie 数据目录>\plugins\package.json` 的 `dependencies` 里加
   `"magpie-workbuddy-search": "file:<本插件目录>"`；
3. 在 `<Magpie 数据目录>\plugins.json` 的 `plugins` 数组里加一项
   `{"spec": "<本插件目录或包名>"}`；
4. 重启 Magpie。

## 使用

Magpie 的 Agent 调用 `web_search` 时会走它。结果是一组页面：

| 页 | 内容 |
|---|---|
| 第 1 页 | 标题 `WorkBuddy 联网检索综述：<query>`，正文是带引用的综述全文 |
| 其余页 | 综述里解析出的来源链接（`title` / `url`） |

`count` 控制**来源页**的条数（默认跟随宿主，通常 6）；综述页不计入其中。

### 作为工具（Tools）

插件同时实现了 OpenCode 的 `tool` hook，因此 Magpie 的插件页会把它归为
**工具（Tools）**，并把 `workbuddy_search` 挂到 Magpie 自己的 MCP 工具服务
`/mcp/magpie/tools`。给 agent 打开后（设置 › 插件 › 提供给 agent，或
资料库 › MCP 里勾选），agent 就能直接调用：

- 工具名：`workbuddy_search`（MCP 全名 `<插件短名>_workbuddy_search`）
- 参数：`query`（必填，问题或关键词）、`count`（可选，来源条数，默认 6）
- 返回：`综述全文 + 来源列表`（markdown 文本）

### 命令行试一下

```sh
node tests/smoke.mjs "DeepSeek V4.1 是什么" "<Magpie 数据目录>"
```

脚本直接按 Magpie 的方式调用插件，会真实请求一次 WorkBuddy 云端搜索
（消耗该账号积分，10–60 秒）。不传第二个参数时使用
`%USERPROFILE%\.config\magpie`（Windows）/ `~/.config/magpie`（macOS/Linux）。

## 配置

与 `dsh-workbuddy-websearch` 同名、同义：

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `WORKBUDDY_SEARCH_REGION` | `auto` | `auto` / `global` / `cn`；只装一版时无需设置，两版都可用时默认国际版 |
| `WORKBUDDY_SEARCH_MODE` | `2` | 云端 `search_mode`（2 = PRO，桌面端同款） |
| `WORKBUDDY_SEARCH_MAX_CONTENT_CHARS` | `30000` | 综述回传上限字符，0 = 不截断 |
| `WORKBUDDY_SEARCH_ENDPOINT` | 按区域自动 | 覆盖网关地址 |
| `WORKBUDDY_AUTH_FILE` | 自动探测 | 国内版凭据 JSON 路径 |
| `WORKBUDDY_AI_AUTH_FILE` | 自动探测 | 国际版凭据 JSON 路径 |
| `WORKBUDDY_ELECTRON_BIN` | 自动探测 | 国内版 Electron 二进制（解密 5.6+ 凭据用） |
| `WORKBUDDY_AI_ELECTRON_BIN` | 自动探测 | 国际版 Electron 二进制 |

也可以通过 Magpie 的插件 options 传同样的键（`region`、`endpoint`、
`cnElectronBin`、`aiElectronBin`），例如：

```sh
magpie plugin options magpie-workbuddy-search '{"region":"cn"}'
```

## 凭据来源

1. **Magpie 的 WorkBuddy 账号**（`<数据目录>/plugin-auth.json` 的
   `workbuddy` / `workbuddy-ai`）：access token 未过期就直接用；过期时向
   WorkBuddy 的 refresh 端点换新（只放内存，不写回文件，避免与 Magpie 自己的
   续期竞争）。刷新失败会静默回退到第 2 条。
2. **WorkBuddy 桌面端登录态**：沿用 dsh 版的完整逻辑 —— 平台候选路径、
   明文/加密两形态、5.6+ `$wbEncrypted` 信封解密、token 内存续期。

**区域不混用**：国内版与国际版是两套账号、两套积分。插件首次使用时会绑定其中
一版（`auto` 选实际可用的那一版），整个会话不再切换；被绑定的那一版没登录就
如实报错，不会悄悄改用另一版扣费。

> 桌面端凭据从 5.6 起是 `$wbEncrypted` 加密信封，需要 App 自带的 Electron 来解。
> 自动发现覆盖 Windows 默认安装布局（`%LOCALAPPDATA%\Programs\WorkBuddy\`）与
> macOS 的 `/Applications`；装在自定义盘符/路径时请设 `WORKBUDDY_ELECTRON_BIN`
> （国际版用 `WORKBUDDY_AI_ELECTRON_BIN`）。只走 Magpie 账号时不需要 Electron。

## 已知限制

- 一次查询是云端多步检索，通常 10–60 秒，成本不低；
- 只做搜索，不做网页抓取；
- `auto` 且两版都可用时默认国际版；想固定国内版请设 `region: cn`；
- 桌面端装在自选盘符/自定义路径时，要设 `WORKBUDDY_ELECTRON_BIN` /
  `WORKBUDDY_AI_ELECTRON_BIN`（仅当需要解密桌面凭据时）；
- 平台：Windows x64 稳定；macOS 实验性；Linux 仅「读取宿主机 Windows 凭据」场景。

## 与 dsh 版的差别

| | dsh-workbuddy-websearch | 本插件 |
|---|---|---|
| 宿主 | DeepSeek Harness（`ctx.web`） | Magpie（`search` + `tool` hook） |
| 凭据 | 桌面端登录态 | 优先 Magpie 账号，回退桌面端 |
| 结果 | `{content, sources, truncated}` | `[{title, url, text, age}]`（综述 + 来源页） |
| Key | 无 | 无（`keyOptional: true`） |

## 目录

```
magpie-workbuddy-search/
├── index.mjs          Magpie search + tool hook 适配层
├── lib/               dsh-workbuddy-websearch v0.3.7 的原样副本
│   ├── index.js
│   ├── credentials.mjs
│   ├── decrypt.mjs
│   └── platform.mjs
├── tests/smoke.mjs    按 Magpie 方式调用一次真实搜索
├── README.md
├── CREDITS.md
└── LICENSE
```

许可证：MIT。`lib/` 内代码版权归原作者，详见 [CREDITS.md](CREDITS.md)。
