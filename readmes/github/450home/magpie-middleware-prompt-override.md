# Magpie 网关提示词替换

把经过本网关的每一个请求，发给上游模型的系统提示词，换成你自己的一套。
默认不分 Agent、不分模型、不分上游，一律统一；配了 `agents` 之后只对名单上的
客户端生效（见下面的选项表）。

## 安装与首次使用

1. 安装本插件，打开插件页。
2. **选模式**。第一次建议用「追加」——它保留原提示词，只把你的接在后面。
   链路确认通了、也确认你的提示词真的进模型了，再切「整体替换」。
3. 选人格预设，或直接手写提示词。
4. 勾选「启用提示词处理」，点「保存设置」。

默认关闭。启用前必须填写提示词（「清空」模式除外）。

预设内容可在编辑框继续修改；切换预设不会自动保存，要自己点保存。

## 模式

| 模式 | 选项值 | 效果 | 提示缓存 |
| --- | --- | --- | --- |
| 整体替换（默认） | `replace` | 原系统提示词整段丢掉，只留你的 | 失效 |
| 追加 | `append` | 保留原提示词，你的接在后面 | 仍有效 |
| 前置 | `prepend` | 你的放在原提示词前面 | 失效（上游每轮重读整段） |
| 清空 | `strip` | 把原提示词删掉，什么都不加 | 失效 |

页面上选模式即可。手改 `plugins.json` 时用上面「选项值」那一列的字符串。

## 清理客户端自带的人格规则

WorkBuddy 这类客户端不把身份与行为规则放在 `system` 字段，而是塞进第一条
user 消息里：一部分是 `<system-reminder>` 块，一部分是直接写在正文的
`<product_identity>` / `<tone_and_style>` 顶层标签。

只换 `system` 字段是不够的——那套旧规则照样进模型，两套规则并存，
看起来就像「提示词替换没生效」。

开启「清理客户端自带的人格规则」后，插件会移除这些**行为类**区块：

- `<product_identity>`（身份）
- `<tone_and_style>`（语气）

**保留不动**的：

- `<system-reminder data-role="user-context">` —— 用户资料、SOUL / IDENTITY / OS 信息
- `<system-reminder data-role="additional-data">` —— 文件引用、当前时间、附件
- `<system-reminder data-role="craft_mode">`
- `<system-reminder data-role="team-project-context">` —— WorkBuddy 5.12 起新增，
  装着项目工作区、Project Drive（tdrive）读写规矩、todo 与项目消息的取数方式。
  这是工具说明书，删了模型不会调这些工具，哪怕策略是 `"all"` 也整块保留。
- `<project_context>` / `<connector-status>` —— 工作目录结构与连接器状态。
  这些是事实信息不是行为规则，删了模型会丢掉工作区和可用能力。

**5.12.3 核对结果（2026-12-07，实机抓包）**：WorkBuddy 现在一条
`<system-reminder data-role="…">` 都不发（`roles=[]`），改成把整套 agent
提示词平铺在首条 user 消息里，一段一个裸标签，实机抓到 **36 段**：

```
user_query, content_policy, personal_files_safety, regional_conventions,
working_modes, agent_loop, result_presentation, final_answer_instructions,
automations, tool_use, file_id, doc_url, search_routing, connector-status,
agent_mail, instructions_for_visualizer, visualizer_theme_contract,
visualizer_examples, task_management, asking_questions,
user-prompt-submit-hook, tool_usage_policy, system-reminder, agent_skills,
library_routing, app_development_routing, office_skill_routing,
browser_and_computer_use, plugin_management, wecom_routing,
expert_management, mcp_configuration, html_validation, response_language,
memory_system, memory
```

其中大部分**不在客户端包里**，是服务端拼进去的——所以光看安装包查不出来，
只有抓真实请求才看得见。`product_identity` / `tone_and_style` 那两条规则留着
不碍事（老版本、服务端下发的照样能清），但对 5.12 已经不起作用。

**5.13.1 核对结果（2026-12-11，对着 5.13.1 的包）**：模板与 5.12.3 完全一致
（16 个 `.tpl` 一个标签都没变），36 段裸标签照旧，清理清单不需要动。
新增两点：

