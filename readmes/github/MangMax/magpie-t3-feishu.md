# Magpie T3 飞书桥（实验版）

把 **飞书机器人私聊 → 独立或已有 T3 Code 项目会话 → 文字回复** 接起来。复用 Magpie 已登录的 T3 MCP，不修改 T3、不拷贝 OAuth token、不需要公网回调服务器。

> 当前为 0.2 产品化试验版。基础文字消息链路已有用户反馈接通；新增扫码、工作区创建仍需真实环境验证。微信等其他平台不在本版支持范围。

## 安装与启动

1. 在 Magpie 插件市场搜索本仓库（GitHub topic `magpie-plugin`），或在插件安装界面输入本仓库 GitHub 地址。没有发布 npm 包，不要安装同名第三方包。
2. 打开插件页面，点击 **开始设置**。Magpie 会重启插件宿主；关闭并重新打开插件页面，再点 **进入配置向导**。
3. Magpie 中先连接并完成 T3 MCP OAuth 登录。填入其**实际服务器名称**，不是 T3 Connect URL。本插件通过 `http://MAGPIE_ADDR/mcp/<server-name>` 代理调用。
4. 创建飞书自建应用并启用机器人；事件订阅选择 **长连接**，添加 `im.message.receive_v1`。开通 `im:message.p2p_msg:readonly`、`im:message:send_as_bot`，发布应用版本并确保本人可用。填写 App ID 和 App Secret。
5. 在「绑定自己」中添加同一飞书应用下的 open_id。新接入优先点击「创建专用工作区（推荐）」：明确确认后，在所连接 T3 环境中创建命名项目、Git 目录与闲置会话，再保存绑定。创建需要 T3 MCP 的 Full Access，插件不会自动提升授权。也可选择已有会话或手填线程 ID；已有绑定绝不自动改动。

   T3 管理项目目录；后续飞书消息复用绑定会话。项目创建结果不确定时，插件会保留请求并核验，不盲目再次创建。
6. 勾选启用并保存。在状态中确认 `channelConnection` 已连接，再给机器人发一条私聊文字。回复是**轮次结束后分段发送**，不是逐 token 流式。

默认本地服务端口 18991。如冲突，在 Magpie 插件 Options 中修改 `port` 并重新打开页面。Magpie 页面服务代理用于浏览器模式；桌面页面回退到本机 loopback。远程桌面/Docker 的跨机器页面访问未测试。

## 权限和安全边界

- 默认关闭；没有白名单不能启用。只接收私聊文字、明确 user sender；拒绝群聊、机器人消息、附件与超长输入。
- 白名单用户的文字会交给 T3 执行，具有该 T3 线程允许的能力。**只绑定可信本人账户与专用线程**，不要把不可信群消息中转进去。
- 不批准权限弹窗、不代答执行许可、不提供任意 MCP 工具调用；审批、错误细节和完整长回复回 T3 查看。
- 本机控制服务仅绑定 `127.0.0.1`；所有配置和状态 API 必须有随机 Bearer token。页面使用 URL fragment 传入后清除，不放 query，也不使用 Cookie。不要分享这个控制密钥。
- App Secret 只提交本机后端，状态 API 不回显。配置/队列文件位于 `${MAGPIE_CONFIG_DIR}/t3-feishu-private`，未设置时 `~/.config/magpie/t3-feishu-private`；目录 0700、文件 0600（Windows 权限语义不同）。**这是受文件权限保护的明文存储，不是系统钥匙串加密**。队列包含尚待提交的消息和待投递回复，请保护本机账户与备份。
- T3 OAuth 由 Magpie 管理，本插件不读取其凭据。不要给本插件 T3 Connect 密钥。
- 没有安装独立系统服务或本地定时任务，服务活在 Magpie 插件 Bun 宿主。宿主退出即停止；宿主可能按需加载，打开插件页面/调用状态工具触发后才能接收消息。重启后恢复已保存工作。

## 重试与限制

- 飞书消息 ID 去重；入站先持久化，T3 使用稳定 `clientRequestId` + `mode: queue`。超时使用同一个请求 ID，不另开一轮。
- 固定 `runId` 等待与过滤回复，先记录本轮前读取位置，再分页读取，避免回发历史或其他轮次内容。旧版 T3 如果默认从最早消息返回，可能需要扫描较多历史；仍只发送匹配本轮 ID 的回复。
- 飞书发送前保存意图并记录成功 message ID。发送超时/重启导致结果不明确时进入 `blocked`，**不盲目重发**；在 T3 查看回复。本版没有自动清理或人工重放按钮。
- 只转发本插件提交轮次的文字回复，不镜像用户在 T3 UI 额外发起的所有轮次。T3 子任务/后台任务后续输出可能需要回原界面查看。
- 遇到超过 MCP 单项读取窗口的回复，暂停投递并在控制台标明，不把截断结果当完整答案。
- 同一线程串行，工具调用顺序执行。当 T3 和 Magpie 路由支持 MCP Events 时，插件自动在现有本机代理上订阅已绑定线程的 `thread.run_settled` 推送，无需开放端口、配置公网 webhook 或复制 OAuth 凭据。
- 事件只唤醒对应请求的确认流程。不转发事件载荷，不处理别的 T3 run；仍由 `t3_thread_wait` 确认终态，并按原绑定回读和发送。正常连接时每 30 秒兜底；不支持或断开时恢复每 3 秒检查并自动重连。控制台接口的 `diagnostics.t3Events` 区分 `stream` 和 `polling`。
- 24 小时以前的重放入站忽略；正常去重/已完成记录保留约 48 小时。机器人离线期间事件能否补发取决于飞书，不能保证离线消息必达。
- 修改机器人/MCP 服务器/白名单后，不符合新绑定的旧待办保持搁置，不投递到新身份。
- 不支持图片、文件、群聊、语音、卡片交互、自动创建线程。不要把普通“同意”当作 T3 权限批准。

