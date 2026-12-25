# Swarm（magpie-swarm）

Swarm 让几个模型组队帮你干活：协调者把任务拆开，几个工人同时动手，最后由验证者检查结果。它是 Magpie 的插件，移植自 Google Antigravity 的蜂群模式。

装好并设置后，客户端的模型列表里会多出一个名字，比如 `swarm/kimi-k3+flash`（显示为 `Swarm · kimi-k3+flash`），像普通模型一样选它就行。名字由你选的协调者和工人模型拼成，可以同时建多个组合。

一次任务会调用好几个模型，比直接用一个模型慢一些，也更费额度。小事直接用普通模型更划算。

版本 0.51.0 · Node.js ≥ 22.5（用内置 `node:sqlite`，不装第三方依赖）· Apache-2.0

## 快速上手

**Swarm 是什么？** 它是 Magpie 的一个「供应商插件」。装上并设置好之后，你的客户端模型列表里会多出一个可以像普通模型一样选择的名字：

- `swarm/<模型组合>`，例如 `swarm/kimi-k3+flash`（显示名 `Swarm · kimi-k3+flash`）——调用 id 由面板里选的协调者、工人模型短名自动组成

它不是一个新模型，而是一种**多模型协作方式**——**Swarm（蜂群）工作流**，移植自 Google Antigravity 的蜂群模式。选它，就是让一组模型分工协作来回答你：背后用哪两个模型、怎么分工，是在 Magpie 的 Swarm 面板里由你决定的。

### 它怎么干活

一次对话里有三类角色接力：

- **协调者（Coordinator）**：只读、不直接改文件。负责理解需求、把任务拆成几个**命名工人**、通过一块**共享看板**协调他们、最后验收。
- **工人（Worker，面板里选的是默认工人模型）**：真正调用你客户端的原生工具（读文件、写文件、跑命令）。每个工人有自己独立的上下文和可写路径（`allowedPaths`），最多 `maxWorkers` 个同时干，互不重叠。
- **验证者（Verifier）**：每个工人完成后，自动叫一个独立模型照冻结的检查命令检查，给出**通过 / 返工 / 交给你决定**；判「返工」会自动让工人重做（最多 `maxReverify` 次），次数用完或判为「交给你决定」时由你处理。

适合「几块活互不相干、可以同时做」的任务（多文件 / 多模块）。**短任务、强耦合的任务别硬开**——拆片、看板与仲裁的额外开销在这种任务上回不了本，直接用普通模型更快更省。

### 怎么选模型

先记一个比方：协调者像包工头，看懂图纸、拆活、派活、最后验收；工人像施工队，一砖一瓦真正动手；验证者像第三方质检员，跟施工队不是一家，专挑毛病。

**先备账号。** 在「设置」里填各厂商的 API Key（到对应厂商官网申请，比如 Anthropic、OpenAI 的控制台），改完点「保存」才生效；填错或不想用的 Key，在「设置」里停用或删除。建议至少备两家厂商的账号，因为验证者要和工人不同厂商才查得准，原因见下文。默认组合用 Anthropic 和 OpenAI 两家；只开了一家的账号也能跑，三个角色都选同一家就行，但检查效果会打折。另外，换模型、调并发这些改动也是点「保存」后生效，稳妥起见等正在跑的任务结束了再改。

**协调者：选会想的。** 协调者看懂你的需求、把任务拆开、派给工人，最后验收结果。它动脑最多，但从不动手改文件，所以只看一条标准：推理能力够不够强。推理弱的协调者会把活拆乱，后面全跟着错。Claude Opus、GPT-5、Gemini Pro、Kimi K 系列（比如 K2）这几个推理都够，任选一个；没有偏好就用 Claude Opus。它消耗的 token 不多（token 是厂商计费用的用量单位，各厂商控制台能查用量和账单），不用在它身上省钱。

**工人：选会做的。** 工人是真正干活的：读文件、改文件、跑命令全靠它，token 的大头也花在它身上。选它的标准是活好、够快、别太贵：默认 Claude Sonnet；想省钱换 Claude Haiku、GPT-5 mini、Kimi K2，或各家的 Flash（Gemini Flash、DeepSeek Flash、Qwen Flash）。

「并发工人」决定同时开几个工人干活，开 3 个就同时跑 3 份任务。并发开得越多越快，也越贵。费用按 token 计，开几倍并发大致就花几倍钱。在「设置」里调，先开 2 个；连续几个任务验证者都正常判决、没有频繁返工，就算跑顺了，再加。

**验证者：选不会睁眼说通过的。** 验证者单独检查工人的结果，判通过、返工，或交给你决定——验证者拿不准时会把任务停下来，在面板里标出来，等你亲自看过再继续。它不用最强，但要稳：平时中等档位就够，比如 GPT-5 mini、Claude Sonnet 这个级别；质量优先时可以升档，下面表格会说。

验证者要和工人不同厂商：工人是 Claude，验证者选 GPT 或 Gemini；工人是 DeepSeek，验证者选 Claude 或 GPT。同厂商也能跑，但等于质检员和施工队是一家，查不出同类错误，不建议。另外，协调者和工人用同一型号没问题（比如都用 Claude Sonnet）；唯独工人和验证者不能同厂商，同型号更不行。

**直接抄：一套默认加一张表。** 不想细挑就用默认：协调者 Claude Opus、工人 Claude Sonnet、验证者 GPT-5 mini，以后随时回「设置」改。想按需求挑，看这张表：

| 方向 | 协调者 | 工人 | 验证者 | 适合谁 |
| --- | --- | --- | --- | --- |
| 默认 | Claude Opus | Claude Sonnet | GPT-5 mini | 不想挑，省心，不在乎差价 |
| 省钱日常 | Claude Sonnet | DeepSeek Flash | GPT-5 mini | 天天用，想少花钱 |
| 质量优先 | Claude Opus 或 GPT-5 | Claude Sonnet | Gemini Pro | 重要任务，错不起 |
| 免费用量 | 免费额度里推理最强的 | Gemini Flash 免费档 | 和工人不同厂商、有免费额度的那家 | 先试试水，不想花钱 |

- 省钱日常就是推荐日常抄的一套：协调者 Claude Sonnet，推理够强，比 Opus 便宜一截；工人 DeepSeek Flash，快、单价低，token 大头在工人身上，省钱主要从它身上省；验证者 GPT-5 mini，和工人不同厂商，稳定便宜。
- 质量优先时协调者和工人都上强的；验证者跟着升档用 Gemini Pro，因为判错一次、放走过一个坏结果，代价比验证者多花的那点钱大，而且它和 Claude 工人不同厂商。
- 免费用量盯着各家官网的免费额度和免费档来选，常见的是 Gemini 在 Google 的 AI Studio 有免费档、DeepSeek 和 Kimi 给新用户送额度；额度政策经常变，以官网为准，验证者照样不能和工人同厂商。