- `<mode_notice>` —— Workbuddy 5.13.1 起 `mode_transition_reminder` 带上了
  `role="current-context"`，模式切换提醒会被包成
  `<system-reminder data-role="current-context">` 发出。这个 role 不在保留
  名单里，但它不是行为类标签，`replace` 模式下原样保留，不用处理。
- `<capability_constraints>` —— 产品关掉多模态生成时追加到 agent 指令里的
  能力说明（「视频/3D 不可用，别去搜技能」）。它是发给模型的能力事实，
  不在清理清单里，保留是对的。

5.13.1 发布后 WorkBuddy 还没再走过网关（最后一次是 12-07 的 5.12.3），
上面的结论来自包内模板核对 + 中间件回放，下次对话时开 `debug` 可再实机确认。

### `strip_tags`：按名字清掉这些分段

`strip_tags` 是一个标签名数组，命中就整段删掉（含没闭合的写法，删到下一个空行）。
默认清**行为类**：

| 默认清掉 | 默认保留 |
| --- | --- |
| `content_policy`、`personal_files_safety`、`regional_conventions`、`working_modes`、`agent_loop`、`result_presentation`、`final_answer_instructions`、`tool_usage_policy`、`asking_questions`、`response_language`、`html_validation`、`memory_system`、`task_management`、`instructions_for_visualizer`、`visualizer_theme_contract`、`visualizer_examples`、`user-prompt-submit-hook` | `user_query`、`tool_use`、`search_routing`、`file_id`、`doc_url`、`connector-status`、`agent_mail`、`automations`、`agent_skills`、`library_routing`、`app_development_routing`、`office_skill_routing`、`browser_and_computer_use`、`plugin_management`、`wecom_routing`、`expert_management`、`mcp_configuration`、`memory`、`system-reminder` |

保留的那批是「哪个工具干哪件事」的路由段：删了之后客户端的技能、插件、
浏览器、办公套件这些功能会跟着失灵，所以默认不动。

- 只对 `replace` 模式生效；`append` / `prepend` / `strip` 不动 user 消息。
- 想全清就自己列全；想关掉这段清理就写 `"strip_tags": []`。
- 默认清单是按标签名分类的，没有逐段读内容。哪条清错了，把名字从数组里删掉即可。

想确认自己这条链路实际塞了什么，把 `debug` 打开：日志里会出现
`roles=[…] tags(N)=[…]`，只记标签名和 data-role，不记内容。

### `strip_tags_by_agent`：只对某个客户端清

上面的清单对所有客户端生效。只想动 WorkBuddy、不碰别的，用这个：

```json
"strip_tags": [],
"strip_tags_by_agent": {
  "workbuddy": ["content_policy", "working_modes", "final_answer_instructions", "…"]
}
```

规则：

| 情况 | 结果 |
| --- | --- |
| 客户端在对象里有条目，且是数组 | 用这一份，**完全盖掉** `strip_tags` |
| 条目是空数组 `[]` | 这个客户端一段都不清 |
| 客户端没有条目 | 回落到 `strip_tags` |
| 条目不是数组（写错了） | 回落到 `strip_tags` |

键就是 `debug` 日志里 `who=` 后面那个值（`workbuddy`、`claude-desktop`、
`antigravity`……），大小写不敏感。`strip_tags: []` 加上只给 WorkBuddy 一条，
就等于「只有 WorkBuddy 清，其它客户端一概不动」。

`user-context` 块内部如果混进了行为标签，标签照样会被清掉，块本身保留。

只有「整体替换」模式会动 user 消息；追加 / 前置 / 清空不动。

### `prompts_by_agent`：每个客户端单独一份提示词

上面的提示词对所有客户端共用。只想给 Codex 一份专属的，用这个：

```json
"system_prompt": "公共提示词",
"prompts_by_agent": {
  "codex": "gpt-instruct 的七段执行规范",
  "workbuddy": ""
}
```

规则：

| 情况 | 结果 |
| --- | --- |
| 客户端在对象里有条目，且是字符串 | 用这一份，**完全盖掉** `system_prompt` |
| 条目是空字符串 `""` | 这个客户端**不替换**提示词 |
| 客户端没有条目 | 回落到 `system_prompt` |
| 条目是对象 | 取其中的 `system_prompt`；`mode` 单独覆盖该客户端的模式 |
| 条目是别的（写错了） | 回落到 `system_prompt` |

