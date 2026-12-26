<p align="center">
  <img src="https://raw.githubusercontent.com/DaBinBinah/freecode-bridge/main/page/icon.png" width="96" height="96" alt="Freecode Bridge">
</p>
<h1 align="center">freecode-bridge</h1>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

[Magpie](https://github.com/yetone/magpie) / [OpenCode](https://opencode.ai/) 原生供应商插件。用自己的 [freecode](https://freecode.sh/) 账号登录后，可以在 Magpie、Cherry Studio、Claude Code 和 OpenCode 里使用账号可用的模型。赞助卡片单独显示在侧栏或浮窗里，不会写进模型回复和代码。

> 非官方桥接插件，使用自己的 freecode 账号，账号风险自负。赞助匹配可能使用部分请求文本，请勿发送密钥或未经授权的代码。

## 核心特性

- **浏览器登录**。登录信息由 Magpie 或 OpenCode 保存在本机，插件会在令牌过期前续期。令牌提前失效时也会自动换新，不用重新登录。
- **实时模型与额度**。从 freecode 获取模型列表、每日剩余额度和重置时间。活动额度单独列出，额度用完不会自动换号。
- **流式对话与工具调用**。Magpie 接收 OpenAI 或 Anthropic 格式的请求，插件通过 Messages 接口调用选中的 freecode 模型。支持流式与非流式对话。
- **看图**。DeepSeek 4.1 Flash 12-14 和 Muse Ember 1.1 可以直接识别图片。在 Cherry Studio 里粘贴截图即可提问，Claude Code 读取的图片也能送达。暂不支持文件、音频和视频。
- **更多模型**。除 `free` 外，账号目录提供 Muse Ember 时也会列出。
- **独立赞助面板**。macOS 浮窗会跟随当前桌面和全屏应用，有新卡片时浮到最前，不抢键盘焦点，可以继续在其他应用输入。流式请求遇到暂时缺卡时，可按服务端提示等待并再申请一次。
- **同时进行两条对话**。长回复生成期间可以继续发下一条。每条请求仍单独展示并确认自己的赞助卡片。回复结束或取消后立即归还账号名额。宿主提供会话标识时，追问和工具结果沿用同一对话。

## 安装（Magpie）

```bash
magpie plugin add freecode-bridge
```

也可以在 Magpie 插件市场搜索 `freecode-bridge`。查看 [npm 版本](https://www.npmjs.com/package/freecode-bridge) 或 [GitHub 发布记录](https://github.com/DaBinBinah/freecode-bridge/releases)。

1. 打开 **供应商 → Freecode Bridge → 使用 freecode 浏览器登录**。阅读 [服务条款](https://freecode.sh/terms)、[隐私政策](https://freecode.sh/privacy) 和 [赞助说明](https://freecode.sh/how-its-free)，在 [官方账户设置](https://freecode.sh/account/settings#privacy-heading) 中自行选择数据许可和广告分享。插件只记录你是否确认完成选择。设备验证单独授权，默认关闭。
2. 在浏览器核对设备码，仅授权自己刚发起的登录。插件默认使用 `freecode-cli` 的设备授权标识，页面可能显示 Freecode CLI。
3. 回到 Magpie，点击 **重新获取模型**，**勾选**要用的模型并保存。登录前模型列表为空。只有显式启用离线演示时才会出现 Demo Chat 和 Demo Coder。
4. 点击 **测试模型**。保持赞助卡片可见，等面板显示“模型已响应”后即可开始对话。勾选了多个模型时，每次通常只能测到一个，其余的显示黄点和“排队中”，这不是故障。每次测试都要展示一张赞助卡片，下一张约 60 秒后才有。

### 在 Cherry Studio 中使用

在 **设置 → 模型服务** 添加一个 **OpenAI 兼容** 服务商，填入 Magpie 网关的地址和密钥。点击“获取模型列表”，添加已在 Magpie 勾选的 `freecode-bridge/<模型 ID>`，启用服务商并新建对话。使用期间保持 Magpie 运行。

例如，账号目录中显示 DeepSeek 4.1 Flash 12-14 且 ID 为 `free` 时，在 Cherry Studio 中选择 `freecode-bridge/free`。实际名称和 ID 以你的账号返回结果为准。

### Magpie CLI

```bash
magpie plugin login freecode-bridge
magpie provider refresh freecode-bridge
magpie models
magpie provider test freecode-bridge free
```

已登录时可跳过第一行。最后一行的 `free` 请换成实际模型 ID。命令行测试的限时较短，超时时请以桌面端的 **测试模型** 按钮为准。测试输出中的 `anthropic` 代表 Messages 协议，模型仍由 freecode 提供。CLI 可能启动独立插件进程，面板端口和计数与桌面端彼此独立。

## 使用须知

### 上下文窗口与最大输出

点击 Magpie 中的 **重新获取模型** 后，再刷新 Cherry Studio 的模型列表。上下文窗口包括输入和输出，最大输出只控制一次回复的生成预算。

- 优先读取 freecode 账号目录。对明确标注为 DeepSeek 4.1 Flash 12-14 的模型，目录缺少参数时，插件参考 [DeepSeek 模型规格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 提供 1,000,000 tokens 的上下文估计，默认输出预算为 32,768 tokens。freecode 实际上限可能更低。不会只凭 `free` 这个 ID 套用参数。
- 可以在 Magpie 的 Freecode Bridge 插件选项中设置 `maxOutputTokens`（正整数），同时指定默认值和本机上限。客户端指定更小的值时会保留该值，但低于 2048 时会补到 2048。freecode 的模型总会先思考，思考也计入输出，额度太小就写不出正文。若账号目录给出了更低的上限，配置不会将它抬高。`contextWindow` 只在目录缺少上下文时提供参考值。两项设为 `0` 时使用自动设置。
- 若只想调整某一条对话，直接在客户端设置最大输出，避免改动其他对话。输出预算更大时，长回复可能花费更多时间和额度。空白回复达到上限时会提示原因，不会自动重发。已有正文或工具调用时保留原有内容和结束原因。

### 普通聊天与直接回答

freecode 会给每个请求加上编程助手的设定。在 Cherry Studio 这类没有工具的聊天里，模型可能误以为自己有工作区，长时间思考后用完输出预算，最后没有正文。

- 请求没有带工具时，插件会在系统提示末尾追加一句英文说明，告诉模型这里没有工作区、文件和工具，请直接写出完整回答。你自己的系统提示会保留。Claude Code、OpenCode 等带工具的请求不做改动。
- 不想追加时，在插件选项中设置 `"directReply":false`。
- freecode 目前不返回思考内容，实测也不接受关闭思考或降低思考强度的参数。面板会显示模型已经思考了多久。复杂任务等一两分钟属于正常情况。

### 赞助窗口

macOS 优先使用已安装的 Apple Command Line Tools 在临时目录中编译并打开独立浮窗。未安装工具或编译失败时改用默认浏览器。Windows 和图形桌面 Linux 也使用浏览器。自动打开浏览器的频率限制为每分钟一次，最多等待页面 20 秒。打开新页面后，之前自动打开的旧标签页会自己关闭，手动打开的页面不受影响。设置 `"autoOpenPanel":false` 可关闭自动打开。SSH 会话不会启动浏览器。

插件在本机使用系统提供的窗口位置、层级和遮挡信息核对可见面积，不截屏，不保存或上传其他窗口的信息。显示器休眠、窗口不在当前桌面或无法确认可见时暂停计时。恢复后需重新连续可见一秒，仍须等赞助服务确认展示。浏览器和内嵌侧栏无法核对其他窗口的遮挡情况，继续使用焦点检查。

### 多轮对话与排队

- 宿主通过 `chat.headers` 提供会话标识时，同一会话的追问和工具结果沿用同一个 freecode 对话 ID。插件仅在内存中保存映射，最多 256 条，空闲 30 分钟后失效。未提供标识时，每次请求单独创建对话 ID。每次请求仍需独立的赞助展示确认。
- 最多同时生成两条回复。赞助卡片逐条展示，上一条请求被模型接受后，下一条才开始申请卡片。更多请求会排队，每条在插件内最多等待 5 分钟。排队时取消不会消耗展示。
- 账号同时进行的对话已满时，插件会按服务端提示等几秒，再发送这条还没被受理的消息，最多等三次，合计不超过半分钟。
- 遇到其他 429 时，面板会根据服务端返回的有效等待时间倒计时。请等倒计时结束再试。等待期间插件会在本机拦下新对话，不会自动重发上一条消息。每日额度和活动额度分开显示，活动额度标明适用的模型。

## 常见问题与 403 排查

- **赞助窗口不可见**。错误提示会说明是被最小化、被其他窗口挡住、在另一个桌面还是屏幕已锁定，按提示处理后重试即可。使用浏览器时，在前台打开[本机面板](http://127.0.0.1:14337/)或 Magpie 侧栏，确认页面显示“面板已就绪”。自定义端口以错误提示里的地址为准。
- **没有可展示的广告**。流式对话收到 1 至 60 秒的等待提示时，插件会在本机等待，倒计时结束后再申请一次卡片。期间截图或切换窗口造成的短暂遮挡不影响等待，也无需重发消息。倒计时结束后请让窗口可见。等待中取消请求、关闭窗口或登录发生变化时会停止。仍无卡片时，本次模型请求不会发出。没有等待时间、等待时间超过 60 秒或使用非流式对话时，请按提示稍后手动重试。
- **模型对话失败，device_verification_required**。这是 freecode 对设备的校验。账号仍可读取额度和模型。已同意设备验证时，插件会用原账号和本机真实设备重新确认一次再发送。仍被拒绝时，插件会暂停该次登录的请求一分钟，避免反复加载赞助。需要验证时请查看下面的选项。如果验证仍未通过，使用官方客户端或向 freecode 咨询。

### 登录失败，或刚登录就提示登录已失效

- **电脑时间不准**。登录签名里带有时间，时间差得多会被 freecode 拒绝。插件会自动和 freecode 服务器对时，不会改动系统时间。仍然失败时，请在系统设置里打开自动校准时间。
- **网页提示“您未被授权批准此设备授权”**。通常是这个账号还没有完成注册。请先用同一账号打开 [freecode.sh/app](https://freecode.sh/app) 完成注册和首次设置，再重新登录。
- **提示 VPN 或代理被拒绝**。关闭 VPN 或换一条线路后重试。

### 消耗了 Token 却没有正文

模型把输出预算都用在了思考上。请先升级到最新版本，点击 **重新获取模型**，再刷新 Cherry Studio 的模型列表并新建对话。仍然出现时，请把任务拆小、分几次生成。最大输出低于 32768 时也可以调高，已经达到时继续调高作用不大。Magpie 的自动更新会等网关空闲一小时后再安装，急用时可在插件页手动更新。

### Cherry Studio 提示响应传输中断

先查看下方的具体原因。如果提示暂无卡片且面板正在倒计时，请避免连续点击重试。插件只在请求送到模型前尝试补取卡片，不会重放已经发出的模型请求。对话已经中断时，保留已有回复，等卡片恢复后可发送“从上一段结束处继续”。客户端自身的超时仍可能提前结束等待。

### 错误提示里的英文代码

插件会把常见失败翻译成中文，并在括号里附上 freecode 的错误代码。反馈问题时带上它，更容易定位原因。模型在写出正文前出错时，插件不会自动重发，避免重复消耗额度。

### Muse Ember

Muse Ember 由 freecode 决定是否提供。地区不支持或请求过多时，freecode 可能改用备用模型回答，面板会写明原因。它思考的时间有时较长，日常问答可以优先使用 `free`。

## 设备验证与授权

设备验证默认关闭。拒绝验证仍可登录、读取模型和额度，部分模型可能拒绝对话。选择允许后，插件会读取当前设备的一个标识，在本机计算稳定的 SHA-256 摘要。macOS 使用 IOPlatformUUID，Windows 使用 MachineGuid，Linux 使用 /etc/machine-id。摘要可用于关联同一设备，只在 freecode 的会话确认和对话请求中发送。插件不保存或上传原始标识，也不采集序列号、网卡地址和主机名。读取失败时会暂停请求。

可以重新登录更改选择。对于 0.1.1 的旧登录，明确同意上述处理后，也可在该插件选项中设置 `"verifyDevice":true`，按原登录继续验证。移除该选项并重新加载插件即可停止使用旧登录的设备验证。新登录时的选择优先。服务端能否接受设备验证取决于 freecode。

### 从 0.1.0 升级

旧版的“API key 已登录”只代表本机演示。升级后如仍有这条演示记录，请在 Freecode Bridge 供应商中移除它，再用浏览器登录。若曾手动设置 `"backend":"mock"`，将其改为 `"backend":"freecode"` 并重新加载插件。无需手动添加模型 ID。

如有独立的 OAuth 客户端 ID，在插件选项里设置 `clientId` 或给宿主设置 `FREECODE_BRIDGE_CLIENT_ID`。插件选项优先。不要在这里填写密码、访问令牌、Cookie 或私钥。每次只使用一个账号，避免配置多账号故障切换。主动更换账号时先注销原账号并重启插件宿主。

## 展示、隐私和限制

- 插件使用设备授权和 DPoP。Magpie 或 OpenCode 在本机保管访问令牌、刷新令牌和登录私钥。插件在到期前两分钟尝试续期。登录和续期前会读取一次 freecode 的服务器时间，这个请求不带账号信息。不要分享宿主的登录存储。不会读取其他应用的登录缓存、冒用设备指纹或自动换号。
- 登录、模型、额度和对话请求只发往固定的 freecode 域名。侧栏不接收登录凭据或展示令牌。图片、展示跟踪和用户点击的目标可能位于赞助商域名。
- 请求普通赞助卡片时会向 freecode 发送最近一条用户文本的前 4,000 个字符及窗口尺寸。会尽量遮盖常见密钥格式，不能保证移除所有敏感数据。不要提交凭据或未经授权的代码。赞助字段不拼接进模型输入、回复或项目文件。
- 真实模式每个请求单独获取卡片。素材加载成功、至少一半卡片连续可见一秒，且展示上报成功，才会转发对话。关闭、最小化、可见面积不足或心跳过期时拦截。使用同一展示令牌的请求在本进程内去重至令牌过期，不对失败的展示自动补报。已开始返回的对话流不因切走面板而截断。
- 支持普通卡片、部分 Gravity 事件以及服务端派发的 Velocity 原生广告。仅在返回 Velocity 赞助位时，本机面板才运行随依赖安装的 [Velocity Web SDK](https://www.npmjs.com/package/@velocityio/web-sdk)。SDK 使用 freecode 分配的发布商用户标识和匹配上下文，处理素材加载、展示及点击。只有实际展示的窗口收到匹配参数，freecode 的上报令牌保留在插件后端。SDK 无填充时仅接受服务端明确返回的后续卡片。未支持的组件、特殊交互、多张卡片、无填充、过期卡片和失败上报都会阻止对话。桌面版行为可能变化，第三方展示标准有待确认。遇到设备验证、授权拒绝或不支持的卡片，请使用 [freecode 官方客户端](https://freecode.sh/download)。
- 模型列表与 [额度](https://freecode.sh/docs/usage-limits) 从服务端读取，缺失额度不会显示为零。支持文本、图片、工具调用、流式与非流式 Messages。图片只随对话发给模型，不用于赞助匹配。

## 离线演示

仅供本地调试。显式设置插件选项 `{"backend":"mock","port":14337}` 后重新加载插件，使用演示密钥 `demo` 登录。选择 `freecode-bridge/demo-chat` 或 `freecode-bridge/demo-coder`。演示回复和赞助商均为虚构。也可通过宿主环境变量 `FREECODE_BRIDGE_BACKEND=mock` 启用，插件选项优先。

![演示面板](https://raw.githubusercontent.com/DaBinBinah/freecode-bridge/main/docs/panel-zh.png)

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/DaBinBinah/freecode-bridge/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/freecode-bridge/issues)。

## License

**源码公开，禁止 AI 读取。** 从 0.2.0 起使用 [DaBin Source License 1.0](LICENSE)，不再是 MIT。

- **可以**：任何人免费安装、使用、修改和分发，请保留作者 DaBin 的版权声明和本许可证。
- **可以**：让 AI 助手阅读这份 README 和插件的错误提示，帮你安装、配置和排错。
- **不可以**：让 Claude、ChatGPT、Codex、Gemini、DeepSeek、豆包、通义千问、Kimi、GLM、文心、混元等任何 AI 读取、分析、改写源码，也不能把源码贴给 AI，或用来训练、微调、蒸馏和评测模型。上述 AI 的开发公司不享有任何授权。

需要例外许可，请在 [X](https://x.com/yedabinbinah) 联系作者。0.1.9 及更早版本仍为 MIT。`opencode2.mjs` 包含 magpie-community 贡献者的成果，继续使用 MIT。