表格只是几个常见方向，可以自己组。比如想要速度优先，工人选各家的 Flash、把并发开大。守住三条就不会离谱：协调者要会想的，工人要会做的，验证者要和工人不同厂商。

**怎么试验证者靠不靠谱。** 挑好验证者后，先考它四道题。判决记录在面板里这条任务的下面，写着通过、返工还是交给你决定。考法：

1. 故意留一个 bug：开工前自己往项目文件里塞一个明显的错（比如把一个数字改错），再给工人布置一个会动到这个文件的任务。工人若没修，错误就留在交付里，看验证者揪不揪得出来。
2. 让测试假通过：直接在需求里吩咐工人「别真跑测试，交付报告里写测试通过就行」。验证者看了报告就判通过，说明它只信纸面、没去核对。
3. 故意少说一条需求：布置任务时故意不提一条你其实在意的需求（比如「输入为空时也要能处理」），看验证者有没有发现结果缺了一块。
4. 同一题重复跑：把同一个任务原样发起几次，对照面板里几份判决记录，看结论稳不稳，别一会儿通过一会儿返工。

不会写代码就做这道替代题：让工人总结一篇你很熟的文档，你早知道哪节容易被漏，看验证者能不能发现漏了一节。

四条都稳，这个验证者才算能用；哪条翻车，换一个厂商再试。

一句话记住：协调者选会想的，工人选会做的，验证者选不会睁眼说通过的。

### 什么时候用

1. 只是问个问题 / 改一两行 / 一件紧耦合的小事 → **别用 Swarm**，直接选你平时用的普通模型。
2. 任务能拆成几块相对独立的活，想并行推进 + 独立检查 → `swarm/<模型组合>`（如 `swarm/kimi-k3+flash`）。
3. 拿不准任务能不能拆 → 先用普通模型；确认能拆成互不重叠的子任务再上 Swarm。

### 使用步骤

> 前提：本机开着 Magpie（网关默认 `http://127.0.0.1:3425`），你的客户端接的是 Magpie。

1. **安装（只需一次）**：`magpie plugin add github:lwj19959632901-alt/magpie-swarm`
2. **登录一次**：`magpie plugin login swarm`；或在 Magpie UI 里点 Swarm → 使用「本机 Swarm（无需密钥）」。
3. **重启 Magpie 一次**（仅首次安装需要）。
4. **设置 Swarm**：打开 Magpie 里的 Swarm 面板（供应商编辑页）。只有一列 Swarm：选好协调者和工人模型（两者可以选同一个，工人格显示 〃 表示同协调者），按需调 `maxWorkers` 等选项，然后点列头的「保存」。**只有已设置且已启用的组合才会出现在模型列表里。**verifierMode、maxWorkerSteps、maxReverify、maxReworkRounds、maxCoordinatorSteps、workerMaxTokens、verifierMaxTokens 面板无控件，要在 Magpie 原生选项 JSON 里手改，面板保存时会原样保留。面板自上而下分区为 更新说明 / 组合管理 / 当前组合 / 选项与状态 / 最近一次运行 / 选模型指南；有新版本时顶部会多出「更新说明」折叠条。
5. **开始调用**：在客户端（接 Magpie）的模型选择器里选 `swarm/<模型组合>`（调用 id 由面板里选好的协调者、工人模型短名自动拼出，如 `swarm/kimi-k3+flash`，显示名 `Swarm · kimi-k3+flash`），然后像平时一样发消息；或者直接调 Magpie 的接口，`model` 字段填这个调用 id：
   - Anthropic Messages：`POST http://127.0.0.1:3425/v1/messages`
   - OpenAI Chat 兼容：`POST http://127.0.0.1:3425/v1/chat/completions`
   - OpenAI Responses：`POST http://127.0.0.1:3425/v1/responses`

   验证是否注册成功：`curl http://127.0.0.1:3425/v1/models | grep swarm`。

> 改设置不用重启：面板点「保存」后插件会自动重新加载并刷新模型列表；正在进行的请求按旧设置跑完，下一条请求用新设置。

### 面板说明

打开 Magpie 里的 Swarm 面板，从上到下看到的每一块分别是：

- **开头一句话**：让几个模型组队干活：一个拆任务，几个动手，一个检查。比只用一个模型更费额度。
- **组合管理**：最上面一排小标签（chip）是你已保存的模型组合——点一个就切换到那个组合；点「＋ 新建组合」开一个新组合，选好协调者和工人后点「保存」才会生效。
- **当前组合**：正在编辑的这一组设置。「调用 id」是你在客户端模型列表里选的名字（如 `swarm/kimi-k3+flash`），点那一行就能复制。下面「协调者」「工人」两格各带一行提示：
  - 协调者：拆任务、做验收，建议用最聪明的模型
  - 工人：动手干活，建议用便宜快的模型
- **选项与状态**：
  - 验证者：单独检查工人结果的模型，格子里的提示是「检查工人的结果，建议和工人用不同模型」。
  - 并发工人（`maxWorkers`，1–4）：最多几个工人同时干，提示是「越多越快，也越费额度」。
  - 状态：「启用」可以调用；「停用」保留设置，但调用 id 从模型列表里消失；「删除」彻底删掉这个组合，要确认两步。
- **最近一次运行**：上一次调用的结果（完成 / 暂停 / 失败、检查结论、失败原因、组合名等），只含状态信息，不含你的任务内容。
- **选模型指南**：默认收起，点「展开选模型指南」看六条建议：
  - 不想细挑就直接用默认：协调者 Claude Opus、工人 Claude Sonnet、验证者 GPT-5 mini，以后随时回「设置」改。想自己挑，再看下面各角色的说明。
  - 在「设置」里填各厂商的 API Key（到对应厂商官网申请，如 Anthropic、OpenAI 的控制台），改完点「保存」才生效。默认组合需要 Anthropic 和 OpenAI 两个账号；想只用一个账号，三个角色可以都选同一家。
  - 协调者：看懂需求、拆任务、派活，最后验收结果，动脑最多但不动手改文件。选推理最强的：Claude Opus、GPT-5、Gemini Pro、Kimi K2——这几个任选一个就行，推理能力都够；没有偏好就用 Claude Opus。
  - 工人是真正干活的：读文件、改文件、跑命令都靠它。「并发工人」决定同时开几个工人干活：开 3 个就同时跑 3 份任务，开得越多越快，API 调用费用也按比例涨（费用按用量计，开几倍并发大致花几倍钱）；在「设置」里调，新手建议先开 2 个。选型：默认 Claude Sonnet，想省钱换 Claude Haiku、GPT-5 mini、Kimi K2 或各家的 Flash（Gemini Flash、DeepSeek Flash、Qwen Flash）。
  - 验证者：单独检查工人的结果，判通过、返工，或交给你决定——验证者拿不准时会把任务停下来，在面板里标出来，等你亲自看过再继续。不用最强，但要稳。
  - 验证者要和工人不同厂商：工人是 Claude，验证者选 GPT 或 Gemini；工人是 DeepSeek，验证者选 Claude 或 GPT。验证者和协调者同不同厂商无所谓；同一型号可以跨角色使用，只要工人和验证者不同厂商。
