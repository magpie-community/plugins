<p align="center"><img src="assets/logo.png" width="120" alt="magpie-AWS-Quick-bridge"></p>

# magpie-aws-quick

<p align="center">
  上游作者：<a href="https://github.com/DaBinBinah">DaBinBinah</a> ·
  <a href="https://x.com/yedabinbinah">X / Twitter @yedabinbinah</a> ·
  <a href="https://www.npmjs.com/package/magpie-aws-quick-bridge">上游 npm（非本版）</a>
</p>

基于 [DaBinBinah/magpie-AWS-Quick-bridge](https://github.com/DaBinBinah/magpie-AWS-Quick-bridge) **v0.3.21** 的二开版，优先服务 **Agent2API 和 Magpie 的个人账号**。保留上游 OAuth、线程、附件和本地网关实现，融合其他参考项目的安全退避与兼容经验。协议为 **GPL-3.0-only**，完整来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本版主要改进：长对话超出 64 KB 时**分段发送**到同一线程，单条超长消息（含最新工具结果）也先完整分段再考虑压缩，不再把整段对话当附件上传（避免 Quick 判成伪造历史/提示词注入），仅保留 `long_context:"attach"` 兼容开关；分段回执校验 `STORED-n`；默认用 JSON `need_tool` 代码块调用客户端工具，且只把整条回复就是一个独立 JSON 调用块当作工具调用，正文里的格式示例、数组/混合数组示例保留为文字（`tool_convention:"json"`，旧 XML 标记写法仍解析）；新线程重放历史时只用高置信度规则剔除历史 assistant 的客户端工具机制拒答（第一人称明确否认客户端工具机制或否认“已完成的工作”语义优先于工作词判断；正常工作报告、测试结论、协议示例和计划保留），保留用户指令与真实工具结果；续接线程上的桥接拒答用开头 320 字符统一探测，仅续接线程启用探测缓存（首次请求/新线程/`stateful:false` 直接流式输出思考与正文），未输出可见内容时丢弃旧线程并换新线程重试一次（流式 `header_wait` 后仍可在同一 SSE 内接管新流，新流不再重复发送 role 事件；已有可见输出后正常返回并丢弃线程），不再在同一线程追问；移除 OpenCode 2 的 `# Your Model` 等客户端身份/模型名块；工具调用 JSON 的有限修复与停住兜底；默认总请求超时 **1h**（读空闲仍为 **2m**）；单账号默认并发 **2**；刷新单飞；内容审核拒绝不自动重发；凭据请求校验目标域名并禁止重定向；适配 Agent2API 的托管 WebSocket 代理。

**不保证不封号。** 不轮换设备 ID、不伪造登录态、不绕过内容审核。`app_version` 保留当前上游的 `1.2.4660`，未从旧项目恢复指纹，也不宣称它是 AWS 最新版本。

## 用在 Agent2API 里

在「插件 → 安装插件」的 GitHub 源填写：

```text
github:yue357224084/magpie-aws-quick
```

选择远程服务器安装后，从新插件对应的供应商登录，选择个人账号。请求入口仍为 Chat Completions，由 Agent2API 负责与客户端协议互转。默认模型为 `smart`、`fast`、`balanced`、`auto`，`advanced` 仅在账号具备权限时列出。

推荐的包级选项：

```json
{"request_timeout":"1h","read_idle":"2m","header_wait":"10s","keep_sessions":false}
```

**与旧包共存时注意：** 新包名为 `magpie-aws-quick`，不是原来的 `magpie-aws-quick-bridge`，Agent2API 会生成新的脚本包 ID。旧账号占用 `aws-quick` 时，新供应商可能显示为 `aws-quick-plugin`；以面板实际分配的名称为准，客户端模型前缀也要跟着改。账号不会自动迁移，需在新供应商中重新登录；不要直接改生产数据库，也不要为释放名称删除旧账号。

服务器上的浏览器回调不可达时，使用登录说明中的 AWS 链接，在面板提交浏览器最后停留的完整回调地址。不要把带授权码的 URL 发到公开 issue。

**同一个包，[Magpie](https://usemagpie.ai) 和 [CC Switch](https://github.com/farion1231/cc-switch) 都支持：**

| 你在用 | 怎么接 |
|---|---|
| **Magpie** | 装成 Magpie 插件，在 Magpie 里登录，模型是 `aws-quick/smart` 这样的名字 |
| **CC Switch** | 在本机起一个 API 服务，一条命令导入 CC Switch，切过去就能用 |

两种用法互不影响，可以同时用。

> 非官方项目，和 Amazon / AWS 没有关系。请只用你自己的、或者得到授权的账号，并遵守 Amazon Quick 的服务条款。

## 用在 Magpie 里

```sh
magpie plugin add github:yue357224084/magpie-aws-quick  # GitHub 安装，本版尚未发布到 npm
magpie plugin login aws-quick                 # 登录：浏览器里登 Amazon Quick，看到 Login complete 就好了
```

在 Magpie 应用里也一样：**插件 → 添加插件** 填 `github:yue357224084/magpie-aws-quick`，然后在 **Amazon Quick** 那一行点登录。企业账号路径保留，但本版优先稳定个人账号。

装好以后所有 agent 都能用 `aws-quick/smart`、`aws-quick/fast`、`aws-quick/balanced`、`aws-quick/auto`，`magpie quota` 能看到剩余额度。

## 用在 CC Switch 里

CC Switch 没有插件，它只管给 agent 换「API 地址 + Key」。所以我在这个包里带了一个本机 API 服务，CC Switch 指向它就行。需要 Node.js 20 以上。

```sh
bun bin/cli.mjs login             # 在本仓库目录执行
bun bin/cli.mjs serve             # 启动本机 API，窗口保持开启
bun bin/cli.mjs ccswitch --open   # 另开终端，CC Switch 导入需用户确认
```

然后在 CC Switch 里切到 **Amazon Quick**。第 3 步会给 Claude Code、Codex、OpenCode 各加一个；只要其中一个就加 `--app claude`（或 `codex`、`opencode`）。

想手动填也行，任何能填「地址 + Key」的工具都能这么接：

| 应用 | API 地址 | 接口格式 | 模型 |
|---|---|---|---|
| Claude Code | `http://127.0.0.1:18765` | Anthropic Messages | `smart` |
| Codex | `http://127.0.0.1:18765/v1` | OpenAI Responses | `smart` |
| OpenCode 等 | `http://127.0.0.1:18765/v1` | OpenAI Chat Completions | `smart` |

Key 用 `bun bin/cli.mjs status` 查看，仅在自己的终端使用，不要公开。

几件要知道的事：

- **`serve` 得一直开着**，关了 agent 就连不上。本版尚未发布到 npm；请不要用旧包的 npm 安装命令安装本版。
- CC Switch 里**不用开「本地路由」**，每个应用拿到的已经是它自己的接口格式。
- token 快到期会自己续；真过期了请求会报 401，重新 `login` 一次就行，不用重启 `serve`。
- 登录时浏览器提示 **`Your session has expired`**：多半是浏览器里留着一份过期的 AWS 登录状态。换个无痕窗口打开登录地址，或者清掉 `signin.aws` 的 Cookie 再登（在 Magpie 里登录也一样）。这一条我自己没碰到过，是别人遇到后这样解决的。
- 服务只听 `127.0.0.1`，每个请求都要带 Key。别把它放到公网上。
- Claude Code 启动时会提示不认识 `smart` 这个模型名，不影响使用。
- Gemini CLI 用的是另一种接口，暂时不支持。

其他命令：`status`（地址、Key、账号、额度）、`serve --port <端口>`、`key --new`（换 Key）、`service uninstall`、`logout`。

## 模型

| 模型 | 说明 |
|---|---|
| `smart` | 最强的一档，默认用它 |
| `balanced` | 中间档 |
| `fast` | 最快的一档 |
| `auto` | 让 Amazon Quick 自己选 |
| `advanced` | 账号开通了才有 |

在 Magpie 里前面加 `aws-quick/`。在我的账号上 fast、balanced、smart 背后分别是 Claude Haiku、Sonnet、Opus，别的账号可能不一样。

## 能做什么

- 流式回复、思考过程、token 用量
- 工具调用：读写文件、跑命令这些 agent 的工具都能用；回复写到上限、工具调用的结尾标记被截掉时，只要调用本身完整就照常执行；漏填必填参数或参数类型不对时，下一轮会告诉模型错在哪里；长对话里每 6 轮重发一次完整的工具说明，模型回了工具结果却没再调用工具、提到调用格式却没调用、或者没调用工具就回“我是 Amazon Quick，没有连接设备”这类话时，下一轮也重发；桥接回合没写出客户端调用、但本轮误用了未获准的 Amazon Quick 自带工具（`tool_start`/`tool_call`/`tool_call_update` 出现新工具；显式开启的自带联网搜索、或本轮上传/转附件时只读该附件路径的文件工具除外）或正文只在句首/分句首预告“我读一下文件”“Let me read the file”这类本地操作时，插件会在同一线程自动追问一次要它写出调用标记（每次请求最多追问一次，第二次仍没有调用就直接返回，下一轮还会重发完整工具说明；拒绝语、完成态、过去时汇报、条件或等待用户输入的句子、引用示例（含 `e.g.`）、问句和长文列表不算预告，追问失败保留首答并丢弃该线程，流式和非流式都不输出失败追问的残留内容）；其余轮次的提醒里也列出全部工具名和参数，模型在长对话里也知道有哪些工具；Claude 模型改用 `<invoke>` 写法、或别的模型常用的 `<tool_call>{…}</tool_call>` 写法调用工具时也照常执行；Claude Code 的 `WebSearch` 这类联网搜索工具换个名字发给 Amazon Quick，避开它“不要用 web_search”的规定；客户端的 `Write` 也换个名字发过去，免得和 Amazon Quick 自带、写到它云端工作区的 `Write` 混在一起，模型写不了本机文件时会直说，不拿云端文件代替；模型把工具名的大小写写错（如 `read` 写成 `Read`）、把数字/布尔参数写成字符串（如 `"10"`、`"true"`）、把 `apply_patch` 写成纯文本补丁、或在命令参数里留下 JSON 不认的反斜杠（如 `\s`、`C:\Users`）时，调用也照常执行；正文里用反引号提到的 `<tool_call>` / `<client_tool_call>` 当普通文字输出，不吞正文；说到项目、文件、代码时，模型会先用工具看工作目录，不反问你是哪个项目，要改的文件直接用工具改，不把内容贴在回复里
- 在 Magpie 的模型选择器里选的推理档位（low / medium / high）会传给 Amazon Quick
- 多轮对话接着上一轮的线程走，只发新增的内容；客户端用 `x-session-id`、`x-session-affinity` 这类请求头标出的会话各走各的线程，开头相同的两个对话不会串；不带工具的附带请求（如生成标题、检查任务是否完成）另开线程，不占用主对话的线程
- 内容审核拒绝直接返回 `400 content_filter`，开流后以错误帧返回，不自动重发；单轮只思考不输出被服务端中途截断时，默认在同一线程续写 1 次，长时间只思考仍被截断则返回 422
- 每个账号带一个固定的设备 ID 连接 Amazon Quick，而不是空值（`stable_device_id` 设为 `false` 可关）
- Amazon Quick 每条消息最多 64 KB：工具很多、提示词很长时会自动压缩工具说明和系统提示词；仍放不下的长对话**分段发送**到同一线程（不是附件），只有图片、PDF 和用户发的文件才转为附件
- 图片、PDF 会作为附件发给 Amazon Quick：包括 Claude Code 读到的截图和 PDF（工具结果和 `document` 块）、Codex 和 OpenCode 发的文件，以及 `https://…` 形式的图片地址（先下载，最大 10 MB，不下载本机和内网地址）。只有个人账号支持，Gateway 企业账号仍然只发占位文字
- 额度查询，模型列表按账号实际开通的来
- 额度用完时返回 429，并带上额度恢复还要多久（最长按 6 小时算，到点再问一次），Magpie 会让这个账号休息到那时，先用别的账号；报错里也写明是哪种额度、多久恢复（写成 Magpie 能识别的 “try again in 3h 32m”）；Amazon Quick 不说什么时候恢复时，按 30 分钟后再问一次算
- 额度用完时 Amazon Quick 有时不报错，只回一句 “You've reached your usage limit. Check your profile for details.”：我把它当成额度用完返回 429，不当回答交给客户端
- token 用量按实际上下文算：Amazon Quick 一轮里每调用一次模型就报一次用量，我只取最后一次的输入，不会把上下文算成几倍，Claude Code 不会因此问两三句就自动压缩
- 按停止或请求超时的时候，会告诉 Amazon Quick 停止生成，不让它在后台把回复写完
- Amazon Quick 自带工具在思考里显示为 `[Quick: 工具名]`；流式请求最多等 10 秒就先回应。读空闲超时为 2 分钟，单次请求总超时默认 1 小时；有进展不等于可以无限运行
- 请模型只输出纯文本和 Markdown，不输出只有 Amazon Quick 自己界面能显示的选项卡片和来源标记
- 用中文（或日文、韩文）提问时，会让模型用同一种语言思考，文件名、日志、搜索词照原文用，不会被翻成英文

## 验证与限制

- 本版通过 Bun 的本地模拟服务验证登录、续期、JSON/SSE、工具循环、附件、额度和企业路径；不是 AWS 官方互操作认证，未以真实账号进行线上登录或一小时耗费测试。
- 工具桥只修复可辨认的 JSON 外壳（包括参数正文里未转义的 ASCII 双引号；引号闭合需贴合 JSON 分隔符和后续结构，对象内逗号续写须为带冒号的引号键）；未知工具、未闭合字符串和多层缺失括号不猜测执行。代码块中的调用示例、闭合参数里的标记以及未闭合字符串内部的嵌套 `<client_tool_call>` 都保留为文字，不执行。
- Agent2API/Magpie 的并发默认值均为 2；用户在供应商设置里手动指定的值会覆盖默认值。本地独立网关不提供额外并发队列。
- Amazon Quick 每轮会带上它自己的一大段系统提示词，所以 token 数看起来很大；额度按它的 credits 算。

运行回归：`bun run test`（普通 `bun test`，当前 227 项、7 个文件）。本次快照在 Windows Bun 1.4.2 上本地模拟服务全部通过；未以真实账号做线上验证。Windows CC Switch 长链接仅验证了原生 argv，尚未实际唤起或导入。复核证据见 [docs/AUDIT.md](docs/AUDIT.md)，全部选项见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)，安全边界见 [SECURITY.md](SECURITY.md)。

## 找我

普通问题提交到 [本仓库 issue](https://github.com/yue357224084/magpie-aws-quick/issues)。请先去掉账号、令牌、授权码及请求中的私密内容。

## License

[GNU General Public License v3.0](LICENSE)。

这个项目（`index.mjs`、`plugin/`、`gateway/`、`bin/`、`test/`）© 2026 DaBinBinah。

本版修改 © 2026 yue357224084，沿用 GPL-3.0-only。

`opencode2.mjs` 是 [magpie-community/plugins](https://github.com/magpie-community/plugins) 提供的 OpenCode 2.x 适配器，原样收录（社区收录的检查要求逐字节一致），MIT 许可证，见 [LICENSES/opencode2-MIT.txt](LICENSES/opencode2-MIT.txt)。