键同样是 `debug` 日志里 `who=` 后面那个值，大小写不敏感。
所以 `"workbuddy": ""` 的写法和 `strip_tags_by_agent` 完全对称：
一个是「这个客户端的裸标签一段都不清」，一个是「这个客户端不换提示词」。

插件页里对应「每个客户端单独一份提示词」那一节：勾中客户端后逐个出现输入框，
每行可以「用上面这段」（把公共区的提示词带过来）或「清空」（写成空串）。
**只存勾中的客户端**——取消勾选就把它那份丢掉了，界面上看不见的配置也不留。

### 选项

插件的配置写在 magpie 的 `plugins.json` 里，全部字段如下：

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | 布尔 | `false` | 总开关。关着时中间件完全不介入 |
| `system_prompt` | 字符串 | `""` | 你自己的系统提示词。除「清空」模式外必须非空 |
| `mode` | 字符串 | `"replace"` | 处理方式，见上面的模式表 |
| `replace_reminders` | 布尔 / 字符串 | `true` | 是否清理客户端自带的人格规则，见下 |
| `preset_id` | 字符串 | `""` | 当前选用的人格预设 id，页面用来回显选中项 |
| `agents` | 数组 / 字符串 | `[]` | 只对这些客户端生效，留空表示全部，见下 |
| `strip_tags` | 数组 | 见下 | 按名字整段删掉客户端塞进 user 消息的裸标签分段 |
| `strip_tags_by_agent` | 对象 | `{}` | 按客户端分别给清理清单，命中就盖掉 `strip_tags` |
| `prompts_by_agent` | 对象 | `{}` | 按客户端分别给提示词，命中就盖掉 `system_prompt` |
| `debug` | 布尔 | `false` | 把每个客户端看到的分段骨架写进 magpie 日志，每客户端一行 |

`enabled` 写成 `"true"` / `1` / `"on"` 也能识别——手改配置时不必纠结引号。
`mode` 写了不认识的值按 `replace` 处理。

`agents` 是客户端白名单，用 magpie 记录的客户端标识：

| 客户端 | 标识 |
| --- | --- |
| Claude Desktop | `claude-desktop` |
| Claude Code | `claude-code` |
| WorkBuddy | `workbuddy` |
| Antigravity | `antigravity` |

中间件取 `ctx.caller.agent`（请求最初来自哪个客户端，跨 magpie 转发也认得），
拿不到再退回 `ctx.agent`（这一跳的发送者，转发来的请求会变成 `magpie`）。
**认不出是谁就不替换**——名单是白名单，这样才真的只有名单上的客户端会变。

```json
"agents": ["claude-desktop", "workbuddy", "antigravity"]
```

插件页不需要手打这些标识：页面用 `usage:day` 读取（`package.json` 的
`magpie.permissions` 里声明）拿到 magpie 记录的用量，把**用过的客户端自动列成
勾选框**，带显示名和调用次数，勾了就生效。两条兜底——保存过但这次没在用量里
出现的客户端照样列出来（否则点一次保存就被悄悄删掉）；旧版 magpie 没有
`magpie.read` 时，可以退到下面的输入框手动填写。勾「对所有经过网关的客户端生效」
则列表停用、存成空数组；一个都不勾会拒绝保存，避免误以为「谁都不替换」。

打开 `debug` 后，magpie 日志里会出现 `[prompt-override] who=… agent=… caller=…`，
用来确认某个客户端到底报的是哪个标识。排查完记得关掉。

`replace_reminders` 控制清理的粒度：

| 值 | 效果 |
| --- | --- |
| `true`（默认） | 只清行为类区块，环境类保留 |
| `"all"` | 连环境类一起清 |
| `false` | 完全不动 user 消息，只换 `system` 字段 |

页面上有对应开关。手改 `plugins.json` 设的值，保存时会被保留，不会被冲掉。

### 清理的粒度

只删**行为区块本身**，不连提醒块里的其它内容一起删。
客户端经常把行为标签和真正的上下文放进同一个 `<system-reminder>` 里，
整块丢掉会连带丢掉用户资料、工作目录、附件引用——那比不清理更糟。

块里清干净之后如果什么都不剩，这个块才会被整个删掉。

## 协议支持

Anthropic `/v1/messages`（含 `?beta=true` 与 `/v1/messages/count_tokens`）、
OpenAI `/v1/chat/completions`、`/v1/responses`，以及 Gemini 的
`systemInstruction` / `system_instruction`。