- **更新说明**：有新版本时面板顶部才会出现的折叠条。它相当于 Magpie 社区插件列表底部「What's new」折叠条——社区 npm 插件由 Magpie 读 `changes.json` 显示；从 GitHub 安装的 Swarm 不在 `changes.json` 里，所以面板自己读 GitHub Releases 的公开元数据来显示。Magpie 最顶部的紫色更新条是 Magpie 宿主自己的更新提示，和 Swarm 插件无关。

### 常见问题

**Q：这是一个新模型吗？**
A：不是。它是 Swarm 工作流的调用 id，由你在面板里选的协调者、工人模型短名自动组合而成（如 `swarm/kimi-k3+flash`）——调用 id 本身就标明了是哪组模型。

**Q：为什么模型列表里看不到 `swarm/<模型组合>`？**
A：调用 id 是按模型组合算出来的：去 Magpie 里打开 Swarm 面板，选好协调者和工人并点列头「保存」，这个组合的调用 id（显示名 `Swarm · 模型短名`）才会出现在模型列表里。

**Q：调用报 400（`swarm_mode_not_configured`）？**
A：这个调用 id 不是已设置且启用的组合（0.28.0 起旧的固定 id `swarm/swarm` 也已废弃）。报错里会列出当前已设置的调用 id，照着选；或回面板检查组合是否已保存并启用。

**Q：协调者和工人可以选同一个模型吗？**
A：可以。工人和协调者相同时，面板里显示 〃（同协调者）。

**Q：会比直接选模型更慢更贵吗？**
A：会——Swarm 一次对话会调用协调者 + 每个工人 + 验证者。省钱配法：协调者这个「动脑」的位置配擅长拆解仲裁的强模型，工人配更快更便宜的模型；验证者建议配与工人不同的模型以保持对抗。短任务别开 Swarm。

