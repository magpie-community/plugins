<p align="center"><img src="assets/logo.png" width="120" alt="magpie-AWS-Quick-bridge"></p>

# magpie-aws-quick

<p align="center">
  上游作者：<a href="https://github.com/DaBinBinah">DaBinBinah</a> ·
  <a href="https://x.com/yedabinbinah">X / Twitter @yedabinbinah</a> ·
  <a href="https://www.npmjs.com/package/magpie-aws-quick-bridge">上游 npm（非本版）</a>
</p>

基于 [DaBinBinah/magpie-AWS-Quick-bridge](https://github.com/DaBinBinah/magpie-AWS-Quick-bridge) **v0.3.21** 的二开版，优先服务 **Agent2API 和 Magpie 的个人账号**。保留上游 OAuth、线程、附件和本地网关实现，融合其他参考项目的安全退避与兼容经验。协议为 **GPL-3.0-only**，完整来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本版主要改进：多轮线程映射落盘到插件工作目录（单活跃插件宿主重启/热更新恢复，删除墓碑合并），插件热更新/重启后仍可续接；同一会话跨模型/提供商产生的中间 assistant/tool 消息也能续接（加续接说明并按规范化 assistant 指纹校验历史，无明确会话 ID 不跨模型续接，同前缀多分支按指纹选对线程）；新线程或续接线程的长历史/跨模型增量都压成一条普通上下文消息（保留续接说明、最新有效交付摘要、工具结果开头与最新用户消息，不再使用 `fragment/STORED-N/Say nothing` 协议），超大最新工具结果分段及分段/too_large 降级都保留当前任务/限制/工具名与文件路径，新线程或跨模型重放当前工具批次时按普通客户端上下文输出 `[Client tool output from my application - already executed on my machine]` 重写（不再把 `Assistant tool call`/`Tool result` 伪历史塞进 user 正文），按“客户端输出标签/调用元数据 → 最新用户任务 → 输出正文”自然顺序排列、需要分段时最终 `JOIN_NOTE` 只续接候选尾部且不重复上下文，去掉协议包装与工具提醒后拼接即可逐字还原；能单帧时先丢弃可省略旧摘要再分段（不额外裁系统指令，必要先用完整分片）；并行工具批次从原始消息结构化、按 `call_id` 一对一原子配对，完整保留内容并与调用路径一一对应（特殊 id、缺失 id 仅在类型/名称唯一匹配时配对，未知/重复/歧义 id 回退；已匹配线程普通并行结果/空白尾随不改写；默认 split 不截断/删除当前并行结果，超容量显式报错；普通请求保留原始参数，确需分段才摘要长参数），超长工具参数优先生成完整 JSON 摘要并保留 path/file/cwd/嵌套 options.path/对象数组中的 files[].path 等定位字段（无法完整传输则显式报 `context_length_exceeded`，默认 `split` 下包括续接线程的单条超大工具结果；显式 `trim` 或异常降级只会裁剪旧历史/工具结果并始终保留最新用户任务，粘贴以 `Tool result`/`Function result` 开头的用户正文、尾部空白用户消息均不改变任务/批次分类，仅新增空白消息的续接请求（无论是否匹配旧线程，包括匹配到较早 Quick 线程且中间存在其他模型已完成对话、`stateful:false`/无映射）直接 400 且不重放旧任务，明确以 assistant 结尾的重新生成请求与有效工具结果后追加空白仍正常处理，放不下也显式报错），纯空白回复不提交或保留线程并按单次 502 错误处理，超长用户任务可与工具结果跨分片完整拼接，本地构造失败只释放线程占用、保留已匹配线程映射，压缩重放被拒答时按实际最终发送内容（逐帧含正文、提醒与系统提示）字节数严格更短才换更短上下文重试一次（试算复用已解析消息/已上传附件；所有换线程重试/回退发送前预构造并核对上传失败与首轮成功附件多重集合（重名文件名持续去重直到唯一；附件按原始内容块顺序结构化序列化文本分片与附件（位置、类型、文件名、带标签的内联摘要或远程 URL 字符串）参与线程消息指纹，伪 `[image]` 文本/分片折叠/分隔符碰撞不再命中旧线程，非字符串 URL 安全占位，远程 URL 仅识别字符串变化，旧版本线程缓存因编码变更自然失配并新建重放；附件类型按 MIME 决定（含 file 块/远程文件/Codex input_file 的图片与 PDF/文本），首次上传失败（含已匹配线程，不当作死线程重试；绑定状态通知下沉到 qbs.upload 的最终绑定 RPC 前，DLP 仅在明确字符串成功终态后才绑定（字段存在性/别名冲突/显式 null/非法 JSON/业务 error/超时/持续失败/取消均拒绝且不触发 onBind；已知状态限定、PENDING BLOCK 立即拒绝、COMPLETED 须显式 ALLOW/WARN、SKIPPED/NOT_APPLICABLE 可省略策略或 ALLOW/WARN 但显式空策略仅 PENDING 允许，未知状态拒绝；网络/5xx 瞬时失败有界可取消重试且任意失败耗尽（含后续 PENDING）保留最后请求错误，纯 PENDING 才报未完成，401/403、其他 4xx 与独立 AbortError 直接传播；拒答重试准备首尾、抛重试前及 catch 首步传播任意合法原始取消原因，独立 AbortError 不被包装且不误入死线程重试，call 在 fetch/text 拒绝路径与正文读取后优先保留外部取消 reason、正文读取失败不覆盖已知 HTTP 状态），upstream turn_aborted（kind=aborted）与独立 AbortError 统一不进入分片回退/自动追问保留首答/死线程换线程重试；unwrap 逐层校验包装形状（外层 body+eventResponse、逆向/重复包装、inner/body 嵌套包装标记均拒绝）与各层业务 error/status/statusCode（冲突/非法/缺失 api_response 状态/显式 null 包装均拒绝）并要求合法 2xx，上传 attachmentId 与绑定/文件项的非 null 业务 error/缺失 path/malformed files 容器均拒绝，绑定响应边界额外拒绝重复 body/包装键并校验顶层与 files[0] 的 status/statusCode 为合法 2xx（不施加到其他业务接口），外部取消与单次请求内部超时合并；首个失败立即停止不再绑定后续文件，已成功/可能绑定后又在后续上传或本地拟合失败则隔离删除被污染线程映射）或超过 10 个附件（下载前统一按规范化 role 统计内联+远程 URL，legacy attach 派生文件也计入）在发送/提交前显式拒绝，不发送占位标记；Base64 正文集中校验（无效字符/纯空白/非法长度/错误 padding 如 A=、A==、YQ=、QUJDA=、QUJD== 均视为无内联），无效 file_data 与 file_url 并存时按有效内联优先否则远程 URL 统一判定并参与指纹，零字节下载按失败处理；禁用上传/Gateway 下有有效内联时不再渲染备用 URL，file_url 渲染/计数/指纹统一 ^https?:// 判定，Responses input_file 同时保留 file_data 与 file_url；普通远程下载失败仍降级为文字，独立 AbortError/外部取消不降级为 URL；具名远程文件仍保留文件名+地址；远程显式字符串文件名 trim 后保留且不做 URI 解码，缺失/对象/空白文件名回退 URL 最后一段解码名，与渲染/指纹一致；上传失败为独立 attachment 类别返回 502，不因文件名触发 429；上传返回的文件名/类型必须与正文标记所用元数据一致；附件记录按每次上传保留（不再按 path+name 去重掩盖同名重传），提交前校验附件记录形状（trim 后非空 name/path 字符串、derived boolean），附件来源随线程持久化并记录 `attachmentOriginsComplete`（校验有效哈希/source 位置/kind/auto、来源唯一及附件/来源名称多重集合一致；冲突重复来源/非数组或异常字段旧缓存/合并截断均持久化 false 且不崩溃，Quick read_file 事件读取异常附件缓存也不 502；仅显式 derived 且无多余 sources 的 legacy attach 文件豁免，用户命名 context_*.txt 不豁免），旧映射在正常续接合并后仍受保护，按原始消息/内容块位置与当前轮哈希核对，历史同内容附件不能替代当前项；用户命名附件严格 name+contentSha256，自动命名附件重放重新编号时可在同一来源按 contentSha256 匹配），附件绑定实际线程；本地 too_large 不换线程重发；长 pending assistant 正文与全部并行调用按原始消息索引归属并在 split/trim/坏回执降级时整体保留（含无调用末轮 assistant 与无用户场景），放不下显式报错而不是只发用户任务或截断正文；trim 工具结果裁剪直接由成功上传的附件元数据生成标记，方括号文件名不再截断），所有分支（含工具结果、压缩调用参数候选与 clientOutput）统一先试摘要阶梯且每个压缩参数变体先保留完整旧答案（按原始消息索引恢复被初裁到 3500 字的最近答案、客户端输出改写同步元数据、replayShort 不恢复，初始压缩/摘要阶梯/fits(lastBlock)/splitBatch/尾部所有候选统一以原始块索引为身份排除最新任务与当前工具批次（当前 assistant 仅在实际含匹配当前结果的调用时才归入当前批次；孤立 tool/function 结果前的内容型 assistant 仍按旧答案计算摘要说明），按索引判断旧对话块是否保留/缩短/遗漏（保留但缩短的旧用户/旧答案、保留旧答案但省略旧用户、遗漏旧工具/函数结果均带说明；同文当前用户不能冒充旧历史、同文当前结果不能抵消旧结果；旧历史全部删除不带说明），不再按渲染字符串计数或局部规则；meta 不完整时回退已有说明）再缩短、失败试算后恢复 blocks，`fits(lastBlock)` 二次裁剪按实际缩短补说明（含转 splitBatch 的未知 ID 工具结果；放不下则删摘要）；`COMPACT_NOTE` 在所有候选路径统一依据原始块索引实际保留/缩短/省略的旧历史判断，跨模型续接同时缩短摘要时与 CONTINUATION_NOTE 并存；工具结果名称按前序调用解析（连续后缀/克隆按槽位、连续对齐的原始消息索引优先于正文形状（远程附件下载改变内容也不偏移）、已定位前序消息（含无调用历史的孤立/函数结果）建立单调扫描下界、重复/引用/克隆混合统一登记已用位置、非连续子集优先精确对象引用（乱序引用按真实位置取名且不回退下界）再按下界后内容扫描，同轮缺名或无法定位留空，不借用旧/最后一次调用名），跨轮复用 call_id 不串名；跨模型角色判断统一规范化大小写/空白；无 ID 无名称的唯一配对结果按实际头部改写客户端输出；lone user 元数据与附件来源位置一致，无效文本块按实际渲染归一化；摘要/裁剪辅助函数、fileName 截断、工具描述截断、HTTP 诊断正文、会话 ID、Gateway 会话 ID、Responses 自定义工具 grammar 描述、OAuth HTTP 诊断正文与 reasoning 续写尾部均保持代理对 Unicode 边界；reasoning 续写按实际帧字节与 max_frame_bytes 选择 Unicode 安全尾部（覆盖 3500 边界与 3000 字节预算端到端回归），提示本身放不下或自动 follow-up 超限显式报错；所有失败重提交、reasoning 续写与自动追问共享每请求一次额外上游尝试预算，流式空白回复按 502 错误处理；单条超长消息（含最新工具结果）仍优先完整分段（最多 10 段），不再把整段对话当附件上传（保留 `long_context:"attach"` 兼容开关）；分段回执校验 `PART-n-OK`；默认用 JSON `need_tool` 代码块调用客户端工具，只把整条回复就是独立 JSON 调用块当作工具调用，正文里的格式示例、数组/混合数组示例保留为文字；新线程重放历史时用高置信度 `refusesHistory()` 剔除历史 assistant 客户端工具机制拒答，保留用户指令、真实工具结果及带工作成果/计划的历史回答；发送前只剥离系统指令里结构完整的技能清单变更通知，保留 `AGENTS.md`/instructions diff、用户原文与有效规则；续接线程拒答用开头 320 字符统一探测并仅在可换线程/可重放重试时启用缓存，整个请求最多一次额外重试（含旧线程失效回退）；移除 OpenCode 2 的 `# Your Model` 等客户端身份块；默认总请求超时 **1h**、读空闲 **2m**、单账号并发 **2**、刷新单飞、审核拒绝不重发、凭据请求目的域名校验与禁止重定向。上游只有明确完成事件才算成功，部分输出后的断流/读空闲/异常关闭不会提交线程，新的正文/思考/工具活动会取消候选完成且未完成 chunked frame 禁止成功，普通 message_complete 后的正常关闭/短读空闲按完成结算；Gateway 明确会话头优先于 metadata.user_id/prompt_cache_key，空会话头不遮蔽 prompt_cache_key，续期绑定原请求账户版本、切换账户/退出不会用另一账户重放或覆盖；超长会话 ID 用完整原值哈希并与同名短 ID 命名空间隔离；Anthropic 同一消息的 tool_result 与补充文字作为当前批次但保留独立 user 指令（标记经远程附件克隆保留，保护判定不依赖配对成功），后续批次/trim/匹配线程 fresh 无 assistant/错配 ID 均不丢；损坏 chunked frame、迟到活动后的超时停止、账户版本切换/退出回退与强制读盘、无文件 dirty 有界也已覆盖；分片首发未发送失败 release 原线程不降级、工具参数摘要 null-prototype 防原型污染、连续 flagged user 不静默丢 64KB 最新任务；账户文件每次直接读盘并在宿主续期前后校验版本、已完成分片不可重放、损坏外层帧显式失败、极限裁剪保留可辨认结果或显式 `too_large`、`tool_follow_up` 纳入消息指纹；旧宿主续期等待者独立校验与失败重试版本、损坏帧 `corrupt` 分类不续写/不重试并保留停止、Anthropic 原任务与补充双保护、严格 UTF-8/CBOR 尾随校验、分片非生产性事件恢复候选完成、异长结果最低预算共享增量、空白填充正文可辨认；旧宿主快照隔离/轮换凭据保留、分片候选撤销与未完成分片统一 corrupt、多批纯结果与 pending assistant 原任务保护、UTF-8 字节最小裁剪、事件载荷预校验与严格 Base64；同消息终止后完整校验、残片超时/失败统一 corrupt、当前任务边界多补充保护、真深快照与 JSON 语义规范版本、码点字节最小裁剪、顶层分片兼容与线性严格 Base64；外层 exception 保留前序残片判断、批处理异常统一 corrupt、原生 JSON 语义版本/深快照、按序列化字节选择完整或缩短结果；根账户 JSON 校验、OAuth 单飞不可变快照、附件标记同文字面量保留、同包有效前缀顺序处理；动态 type getter 快照校验、所有外层解码错误保留前序帧、OAuth 刷新字段严格类型与按持久化快照单飞；Gateway CBOR 仅文本键且拒绝重复键、重复事件头拒绝、宿主 getter/快照异常固定 502；CBOR 键原始类型与 BOM 校验、事件头类型校验、重复 JSON 控制字段拒绝；QBS 响应重复键拒绝、CBOR 值 tag 拒绝、私有账户失效/过期标记与持久化 getter 异常隔离；真实 HTTP 错误私有标记、非 OAuth 刷新异常固定 502、OAuth fetch 拒绝统一包装防止跨入口伪过期；opencode2 适配器请求级读写连接绑定、版本化保存与完整账户指纹/缓存归属校验；旧工具批次重放去除 Assistant/Tool 伪造标签；匹配后未发送且未绑定附件时取消/握手拒绝仅释放线程，busy 线程持久化防止崩溃后复用；FrameTooLarge 已有可见输出后不重试；流式未开流失败保留取消监听供外层回退使用。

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
- Amazon Quick 每条消息最多 64 KB：工具很多、提示词很长时会自动压缩工具说明和系统提示词；新线程或跨模型续接线程的长历史增量会压成一条普通上下文消息（保留续接说明、上一轮有效交付摘要、工具结果开头和最新用户消息），单条超长消息才分段发送；只有图片、PDF 和用户发的文件才转为附件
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

运行回归：`bun run test`（普通 `bun test`，当前 509 项、7 个文件）。本次快照在 Windows Bun 1.4.2 上本地模拟服务全部通过；232 真实账号受控验收结果与未验证项见部署状态文档。Windows CC Switch 长链接仅验证了原生 argv，尚未实际唤起或导入。历史基线复核见 [docs/AUDIT.md](docs/AUDIT.md)（2026-12-22，仅历史记录，不代表当前 0.5.23 验收），当前版本变更见 [CHANGELOG.md](CHANGELOG.md) 与部署状态文档；全部选项见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)，安全边界见 [SECURITY.md](SECURITY.md)。

## 找我

普通问题提交到 [本仓库 issue](https://github.com/yue357224084/magpie-aws-quick/issues)。请先去掉账号、令牌、授权码及请求中的私密内容。

## License

[GNU General Public License v3.0](LICENSE)。

这个项目（`index.mjs`、`plugin/`、`gateway/`、`bin/`、`test/`）© 2026 DaBinBinah。

本版修改 © 2026 yue357224084，沿用 GPL-3.0-only。

`opencode2.mjs` 基于 [magpie-community/plugins](https://github.com/magpie-community/plugins) 提供的 OpenCode 2.x 适配器（MIT 许可证，见 [LICENSES/opencode2-MIT.txt](LICENSES/opencode2-MIT.txt)）；本 fork 额外修复了并发切号时续期凭据保存归属与完整账户版本指纹（不再与社区上游副本逐字节一致）。
