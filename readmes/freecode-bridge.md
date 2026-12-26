# Freecode Bridge

Magpie 的非官方 freecode 供应商插件。Claude Code、Cherry Studio 和 OpenCode 等工具连接 Magpie，由 Magpie 转换 OpenAI 和 Anthropic 请求。插件负责设备登录、动态模型、额度和赞助侧栏。

**从 0.1.1 起，默认使用 freecode 浏览器登录。** 登录前模型列表为空。插件按账号实时读取模型，只有显式选择离线演示时才显示 Demo Chat 和 Demo Coder。

本插件由社区维护，账号风险由使用者自行承担。默认使用公开的 `freecode-cli` 设备授权标识，浏览器可能显示 Freecode CLI。第三方接入未获官方背书。浏览器登录、账号模型、额度和赞助展示已在 macOS 上实测。启用设备验证后，已通过 Magpie 的 OpenAI 兼容接口收到真实模型回复。

## 安装与登录

1. 阅读 [服务条款](https://freecode.sh/terms)、[隐私政策](https://freecode.sh/privacy) 和 [赞助说明](https://freecode.sh/how-its-free)，在 [官方账户设置](https://freecode.sh/account/settings#privacy-heading) 中自行选择数据许可和广告分享。插件只记录你是否确认完成选择，不会代你同意或修改官网偏好。
2. 在 Magpie 安装 `freecode-bridge`，选择“使用 freecode 浏览器登录”。阅读并确认条款后，单独选择是否允许设备验证。也可以运行以下命令。已安装时跳过第一行。

   ```sh
   magpie plugin add freecode-bridge
   magpie plugin login freecode-bridge
   ```

3. 在 freecode 网页核对设备码，仅授权自己刚发起的登录。回到供应商页点击“重新获取模型”，从实际返回的 `freecode-bridge/<模型 ID>` 中选择。没有权限或登录失效时，请根据提示重新登录。
4. 点击供应商页的“测试模型”。让赞助窗口留在前台，直到显示“模型已响应”。如果出现“点击此处，让窗口回到前台”，请点击该按钮。工具始终连接 Magpie 网关。
5. 在 macOS 上，0.1.3 会优先用已安装的 Apple Command Line Tools 在临时目录中编译并打开独立的赞助窗口。未安装工具或编译失败时改用默认浏览器。Windows 和图形桌面 Linux 也使用浏览器。自动打开浏览器的频率限制为每分钟一次。设置 `"autoOpenPanel":false` 可关闭自动打开。SSH 会话不会启动浏览器。

## 确认 freecode 提供的模型

```sh
magpie provider refresh freecode-bridge
magpie models
magpie provider test freecode-bridge free
```

最后一条命令适用于列表中有 `freecode-bridge/free` 的账号。请以刷新后显示的 ID 为准。比如 `DeepSeek 4.1 Flash 12-14` 是 freecode 当前提供的模型名称，`free` 是对应 ID，测试输出中的 `anthropic` 表示 Messages 协议。插件会把选中的 ID 发给 freecode，不会转发到其他供应商。CLI 测试可能启动单独的插件进程，面板端口及计数与桌面端彼此独立。

## 多轮对话与排队

- 宿主通过 `chat.headers` 提供会话标识时，同一会话的追问和工具结果沿用同一个 freecode 对话 ID。插件仅在内存中保存映射，最多 256 条，空闲 30 分钟后失效。未提供标识时，每次请求单独创建对话 ID。每次请求仍需独立的赞助展示确认。
- 在同一插件进程和面板内，上一条回复结束或取消后，下一条才开始申请卡片。最多等待 8 条请求，每条最多排队 90 秒。排队时取消不会消耗展示。
- 如果遇到 429，面板会根据服务端返回的有效等待时间倒计时。请等倒计时结束再试。等待期间插件会在本机拦下新对话，不会自动重发上一条消息。每日额度和活动额度分开显示，活动额度标明适用的模型。

## 如何排查 403

- **未连接到面板或未在前台**。打开[本机面板](http://127.0.0.1:14337/)或 Magpie 侧栏，确认页面显示“面板已就绪”。自定义端口以错误提示里的地址为准。
- **没有可展示的广告**。请等待面板倒计时结束，再次点击测试。服务端给出等待时间时，同一进程在这段时间内不会重复请求广告。SDK 加载失败时检查网络及内容拦截设置。没有卡片时插件不会发出模型请求。
- **模型对话失败，device_verification_required**。这是 freecode 对设备的校验。账号仍可读取额度和模型。插件会暂停该次登录的请求一分钟，避免反复加载赞助。需要验证时请查看下面的选项。如果验证仍未通过，使用官方客户端或向 freecode 咨询。

## 设备验证与授权

设备验证默认关闭。拒绝验证仍可登录、读取模型和额度，部分模型可能拒绝对话。选择允许后，插件会读取当前设备的一个标识，在本机计算稳定的 SHA-256 摘要。macOS 使用 IOPlatformUUID，Windows 使用 MachineGuid，Linux 使用 /etc/machine-id。摘要可用于关联同一设备，只在 freecode 的会话确认和对话请求中发送。插件不保存或上传原始标识，也不采集序列号、网卡地址和主机名。读取失败时会暂停请求。

可以重新登录更改选择。对于 0.1.1 的旧登录，明确同意上述处理后，也可在该插件选项中设置 `"verifyDevice":true`，按原登录继续验证。移除该选项并重新加载插件即可停止使用旧登录的设备验证。新登录时的选择优先。服务端能否接受设备验证取决于 freecode。

## 从 0.1.0 升级

旧版的“API key 已登录”只代表本机演示。升级后如仍有这条演示记录，请在 Freecode Bridge 供应商中移除它，再用浏览器登录。若曾手动设置 `"backend":"mock"`，将其改为 `"backend":"freecode"` 并重新加载插件。无需手动添加模型 ID。

如有独立的 OAuth 客户端 ID，在插件选项里设置 `clientId` 或给宿主设置 `FREECODE_BRIDGE_CLIENT_ID`。插件选项优先。不要在这里填写密码、访问令牌、Cookie 或私钥。每次只使用一个账号，避免配置多账号故障切换。主动更换账号时先注销原账号并重启插件宿主。

## 展示、隐私和限制

- 插件使用设备授权和 DPoP。Magpie 或 OpenCode 在本机保管访问令牌、刷新令牌和登录私钥。插件在到期前两分钟尝试续期。不要分享宿主的登录存储。不会读取其他应用的登录缓存、冒用设备指纹或自动换号。
- 登录、模型、额度和对话请求只发往固定的 freecode 域名。侧栏不接收登录凭据或展示令牌。图片、展示跟踪和用户点击的目标可能位于赞助商域名。
- 请求普通赞助卡片时会向 freecode 发送最近一条用户文本的前 4,000 个字符及窗口尺寸。会尽量遮盖常见密钥格式，不能保证移除所有敏感数据。不要提交凭据或未经授权的代码。赞助字段不拼接进模型输入、回复或项目文件。
- 真实模式每个请求单独获取卡片。页面在前台、素材加载成功、至少一半卡片连续可见一秒，且展示上报成功，才会转发对话。关闭、失焦或心跳过期时拦截。使用同一展示令牌的请求在本进程内去重至令牌过期，不对失败的展示自动补报。已开始返回的对话流不因切走面板而截断。
- 支持普通卡片、部分 Gravity 事件以及服务端派发的 Velocity 原生广告。仅在返回 Velocity 赞助位时，本机面板才运行随依赖安装的 [Velocity Web SDK](https://www.npmjs.com/package/@velocityio/web-sdk)。SDK 使用 freecode 分配的发布商用户标识和匹配上下文，处理素材加载、展示及点击。只有实际展示的窗口收到匹配参数，freecode 的上报令牌保留在插件后端。SDK 无填充时仅接受服务端明确返回的后续卡片。未支持的组件、特殊交互、多张卡片、无填充、过期卡片和失败上报都会阻止对话。桌面版行为可能变化，第三方展示标准有待确认。遇到设备验证、授权拒绝或不支持的卡片，请使用 [freecode 官方客户端](https://freecode.sh/download)。
- 模型列表与 [额度](https://freecode.sh/docs/usage-limits) 从服务端读取，缺失额度不会显示为零。支持文本、工具调用、流式与非流式 Messages。图片和文件输入暂未开放。

## 离线演示

仅供本地调试。显式设置插件选项 `{"backend":"mock","port":14337}` 后重新加载插件，使用演示密钥 `demo` 登录。选择 `freecode-bridge/demo-chat` 或 `freecode-bridge/demo-coder`。演示回复和赞助商均为虚构。也可通过宿主环境变量 `FREECODE_BRIDGE_BACKEND=mock` 启用，插件选项优先。

![演示面板](https://raw.githubusercontent.com/DaBinBinah/freecode-bridge/main/docs/panel-zh.png)

## 开发和验证

使用 Node.js 22 及以上版本。

```sh
npm ci
npm run check
npm test
bun test test/
```

自动化测试只使用合成凭据和本机替身。不要把模拟展示发给线上广告服务。

实现参考了 [dia-bridge](https://www.npmjs.com/package/dia-bridge) 的供应商结构、[Manarouter](https://github.com/RobertoTornel/Manarouter) 的授权和额度逻辑，以及 [SullensCR/freecode-bridge](https://github.com/SullensCR/freecode-bridge) 展示的 Messages 协议。后者未列出开源许可，本项目独立实现。插件宿主协议见 [Magpie 文档](https://usemagpie.ai/docs/plugins)。

会话关联与活动额度展示参考了 [LuckerYan 的插件](https://github.com/LuckerYan/magpie-plugin-freecode)，请求排队和限流提示参考了 [ATRI 的插件](https://github.com/ATRI-1-I/magpie-freecode-auth)。本项目独立实现这些功能。
