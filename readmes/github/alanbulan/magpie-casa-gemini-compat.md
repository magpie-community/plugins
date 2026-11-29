<p align="center">
  <img src="./assets/casa-logo.jpg" width="112" height="112" alt="CASA 厂商标识" />
</p>

<h1 align="center">CASA Gemini 工具与缓存兼容</h1>

<p align="center">面向 MagPie 的 CASA Gemini 兼容插件</p>

**0.3.3 修复先正文后 Write 等工具缺参：** 兼容 CASA 已复现的相邻成对编码——声明工具的空对象之后，未声明的字面工具名 `tool` 携带完整参数。严格检查索引、到达顺序、唯一 ID 和原始 Schema 后恢复；签名、交错、截断或歧义情况不合并。正文保持真流式，恢复无需重新请求，也不改写工具参数。详见 [相邻工具编码修复与实测](./docs/CASA相邻工具编码修复.md)。

**0.3.2 保留 Gemini 签名与完成状态：** 修复工具、文本及空文本思考签名在协议转换中丢失的问题，支持客户端丢弃扩展字段后的会话内恢复。点号前言不再提前阻断工具兜底；遇到续传标记或未支持的内容块明确失败，不误报完成。保持默认真流式，详见 [签名修复与续传边界](./docs/Gemini签名与续传边界.md)。包含四协议离线回归及独立真实请求验收脚本。
<p align="center">
  <a href="https://usemagpie.ai/docs/plugins">MagPie 插件规范</a> ·
  <a href="./docs/架构设计.md">架构设计</a> ·
  <a href="./docs/配置说明.md">配置说明</a> ·
  <a href="./docs/客户端接入.md">客户端接入</a> ·
  <a href="./docs/规范核对.md">规范核对</a> ·
  <a href="./docs/实测与AB.md">测试与实测</a>
</p>

**0.3.1 修复先正文后工具的断流：** CASA 会把同名并行工具的多个参数对象写到同一个流式索引。新增按参数分片边界恢复完整对象的兼容规则，每个对象通过原工具 Schema 后才交付；已输出正文也能在同一个流式请求内完成，不重放正文、不增加请求。另拒绝上游正文、工具和思考均为空的正常结束回复，避免零用量污染缓存校准。新增四协议双轮复测脚本，详见 [流式同名工具恢复](./docs/流式同名工具恢复.md)。

**0.2.9 默认真流式（历史版本）：** 正文随上游分片实时输出。工具参数完整校验后才交付；流式工具异常且尚未输出任何业务帧时，沿用同一正文、账户、模型与档位，最多回退同步整包一次。正常请求不等待整包，下一轮仍优先流式。详见 [默认流式与工具兜底](./docs/默认流式与工具兜底.md)。

**0.2.8 工具异常恢复（历史版本）：** 缺失/未声明工具名、非法参数与重复调用 ID 分类别脱敏诊断；尚未输出业务帧时，使用完全相同的请求与账户最多重试一次。失败参数不会发给客户端执行，也不会猜测合并或改写 shell 命令。运行健康检查新增实际包版本，详见 [工具异常恢复与边界](./docs/工具异常恢复.md)。

**0.2.7 路由自检：开启插件不等于模型已接入。** 模型 API 选 Chat 会直连 CASA、绕过同步桥；本版检查逐模型配置并提醒未接入。中午再次复现 Carbon Chat 真流式工具名称与参数分离，接回同步桥后 Claude Desktop 的 Read/Edit/Write/Bash 和 Codex CLI 实际任务均通过。Neon 的 Chat、Gemini 原站及 xhigh 别名当前均返回账户组不可用的 404。详见 [Carbon 工具拆分与 Neon 404](./docs/Carbon工具拆分与Neon404.md)。