## 架构与后续平台

`src/channels/feishu.mjs` 是首个独立渠道 adapter，负责官方 SDK 长连接、身份/私聊校验、归一化消息和发送回执。`src/bridge.mjs` 处理绑定、持久化队列、T3 轮次与投递状态。后续渠道可以实现 `start(onMessage) / send(chatId,text,idempotencyKey) / stop()`，但必须各自核实身份认证、平台许可和可靠性，不能直接套用飞书的用户 ID。

结构参考 [DSH-IM](https://github.com/xmanrui/dsh-im) 的 channel adapter、会话串行队列、deferred delivery 分层思路；没有复制其代码或引入 DeepSeek Harness 依赖。也参考 [WorkBuddy Tasks](https://github.com/jichie/magpie-workbuddy-tasks) 与 [RSSHub](https://github.com/DIYgod/RSSHub) 的 Magpie 插件入口/页面服务模式。本版不用脱离宿主的 daemon。

上游接口依据：
- [Magpie MCP proxy](https://github.com/yetone/magpie/blob/main/internal/gateway/mcp.go)
- [T3 external agents](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md)
- [T3 MCP contracts](https://github.com/pingdotgg/t3code/blob/main/packages/contracts/src/orchestratorMcp.ts)
- [Feishu Node SDK](https://github.com/larksuite/node-sdk)

## 开发验证

```sh
npm ci --ignore-scripts
npm test
npm run check
```

测试覆盖白名单、过期事件、入站重复、稳定请求键、固定轮次、未知投递停重发、磁盘失败停机、私密文件权限、Origin/Host/Bearer、Unicode header 和异常 URL。测试不使用真实凭据，不向 IM 发消息。

### Magpie 界面适配

入口页与设置页使用 Magpie 官方页面主题变量，跟随宿主的深浅色和自定义颜色；设置页在服务跳转后仍接收宿主实时主题更新。布局支持窄窗口，用户/线程绑定使用独立表单行，运行状态默认展示连接、待处理和完成数，原始 JSON 收纳在诊断详情中。

- 刷新状态不会覆盖未保存的表单；保存期间禁用重复操作。
- 已保存的 App Secret 不回显，留空保留；保存成功后清空输入框。
- 配置读取失败时不允许用空表单覆盖现有配置；保存超时需要重新打开页面核对，不自动重发。
- 独立打开服务页时使用系统配色回退；正常使用请从 Magpie 插件页打开以获取密钥及宿主主题。

### 首次使用引导

按 Oil UI 设计 Skill 的渐进披露原则重整为四步：连接 T3 → 配置飞书 → 绑定自己 → 开始使用。Oil UI 是设计方法，不是新增的运行时组件依赖。参考 LobeHub 飞书渠道文档的凭证、外部平台操作和实测分层方式，保留本插件的白名单边界。

每一步给出字段来源和外部操作；仅做本地格式检查，不把保存成功或飞书连接冒称为 T3 验证成功。已有启用配置直接显示操作说明和状态。高级环境 ID 与诊断默认折叠，不用原始 JSON 作为主界面。UI 不会自动发送测试消息。

## 0.2 产品化接入

- **飞书扫码创建**：使用飞书官方 Node SDK 的设备授权流程。点击并确认后显示本地生成的二维码，用户在飞书官方页面确认创建新应用及私聊权限。凭据只保存在本机，页面不会收到 App Secret。取消或过期不会自动启用桥接。扫码成功只暂存凭据，用户再次明确点击“使用此机器人”后才保存、暂停并替换已有应用；旧应用不会被删除，旧绑定会清空，因为 open_id 不跨应用通用。注册成功不等于权限发布/事件订阅与消息往返已验证，租户可能仍需管理员审批。
- **MCP 发现**：只读本机 Magpie 的 `library.json`，只向页面提供服务名称、传输类型，不转发 URL、headers、env、OAuth 或密钥。无法发现时可继续手填服务名称。选择后通过 Magpie 已授权的 MCP 代理读取 T3 会话，分页加载，不获取会话正文。
- **专用会话**：可选择现有会话，或明确确认创建命名项目和闲置会话，不会启动模型。创建项目需要 Full Access；插件不会自动扩大权限。创建意图与回执在本机保存，不确定时核验项目，禁止盲目重复创建；较旧 T3 版本可手动选择会话。
- **真实统计**：从本版本启用后接收的任务开始累计，不虚构历史。按北京时间保留 90 天聚合趋势和自启用以来总计；不保存额外消息正文、用户或会话分析维度。回复投递成功与 T3 运行成功分别统计，阻塞不是模型失败，重试次数不是任务数。耗时为接收至回复投递完成的总耗时，不是模型推理时延。无 token 或费用统计。

### 验证边界

单元测试与模拟接口检查不等于真实租户授权、Magpie WebView 或飞书/T3 全链路测试。扫码需你在官方页面操作；首次接入完成后，请向机器人私聊发送一条无敏感信息的测试消息，并核对绑定的 T3 会话与飞书回复。

### 图标

插件在 Magpie 插件列表和侧栏页面使用随包内置的飞书 / Lark SVG，不请求外部图片。图标来源与许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

新建的 T3 命名项目使用蓝色「飞」字标，而不是飞书品牌 SVG。T3 的项目图标接口不直接接收 SVG；插件不会修改 Scratch 共享的「No project」图标，也不会假装已设置官方 Logo。
