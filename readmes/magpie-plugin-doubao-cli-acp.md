# magpie-plugin-doubao-cli-acp · 豆包 CLI（ACP）

把本机的 **豆包 CLI**（`doubao`）接进 magpie：不是抓网页接口做 HTTP 反代，而是用
**ACP v1（Agent Client Protocol）** 驱动官方 `doubao acp serve`，让豆包 CLI 这个
完整的本地 agent 成为 magpie 的模型供应商。

```text
magpie / Codex / Claude Code / OpenCode
        │  OpenAI Responses（默认）/ Chat Completions（兼容）
        ▼
本插件（provider + auth）
        │  ACP v1 JSON-RPC（stdin/stdout）
        ▼
doubao acp serve
        │  豆包模型
        ▼
本地工具（读文件 / 改文件 / 跑命令），cwd 来自 agent 的工作目录
```

---

## 为什么不是「反代 doubao 网页 / 豆包工作」

传统反代拿到的是豆包**云端会话**的 HTTP 接口。服务端会给模型注入类似
`/home/user/Doubao/chats/<id>` 的云端沙箱认知，模型会否认本机路径，也不会真的
读写你电脑上的项目。插件侧改不了这个系统提示。

ACP 路线不同：`doubao acp serve` 是官方 CLI 的 ACP 入口，它本身就是一个本地
coding agent。ACP 的 `session/new` 接受 `cwd`，`session/prompt` 跑的是 CLI 自己的
工具循环（read / edit / execute），工具执行和文件修改都发生在这台机器上。

---

## 它能做什么

- 把 `doubao model list --json` 的账号模型目录映射成 magpie 的模型
- 一个 magpie conversation 对应一个 ACP session，保留多轮上下文
- 流式把 `agent_message_chunk` 翻译成 OpenAI SSE
- 处理 ACP 的 `session/request_permission`：默认放行 cwd 内的读/改/执行，拒绝
  cwd 外的修改和删除（可配置）
- 处理 `fs/read_text_file` / `fs/write_text_file`，支持豆包 CLI 内的 `@文件` 引用
- 登录态由 `doubao login` 自己维护，插件只检查状态
- 额度：绑定了豆包网页 Cookie 时读真实套餐窗口；没绑定就明说读不到
- 模型列表 5 分钟缓存；CLI 进程空闲 10 分钟回收

## 额度：一次登录，两条链路

调用走 ACP（CLI 的设备会话），额度走豆包网页接口
（`/alice/commerce/sale/subscription/quota/summary/` 等），需要网页 `sessionid`
Cookie。两套凭据分开，但**在同一个登录向导里一次完成**。

登录只有两个入口，额度是入口里的一个下拉：

| 入口 | 用途 |
| --- | --- |
| **扫码登录豆包 CLI** | 生成 CLI 二维码；没登录过就用这个 |
| **用终端里已登录的账号** | 终端已经 `doubao login` 过，直接复用 |

选完入口会问一次「额度怎么绑定？」：

| 选项 | 结果 |
| --- | --- |
| 打开浏览器授权（推荐） | 临时开浏览器登录豆包网页，自动读额度 |
| 粘贴网页 Cookie | 下一步粘贴 `sessionid=…`，校验通过才写入 |
| 不绑定额度 | 只登录调用，额度卡片不显示 |

额度凭据存在插件自己的 `~/.config/magpie/doubao-cli-webcookie.json`（0600），
**重新登录选「不绑定额度」也不会清掉**；账号 metadata 里有更新的值优先用它。

浏览器授权这条路的细节：

- 每次用全新的临时 profile，登录完立刻删掉；**不会**读写你现有浏览器的数据
- 随机端口 + 只监听 `127.0.0.1`，用完即关
- 支持 Chrome / Edge / Chromium / Brave / Arc / Tabbit；macOS 上直接扫 bundle 的
  `Contents/MacOS`，跳过会转发给已运行实例的 `launcher` 壳程序
- 插件进程被杀（magpie 重启、更新）时清扫残留窗口；下次启动回收 30 分钟前的
  陈旧临时目录

粘贴方式适合浏览器已经在跑、或不想让插件开窗口的情况：登录
`https://www.doubao.com/chat/`，开发者工具 → Application → Cookies →
`https://www.doubao.com`，复制 `sessionid=…` 那一行（含 `sessionid_ss` 更好）。

没绑定网页 Cookie 时，`magpie quota doubao-cli` 会说明原因，不会编造百分比：

```text
doubao-cli · 账号  subscription  未绑定豆包网页 Cookie：额度需要网页登录。…
```

## 不能做什么（当前版本）