**2026-11-29 缓存对账补充：工具恢复不代表缓存稳定。** 截图中的两笔约 8.4 万输入，CASA 账单确认缓存均为 0；绕过插件的约 8.5 万固定请求连续三次也未命中。另发现上游实际命中、本地显示 0 的情况：首轮已热或总输入计数跳变会使字节估算漏报，不能称为精确统计。本轮 12 笔合成请求已逐项对账，详见 [缓存漏报与上游未命中](./docs/Carbon缓存漏报与上游未命中.md)。这次仅补充诊断脚本和证据，不要求重新安装插件。

**2026-11-29 早间原生流式验收（历史记录）。** 在 MagPie 0.1.5037 上固定三款模型的基础传输名、恢复 CASA 原生 Gemini 地址后，Claude Desktop 的 Carbon、Hydrogen、Neon 均通过真实文件与终端工具验收，三个测试会话均保存了自动标题。Neon 另观察到 61 个正文增量，在最终完成前持续到达。它不代表中午出现 404 后仍可用；配置步骤与局限见 [无插件原生链路验收](./docs/无插件原生链路验收.md)。

**需要接入插件时，启用原 CASA 兼容桥。0.2.9 起桥内默认真流式。** 启用插件本身不会改动供应商端点；如果 Gemini 地址仍为 `https://apikey.casa/v1beta`，请求依然直连原站，插件即使已加载也不会处理它。恢复桥接后八轮长前缀请求的响应、插件诊断与 MagPie 统计一致，但这批没有可确认的缓存命中；恢复步骤与结果见 [启用、更新与缓存排查](./docs/启用更新与缓存排查.md)。

CASA 的 **Chat 流式接口在 2026-11-29 复测中仍有缺陷**：同一轮三次同名工具调用被编码为同一个 `index:0`，三份参数串成非法 JSON。0.2.9 只能在首业务帧前同步兜底，正文先到时仍会断流。0.3.0 针对有明确分片边界的完整对象序列恢复独立调用：第一个保留原 ID，其余生成确定性派生 ID；不补写缺失参数或改写命令。Chat 同步整包与 Gemini Native 均能正确区分三次调用。缓存与费用仍以各接口返回值和厂商账单为准，启用兼容桥不保证缓存折扣。

插件默认向 CASA 的 `/v1/chat/completions` 发送 `stream:true` 和 `stream_options:{include_usage:true}`，按客户端入口协议实时返回正文；客户端请求整包时聚合后返回 JSON。工具调用始终完整校验后才交付。等待上游与同步兜底期间使用 SSE 注释心跳。原生直连方案不经过这些逻辑。

**仅处理 `casa/gemini-*`。** 其他供应商与 CASA 的 GPT、Claude 模型保持原路由。没有 GPT 降级通道。0.2.0 保留原 CASA 厂商、账户和模型名称，只将其 Gemini 端点接入由插件宿主管理的回环桥。兼容对象是当前 CASA（`apikey.casa`），厂商 LOGO 来自其官网，来源见 [资源说明](./assets/来源.json)。本项目与 MagPie、CASA 均无官方隶属关系。

## 能做什么

- Responses、Chat Completions、Anthropic Messages、Gemini Native 四种入口，共用协议无关的 IR 与缓存引擎。
- 支持声明式函数工具、并行工具、MCP 暴露的函数工具、Responses 命名空间、客户端工具搜索，以及自由文本工具的参数包装。
- 工具 Schema 深度排序、原始参数字符串透传、确定性历史调用 ID、可配置动态头冻结与后置。
- 会话指纹、短请求旁路隔离、粘性密钥与通道、TTL、有界状态和同会话串行保护。
- OpenAI 用量采用包含式，Anthropic 用量采用分离式；原生缓存计数优先，缺失时按字节 LCP 估算。
- 首业务帧前支持 502/503/404 备用 Gemini 通道切换；400 只裁剪配置匹配的末尾辅助块。
- 工具协议异常在首业务帧前最多重试一次，记录脱敏归因与失败尝试用量；可按通道关闭。
- 脱敏 Prefix Diff 日志、独立缓存 A/B 脚本与不启动 MagPie 的插件契约测试。