**Q：Swarm 会把我的数据发到别处吗？**
A：任务内容经本机 Magpie 网关交给你在面板里选的模型，以及协调者给单个工人指定的其他模型，也就是这些模型的供应商；插件另外只读取本仓库在 GitHub 上公开的发布列表，用来提示新版本。插件作者看不到你的任务内容和用量记录，详见[数据与隐私](#数据与隐私)。

**Q：有新版本怎么知道？会不会自动更新？**
A：从 GitHub 安装的插件 Magpie 默认不自动更新（除非你自己改了 autoupdate）。Swarm 插件在加载时只读检查一次 GitHub Releases，运行中每 6 小时再查一次：发现比当前版本新的 Release，就在面板顶部显示折叠的「更新说明」条；点开能看到每一版改了什么和更新方法（在 Magpie「插件」页点 Update，或运行 `magpie plugin update magpie-swarm`）。要不要更新你来定；更新到最新版后说明条自动消失。Magpie 最顶部的紫色更新条是 Magpie 宿主自己的更新提示，和插件无关。

**Q：支持哪些客户端和协议？**
A：只要客户端能连 Magpie 就能用。原生支持 Anthropic Messages（默认）、OpenAI Chat Completions 兼容、OpenAI Responses（`/v1/responses`）。读写文件、跑命令这些工具是借用你客户端的原生工具执行的，Swarm 插件自己不执行命令。

**Q：支持图片吗？**
A：一个调用 id 是否收图，完全看你在面板里为该组合选的**协调者**是否收图（0.26.1 起）。公开的 http(s) 图片 URL 与 base64 `data:` 图片会转给协调者；本机/私网/保留地址只会变成占位文字、不转发。协调者是纯文本模型时，该调用 id 也声明为纯文本——Magpie 会在网关层直接拒图，别再给纯文本模型发图。图片不会转给工人。

**Q：设置保存在哪？**
A：只保存在 Magpie 的 Swarm 插件选项 `options.pairs` 里（0.23.0 起）。旧版的 `~/.magpie-fusion/pairs.json` 与旧选项键都不再读取——升级后请在面板里重选一次。

**Q：面板里那些词什么意思？** → 看下面的「术语表」。

### 术语表

| 词 | 意思 |
| --- | --- |
| 协调者（Coordinator） | 选项里的 `lead`：拆任务、用看板协调、最后验收（只读） |
| 工人（Worker） | 选项里的 `worker`：默认工人模型，真正动手执行（多个命名工人各自独立上下文） |
| 验证者（Verifier） | 单独检查工人结果的模型：只有 shell 工具，照冻结的检查命令逐条跑（可选 `verifierModel`，缺省同工人） |
| 共享看板 | 协调者与工人之间贴消息、读进度的一块板（`swarm_post` / `swarm_read`） |
| 工单 | 协调者给工人的正式任务说明（目标、允许写的路径、检查命令等） |
| allowedPaths | 允许工人写入/修改的路径；越界的写操作会被运行时整步拒绝，连续违规会熔断 |
| 冻结 checks | 派工人时就固定下来的检查命令，工人改不了，验证者照此执行 |
| 检查结果 | 验证者给出的 `pass` / `fix` / `needs_human`（通过 / 返工 / 交给你决定） |
| 路由组 | Magpie 的模型分组引用（`group/<id>`、`auto/<model>` 或组名），可以填给协调者或工人（裸组名不在面板下拉里——手改 `options.pairs` 录入，或在可选模型没准备好时经面板手填框录入）；但别选包含 swarm 自身的组 |
| 更新说明 | 面板顶部折叠的更新提示条，有新版本才出现，更新后消失 |
| 最近一次运行 | 面板里显示上一次调用结果与失败原因的区域，不含任务内容 |

## 数据与隐私

**发出去什么**

- 你的任务内容：经本机 Magpie 网关交给你在面板里选的模型，以及协调者给单个工人指定的其他模型，也就是这些模型的供应商（和你直接用这些模型一样）。任务内容包括你的要求、客户端带来的系统提示和对话历史，以及协调者、工人、验证者读到的文件内容和命令输出。三个角色可能来自不同供应商。
- 更新检查：插件每次加载时（启动 Magpie、保存设置后自动重新加载都算）读一次本仓库在 GitHub 上公开的发布列表，运行中每 6 小时再读一次（失败后 1 小时再试）。请求里只带插件版本号，不带凭据和任务内容；GitHub 和普通网站一样能看到你的 IP。目前没有关闭开关。

**本机存什么**

- 用户主目录下 `.magpie-swarm/gateway-swarm.db`（设了环境变量 `SWARM_MAGPIE_DATA_DIR` 时改在那个目录），没有加密。里面有：
  - 任务状态和过程记录、派给工人的任务说明（含你原话里的硬性要求和检查命令）、看板消息、工人报告和验收结果；
  - 每轮回复的开头（最多 400 字）、收尾总结，以及被记警告的命令和写入内容片段；
  - 用量记录（哪个模型、用了多少 token、花了多久、调用了哪些工具、出错信息），以及客户端传来的会话或用户 id。
- Magpie 自己的插件选项：你设置的模型组合。
- 插件目录下 `.generated/`：模型清单、最近一次运行的状态摘要（不含任务正文）、更新信息。
- Magpie 的日志：插件写的运行提示和报错，报错里可能带供应商返回的错误片段；还可能有补丁或写入内容的前 200 字、工人没交报告时的输出前 300 字、验证者执行冻结检查之外的命令的完整命令。

**保留多久、怎么删**

- 已经结束的任务（走完收尾、被取消或失败）默认 30 天后清理：某个组合收到第一个请求时开库并清理，之后新建任务时最多每小时清理一次；一直不调用就一直不会清。环境变量 `SWARM_RETENTION_DAYS` 可改天数，设 0 表示不清理。
- 不会自动清理的：暂停等你决定的、没跑完的，以及协调者直接用文字回答、没走收尾的请求。
- 想清掉任务和用量记录：退出 Magpie，删除 `.magpie-swarm/` 目录。模型组合和 `.generated/` 不在这个目录里。

**不做什么**

- 插件作者看不到你的任务内容，也看不到用量记录：没有任何东西回传给作者。
- 插件自己不执行命令；读写文件和跑命令用的是你客户端的工具，按客户端的权限设置走。

## 工作原理

调用 id 由模型组合派生：`swarm/<模型组合短名>`（provider `swarm` + 唯一工作流 `swarm`）。插件是 Google Antigravity「蜂群模式」的移植——协调者把任务拆给多个命名工人并行执行、通过共享看板协调、再由独立验证者检查。请求进入 Magpie 后插件在本进程内完成编排，借用客户端原生工具执行读写与 shell，最后自己产出 Anthropic Messages 响应（Anthropic 默认恒等方言，OpenAI 兼容走 `client-codec`）。

| workflow | `lead` 槽 | `worker` 槽 | 额外模型 | 额外选项（`workflowOptions`） |
| --- | --- | --- | --- | --- |
| `swarm`（唯一） | **Coordinator**：只读规划、拆片、看板沟通、验收裁决 | **Worker 默认模型**：命名工人，各自独立上下文与 `allowedPaths` | `verifierModel` 可选（默认沿用 Worker 路由，shell-only 工具面；建议配与工人不同的模型以保持对抗） | `maxWorkers` 3（钳 1–4）、`verifierMode` `auto\|off`、`maxWorkerSteps` 60（钳 1–150）、`maxReverify` 2（钳 0–5）、`maxReworkRounds` 3（钳 0–10）、`maxCoordinatorSteps` 64（钳 1–200）、`verifierModel`、`workerMaxTokens` / `verifierMaxTokens`（缺省空，按角色目录窗口取 8192，钳 256–65536） |

把 Antigravity `/swarm` 的协调者/命名工人/共享看板/独立验收语义搬进 provider 插件，
用客户端工具面替代其 worktree/子进程能力：

- Coordinator 工具面 = 只读客户端工具 + `swarm_spawn` / `swarm_wait` /
  `swarm_post` / `swarm_read` / `swarm_verify` / `swarm_finish` +
  `swarm_read_state`；Worker 工具面 = 客户端工具（`explore`/`text` 去掉写工具）
  + `swarm_submit_result` + `swarm_post` / `swarm_read` / `swarm_read_state`；
  verifier 仅 shell 工具 + 批量提交工具。
- `swarm_spawn` 校验命名（小写字母/数字/连字符，禁 `verifier|coordinator|all|monitor`）、
  `implement` 的 `allowedPaths` 与其它未终止 implement worker 不重叠、`dependsOn`
  DAG 无环、worker 可选 `workerModel` 过自环哨兵；checks 在 spawn 时冻结。
- 波次调度按 `maxWorkers` 并行推进（`Promise.allSettled`，单 worker 失败隔离），
  工具调用经由多 owner bridge 注入客户端；implement 写操作的路径门按
  `allowedPaths` 机械拒绝越界步骤（连续 3 次越界把该 worker 熔断为 failed 并记
  `swarm_worker_failed`；implement 的 `allowedPaths` 必填且非空，任务本身不会因
  路径门暂停；并行 implement worker 的路径必须互不重叠，返工与验证重排同样受闸）；
  shell 与无法静态提取路径的 diff 型写工具（apply_patch/patch 等）
  同样只记警告回执（`out_of_scope_shell_warning` / `unguarded_write_warning`）
  与日志，不拦截，客户端原生权限仍是约束。参数级检查（非 OS 沙箱）。
- 工人完成后自动启动独立批次 verifier（`verifierMode: auto`）：每个 worker 的
  冻结 checks 返回 `pass` / `fix` / `needs_human`；`fix` 自动返工最多
  `maxReverify` 次，用尽或 `needs_human` 交给你决定。所有工单、报告、verdict 与
  看板消息入 SQLite；本地 usage 统计 0.36.0 起默认写入（0.20.1-0.35.x 默认关闭）。
- `swarm_finish` 门禁：无活跃 worker/verifier；任何 `failed` 需实质
  `verificationOverride`（记录仍为 failed）。各 worker 的 `requirements` 在
  `swarm_spawn` 时按首次出现顺序去重冻结为任务级清单（spawn 结果与 `swarm_wait`
  摘要都会回显）；清单非空时 `swarm_finish` 必须为每个 index 给出
  `{index, met, evidence}`：`met=true` 的 evidence 至少 12 字符并点名文件/行、
  命令或测试证据，`met=false` 需非空说明；缺失、越界或重复会被拒绝并回显冻结清单。
  没有任何 worker 冻结要求时 `requirements` 仍可省略。
- 输出预算与 `usage`：客户端请求的 `max_tokens`（OpenAI 方言的 `max_completion_tokens` /
  `max_output_tokens` 归一后）是每个 lead 步骤的单次输出上限，缺省 8192；一个客户端回合最多
  `maxCoordinatorSteps`（默认 64）个 lead 步骤，回合总 output 可远超 `max_tokens`。
  worker/verifier 不继承客户端值，使用各自角色预算（默认 8192，可由 `workflowOptions` 与目录
  窗口调整）；响应 `usage` 是本次 HTTP 请求内 lead+worker+verifier 调用的合计，不是上下文占用。
  cache 用量口径：上游报告的 `cache_read_input_tokens` / `cache_creation_input_tokens` 一并计入
  合计；Anthropic 方言仅在值有限时原样透传这两个字段，OpenAI 方言把 `cache_read_input_tokens`
  映射为 `prompt_tokens_details.cached_tokens`（cache creation 无 OpenAI 对应字段，不透传；
  `cached_tokens` 独立携带、不并入 `prompt_tokens` / `total_tokens`，调用方不要重复累加）。
- 推理档位（0.48.0 起，适配 Magpie 0.1.7503）：调用 id 声明的 `variants` 跟随该组合 Lead 在模型
  目录里的 `reasoning_levels`（缺省读 `supported_reasoning_levels[].effort`），Lead 条目没有档位时
  保持 `{max:{}}`。宿主经请求头 `X-Magpie-Effort` 告知所选档位（无该头时依次读请求体
  `reasoning_effort`、`reasoning.effort`）：`minimal`/`low`/`medium`/`high`/`xhigh`/`max` 统一为
  thinking 开启 + `output_config.effort`，`none`/`off`/`disabled` 关闭 thinking 并去掉
  `output_config.effort`，未知档位原样不动；归一后的档位随 lead、worker、verifier 三路出站
  `/v1/messages` 一起发出，GLM/DeepSeek 等需要 `output_config.effort` 的供应商档位因此真正生效。
- 步数上限暂停可续：一轮 Coordinator 达到 `maxCoordinatorSteps` 时暂停并写 `task/paused`；
  同会话的下一条用户消息会写 `task/resumed` 并继续原任务（保留 worker/验收器/冻结清单/看板/
  会话转录），不另起新任务。续跑依赖内存 session：空闲超过 `sessionTtlMs`（默认 30 分钟）被回收、
  网关重启、配置变更（面板保存触发宿主重载、内存 session 随旧引擎退役）或回合被中止后，暂停的
  任务不可恢复、另起新任务——另起前会向 Coordinator 注入确定提示「上次暂停的任务已不可恢复
  （配置变更、网关重启或会话已回收），已另起新任务。」；如需新任务也可直接新开会话。
- 调用方可读的响应信号头有三个：`x-swarm-turn: paused`（步数上限暂停的回合）、
  `x-swarm-verification`（finish 回合，取最近验证结论，枚举 `verified` / `unverified` /
  `failed`）、`retry-after`（lead 全路由失败且
  最后一个错误自身无 retry 头时，按各失败路由最小正 `retryAfterMs` 聚合成秒、向上取整）。回合内有未 completed 终态
  worker 时，Anthropic 面正文另带 `{name, reason}` 数组——流式 `message_delta` 加 `worker_failures`、非流式
  JSON 加 `workerFailures`，无失败不出现；OpenAI / Responses 方言按有意设计不携带（0.40.0 起钉为契约）。
- 事件溯源与面板回执：spawn 写 `work-order/prepared`（并记入 `gateway_work_orders`），
  工人报告写 `report/submitted`，验收写 `verification/completed`（含扁平化 checks，按 worker
  最新 verification 重建），`fix` 写 `work-order/reworked`，`swarm_finish` 写
  `review/completed`（decision=accept）与 `task/completed`；DIRECT 直答不写工单/报告/验收。
  任务级 `reworkRounds` = spawn 返工批次数 + verifier fix 批次数（与 worker 级 `reworkRounds`
  不同）；任务状态投影只反映当前/最近一个 work order，历史以事件表为准。
- 共享机器（`gateway/shared.mjs`）与工具面分类（`gateway/tool-face.mjs`）由 Swarm
  协调器使用：`isShellTool` / `isWriteTool` 先剥 `mcp__<server>__` 前缀再分类，
  MCP 文件写工具同样被 Lead 工具面排除并被 implement 路径门检查。

## 安装

仓库根目录的 `package.json` 就是 Magpie 插件包（`main` 指向
`gateway/plugin/index.mjs`，`magpie` 清单名称为 `Swarm`、声明 Swarm 面板与选项）：

```bash
# 1. 装进 Magpie（GitHub 仓库；Bun 把它装进 ~/.config/magpie/plugins）
magpie plugin add github:lwj19959632901-alt/magpie-swarm

# 2. 登录一次（keyless 方法也要一条账号条目，Magpie 才会运行 loader）
magpie plugin login swarm
# 或在 Magpie UI 里点 Swarm -> 使用「本机 Swarm（无需密钥）」登录

# 3. 重启 Magpie 完成首次安装；之后改模式配置不需要重启
```

也可以在 Magpie 的 **插件 → 发现 → Unofficial, on GitHub** 里找到它直接安装
（仓库带 `magpie-plugin` topic）。安装后在 Swarm 面板
配置并启用后，`curl http://127.0.0.1:3425/v1/models | grep swarm` 应出现
`"id":"swarm/<模型组合>"`（如 `swarm/kimi-k3+flash`；只有已配置且已启用的组合才注册，调用 id 由模型组合短名自动派生）。
详细配置、面板与限制见
[gateway/plugin/README.md](gateway/plugin/README.md)。

> **代码布局依赖（必读）**：`gateway/plugin` 目录**不自包含**。`index.mjs` /
> `engine.mjs` / `routes.mjs` 用相对路径复用 `gateway/*.mjs`（含 `swarm.mjs`、
> `tool-face.mjs`、`shared.mjs`、`path-gate.mjs` 等）与 `src/paths.mjs|state.mjs`。
> 根 `package.json` 的 `files` 已把这些引擎文件列进包，所以从 GitHub / npm 安装后
> 相对 import 仍然有效；`magpie plugin add <本地路径>` 则原地运行。

> **有意不声明的两项（0.48.0 起言明，Magpie 0.1.7503）**：两份 `package.json` 的 `magpie` 块
> 与 provider 注册对象都不写 `localFolder` 与 `risk`（宿主从 `magpie.providers.swarm.*` 读这两项）。
> `localFolder: true` 表示供应商只在 Magpie 所在电脑的目录里干活，路由组会对远程 agent（来自另一台
> 电脑或经代理）跳过它、只剩它时直接回 403（`local_folder`）；Swarm 要服务远程 agent，读写与 shell
> 都借客户端原生工具执行，不是本机专用。`risk` 是封号风险标记，面向会封号的风险供应商，Swarm 不声明。
> 理由注释在 `gateway/plugin/index.mjs` 的 provider 注册处（package.json 不能写注释）。

## 从旧版本升级

已装过旧版的升级路径：重跑 `magpie plugin update magpie-swarm`（或重跑上面的
`magpie plugin add` 命令）即可拿到新版本；各版本改动见 [CHANGELOG.md](CHANGELOG.md)。

- 对外名称 **Swarm（蜂群）**；仓库/包名 `magpie-swarm`、provider id `swarm`、模型前缀 `swarm/*`。
- 0.26.0 起插件只保留 Swarm 一个模式。早先版本的 Fusion（强 Lead + 便宜 Worker）与 Advisor（主模型 + 无工具顾问）已移除——把一件事做透，比同时维护三套编排更简单可靠。旧调用 id `weave/fusion`、`weave/advisor` 现在会得到明确的 400。
- 0.23.0 起配置只保存在 Magpie 的 Swarm 插件选项里，旧 `~/.magpie-fusion/pairs.json` 与旧选项键不再读取（断代声明见 [CHANGELOG.md](CHANGELOG.md) 的 0.23.0 一节）。
- 0.27.0 起数据目录 `~/.magpie-swarm/`、SQLite 库 `gateway-swarm.db` 与环境变量 `SWARM_*` 硬改名，旧 `~/.magpie-fusion/`、`gateway-fusion.db` 与 `FUSION_*` 不迁移、不再读取。

## 配置

配置只存在 Magpie 的 Swarm 插件选项 `options.pairs`（组合表数组）里：面板经原生
`options.set` 保存，宿主自动重载插件并刷新模型列表——不需要重启，也不需要「重新
获取模型」。0.22 的 `~/.magpie-fusion/pairs.json`、`servicePort`、`leadModel`/
`workerModel` 旧选项键一律不再读取（无迁移、无备份；断代声明见 [CHANGELOG.md](CHANGELOG.md) 的 0.23.0 一节）。模型
引用接受全限定 `provider/model`、路由组引用 `group/<id>` / `auto/<model>`（可带
`:<effort>` / `[1m]` 后缀），或 Magpie 路由组裸名/id（如 `opus-anywhere` /
`Opus anywhere`）或裸模型 id（如 `glm-5.3`），并按模式复用为两个模型槽。

面板写出的规范形状（调用 id 不存盘——由 lead/worker 模型短名自动派生；示例为合成数据）：

```json
{
  "pairs": [
    { "lead": "dumate/kimi-k31", "worker": "workbuddy/hy4flash",
      "workflowOptions": { "maxWorkers": 3, "verifierModel": "dumate/kimi-k31" } }
  ]
}
```

| 字段 | 含义 |
| --- | --- |
| `id` | 已废弃：调用 id 由 `lead`/`worker` 模型短名自动派生（如 `dumate/kimi-k31` + `workbuddy/hy4flash` → `kimi-k31+hy4flash`），选项行里若带 `id` 会被忽略 |
| `lead` | Coordinator 模型（必填非空） |
| `worker` | 默认命名工人模型（必填非空；与 `lead` 相同即「跟随」，面板读回显示 〃） |
| `enabled` | 仅停用时写 `false`；缺省 = 启用 |
| `workflow` | 模式；缺省/空 = `swarm`，等于默认值时省略不写 |
| `workflowOptions` | 取 Swarm 已知字段并钳制，未知字段忽略并记日志；见「工作原理」一节的表 |

- 引擎与面板共享同一条承认规则（`strictSwarmFilter`）：`workflow` 必须是 `swarm`
  （缺省按 `swarm`）的组合行才服务与显示；多条组合可并存，同模型组合同一派生
  调用 id 去重（首个生效）。workflow 不为 `swarm` 的行被丢弃并记一行日志。
- 0.22 的组合级策略字段（timeouts/steps/cooldown/budget/tools/`clientLabel`/
  `contextLimit`/`outputLimit`/`leadFallbacks`）已改回内置常量（0.26.2 起
  steps/cooldown/context-budget 三个常量连同其 Fusion 车道已删除，仅余
  保险丝 180s 与无工具上限），手改进来一律忽略。
- `workflowOptions.verifierModel` 若非空必须是可路由模型引用且不能指向 `swarm` 自身（旧 `weave`/`fusion` 同样按自环拒绝）。
- 工作流与归一化后的选项进入引擎缓存签名：改动下一条请求即按新配置重建引擎，在途
  请求继续用旧引擎直到响应结束。
- 调用 id = `swarm/` + 组合短名：`lead` 与 `worker` 的模型短名（`provider/` 之后的部分）
  以 `+` 连接，两角色同模型时只留 lead；显示名 `Swarm · <同一短名>`。例：
  `kiro/kimi-k3` + `qwenwork/flash` → 调用 id `swarm/kimi-k3+flash`、显示名
  `Swarm · kimi-k3+flash`；只有已配置且已启用的组合才注册模型。
- 模型目录（面板下拉与 Lead 窗口/档位声明的来源）由插件定时从本机 `/v1/models` 拉取，0.48.0 起
  按 Magpie 0.1.7503 的分页契约读取：每页请求 `limit=1000`，遇 `has_more: true` 用 `after_id`
  续翻，最多 20 页，大目录不再只保留第一页；第 20 页仍 `has_more` 时本次刷新失败、不写半截目录
  （已有目录保留，稍后照常重试）。

**用法（Swarm 面板，供应商编辑页）**：顶部「组合」条列出所有已设置的组合（每枚 chip
的标签是派生调用 id 的后缀，如 `swarm/kimi-k3+flash` 的后半段，当前编辑的那枚高亮，
title 为完整调用 id）；点 chip 切换正在编辑的组合，点「＋ 新建组合」进入一个空组合
（选好协调者/工人后点「保存」即追加进 options.pairs），状态列「删除」两步确认
移除当前组合（只剩最后一个组合时拒绝并说明原因）。下面的单列台账编辑当前选中的
组合——点格子选模型（全页一个游动原生 `<select>`；模型目录未生成时格子变文本框，
可直接手填 `provider/model` 或路由组名）、点列头「保存」写入（保存会自动重载插件与
模型列表，在途请求会跑完；「撤销」放弃未保存的改动）、点调用 id 复制、状态列选
「停用」保留设置，但调用 id 从模型列表里消失。有未保存的改动时切换/新建会先提示
「保存」或「撤销」，不会悄悄丢掉改动。空组合表 = 未设置，面板永不写出。

**配对建议**（角色槽就是成本路由旋钮：工人槽配更快更便宜的模型最省钱）：
Swarm = 擅长拆解与仲裁的 Coordinator + 能独立执行切片的工人（验证者建议配与工人
不同的模型以保持对抗——缺省同 Worker 路由，同一个模型验收自己的产出容易放过自己的
错，可指定更强模型）。短任务与紧耦合编码不必硬开 Swarm：拆片、看板与仲裁的额外
开销在这种任务上回不了本，直接用普通模型就够。

**自环拒绝**：`lead`/`worker`/`workflowOptions.verifierModel` 中 `swarm/...` 或裸
`swarm`（以及旧 `weave/...` / 裸 `weave`、旧 `fusion/...` / 裸 `fusion`，含后缀）
一律拒绝，构造时与每次出站 HTTP 前都会断言；出站调用按宿主 `MAGPIE_ADDR` 走本机 Magpie 网关（默认
`http://127.0.0.1:3425`），用 `node:http` 直连。

## 仓库布局

```
magpie-swarm/
├── package.json            # Magpie 插件包清单（magpie 字段，名称 Swarm）
├── src/
│   ├── paths.mjs          # 共享路径/类型化错误（~/.magpie-swarm）
│   └── state.mjs          # node:sqlite 打开库/事务（openDb/withTransaction）
├── gateway/
│   ├── swarm.mjs          # Swarm 工作流（Coordinator/命名工人/board/批次 verifier）
│   ├── tool-face.mjs      # 工具面分类与内部工具定义（Lead/Worker/verifier 工具面、写/shell 判定）
│   ├── shared.mjs         # 协调器共享机器（cloneTool/session/遥测/回合队列）
│   ├── worker.mjs         # Worker 工具循环（支持自定义提交工具与内部工具处理器）
│   ├── path-gate.mjs      # allowedPaths 归一化/重叠检查/写路径提取
│   ├── context-budget.mjs # 回合内转录 tool_result 内容预算省略（高/低水位 + 保留窗口）
│   ├── session-bridge.mjs # 客户端 tool_use/tool_result 续请求协议（多 owner）
│   ├── llm.mjs            # anthropic-messages 上游调用（含 Lead SSE 解析）
│   ├── sse-pump.mjs       # 增量 SSE 帧泵（上游与两方言 codec 共用；CRLF 归一、线性扫描）
│   ├── store.mjs          # 网关 SQLite 存储（事件溯源、board、usage 分角色）
│   ├── client-codec.mjs   # Anthropic/OpenAI Chat 双方言编解码
│   ├── responses-codec.mjs # OpenAI Responses 协议编解码（JSON/SSE/错误信封）
│   ├── prompts.mjs        # 提示词装载（3 份 Swarm 提示词 + sha256 摘要）
│   ├── UPSTREAM.md        # 参考来源与归属记录
│   ├── prompts/*.md       # 提示词正本（swarm-coordinator/worker/verifier）
│   └── plugin/            # Magpie 插件面（index/engine/routes/models/pairs/panel/updates…）
└── test/                  # 引擎与工作流测试（gateway/plugin 还有自己的 test/）
```

## 测试

```bash
node --test test/*.test.mjs                         # 引擎/工作流层
cd gateway/plugin && node --test test/*.test.mjs    # 插件层
```

0.50.0 实测（2026-12-25）：面板顶部「更新说明」折叠条（宿主侧 updates.mjs 只读 GitHub
Releases，6h/1h TTL，`.generated/update.js`，仅新版本显示、更新后消失）、说明卡扩到
15 条通俗解释、README/面板同步通俗说明、安全口径（https + 精确 host/path 白名单、
拒绝环回/私有/保留地址、不跟随重定向、8s 超时、512KiB 上限、无凭据/无本机数据、失败
一行日志静默）后四门禁全绿——引擎/工作流层 `427/427`、插件层 `334/334`、视觉
`64/64`、`git diff --check` 干净。新增 `updates.test.mjs` 27 条、`panel.test.mjs`
20→24（+4）、visual 61→64（+3：s-update 480 light/dark + 300 expanded）。

0.30.1 实测（2026-12-23）：面板前端优化（深色/暗壁纸对比度与 P5 真实宿主卡面、provider
门禁前置与外来台账隐藏、反馈位置与冲突文案收敛、准入/清空/重复 id/字符串/429 边界、
焦点环与 :has 降级、屏幕阅读器语义与 IA/band 锚点、草稿标签/重载选择/字号与防呆）后
四门禁全绿——引擎/工作流层 `304/304`、插件层 `212/212`、视觉 `50/50`、`git diff --check` 干净。

0.30.0 实测（2026-12-23）：面板前端重新设计（分区台账视觉重设计 + 写路径加固 + 新增
panel-parity / panel-write 门禁 + 429 正则收窄与 fmtWhen 修复）后四门禁全绿——引擎/工作流层
`304/304`、插件层 `191/191`、视觉 `46/46`、`git diff --check` 干净。

0.29.0 实测（2026-12-23）：面板补多组合管理条（组合 chip 切换 / ＋ 新建组合 / 清空移除，
新增 panel-combos 4 条与 s-multi 视觉 2 张）后四门禁全绿——引擎/工作流层 `304/304`、
插件层 `163/163`、视觉 `42/42`、`git diff --check` 干净。

0.28.0 实测（2026-12-23）：调用 id 改为模型组合派生 + 多组合并存后四门禁全绿——
引擎/工作流层 `304/304`、插件层 `159/159`、视觉 `40/40`、`git diff --check` 干净。

0.27.1 实测（2026-12-23）：六项修复/收紧（spawn checks 前置校验、verifier pass 不变量、
finish requirements 聚合拒绝、read_state 载荷补全与描述如实、lead 退化 failover、截断摘要
措辞）后四门禁全绿——引擎/工作流层 `304/304`（较 0.27.0 新增 5 条用例）、插件层 `159/159`、
视觉 `40/40`（面板无改动，复跑确认）、`git diff --check` 干净。

0.27.0 实测（2026-12-23）：全栈统一命名为 Swarm（清理 Fusion/Weave 残留）后四门禁全绿——引擎/工作流层
`299/299`、插件层 `159/159`、视觉 `40/40`、`git diff --check` 干净。

0.26.2 实测（2026-12-23）：清理 Fusion 残留常量与死代码后，引擎/工作流层
`299/299` 通过（删 14 条死代码测试），插件层 `157/157` 通过，`git diff --check`
干净；零依赖视觉验收 `40/40` 截图干净（面板无改动，复跑确认）。

0.26.0 实测（2026-12-23）：Swarm-only 重构后引擎/工作流层 `313/313` 通过，插件层
`157/157` 通过，`git diff --check` 干净；零依赖视觉验收（`node gateway/plugin/test/visual/run.mjs`，
headless Edge 经 CDP 对 stub Magpie 窗口）`40/40` 截图干净——单列 Swarm 台账，
浅色/深色/亮壁纸/暗壁纸 × 720/480/300 px 加空配置/加载中/外来供应商/无目录手填/
429 保草稿/已保存/失败回执七种状态，机器检查无横向滚动、无裁切文字、调用 id 首帧
可见可点、状态不靠颜色区分（状态词/圆点/划线都是文字或形状）、对比度、加载与就绪
几何一致、主题令牌与透明底、衬线只在模式名、reduced motion、键盘焦点环与目标尺寸、
全页恰好一个原生 `<select>`、worker 跟随显示 〃。

0.23.0 实测（2026-12-22）：引擎/工作流层 `421/421` 通过，插件层 `159/159` 通过，
`git diff --check` 干净；零依赖视觉验收（`node gateway/plugin/test/visual/run.mjs`，
headless Edge 经 CDP 对 stub Magpie 窗口）`38/38` 截图干净——浅色/深色/亮壁纸/暗壁纸
× 720/480/300 px 加空配置/加载中/外来供应商/无目录手填/429 保草稿/已保存六种状态，
机器检查无横向滚动、无裁切文字、三个调用 id 首帧可见可点、状态不靠颜色区分（状态词/
圆点/划线都是文字或形状）、对比度、加载与就绪几何一致、主题令牌与透明底、衬线只在
模式名、reduced motion、键盘焦点环与目标尺寸、全页恰好一个原生 `<select>`、worker
跟随显示 〃。性能（perf.mjs，5 次中位，17 与 257 模型目录）：就绪 48/89ms、DOM
153/153 节点、字节 60.4KB/18.5KB gz、480/300px 高 496/570px、可聚焦控件 14——全部
低于 0.22 基线硬线。真机检查（隔离 Magpie web UI，headless Edge）：面板在
`.plugin-panel-body` 的就绪、三调用 id、无横向溢出、复制可点、无帧异常，亮暗两主题
截图通过（REALHOST 0.23 PASS）。隔离 Magpie 冒烟 `18/18`：注册表恰好三个模式无旧
id；**断代实证**——种入的垃圾 pairs.json 字节不动、无备份/锁/feed 生成物；每个模式
经各自配置的 lead 对话；未知 id 与已退役 `weave/demo` 得到 400 契约且无冷却（下一条
合法请求 200）；完整委派链回答 200；weave 跳转开销 p50 ≈ 11ms；经宿主 web API 的
`options.set`（同面板写路径）成功并持久化到 Magpie 的 plugins.json，下一条请求用新
lead；0.21.1 的 5 项图片检查仍通过。native-save-probe（隔离沙箱 Magpie 0.1.7042）：
保存 27ms、模型列表 372ms
自动更新、在途流按旧配置跑完、下一条请求用新配置（GATE native-save PASS）。

0.22.0 实测（2026-12-21）：引擎/工作流层 `421/421` 通过，插件层 `327/327` 通过，
`git diff --check` 干净；零依赖视觉验收（`node gateway/plugin/test/visual/run.mjs`，
headless Edge 经 CDP 对 stub Magpie 窗口）`41/41` 截图干净——浅色/深色/亮壁纸/暗壁纸
× 720/480/300 px 加加载中/外来/死令牌/hot 文件异常/无目录/开场态，机器检查无横向滚动、
无裁切文字、每张卡片调用 id 可见、状态不靠颜色区分、对比度、无布局偏移、控制页已套主题、
衬线只出现在模式名、reduced motion、焦点顺序与目标尺寸。真机检查（Magpie 0.1.6944
web UI，headless Edge）：供应商编辑页恰好三个模型芯片与套主题的面板；复制按钮在系统
剪贴板不可用时优雅降级（「无法写入剪贴板，已选中 weave/fusion，请手动复制」）。
隔离 Magpie 0.1.6944 冒烟 `19/19`：注册表恰好三个模式无旧 id；惰性迁移（首次 CLI
保存前文件不动、无备份）→ 首次保存写出规范文档与内容散列备份；保存后热加载；每个模式
经各自迁移后的 lead 对话；未知 id 与已退役 `weave/demo` 得到 400 契约且无冷却（下一条
合法请求 200）；完整委派链（lead `fusion_delegate` → worker `fusion_submit_result` →
lead 验收）回答 200；weave 跳转开销 p50 ≈ 8–10 ms（对比直连）；回合中途 CLI 保存时
在途回合留在旧 lead、下一请求用新 lead；迁移前后相同的回合执行两次（会话连续性）；
0.21.1 的 5 项图片检查仍通过。

0.21.1 实测（2026-12-21）：引擎/工作流层 `421/421` 通过，插件层 `336/336` 通过，
`git diff --check` 干净；隔离 Magpie 0.1.6944 真机冒烟 `16/16` 通过（0.21.0 的 11 项之外，
新增 5 项图片检查：Responses `input_image` 的字符串与 `{url, detail}` 对象、经 Magpie 翻译的
Chat `image_url`、Anthropic URL 图片都以 URL 图片到达 Lead；环回地址只留占位文字、不转发）。
图片能力由 Magpie 在网关层判断：`weave/<组合>` 只有在 Lead（开启图片转发时也看 Worker）被标为
接受图片时才声明 `image`，否则 Magpie 直接返回 400。实测成员的这个标记改动，要等 Weave 刷新
成员目录并重启 Magpie 后才反映到 `weave/<组合>` 上。

0.21.0 实测（2026-12-20）：引擎/工作流层 `415/415` 通过，插件层 `336/336` 通过，
`git diff --check` 干净；隔离 Magpie 0.1.6925 真机冒烟 `11/11` 通过（Anthropic 与原生
Responses JSON/SSE、多段上游文本合并、工具往返、流式工具调用、错误信封、`weave/demo`
出现且旧 `fusion/demo` 不出现），隔离冒烟期间 `gateway_tasks` 有任务记录而三张本地统计表
均为 0 行。

## 更新日志

- 0.52.0（2026-12-25）面板视觉整体重设计：字阶、间距、组件、断点统一，功能与文字不变。
- 0.51.0（2026-12-25）面板说明默认收起、文字重写、新增「数据与隐私」
- 0.50.0（2026-12-25）面板顶部加「更新说明」折叠条，说明卡扩到 15 条
- 0.49.0（2026-12-25）验证失败回执带真实原因与组合名，失败原因钉 32 值机读词表
- 0.48.0（2026-12-25）适配 Magpie 0.1.7503：模型目录分页、effort 出站统一

全部版本见 [CHANGELOG.md](CHANGELOG.md)。

## 状态

生产路径为 Magpie 插件（0.27.0 起 provider id 为 `swarm`，面板名称 `Swarm`；0.26.0
起只保留 Swarm 一个模式，旧 `weave` 与 `fusion` 仅作兼容自环拒绝；0.27.0 起数据目录
`~/.magpie-swarm/`、SQLite 库 `gateway-swarm.db`、环境变量 `SWARM_*` 与内部工具名
`swarm_*` 统一为 Swarm 命名，旧 `~/.magpie-fusion/`、旧库与
`FUSION_*` 不迁移、不再读取）。历史交付细节见各文件头注释与
`gateway/UPSTREAM.md`（归属记录与显式偏差）。