- **不把外层 agent 的 OpenAI `tools` 转成豆包的工具调用**。豆包 CLI 自己执行工具；
  外层 Codex 看到的是纯文本结果。这是有意的：ACP 的 agent 工具和 OpenAI 的
  function calling 不是一套东西，硬转会让两边都乱。
- 不转发图片、音频、PDF 附件。当前只走文本；需要附件时豆包 CLI 的 ACP 还没有
  稳定的客户端上传接口。
- 多个 magpie 实例同时用同一个豆包账号时，豆包 CLI 可能自己限制并发；插件默认
  `maxConcurrency: 2`。
- ACP session 在内存里。magpie 重启后第一条请求会自动带上完整对话上下文重建
  session，但豆包 CLI 侧的旧 session 不会复用。

---

## 环境要求

- Node.js（magpie 的插件宿主使用 Bun；本包按 Node 22+ / Bun 1.4+ 编写）
- 豆包 CLI **2.39.2 或更新**，且已登录：
  ```sh
  doubao --version
  doubao auth status --verify
  doubao login          # 未登录时扫码
  ```
- 支持平台：macOS（arm64 已验证）、Linux x64、Windows x64（按官方安装器路径适配，
  未在 Windows 实机验证）

### 安装豆包 CLI

官方 npm 包：

```sh
npm install -g @bytedance/doubao-cli --allow-scripts=@bytedance/doubao-cli --foreground-scripts
```

`npm 12` 默认会拦截 `postinstall`；上面的 `--allow-scripts` 是必须的。安装后程序
落在：

| 平台 | 路径 |
| --- | --- |
| macOS | `~/Library/Application Support/doubao_cli/app/current/doubao` |
| Linux | `$XDG_DATA_HOME/doubao_cli/app/current/doubao` 或 `~/.local/share/doubao_cli/app/current/doubao` |
| Windows | `%LOCALAPPDATA%\doubao_cli\app\current\doubao.exe` |

插件也接受 PATH 上的 `doubao`，或选项里的 `binPath`。

---

## 装进 magpie

本地目录开发：

```sh
magpie plugin add github:Souitou-iop/magpie-plugin-doubao-cli-acp
magpie plugin list
```

本地目录开发时：

```sh
magpie plugin add /path/to/magpie-plugin-doubao-cli-acp
```

应该看到：

```text
magpie-plugin-doubao-cli-acp  on
  doubao-cli (豆包 CLI（ACP）, 1 models)  not signed in · magpie plugin login doubao-cli
```

登录：

```sh
magpie plugin login doubao-cli
```

或 GUI：供应商页 →「来自插件」→ 豆包 CLI（ACP）→ 登录。

插件提供两个登录方式：

1. **扫码登录豆包 CLI（推荐）**：插件启动 `doubao login --qr=png`，把二维码复制到
   临时文件并尝试用系统看图应用打开；扫码并在手机上确认后，插件自动轮询
   `doubao auth status` 完成登录，不需要再输入任何内容。
2. **使用已登录的豆包 CLI**：如果你已经在终端 `doubao login` 过，直接选这个。

登录成功后模型列表来自 `doubao model list --json`。未登录时只有一个兜底模型
`doubao-cli/auto`，不会出现 0 models。

---

## 插件选项

```sh
# 本地目录安装时用路径；从 GitHub/npm 安装时用包名
magpie plugin options /path/to/magpie-plugin-doubao-cli-acp '{"autoApprove":"workspace","permissionMode":"auto"}'
```

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `binPath` | `""` | 显式指定 `doubao` 可执行文件 |
| `browserPath` | `""` | 显式指定登录用浏览器可执行文件（也可以设 `MAGPIE_DOUBAO_BROWSER`）；不填自动找 Chrome / Edge / Chromium / Brave / Arc / Tabbit |
| `cwd` | `""` | 固定工作目录；不填则用 magpie 传来的 `X-Magpie-Work-Dir` |
| `protocol` | `"responses"` | 模型协议：`responses`（`@ai-sdk/openai`）或 `chat`（`@ai-sdk/openai-compatible`） |
| `permissionMode` | `"auto"` | 传给 `doubao acp serve --permission-mode`：`default` / `auto` / `plan` / `bypass_permissions` |
| `autoApprove` | `"workspace"` | `none` / `read` / `workspace` / `all`，见下 |
| `allowDelete` | `false` | workspace 模式下是否允许删除 cwd 内文件 |
| `effort` | `""` | 默认推理强度。通常不用设：模型菜单里选的档位会随请求发过来（`reasoning_effort` 或 magpie 的 `X-Magpie-Effort` 头），这里只是没选时的兜底 |
| `model` | `""` | 启动时 `--model`，通常不用；模型由 magpie 请求里的 model 决定 |
| `webCookie` | `""` | 豆包网页 Cookie（`sessionid=…`），只用于额度；登录向导会写入本地凭据文件 |
| `contextWindow` | `200000` | 声明给 agent 的上下文窗口 |
| `outputTokens` | `64000` | 声明给 agent 的输出上限 |
| `idleTimeoutMs` | `600000` | ACP 进程空闲回收时间 |
| `promptTimeoutMs` | `1800000` | 单轮 prompt 超时 |