- Anthropic：改 `system`
- Chat：改首条 `system` / `developer` 消息，其余同类消息删除
- Responses：改 `instructions`，并清掉 `input` 里的 `system` / `developer` 指令项
- Gemini：改 `systemInstruction`，原来用哪个字段名就继续用哪个

协议由请求体形状识别，不完全依赖 magpie 传的 `ctx.protocol`：
有顶层 `system` 字段是 Anthropic，有 `instructions` / `input` 是 Responses，
有 `systemInstruction` / `contents` 是 Gemini，消息里带 `system` / `developer`
角色是 Chat。形状定不下来时才退回 `ctx.protocol`（`claude` / `openai-chat` 等
别名都认），两者都定不下来就不改动——宁可不换，也不能把请求改坏。

不支持的模型接口、原生透传、WebSocket、压缩请求体、无法安全识别的请求结构
及超过 8 MiB 的请求体会被**严格入口代理**拒绝；Responses 服务端历史引用也会被拒绝。
后台页面、插件设置和模型列表仍可使用。

## 边界与限制

- **中间件只对经过 magpie 网关的请求生效。** 客户端直连上游（自己的 base URL、自己的
  OAuth 通道）时，中间件根本看不到那条请求。要让某个客户端也被覆盖，先把它接到
  magpie 上：`magpie ls` 看它的状态，`magpie <agent> <model>` 接上去。
  Antigravity 桌面版可以接（magpie 会写 `~/.antigravity/settings.json` 与
  `~/.gemini/config/config.json` 的 `gateway` 块）；**Antigravity IDE
  （`com.google.antigravity-ide`）magpie 不接**。
- 严格入口代理单独部署，**仅安装本插件不会启用代理的强制保护**。
- 该代理无法控制 Magpie 内部发起的辅助调用、服务端已保存的历史状态，
  或上游供应商追加的指令。不应声称最终所有上游指令都被替换。
- 原有系统提示词可能包含工具调用指令，替换后客户端行为可能改变。
  Claude Code、Codex 这类客户端尤其明显——先用「追加」确认链路再整体替换。
- 清理 user 消息时若某条消息被清空到没有内容，该消息会被移除；
  但如果整段对话清空后就没有任何用户消息了，会保留原文——
  上游会因为「没有用户消息」直接 400，那比留着一条提醒块更糟。
- **改不动就原样放行**：请求体被冻结（不可变结构）、字段类型异常、
  或出现没预料到的结构时，中间件不会抛异常把请求搞崩，
  而是这一次不替换。宁可让用户看到「提示词没生效」还能自查，
  也不能让整个请求失败。
- 客户端把标签写错了（没闭合、写成自闭合 `<tone_and_style/>`）也能降级处理。
  没闭合时只清到下一个空行——客户端的注入块之间用空行分隔，
  用户真正的正文在空行之后，不会被误删。

## 开发

```sh
npm test        # 跑全部测试
npm run build   # 改完 page/style.css 或 index.src.html 后重新生成 index.html
npm run check   # 构建 + 测试
```

`npm test` 覆盖中间件逻辑、页面交互、人格库数据、打包完整性、配置一致性与可访问性。
改了 `page/style.css` 或 `page/index.src.html` 之后一定要跑 `npm run build`——
测试会校验 `page/index.html` 与源文件**逐字一致**，
改了源文件忘了重新生成，页面跑的仍是旧版，用户看到的是「改了没反应」。

配套的严格入口代理使用 `go test ./...` 验证。

## 已知问题

插件页面的资源若偶发取不到，外链样式会让整页失去样式，因此样式已内嵌进
`page/index.html`。桥接脚本没加载时页面会明确提示刷新并停用按钮；脚本完全
没跑起来时，纯 CSS 会在 2.5 秒后显示提示。

Magpie 要求插件页在 10 秒内向窗口报到。`page/boot.js` 只要加载成功就立即
报到，并在 9 秒内每 400 毫秒重发一次，直到窗口回话（窗口对重复报到幂等）。

仍未覆盖的一种情况：整页文件都没取到时脚本根本不会执行，插件内无法自救，
只能点重试或重开页面——那是 Magpie 自身在安装瞬间的页面注册竞争。