“工具通用”指客户端声明并执行的工具。厂商托管的 `web_search`、`file_search`、Google Search、代码执行与文档检索等需要独立执行器；插件遇到不支持的声明会明确报错。MagPie 自身提供的搜索与工具编排仍由 MagPie 负责。

2026-11-28 追加[真流式复测](./docs/真流式复测.md)：三个 Gemini 模型均观察到正文提前分段到达，单工具、并行工具及两轮结果回传通过；Carbon、Neon 绕开插件直连 CASA 的工具往返也通过。此前工具拆分故障本批未复现，缓存仍不稳定。该历史版本默认仍为同步。`npm run audit:stream` 可独立复测；现在按模型串行发送，避免共用账户并发限流，不改运行配置。

**历史 CLI 失败保留：** 插件真流式下 Carbon 两次工具参数校验失败，Neon 在一次命令后等待超时；关闭插件、将 MagPie API 设为 Chat 并固定 CASA 基础模型名后，两模型均完成读取、补丁修改、执行测试、写入与复核文件。0.2.9 的同步兜底针对首业务帧前的工具协议异常，无法修复原站模型 404、并发限流或错误命令。详见 [Codex CLI 对照实验](./docs/CodexCLI对照实验.md)。

## 0.2.6 MagPie 升级兼容

- 适配 MagPie 0.1.5037 的模型档位家族：将已配置 Gemini 基础模型衍生的 `-minimal/-low/-medium/-high/-xhigh` 传输名还原为 CASA Chat 模型名，并保留推理强度，修复升级后“模型不可用”的 404。
- 完整配置名、显式推理档位及预算优先，不猜测 `-max` 等模型名，也不提升模型本身不支持的档位。
- 诊断同时记录传输模型、上游模型和上游档位；新增 `npm run audit:effort` 核对本机 MagPie 四协议请求与原厂商账本。
- 126 项 Node 测试、50 项 Bun 重点测试通过；Carbon/high 与 Neon/xhigh 候选代码真实请求通过。宿主更新后的结果与标题问题边界见 [升级与推理档位修复](./docs/升级与推理档位修复.md)。

## 0.2.5 Claude Desktop 工具定义兼容

- 修复合法 JSON Schema 2020-12 被误判为“工具 JSON Schema 无效”的 400。按声明分别使用 draft-06/07、2019-09、2020-12 校验器，保留各版本约束。
- 支持同一请求混用不同草案，以及不同工具复用 `$id`；工具参数与结构化输出共用校验机制。
- Gemini 类型转换只遍历 Schema 位置，保留业务数据、属性名和扩展字段。错误日志记录草案、问题类别及工具名哈希。
- 124 项 Node 测试、32 项 Bun 重点测试通过；失败请求中的 48 个真实工具定义已通过候选代码及 GitHub 更新后本机 MagPie 的 JSON / SSE 两轮验收。可运行 `npm run audit:schema` 复核本机 MagPie；详见 [Claude 工具 Schema 修复](./docs/Claude工具Schema修复.md)。

## 0.2.4 输出与请求参数修复

- 修复 Gemini `thinkingLevel` 在桥内丢失的问题，映射到上游 `reasoning_effort`。`thinking:drop` 只处理思考文本，不关闭请求的推理强度。
- 客户端未指定输出预算时，CASA 通道补充 `max_tokens:65536`；显式预算原样保留。同步等待上限调至 600 秒，SSE 注释心跳保持 8 秒。
- 保留 Responses / Gemini / Anthropic 的 JSON 输出约束，标题请求仍交给原模型处理；Hook 不重写或吞掉标题。
- 输出预算耗尽时正确返回 `response.incomplete` / `length` / `max_tokens` / `MAX_TOKENS`，不发送截断的可执行工具参数。
- 新增不含正文的预算、推理档位、输出格式与结束原因诊断，使用 `npm run audit:parameters` 可验证已运行的本机 MagPie。Node 105 项测试与 Bun 29 项重点复核通过；已从 GitHub 更新后验证四协议标题、真实 22,972 token 长输出和 CASA 网页推理强度。详情见 [输出、推理与标题修复](./docs/输出推理与标题修复.md)。