`autoApprove` 策略：

- `none` / `read`：只放行 `read` / `search` / `fetch` / `think`
- `workspace`：读取全放；`edit` / `move` 仅限 cwd 内；`execute` 放行；`delete`
  仅当 `allowDelete: true`
- `all`：全部 `allow_once`

> 这不是安全沙箱：`execute` 放行意味着豆包 CLI 可以在 cwd 里跑命令。请按你平时
> 运行 coding agent 的方式使用。

---

## 验证

```sh
npm test          # 纯函数 + mock ACP 端到端
npm run probe     # 只读检查本机 doubao CLI / 登录 / 模型
```

`npm run probe` 不发送 prompt，只做：

1. `doubao --version`
2. `doubao auth status --verify`
3. `doubao model list --json`
4. `initialize` ACP 握手（`session/new` 只在登录后做）

---

## 协议：Responses 或 Chat Completions

默认把模型声明为 `@ai-sdk/openai`，magpie 会按 **OpenAI Responses** 协议把请求
送到插件；插件同时实现了 `/v1/responses` 的 SSE 事件（`response.created`、
`response.output_text.delta`、`response.completed` 等）。

如果某个客户端/旧版 magpie 只走 Chat Completions，设置：

```sh
magpie plugin options /path/to/magpie-plugin-doubao-cli-acp '{"protocol":"chat"}'
```

即可切回 `@ai-sdk/openai-compatible`，插件仍会处理 `/v1/chat/completions`。
这两种协议都只是插件对 magpie 的外壳，底层仍然是同一个 `doubao acp serve`。

## 实现位置

| 文件 | 职责 |
| --- | --- |
| `index.mjs` | magpie 插件工厂：config / auth / provider / chat.headers |
| `src/cli.mjs` | 找 `doubao`、跑命令、登录二维码、模型列表 |
| `src/browser-login.mjs` | 临时 profile 调起浏览器、CDP 读 Cookie、退出清扫 |
| `src/webquota.mjs` | 豆包网页会话 → `/alice/commerce/...` → magpie 额度窗口 |
| `src/webcookie.mjs` | 额度凭据的本地保管（0600），重登不丢 |
| `src/acp.mjs` | ACP v1 JSON-RPC 客户端、进程池、session、权限与 fs 请求 |
| `src/chat.mjs` | Responses / Chat Completions → ACP prompt → 对应 SSE |
| `src/pure.mjs` | 消息解析、提示词拼装、模型目录、权限决策 |
| `src/constants.mjs` | 常量与默认值 |
| `src/identity.mjs` | 名称与图标 |

---

## 故障排查

**`login_required` / `请运行 doubao login`**

```sh
doubao auth status --verify
doubao login
```

**找不到 CLI**

```sh
node -e "import('./src/cli.mjs').then(m=>console.log(m.findDoubaoBinary()))"
```

或在插件选项里设置 `binPath`。

**额度显示「未绑定豆包网页 Cookie」**

调用登录和额度登录是两套凭据。重新登录，选「扫码登录 + 浏览器授权额度」或
「扫码登录 + 粘贴额度 Cookie」，把网页 `sessionid` 绑上。

**浏览器授权说「登录窗口刚打开就关掉了」**

说明找到的可执行文件把参数转给了已在运行的实例（Tabbit 的 `launcher` 就是这种）。
插件会优先选 bundle 里真正的二进制；装在外置盘或非标准位置时，用 `browserPath`
指向真正的可执行文件，或改用「粘贴额度 Cookie」。

**模型列表是空的 / 只有 auto**

说明 `doubao model list --json` 失败或未登录；先 `doubao model list --json` 看输出。

**Codex 里模型说自己在云端沙箱**

这通常不是 ACP 插件的问题：确认你选的是 `doubao-cli/...` 模型，而不是旧的
`doubao/...` 反代插件；并确认 `X-Magpie-Work-Dir` 指向了项目目录（magpie 的
agent 会传）。

---

## License

MIT。额度解析部分借用了 [miaocell/magpie-doubao-work-auth](https://github.com/miaocell/magpie-doubao-work-auth)
（MIT），归属见 `NOTICE.md`。
