# Antigravity · native + magpie

简体中文 | [English](README.en.md)

`magpie-agy-native` 是一个 [magpie](https://github.com/yetone/magpie) 插件，把 magpie 里的模型追加进 Antigravity 自带的模型列表，桌面 App 和终端里的 `agy` 都适用。

- Antigravity 保持 Google 登录，Google 的模型一个不少。
- magpie 的模型排在 Google 模型后面，可以在模型选择器里直接选，也能担任 Orchestrator 的编排模型和执行模型。
- 不修改 App，也不重签名；关掉插件就恢复原样。

## 适合谁

- 你在用 Antigravity，同时在 magpie 里接了别的模型（API Key、订阅、路由组），想在 Antigravity 里直接用。
- 你用过 magpie 内置的 Antigravity 接入（网关模式），但不想丢掉 Google 登录。网关模式下 Antigravity 不再连 Google，Google 自己的模型，以及 `/boost`、`/teamwork` 等账号功能都会消失。
- 你希望长对话按模型真实的上下文窗口压缩，而不是被卡在 256K。

支持 macOS、Linux 和 Windows。整条链路在 macOS 和 Windows 上验收过；Linux 上，插件自己的部分在 GitHub Actions 和服务器上验证过，还没配合 Antigravity 跑过，见[需要注意什么](#需要注意什么)。

0.1.13 起，Google 流量改用 Go 转发，修掉了旧版 Bun 的 TLS 和附加请求头差异；仍不能保证 Google 把它当作原版客户端，具体边界见[需要注意什么](#需要注意什么)。

## 如何快速开始

前提：已安装 Antigravity 和 magpie，且 magpie 正在运行。已验证的版本（macOS）：Antigravity 2.36.0、agy 1.5.20、magpie 0.1.5195。

1. 如果 magpie 的 **Agents** 页里，内置的 **Antigravity** 那一行是打开的，先关掉它。
2. 安装插件。`magpie` 不在 PATH 里时，macOS 上改用 `/Applications/magpie.app/Contents/MacOS/magpie`，Windows 上是 `magpie.exe`：

   ```sh
   magpie plugin add github:hina1016/magpie-agy-native
   ```

   连不上 GitHub 的话，可以先把仓库下载到本地，再用 `magpie plugin add <本地路径>` 安装。

3. 在 **Agents** 页打开 **Antigravity · native + magpie**。
4. 重启 Antigravity；用 `agy` 的话，新开一个终端。
5. 打开 Antigravity 的模型选择器，Google 模型后面就是 magpie 的模型，带 `magpie` 标签。在终端里，可以用 `agy models` 查看列表，用 `agy --model magpie-…` 指定模型。

**换注入的模型**：在 Agents 页这一行的「模型列表 → 筛选」里勾选，然后重启 Antigravity。

**看每一轮用了哪个模型**：

```sh
tail -f ~/.config/magpie/agy-native/daemon.log
```

Windows 上（PowerShell）：

```powershell
Get-Content -Wait "$HOME\.config\magpie\agy-native\daemon.log"
```

## 功能

- **追加，不替换**：Google 下发的模型条目原样保留，magpie 的模型带 `magpie` 标签排在后面。有推理档位的模型，和 Gemini 一样带档位子菜单。
- **用上 magpie 的全部能力**：magpie 模型的请求交给 magpie 网关处理，所以 magpie 支持的服务商、订阅和路由组都能用，它的故障转移、用量统计和隐私脱敏也照常生效。对话、工具调用和推理档位都已实测可用；图片输入还没有单独测试。
- **按真实窗口压缩上下文**：magpie 模型的压缩点跟着模型自己的上下文窗口走，不受 Antigravity 给 Google 系模型设的 256K 上限。例如窗口 92.2 万、输出 12.8 万的模型，约到 79 万 token 才压缩。
- **Orchestrator**：magpie 模型可以选作编排模型，也可以选作执行模型；也能和 Google 模型混搭，比如 Gemini 规划、magpie 模型执行。
- **终端里的 `agy` 同样生效**。
- **不改 App**：不修改、不重签 Antigravity，它照常自动更新。关掉插件这一行，Antigravity 就回到直连 Google。
- **省心**：本地端点是一个独立进程，magpie 的插件宿主重启不影响它；插件更新后，会自动换成新版本的端点，正在进行的请求不受影响。

### 选项

用 `magpie plugin options magpie-agy-native '{…}'` 设置，或者在插件页点「选项」。

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `port` | `47390` | 本地端点的端口，只监听 127.0.0.1。 |
| `shell` | `all` | `all`：所有交互式 shell 都导出 `CLOUD_CODE_URL`，终端里的 `agy` 也会追加模型；`app`：只对 Antigravity App 生效；`off`：不改 shell 配置，由你自己设置 `CLOUD_CODE_URL`。Windows 上没有 shell 配置可写，`all` 和 `app` 都是在当前用户的环境变量里设置 `CLOUD_CODE_URL`（见下文），`off` 则不设置。 |
| `maxEntries` | `120` | 最多注入多少个条目，每个推理档位算一个。 |
| `orchestrator` | `both` | magpie 模型在 Orchestrator 里能担任的角色：`both`（编排和执行）、`executors`（只执行）、`off`（都不行，同时也不再保持开关刷新走 Cloud Code，见下文）。 |
| `upstream` | `https://daily-cloudcode-pa.googleapis.com` | Google Cloud Code 的地址。 |
| `proxy` | 空 | 连接 Google 时用的 HTTP 代理；留空则使用 `HTTPS_PROXY`。 |
| `apiProvider` | `API_PROVIDER_OPENAI_RESPONSES_VERTEX` | 注入条目声明的 apiProvider。改成 Google 系的值，会重新受 256K 上限约束。 |

## 需要注意什么

- **平台**：整条链路在 macOS（Apple Silicon）和 Windows 11 上验收过。在 Windows 上，Antigravity App 2.37.0 列出了 magpie 的模型，Google 的回合和 magpie 的回合都正常。Linux 上只在服务器上配合 magpie 跑过插件这一侧（端点、shell 配置块、经端点转给 magpie 的请求都正常），还没配合 Antigravity 用过。三个平台上，GitHub Actions 都用 node 和 magpie 用的 Bun 跑全部测试，也验证插件依赖的系统行为：同一端口只能有一个端点，端点不随 magpie 的插件宿主退出，Windows 的易失环境变量能传给之后启动的程序。WSL 没试过。遇到问题欢迎提 issue。
- **依赖未公开的机制**：改道靠的是 Antigravity 语言服务认的环境变量 `CLOUD_CODE_URL`。Google 没有公开这个变量，新版本可能会去掉。去掉之后，插件只是不再生效，Antigravity 本身照常可用。
- **与网关模式互斥**：magpie 内置的 Antigravity 那一行（网关模式）开着时，Antigravity 不连 Google，插件也就无从追加。
- **会改 shell 配置**（macOS、Linux）：
  - 打开这一行时，插件会在登录 shell 的配置文件（zsh 是 `~/.zshrc`）里写入一段带标记的代码。Linux 上用 bash 时还会写入 `~/.bashrc`，因为 Linux 终端开的 bash 只读它。这段代码只在交互式 shell 里、本地端点在线并且回复表明自己是本插件时，才导出 `CLOUD_CODE_URL`。它用 curl 检查端点，没有 curl 就用 wget，两个都没有时不会生效。端口上换成了别的程序，它什么也不做，Antigravity 照常直连 Google，你的 Google 令牌不会发给那个程序。
  - 第一次修改前，原文件会备份到 `~/.config/magpie/agy-native/backups/`。
  - 关掉这一行时，这段代码会被删掉，文件恢复成写入前的样子。配置文件如果是插件新建的，删完变空后整个文件也会删掉。
  - 在这一行开着时直接删除插件，本地端点会在两分钟内自己删掉这段代码。如果那时端点没在运行，请手动删掉 `# >>> magpie agy-native >>>` 到 `# <<< magpie agy-native <<<` 这两行及其之间的内容，它可能在 `~/.zshrc`、`~/.bash_profile`、`~/.bash_login`、`~/.profile`、`~/.bashrc` 或 `~/.config/fish/config.fish` 里。删掉之前，这段代码也不会生效，因为端口上已经没有本插件的端点。
  - 不想让插件改 shell 配置，就把 `shell` 设为 `off`，自己设置 `CLOUD_CODE_URL`。
- **会改用户环境变量**（Windows）：
  - Windows 上的 Antigravity 不读 shell 配置，所以插件改为在当前用户的易失环境变量 `HKCU\Volatile Environment` 里设置 `CLOUD_CODE_URL`。只在本地端点在线、并且回复表明自己是本插件时才设置；关掉这一行、`shell` 设为 `off`、端口被别的程序占用时会删掉，端点自己停下时也会删掉。
  - 设置之后启动的程序都能看到它，包括新开终端里的 `agy`；已经在运行的程序看不到，所以要重启 Antigravity。`shell` 设为 `app` 也一样，Windows 上没法只对 App 生效。
  - Windows 在注销时清空这个键，重启后不会残留。`setx` 写的 `HKCU\Environment` 不会被改动。
  - 端点意外退出、magpie 又没在运行时，这个变量会留到 magpie 下次检查（每 30 秒一次）或你注销为止，这期间新启动的 Antigravity 连不上 Google，打开 magpie 就会恢复。也可以手动删除：`Remove-ItemProperty 'HKCU:\Volatile Environment' CLOUD_CODE_URL`。
- **改动要重启才生效**：打开或关闭这一行、调整注入的模型之后，都要重启 Antigravity；`agy` 要新开终端。
- **本地端点承载 Antigravity 的全部 Google 流量**：所有请求都经过 `127.0.0.1:47390`。只要这一行开着、magpie 在运行，端点退出后插件会把它重新拉起。端点不在的那段时间，已经开着的 Antigravity 连不上 Google，重启 Antigravity 就能恢复直连。
- **退出 magpie 时端点不退出**：已经开着的 Antigravity 照常使用 Google 的模型，magpie 的模型要等 magpie 回来才能用。magpie 退出 2 分钟以上、并且 30 分钟里没有任何请求（说明 Antigravity 也关了）时，端点删掉配置块（Windows 上是环境变量）后退出，之后启动的 Antigravity 直连 Google。再打开 magpie 就会恢复。电脑睡眠的时间不计入这两个时长。
- **更新插件时**（`magpie plugin update`）：新版本的端点先启动，等旧端点手上的请求都跑完才接手，正在进行的任务不会被打断。如果 30 分钟里始终有请求在进行，旧端点到时也会让位，那时还没完成的请求会中断。
- **Orchestrator 的取舍**：Google 下发的配置会让 Antigravity 把实验开关的刷新切到新的 AICode 服务。那条路不经过本地端点，几分钟后 magpie 模型就会从 Orchestrator 的候选名单里消失。为了保住名单，插件把 `use-aicode-mendel` 改为 false，让开关刷新继续走 Cloud Code。Google 能看到这个差异。用不到 Orchestrator 的话，把 `orchestrator` 设为 `off` 即可。
- **账号风险**：
  - 0.1.13 起，Google 请求由随包附带的 Go 1.27.4 客户端转发，而不是旧版 Bun 的 `fetch`。Go 不再自动加 `Accept: */*`、`Connection: keep-alive` 等头；TLS 使用 Go 的 `crypto/tls`，ALPN 限定为 HTTP/1.1。在本机 Antigravity 2.36.0 的隔离 HTTPS 采样中，密码套件、曲线、签名算法、TLS 扩展顺序与原版一致。原版用 Google 内部的 Go 1.28 构建，本插件用公开 Go 1.27.4，不能保证其他版本、平台或代理下也一致。
  - 缺少对应平台的 Go 二进制或启动失败时，会回退到旧 Bun 转发，日志和健康检查会明确显示 `bun-fallback`；这时旧版 TLS 和附加请求头差异仍在。Go 进程已经接手的请求失败时不会改由 Bun 重放。
  - 请求体和 Antigravity 带的请求头仍原样交给 Google，但 Go 会按 `net/http` 的规则重排普通请求头，不会保留 Bun 的任意顺序。
  - 在同一个会话里混用模型时，Google 还会看到不是它的模型生成的回合（见[隐私](#隐私)）。
  - 所以 Google 能分辨出这套组合和原版客户端，不能保证不被识别或限制。是否使用、是否符合服务条款，请自行判断。
- **注入数量有上限**：默认最多注入 120 个条目。另外，magpie 默认只给这一行开放一部分模型，可以在 Agents 页调整。

## 隐私

**magpie 模型的请求**：只发给 magpie，再由 magpie 发给你配置的服务商。这些请求不经过 Google，也不带你的 Google 令牌。如果你开启了 magpie 的隐私脱敏，同样会生效。

**Google 模型的请求**：经本地端点转发给 Google，请求体不做改动（连接上的差异见[需要注意什么](#需要注意什么)里的账号风险），端点不记录内容。

从 0.1.15 起，插件开启时，`generateContent` 和 `streamGenerateContent` 返回的 `usageMetadata` 会计入 magpie 的用量。选择 `agy-native`，再筛选 `reported`，就能看到这些请求。magpie 按自己的价目估算金额，不扣网关 key 的预算。没有用量数据时跳过，上报失败只记日志，不会重发生成请求。

端点向 magpie 上报时间、耗时、状态码、模型、推理档位、请求类型、token 数和去重用的请求 ID（缺失时用请求体的 SHA-256 摘要）。不发送提示词、回复正文或 Google 令牌。上报接口若拒收 `kind` 或 `wire`，端点会省略相应字段，用 `req` 代替 `wire` 保存原始模型 ID。此时若没有 `kind`，仍可在 `daemon.log` 查看请求类型。

**仍会发给 Google 的内容**：下面两种情况来自 Antigravity 自身，和本插件无关。

- 同一个会话里切回 Google 模型时，整段历史（包括 magpie 模型的回合）都会发给 Google。
- Antigravity 的安全检查（Gemini Flash Lite）会发送最近几步操作的摘录；长会话的检查点摘要也由它生成。

**本地保存的文件**：

| 路径 | 内容 |
| --- | --- |
| `~/.config/magpie/agy-native.json` | magpie 写入的开关状态、网关地址、这一行的 key 和模型列表 |
| `~/.config/magpie/agy-native/daemon.log` | 端点日志：每一轮用了哪个模型、耗时和 token 数，以及拒绝某个请求时是因为哪个请求头；不记请求内容和令牌 |
| `~/.config/magpie/agy-native/placeholders.json` | 每个 magpie 条目对应的占位编号，让保存过的模型设置在重启后仍指向同一个模型 |
| `~/.config/magpie/agy-native/signature-vault.json` | magpie 模型在工具调用上的推理签名，最多 5000 条，保留 30 天 |
| `~/.config/magpie/agy-native/backups/` | shell 配置文件首次修改前的备份，以及哪些配置文件是插件新建的 |

Windows 上 `~` 是 `%USERPROFILE%`。

**只在本机**：端点只监听 `127.0.0.1`，也只接受本机 Antigravity 和 agy 的请求：
- Host 必须是 `127.0.0.1:端口` 或 `localhost:端口`；
- 带 `Origin` 或任何 `Sec-Fetch-*` 请求头的请求（浏览器发出的）会被拒绝；
- 生成请求还必须是 `Content-Type: application/json`。

所以网页没法借它调用 magpie 的模型，也没法经它访问 Google。管理接口还需要本地令牌。

## 许可证

[MIT](LICENSE)。

- 灵感来自 [AGY Lab](https://github.com/Fanch-hui/agy-lab)：在语言服务和 Google 之间放一个本地端点，在模型目录里追加条目，再接管这些条目的生成请求。本项目没有使用 AGY Lab 的代码。
- 两者做法不同。AGY Lab 重新打包并签名一份 App，修补语言服务和界面。本项目不改 App：用 `CLOUD_CODE_URL` 改道，用条目的 `apiProvider` 避开 256K 上限，用实验开关加入 Orchestrator 名单，模型由 magpie 提供。详见 [NOTICE.md](NOTICE.md)。
- 插件图标是 Antigravity 的标志，取自 magpie 自带的图标（MIT）；标志本身归 Google 所有。
- Antigravity、agy 和 Google Cloud Code 是 Google 的产品。本项目与 Google、magpie 的作者以及 AGY Lab 均无关联。
