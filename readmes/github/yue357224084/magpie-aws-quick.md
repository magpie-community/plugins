<p align="center"><img src="assets/logo.png" width="120" alt="magpie-AWS-Quick-bridge"></p>

# magpie-aws-quick

<p align="center">
  上游作者：<a href="https://github.com/DaBinBinah">DaBinBinah</a> ·
  <a href="https://x.com/yedabinbinah">X / Twitter @yedabinbinah</a> ·
  <a href="https://www.npmjs.com/package/magpie-aws-quick-bridge">上游 npm（非本版）</a>
</p>

基于 [DaBinBinah/magpie-AWS-Quick-bridge](https://github.com/DaBinBinah/magpie-AWS-Quick-bridge) **v0.3.21** 的二开版，优先服务 **Agent2API 和 Magpie 的个人账号**。保留上游 OAuth、线程、附件和本地网关实现，融合其他参考项目的安全退避与兼容经验。协议为 **GPL-3.0-only**，完整来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本版主要改进：锁定 chat agent 的线程在原始工具定义未变化时复用首轮已保存的完整指令与工具说明档位（到期刷新重发同档，完整 full/json 能放下时优先升级），避免大工具定义导致工具结果续轮 400；仅固定指令/工具说明本身超出 64 KB 帧时返回 400 `invalid_request_error` 而非会触发客户端无效自动压缩的 `context_length_exceeded`。多轮线程映射落盘到插件工作目录（单活跃插件宿主重启/热更新恢复，删除墓碑合并），插件热更新/重启后仍可续接；同一会话跨模型/提供商产生的中间 assistant/tool 消息也能续接（加续接说明并按规范化 assistant 指纹校验历史，无明确会话 ID 不跨模型续接，同前缀多分支按指纹选对线程）；新线程或续接线程的长历史/跨模型增量都压成一条普通上下文消息（保留续接说明、最新有效交付摘要、工具结果开头与最新用户消息，不再使用 `fragment/STORED-N/Say nothing` 协议），超大最新工具结果分段及分段/too_large 降级都保留当前任务/限制/工具名与文件路径，新线程或跨模型重放当前工具批次时按普通客户端上下文输出 `[Client tool output from my application - already executed on my machine]` 重写（不再把 `Assistant tool call`/`Tool result` 伪历史塞进 user 正文），按“客户端输出标签/调用元数据 → 最新用户任务 → 输出正文”自然顺序排列、需要分段时最终 `JOIN_NOTE` 只续接候选尾部且不重复上下文，去掉协议包装与工具提醒后拼接即可逐字还原；能单帧时先丢弃可省略旧摘要再分段（不额外裁系统指令，必要先用完整分片）；并行工具批次从原始消息结构化、按 `call_id` 一对一原子配对，完整保留内容并与调用路径一一对应（特殊 id、缺失 id 仅在类型/名称唯一匹配时配对，未知/重复/歧义 id 回退；已匹配线程普通并行结果/空白尾随不改写；默认 split 不截断/删除当前并行结果，超容量显式报错；普通请求保留原始参数，确需分段才摘要长参数），超长工具参数优先生成完整 JSON 摘要并保留 path/file/cwd/嵌套 options.path/对象数组中的 files[].path 等定位字段（无法完整传输则显式报 `context_length_exceeded`，默认 `split` 下包括续接线程的单条超大工具结果；显式 `trim` 或异常降级只会裁剪旧历史/工具结果并始终保留最新用户任务，粘贴以 `Tool result`/`Function result` 开头的用户正文、尾部空白用户消息均不改变任务/批次分类，仅新增空白消息的续接请求（无论是否匹配旧线程，包括匹配到较早 Quick 线程且中间存在其他模型已完成对话、`stateful:false`/无映射）直接 400 且不重放旧任务，明确以 assistant 结尾的重新生成请求与有效工具结果后追加空白仍正常处理，放不下也显式报错），纯空白回复不提交或保留线程并按单次 502 错误处理，超长用户任务可与工具结果跨分片完整拼接，本地构造失败只释放线程占用、保留已匹配线程映射，压缩重放被拒答时按实际最终发送内容（逐帧含正文、提醒与系统提示）字节数严格更短才换更短上下文重试一次（试算复用已解析消息/已上传附件；所有换线程重试/回退发送前预构造并核对上传失败与首轮成功附件多重集合（重名文件名持续去重直到唯一；附件按原始内容块顺序结构化序列化文本分片与附件（位置、类型、文件名、带标签的内联摘要或远程 URL 字符串）参与线程消息指纹，伪 `[image]` 文本/分片折叠/分隔符碰撞不再命中旧线程，非字符串 URL 安全占位，远程 URL 仅识别字符串变化，旧版本线程缓存因编码变更自然失配并新建重放；附件类型按 MIME 决定（含 file 块/远程文件/Codex input_file 的图片与 PDF/文本），首次上传失败（含已匹配线程，不当作死线程重试；绑定状态通知下沉到 qbs.upload 的最终绑定 RPC 前，DLP 仅在明确字符串成功终态后才绑定（字段存在性/别名冲突/显式 null/非法 JSON/业务 error/超时/持续失败/取消均拒绝且不触发 onBind；已知状态限定、PENDING BLOCK 立即拒绝、COMPLETED 须显式 ALLOW/WARN、SKIPPED/NOT_APPLICABLE 可省略策略或 ALLOW/WARN 但显式空策略仅 PENDING 允许，未知状态拒绝；网络/5xx 瞬时失败有界可取消重试且任意失败耗尽（含后续 PENDING）保留最后请求错误，纯 PENDING 才报未完成，401/403、其他 4xx 与独立 AbortError 直接传播；拒答重试准备首尾、抛重试前及 catch 首步传播任意合法原始取消原因，独立 AbortError 不被包装且不误入死线程重试，call 在 fetch/text 拒绝路径与正文读取后优先保留外部取消 reason、正文读取失败不覆盖已知 HTTP 状态），upstream turn_aborted（kind=aborted）与独立 AbortError 统一不进入分片回退/自动追问保留首答/死线程换线程重试；unwrap 逐层校验包装形状（外层 body+eventResponse、逆向/重复包装、inner/body 嵌套包装标记均拒绝）与各层业务 error/status/statusCode（冲突/非法/缺失 api_response 状态/显式 null 包装均拒绝）并要求合法 2xx，上传 attachmentId 与绑定/文件项的非 null 业务 error/缺失 path/malformed files 容器均拒绝，绑定响应边界额外拒绝重复 body/包装键并校验顶层与 files[0] 的 status/statusCode 为合法 2xx（不施加到其他业务接口），外部取消与单次请求内部超时合并；首个失败立即停止不再绑定后续文件，已成功/可能绑定后又在后续上传或本地拟合失败则隔离删除被污染线程映射）或超过 10 个附件（下载前统一按规范化 role 统计内联+远程 URL，legacy attach 派生文件也计入）在发送/提交前显式拒绝，不发送占位标记；Base64 正文集中校验（无效字符/纯空白/非法长度/错误 padding 如 A=、A==、YQ=、QUJDA=、QUJD== 均视为无内联），无效 file_data 与 file_url 并存时按有效内联优先否则远程 URL 统一判定并参与指纹，零字节下载按失败处理；禁用上传/Gateway 下有有效内联时不再渲染备用 URL，file_url 渲染/计数/指纹统一 ^https?:// 判定，Responses input_file 同时保留 file_data 与 file_url；普通远程下载失败仍降级为文字，独立 AbortError/外部取消不降级为 URL；具名远程文件仍保留文件名+地址；远程显式字符串文件名 trim 后保留且不做 URI 解码，缺失/对象/空白文件名回退 URL 最后一段解码名，与渲染/指纹一致；上传失败为独立 attachment 类别返回 502，不因文件名触发 429；上传返回的文件名/类型必须与正文标记所用元数据一致；附件记录按每次上传保留（不再按 path+name 去重掩盖同名重传），提交前校验附件记录形状（trim 后非空 name/path 字符串、derived boolean），附件来源随线程持久化并记录 `attachmentOriginsComplete`（校验有效哈希/source 位置/kind/auto、来源唯一及附件/来源名称多重集合一致；冲突重复来源/非数组或异常字段旧缓存/合并截断均持久化 false 且不崩溃，Quick read_file 事件读取异常附件缓存也不 502；仅显式 derived 且无多余 sources 的 legacy attach 文件豁免，用户命名 context_*.txt 不豁免），旧映射在正常续接合并后仍受保护，按原始消息/内容块位置与当前轮哈希核对，历史同内容附件不能替代当前项；用户命名附件严格 name+contentSha256，自动命名附件重放重新编号时可在同一来源按 contentSha256 匹配），附件绑定实际线程；本地 too_large 不换线程重发；长 pending assistant 正文与全部并行调用按原始消息索引归属并在 split/trim/坏回执降级时整体保留（含无调用末轮 assistant 与无用户场景），放不下显式报错而不是只发用户任务或截断正文；trim 工具结果裁剪直接由成功上传的附件元数据生成标记，方括号文件名不再截断），所有分支（含工具结果、压缩调用参数候选与 clientOutput）统一先试摘要阶梯且每个压缩参数变体先保留完整旧答案（按原始消息索引恢复被初裁到 3500 字的最近答案、客户端输出改写同步元数据、replayShort 不恢复，初始压缩/摘要阶梯/fits(lastBlock)/splitBatch/尾部所有候选统一以原始块索引为身份排除最新任务与当前工具批次（当前 assistant 仅在实际含匹配当前结果的调用时才归入当前批次；孤立 tool/function 结果前的内容型 assistant 仍按旧答案计算摘要说明），按索引判断旧对话块是否保留/缩短/遗漏（保留但缩短的旧用户/旧答案、保留旧答案但省略旧用户、遗漏旧工具/函数结果均带说明；同文当前用户不能冒充旧历史、同文当前结果不能抵消旧结果；旧历史全部删除不带说明），不再按渲染字符串计数或局部规则；meta 不完整时回退已有说明）再缩短、失败试算后恢复 blocks，`fits(lastBlock)` 二次裁剪按实际缩短补说明（含转 splitBatch 的未知 ID 工具结果；放不下则删摘要）；`COMPACT_NOTE` 在所有候选路径统一依据原始块索引实际保留/缩短/省略的旧历史判断，跨模型续接同时缩短摘要时与 CONTINUATION_NOTE 并存；工具结果名称按前序调用解析（连续后缀/克隆按槽位、连续对齐的原始消息索引优先于正文形状（远程附件下载改变内容也不偏移）、已定位前序消息（含无调用历史的孤立/函数结果）建立单调扫描下界、重复/引用/克隆混合统一登记已用位置、非连续子集优先精确对象引用（乱序引用按真实位置取名且不回退下界）再按下界后内容扫描，同轮缺名或无法定位留空，不借用旧/最后一次调用名），跨轮复用 call_id 不串名；跨模型角色判断统一规范化大小写/空白；无 ID 无名称的唯一配对结果按实际头部改写客户端输出；lone user 元数据与附件来源位置一致，无效文本块按实际渲染归一化；摘要/裁剪辅助函数、fileName 截断、工具描述截断、HTTP 诊断正文、会话 ID、Gateway 会话 ID、Responses 自定义工具 grammar 描述、OAuth HTTP 诊断正文与 reasoning 续写尾部均保持代理对 Unicode 边界；reasoning 续写按实际帧字节与 max_frame_bytes 选择 Unicode 安全尾部（覆盖 3500 边界与 3000 字节预算端到端回归），提示本身放不下或自动 follow-up 超限显式报错；所有失败重提交、reasoning 续写与自动追问共享每请求一次额外上游尝试预算，流式空白回复按 502 错误处理；单条超长消息（含最新工具结果）仍优先完整分段（最多 10 段），不再把整段对话当附件上传（保留 `long_context:"attach"` 兼容开关）；分段回执校验 `PART-n-OK`；默认用 JSON `need_tool` 代码块调用客户端工具，只把整条回复就是独立 JSON 调用块当作工具调用，正文里的格式示例、数组/混合数组示例保留为文字；新线程重放历史时用高置信度 `refusesHistory()` 剔除历史 assistant 客户端工具机制拒答，保留用户指令、真实工具结果及带工作成果/计划的历史回答；发送前只剥离系统指令里结构完整的技能清单变更通知，保留 `AGENTS.md`/instructions diff、用户原文与有效规则；续接线程拒答用开头 320 字符统一探测并仅在可换线程/可重放重试时启用缓存，整个请求最多一次额外重试（含旧线程失效回退）；移除 OpenCode 2 的 `# Your Model` 等客户端身份块；默认总请求超时 **1h**、读空闲 **2m**、单账号并发 **2**、刷新单飞、审核拒绝不重发、凭据请求目的域名校验与禁止重定向。上游只有明确完成事件才算成功，部分输出后的断流/读空闲/异常关闭不会提交线程，新的正文/思考/工具活动会取消候选完成且未完成 chunked frame 禁止成功，普通 message_complete 后的正常关闭/短读空闲按完成结算；Gateway 明确会话头优先于 metadata.user_id/prompt_cache_key，空会话头不遮蔽 prompt_cache_key，续期绑定原请求账户版本、切换账户/退出不会用另一账户重放或覆盖；超长会话 ID 用完整原值哈希并与同名短 ID 命名空间隔离；Anthropic 同一消息的 tool_result 与补充文字作为当前批次但保留独立 user 指令（标记经远程附件克隆保留，保护判定不依赖配对成功），后续批次/trim/匹配线程 fresh 无 assistant/错配 ID 均不丢；损坏 chunked frame、迟到活动后的超时停止、账户版本切换/退出回退与强制读盘、无文件 dirty 有界也已覆盖；分片首发未发送失败 release 原线程不降级、工具参数摘要 null-prototype 防原型污染、连续 flagged user 不静默丢 64KB 最新任务；账户文件每次直接读盘并在宿主续期前后校验版本、已完成分片不可重放、损坏外层帧显式失败、极限裁剪保留可辨认结果或显式 `too_large`、`tool_follow_up` 纳入消息指纹；旧宿主续期等待者独立校验与失败重试版本、损坏帧 `corrupt` 分类不续写/不重试并保留停止、Anthropic 原任务与补充双保护、严格 UTF-8/CBOR 尾随校验、分片非生产性事件恢复候选完成、异长结果最低预算共享增量、空白填充正文可辨认；旧宿主快照隔离/轮换凭据保留、分片候选撤销与未完成分片统一 corrupt、多批纯结果与 pending assistant 原任务保护、UTF-8 字节最小裁剪、事件载荷预校验与严格 Base64；同消息终止后完整校验、残片超时/失败统一 corrupt、当前任务边界多补充保护、真深快照与 JSON 语义规范版本、码点字节最小裁剪、顶层分片兼容与线性严格 Base64；外层 exception 保留前序残片判断、批处理异常统一 corrupt、原生 JSON 语义版本/深快照、按序列化字节选择完整或缩短结果；根账户 JSON 校验、OAuth 单飞不可变快照、附件标记同文字面量保留、同包有效前缀顺序处理；动态 type getter 快照校验、所有外层解码错误保留前序帧、OAuth 刷新字段严格类型与按持久化快照单飞；Gateway CBOR 仅文本键且拒绝重复键、重复事件头拒绝、宿主 getter/快照异常固定 502；CBOR 键原始类型与 BOM 校验、事件头类型校验、重复 JSON 控制字段拒绝；QBS 响应重复键拒绝、CBOR 值 tag 拒绝、私有账户失效/过期标记与持久化 getter 异常隔离；真实 HTTP 错误私有标记、非 OAuth 刷新异常固定 502、OAuth fetch 拒绝统一包装防止跨入口伪过期；opencode2 适配器请求级读写连接绑定、版本化保存与完整账户指纹/缓存归属校验；旧工具批次重放去除 Assistant/Tool 伪造标签；匹配后未发送且未绑定附件时取消/握手拒绝仅释放线程，busy 线程持久化防止崩溃后复用；FrameTooLarge 已有可见输出后不重试；流式未开流失败保留取消监听供外层回退使用。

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

**让模型更听客户端工具协议（默认自动）：** 添加账号成功时插件会在后台准备一个名为 `Magpie Bridge` 的自定义 chat agent：列表里没有同名已发布 agent 时后台让默认 Quick agent 创建并发布，创建后以创建前后的 `get_chat_agents` 列表差异确认新出现、同名、已发布且 ARN 所属 AWS 账号与登录身份一致，同时必须与 builder 回复中明确 `状态=created` 的 ARN 一致（模型回复单独不作为凭据；`状态=existing` 或 ARN 不匹配不接受）；已有同名已发布 agent 无法核实具体 actor 归属时不会自动认领，也不会重复触发创建（可用显式 `chat_agent_id` 或已保存缓存；无持久化宿主重启后如同名已发布 agent 已存在但无法核验归属，可能需要显式映射）。把 id 绑定到该账号（保存在线程存储同目录的 `chat-agents.json`。此文件名保留给 Agent 缓存，即使关闭自动准备也不能用作 `thread_store_path`。路径冲突会阻止插件初始化；如旧文件保存的是线程，请先备份并确认内容，手动迁移到 `threads.json` 等其他路径后更新配置。插件不会自动迁移或覆盖格式不符的文件。持久条目按规范化端点作用域命名空间保存并在读取时校验 Agent ARN 与所属 AWS 账号；宿主未提供线程存储路径时仅保留在当前进程内存，重启后需再次登录才能重新准备；登录结果不写入 `chatAgentId`）。自动缓存和去重只认经过校验、账号一致的 `user/...` 资源 actor ARN 作为稳定身份（agent 等非用户资源 ARN 不算身份；用户资料、Gateway 补查/发现账号与两个 JWT 的全部身份别名（含 `actorArn` 驼峰别名）分别校验（含 ARN 形式 `sub`，显式 null/非字符串身份别名与持久化非法字段含 email/awsAccountId/actorArn、非 `user/...` 形状或 Quick 畸形账号段拒绝，普通非 ARN 字符串 subject 兼容；非 Quick 兼容 `user/...` 形状仅保留兼容资格而不具备可信缓存或自动准备资格），来源之间或别名之间冲突（含邮箱别名冲突与非字符串 `preferred_username`）、非法类型或非 12 位字符串账号使自动身份无效；存量账号在 loader/可信键校验及续期入口都对照自身 JWT 声明（旧 actor/账号/邮箱字段缺失时以旧 JWT 证据作为续期约束，旧 JWT-only 邮箱重申同 actor 也不允许换邮箱），矛盾时拒绝续期且不复用自动缓存或线程；缺独立账号字段时用可信 actor 所属账号作为有效账号；仅 JWT 邮箱与可信 actor 账号也可命中显式映射；Gateway 不透明令牌续期在旧邮箱约束存在时补查 `currentUser`；线程键与自动 Agent 缓存键绑定按实际拨号方式规范化的聊天端点（协议/主机小写，保留 wsHost 路径/查询大小写与尾斜杠语义、wsPath 实际值/异常类型区分、provider 与传输层统一 trim/lower 并安全处理非字符串，缺省与空白 provider 区分，异常 provider/非字符串凭据字段在占用线程/续期/刷新入口前拒绝）与端点作用域，Gateway 匹配线程前解析有效 cell 并纳入作用域，握手拒绝且无帧发送时回退租户会按租户作用域重新选线程并完整重放（无论是否显式切换，回退都保留原线程完整历史/系统/附件严格重放约束；线程提交记录历史完整性标记，严格重放不会复用曾过滤/压缩/裁剪历史的线程；SSE 已发响应头时在同一流内接管租户结果且不重复 role chunk（内部 `omitRole` 流在无可见输出前不启动 header_wait 以便延迟失败仍可重试；外层等待拒答重试期间保留自己的发头定时器；流式请求在 loader 解析出流式请求后、异步读取或续期账号之前即启动请求级 header_wait 定时器，覆盖账号读取/续期、cell 发现、Gateway 回退、死线程重试与重传上传；等待期内的取消立即结束请求（`off` 与非流式同样响应，已发头则关闭该流），不再等待无法中断的宿主账号读取，取消的请求不会自行发起续期（已在进行的共享续期仍完成并保存轮换凭据）；提前发出的 role 帧与后续帧共用同一 completion id/created/model，已发头后沿同一响应流接管结果并保持外部取消监听直至流结束，Gateway 回退递归保留原 turnIdentity（单流 completion id/created/model 一致），保留取消/提前失败/off 语义）；租户线程失效后的外层换新线程重试也保留严格重放与 `omitRole`；严格重放保留完整历史和调用方系统指令。`trim` 和 `attach` 也会按实际帧大小逐档尝试工具定义（从完整 JSON 到精简签名、仅工具名），能单帧发送时不会裁剪历史或转为附件；线程已保存完整指令（任意工具档）时次轮不得被裁剪覆盖，`trim` 先去重级联，失败再从同一快照逐档完整重发（每档先按旧到新逐个删除可选历史，删至刚好容纳即停并同步裁剪 meta，完整保留当前工具参数与全部结果；去重帧与全部完整档都失败后才允许压缩当前批次）；完整档全部失败且未锁定、未到期、未保存完整指令时，按实际保留正文的序列化预算逐档搜索裁剪 system（每个允许工具档位都试最短 system 与有损批次，最短候选按真实序列化帧比较；可选历史按旧到新二分删除，先排除空正文即超限的档位并合并无工具等价档位；AIDP 与 Gateway 均对正文与 custom_prompt UTF-8 字节已超限的候选直接按下界跳过编码，无 required 有损分支同样二分定位并直接裁剪超限末块；超长工具结果缓存解析与 JSON 转义字节前缀表以 O(1) 探测裁剪成本，默认 split 合并等价档位、按空分片/末帧开销与 JSON 转义内容字节先做总容量上界拒绝（原始字节预筛，转义成本惰性缓存），容量内用逐码点字节成本与空帧预算探测切点后再逐帧真实验帧、仅在 4 片容量内保留 max=4 精确切分优先级，并在无换行时避免重复切行回退；自动 ID 内部已回退默认方案时直接复用结果；split 重放先用 `(MAX_PARTS+1)*limit` 粗上界跳过必超容量候选，缓存空分片大小/拼接成本/空正文固定预算裁剪结果并跳过重复完整档位，`instruct` 与空末帧大小用真实 probe 帧加 JSON 转义字节成本模型，Gateway 空帧容量按 CBOR 字节串头区间求解并正确处理 64K 跨界，超原始字节候选短路不转义；每 turn 复用 `prepare` 已算语言说明、无匹配线程跳过无用指令摘要、语言识别按码点区间计数且标签剥离预索引闭合标签位置并按名二分定位最近闭合（无闭合标签只线性扫描，避免大量无闭合 `<br>` 的二次扫描））；锁定线程与无损候选仅在已存 `full/json` 工具档时允许空 `custom_prompt` 去重，未锁定低档位线程仅在完整原始工具定义未变（线程记录 `customTools` 指纹）时去重，定义变化或到期会完整重发（周期 0 不屏蔽定义变化）；线程记录 `customSystem` 独立保存完整调用方 system 指纹，工具渲染变化不会解除防裁剪保护；工具定义变化后若只能发低档，`customTools` 清空为待刷新状态（回切旧定义或死线程换新重试都不提前确认），仅当前成功线程实际发送 full/json 后更新指纹，下一轮可容纳时完整重发 full/json；旧记录缺 `customSystem` 时无法从已变化渲染反推完整 system，仅对具备该指纹的记录提供跨工具变化的防裁剪保护；到期刷新（`tool_spec_every`/`drifted`）同样禁止裁剪当前调用方 system（含更换后的新 system，覆盖上传前下界、派生、分片、trim 与换新重试），`needCallerSystem` 继承匹配线程的到期事实（`matchedDue`）并传播到所有换新入口，最终返回前再校验 `systemComplete`，无完整方案时发送前失败；不可派生的 `attach`（附件禁用或 Gateway）后备复用 `trim` 的完整逐档历史级联（`trimLike`），不再提前按 full 档裁剪 system；`toolFingerprint` 纳入替换前的原始工具名/description/parameters 以及 parallel/convention/choice 语义，`Write`↔`client_Write`/`web_search`↔`client_web_search` 别名改名会取消去重并完整重发，所有去重路径（含已存 full/json 与严格重放 `dedupReplay`）均要求原始工具指纹一致，旧记录缺失指纹时保守完整重发；线程记录 `customTools`/`customSystem` 仅接受缺字段或字符串，显式 `null` 等非字符串按损坏整库拒写；Gateway 握手回退到新租户线程时传递已有会话事实（`existingConversation`），低档首发不提前确认指纹；换新/重试（`anew`、拒答、`turn_failed`、分片错误回执、降限重试）对原线程已验证的同一完整调用方 system 单独传递保真要求（`requireCallerSystem`），不裁剪该 system、不继承旧物理线程空去重资格，也不强制普通重试完整历史（自动缓存的 agent ID 不会为此保留：丢掉它不损失内容，所以优先放弃 ID；已锁定原 Agent 的线程反之，所有模式都只尝试保持完整工具定义的档位）；`split` 还可无损分片；已发送帧/分片后不直接换端点续发）；自动准备在登录后台发现有效端点后检查对应缓存/完成状态并按实际端点去重，只标记实际成功端点（租户回退不标记 cell）；准备器保留原租户 auth 并另传已解析拨号端点给 `ensureChatAgent`，cell 握手失败仍可回退租户且不二次发现；同账号并发发现不同端点时按可信主体串行并在同一批等待者间共享实际端点结果（含已有租户/cell 缓存命中、已发送但核验失败状态；每次调用 builder 前同步检查实际端点并登记任务，cell 回退到租户时两个端点共享同一任务；只有发送前可由可信缓存接管，发送后同批请求等待核验，失败均返回空，成功只写入实际成功端点；有效端点发现后先登记本实例可信缓存，列表错误/畸形时仍可采纳同批已登记缓存，成功分支不覆盖已确认失败任务；下一次独立重登才重试；直接租户同名已发布 agent 不等待自身任务），回退租户时复用已启动/已缓存的租户准备，不同有效端点缓存仍隔离且不把租户记录写入 cell，聊天在 cell 发现后按有效端点读取、租户回退重新读取而不沿用 cell 缓存；登录与续期在邮箱仅来自 JWT（含 Gateway 仅令牌邮箱与续期首次采用的新 JWT 邮箱）时记录约束来源，后续即使重申同 actor 也不允许换邮箱；续期拒绝非空兼容 actor 换人（含非 Quick IAM）；登录和续期响应中的 `access_token`、`refresh_token`、`id_token` 及其驼峰别名都必须是字符串（显式 null、数字、数组和对象均会被拒绝）；令牌响应中重复的 JSON 字段名，或同一凭据去掉首尾空白后互相冲突的非空值，都会使登录或续期失败。插件登录失败时不启动准备，插件聊天续期失败时不保存新凭据、不发送聊天。独立 CLI 网关提前续期遇到临时错误时，仍可使用文件中未变更且未过期的原凭据。用户资料顶层和各层 `userInfo`、`user_info`、`UserInfo`、`user` 中的身份声明须一致，冲突时禁用自动准备、可信缓存和续期。访问令牌或 ID 令牌的 JWT 声明中有重复键、Gateway 补查成功却返回无效 JSON 对象时，同样按身份无效处理。只有三段式凭据才会尝试读取 JWT 声明。双段不透明凭据或补查接口不可用时，仍可使用其他有效身份来源；手工映射有效账号依次取字段、唯一 JWT 账号声明、可信 actor 账号，actor ARN 映射键大小写敏感；登录发现阶段显式 AWS 账号别名非法格式或重复冲突也标记无效（保留 `account=default` 兼容）；锁定 attach 线程默认无损方案可保留或生成派生附件后仍无法无损容纳当前末条结果/标记时明确失败不提交；跨批次串行工具调用重放保持历史调用/结果时间顺序，当前批次元数据置于先前批次之后；12 位数字账号值只保留给显式手工映射，不参与自动准备/缓存/续期；旧账号已有合法 actor ARN 但与旧 AWS 账号矛盾，或续期资料未提供新 actor 却更换邮箱（含令牌明确声明的邮箱）时直接拒绝续期）；缺少 actor 身份或账号冲突时跳过自动准备，不读取也不迁移旧的 email/AWS 账号弱键缓存，显式映射仍可用。聊天热路径只读显式 `chat_agent_id` 配置，以及 `auto_chat_agent` 开启时按可信主体和端点作用域命中的已发布缓存（宿主持久化的 `auth.chatAgentId` 字段被忽略）；未命中立即用默认 agent，不在聊天请求内等待、创建或重试后台准备。首次登录/首次请求（以及没有缓存的老账号）在后台准备完成前先用默认 agent；准备完成后新线程使用缓存 ID，已经打开的默认线程保持原身份（不在旧线程混用 agent；线程键同时绑定可信 actor 命名空间与规范化端点作用域，复用资格按实际拨号端点判定，端点不可用时既不匹配也不提交线程，不同/无法核实主体或不同私有端点不会继承线程或 Agent；显式映射改变时会用完整新线程重放并校验旧线程附件来源与完整历史/系统约束，无法保留时明确拒绝）。聊天内 token 续期只续凭据，不触发 builder；后台准备失败只记录可观察告警，重新登录该账号可重试，聊天不会每条重试。也可在插件选项里显式指定 `chat_agent_id`（一个 id，或按账号映射的对象：键为账号邮箱、tenant URL、actor ARN、AWS account id 或 `*`），优先级高于自动缓存，且不会被写入账号登录结果；`auto_chat_agent: false` 关闭后台自动准备和自动缓存读取，但显式映射仍生效（已开线程保持已记录身份）。自动/缓存 agent ID 在匹配线程、system/reminder 去重并拿到真实附件元数据后按实际帧预算比较：每个实际候选都记录是否压缩/删减历史，并在生成裁剪/摘要说明处单独记录说明字节并从正文比较中扣除（用户原文里相同的说明文字仍计入原文），历史保真与原始正文保留优先于工具档位；仅当带 ID 失败，或比不带 ID 的默认可行方案保留更少 system 原文、多删当前输入、丢附件、压缩历史、减少正文或降低工具定义保真时，才改用不带自动 ID 的方案（`long_context:"attach"` 在 Gateway/`attachments:false` 实际不能派生附件时同样走该真实双方案比较；无损分片与 legacy attach 派生附件都纳入比较；完整带缩进 JSON 与紧凑 JSON 视为同等无损保真，并在删除 ID 前先尝试无损档；内容比较不计缩进空白和分片协议包装；显式映射不静默回退；已匹配线程在所有模式（含 attach）锁定原 Agent，无法无损容纳时明确失败而不混用身份）；分片回执帧、末帧与自动 follow-up 使用同一最终 ID。自定义 agent 的 instructions 会追加到默认提示词之后（不会移除 Quick 的约 64K 固定上下文，本机实测输入仍约 64K tokens）；instructions 只是引导模型优先按 `<client_tool_protocol>` 调用客户端工具、不要用 Quick 内置工具，**不能禁用或隔离 Quick 内置工具/技能**：按 AWS 文档，自定义 agent 的 Skills 留空默认仍可用全部技能，spaces/connectors 只是优先来源。实测一次鹈鹕请求里自定义 agent 让模型按协议调用 `write`，但 Quick 内置工具调用仍可能发生；验收应记录每轮 `turn_usage.resolved_model_id`、首次客户端工具是否成功、Quick 内置工具调用次数与成品结果。线程库对损坏记录整库拒写：线程记录须字段类型合法、`id` 唯一、历史前缀非空且时间戳为 1970–2100 之间的整数，异常记录不会参与匹配，也不会被本实例的提交覆盖；同一 `id` 的删除墓碑只保留最晚时间，重复墓碑不会让已删除线程复活。Agent 缓存条目须为完整 ARN 且键内含完整身份段与可识别的拨号端点（ws/wss URL 或以 / 开头的路径）；租户、actor、provider、端点任一段含分隔符或 NUL 的账号既没有缓存键也没有线程键（不会退回弱键共用线程），写入前也按同一规则校验，保证写出的文件一定能读回。`auto_chat_agent: false` 时插件不打开 `chat-agents.json`。锁定原 Agent 的线程只接受保持完整工具定义的档位，容纳不下时明确失败，不会静默降级工具描述；换新线程重试（拒答、`turn_failed`、`FrameTooLarge`、分片回执异常）沿用同一锁定状态，锁定路径始终保留原 ID 与完整 `full/json` 工具定义，且任何模式都不裁剪调用方 system（完整发送或明确失败）。单帧/派生方案统一从原始输入用真实帧判断：调用方 system 以整段严格相等（或同一线程已保存匹配的完整指令时优先空 `custom_prompt` 去重）为准，字符数只用于排序；缓存自动 ID 仅在完整 system + `full/json` 无损且不损失内容时保留，默认方案已无损直发时不为它派生；`attach` 在普通附件上传前先做乐观下界（只计派生附件必填字段，不计普通附件），必然无解时零上传零绑定并保留旧线程，绑定后按真实元数据复核，仍超限则沿用线程隔离。`attach` 派生附件上传前先用实际帧确认能容纳（含附件必填字段的最小长度；推导出的附件本身装不下时直接 `too_large`，不上传、不绑定、保留旧线程），绑定后在 `full/json` 无损档位间用真实元数据比较“保留自动 ID / 默认方案”:system 需裁剪时选实际保留更多的方案（不因保留自动 ID 降低工具保真），锁定线程装不下则明确失败。同账号后台准备按规范化后的 Agent 缓存文件路径共享，不同拼写的线程文件路径不会各自触发一次创建；builder 在真正发出创建消息前会再核对一次同批缓存和缓存文件的当前内容（重新读盘，仅后台路径），命中即让位，不重复创建 agent。调用方 system 的保留长度按渲染提示的首段计算，工具定义保真档位按末段计算，都不因固定提示或调用方文本里出现同样文字而误判。

**自定义 agent 不绑定模型：** 它只提供 instructions/技能/连接器等配置；实际模型仍由 `agent_mode`（`fast`/`balanced`/`smart`/`auto`）和 `thinking_effort` 决定，由 Amazon Quick 服务端路由（Smart/Balanced 与思考档相互独立，Fast 无扩展思考）。本机单次实测带与不带 `chat_agent_id` 的 `smart` 请求 `resolved_model_id` 都是 `us.anthropic.claude-sonnet-5`；该值随账号、时间与 Quick 路由变化，不要凭别名或单次结果断言模型档位。（自动准备仅在插件宿主中生效；独立 CLI / 本机 API 直连不经过插件 hooks，不自动准备。）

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

运行回归：`bun run test`（普通 `bun test`，当前 787 项、7 个文件）。本次快照在 Windows Bun 1.4.2 上本地模拟服务全部通过；232 真实账号受控验收结果与未验证项见部署状态文档。Windows CC Switch 长链接仅验证了原生 argv，尚未实际唤起或导入。历史基线复核见 [docs/AUDIT.md](docs/AUDIT.md)（2026-12-22，仅历史记录，不代表当前 0.5.27 验收），当前版本变更见 [CHANGELOG.md](CHANGELOG.md) 与部署状态文档；全部选项见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)，安全边界见 [SECURITY.md](SECURITY.md)。

## 找我

普通问题提交到 [本仓库 issue](https://github.com/yue357224084/magpie-aws-quick/issues)。请先去掉账号、令牌、授权码及请求中的私密内容。

## License

[GNU General Public License v3.0](LICENSE)。

这个项目（`index.mjs`、`plugin/`、`gateway/`、`bin/`、`test/`）© 2026 DaBinBinah。

本版修改 © 2026 yue357224084，沿用 GPL-3.0-only。

`opencode2.mjs` 基于 [magpie-community/plugins](https://github.com/magpie-community/plugins) 提供的 OpenCode 2.x 适配器（MIT 许可证，见 [LICENSES/opencode2-MIT.txt](LICENSES/opencode2-MIT.txt)）；本 fork 额外修复了并发切号时续期凭据保存归属与完整账户版本指纹（不再与社区上游副本逐字节一致）。