## 0.2.3 更新

- 新增大前缀宿主对账、完全相同请求的同步/流式直连对照，以及离线 CSV 账单核验工具。
- 2026-11-28 通过本机 MagPie 实测约 4.2～5.4 万输入 token：Carbon 六轮中四轮由上游账单确认缓存折扣；Neon、Hydrogen 各六轮未命中。另八轮 Neon 直连对照命中三轮，同一请求也会命中后再次未命中。
- Carbon 缓存估算比上游账单多 15～39 token，本组总输入误差 0.036%～0.093%。精确费用以厂商账单为准。详见 [大前缀与上游计费对账](./docs/大前缀与上游计费对账.md)。
- 本版仅更新诊断脚本和文档，运行中的协议、缓存判定及模型路由与 0.2.2 相同。

## 0.2.2 兼容修复

- 原生用量记录归属 `casa`，显示原 Gemini 密钥账户与真实模型名，不再使用内部 `__responses` 等后缀。
- 区分正文与结构化 `thinking` / `thought` / `extra_content.google.thought`；隔离开头的推理标签及带明确最终答复边界的推理前言。
- 保留真实推理 token：OpenAI 输出包含推理，Gemini 的 `candidatesTokenCount` 与 `thoughtsTokenCount` 分开，合计不重复。
- 移除逐 SSE 事件执行的路由中间件。插件页旧版“调用次数”是钩子次数，包含无关请求的空调用，不能作为付费请求数。

离线测试 89 项通过，Bun 额外复核其中 28 项。真实 Neon 合成前缀实验观察到同步输入 12045 → 12061 → 1957，随后流式明确返回 10137 个缓存 token。已通过原生 MagPie 的 12 个工具闭环和 24 条账本对账；另有 4 轮长前缀三层计量一致。完整验收与局限见 [统计与正文修复](./docs/统计与正文修复.md)。

## 从 GitHub 安装与更新（历史兼容方案）

使用原生接口不需要安装本插件。下面供选择兼容桥的环境参考；两种模式的切换和验证见 [启用、更新与缓存排查](./docs/启用更新与缓存排查.md)。

兼容基线为 MagPie `0.1.4572`，0.2.6 增加 `0.1.5037` 的档位模型名适配。旧宿主存在 Gemini 4 `xhigh` 降为 `high` 的问题，需要升级宿主才能保留最高档位。先保留原 `casa` 供应商、Chat Completions 地址和名为 `gemini` 的已启用密钥。三个 Gemini 模型的 API 应在 MagPie 中设为 `gemini`。

```sh
magpie plugin add github:alanbulan/magpie-casa-gemini-compat
```

更新时在 MagPie 的“插件 → 已安装”中点击该插件自己的“更新”按钮。使用不带 `#提交SHA` 的 GitHub 地址；本机 0.1.4572 在 CLI 更新后可能保留旧包名映射，固定提交形式会让正在运行的界面找不到包。更新后必须同时核对界面的版本、提交号与加载状态。

安装后先在插件“选项”中保存 `{"nativeBridge":true,"bridgePort":41327,"legacyProvider":false}`，确认插件正常加载，再执行已安装包里的配置助手。它自动备份，只更改 CASA 的 Gemini 端点和本插件选项，不启动或重启 MagPie：

```sh
node ~/.config/magpie/plugins/node_modules/magpie-casa-gemini-compat/scripts/configure-native.mjs enable
```

此文件路径用于**配置已从 GitHub 安装的包**，不是本地源代码安装。使用自定义 `XDG_CONFIG_HOME` 时调整上面的配置目录。无需再登录一个新的供应商。客户端继续选 `casa/gemini-4-carbon`、`casa/gemini-4-hydrogen` 或 `casa/gemini-4-neon`。

桥只监听 `127.0.0.1:41327`，由原有 MagPie 的 Bun 插件宿主持有，验证原 Gemini 账户密钥，停用的密钥不可使用；向上游沿用 MagPie 实际选择的账户。插件宿主退出时端口自动释放，没有系统启动项。

**停用或卸载之前，先恢复原端点**，使用启用时输出的备份目录：

```sh
node ~/.config/magpie/plugins/node_modules/magpie-casa-gemini-compat/scripts/configure-native.mjs restore /你的备份目录
magpie plugin off github:alanbulan/magpie-casa-gemini-compat
```

历史请求不迁移、不双写。旧版记录仍在 `casa-gemini-compat`，启用新版后的请求在 `casa`。插件页的钩子次数与用量页的请求数是不同指标。

## 配置与运行数据

默认配置位于 [config.json](./config.json)，严格结构见 [config.schema.json](./config.schema.json)。需要自定义时，将配置复制到插件目录之外，通过 MagPie `plugins.json` 中该插件条目的 `options.configPath` 指向它；不要改动其他插件条目。完整示例见 [配置说明](./docs/配置说明.md)。

默认使用轨道 B：`track:stream`、`streamVerified:true`、`streamToolMode:casa`、`toolRetryTrack:sync`。正文实时输出；符合完整对象序列或 CASA 相邻配对规则的工具错误在原流内恢复，其余工具异常仅在首业务帧前回退同步一次，使用已有 `toolCallRetries:1` 预算。每 8 秒的 `: keep-alive` 注释只用于保活。自定义配置不会自动迁移；需要纯同步时将通道设为 `track:sync`。详见[当前默认与验收](./docs/默认流式与工具兜底.md)。

默认读取 `$XDG_CONFIG_HOME/magpie/providers.json`，未设置时读取 `~/.config/magpie/providers.json`。日志位于该配置目录下的 `plugin-work/casa-gemini-compat/diagnostics.jsonl`；`options.runtimeDir` 可以改位置。日志记录哈希、计数、结构掩码与重试轨迹，不记录真实密钥、用户正文或工具参数。会话默认只在内存保存，重启后会重新冷校准；可选 `sessions.statePath` 会把会话正文写入权限受限的本地状态文件，需自行管理保留时间。

缓存 token 缺少原生计数时是**估算值**，用于维持客户端合理的上下文口径，不能替代供应商账单，也不能保证避免所有自动压缩。旁路请求识别是基于延续性和前缀锚点的启发式规则；相同前缀的无显式键会话可能共享槽位，建议客户端提供会话键。

## 开发与诊断

```sh
npm ci --ignore-scripts
npm test
npm run check:plugin
# 已有 Bun 时可核对宿主所用运行时，不需要启动 MagPie
bun test test/plugin.test.mjs
```

`npm run probe`、`npm run smoke`、`npm run ab` 会发起真实 CASA 请求，可能产生用量，均只使用合成测试内容。它们不会安装或启动 MagPie；具体参数、结果解读与客户端配置见 [文档](./docs/实测与AB.md)。另提供可选 [独立本地 HTTP 入口](./docs/客户端接入.md)，它与原厂商桥是两种独立调试入口。

反馈问题时请附 MagPie 版本、模型名、客户端与入口协议、是否使用 SSE、脱敏错误码及诊断中的重试轨迹。不要上传 `providers.json`、`plugin-auth.json`、真实对话或密钥。维护者可以先用离线夹具复现。

## 许可与鸣谢

代码采用 [MIT 许可](./LICENSE)。CASA LOGO 为第三方厂商标识，不在本项目代码许可授权范围内。感谢 [MagPie](https://github.com/yetone/magpie) 的插件与中间件接口。
