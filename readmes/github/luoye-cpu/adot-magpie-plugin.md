# Adot for magpie（`opencode-adot-auth`）

把 [all.adot.ai](https://all.adot.ai/modu/home)（SKT 에이닷올）网页端聊天接入 magpie 网关的**供应商插件**。装上后 magpie 里多出一个供应商 `adot` 和一个模型 `adot/adot-chat`，任何能接 magpie 的客户端（OpenAI Chat / Responses、Anthropic Messages、Gemini 格式）都能直接用它，不需要另外起代理进程，也不需要 API Key。

- 登录方式（2 种）：
  1. **访客会话（免登录）** —— 插件自动领取匿名 `SESSION` + `DEVICE_SERIAL_NUMBER`
  2. **已登录账号的 Cookie** —— 粘贴浏览器里 all.adot.ai 的 `Cookie` 头（至少含 `SESSION=…`）
- 零第三方依赖：只有 `index.mjs` + `adot-protocol.mjs` 两个代码文件，跑在 magpie 的 Bun 插件宿主里
- 已内置**回复语言纠正**：避免用英文系统提示的 Agent 调用时上游吐韩文（见下文）
- **回复语言可在插件选项里切换**（中文 / 英文 / 韩语 / 日语 / 跟随用户），**默认简体中文**

> **版本 0.4.0 变更：移除了旧版 adot.ai 多模型支持。** 旧版入口 `adot.ai` 现已 302 跳转到新版 `all.adot.ai`；旧版 37 个模型全部 `modelActive=false`（访客调用任何模型都返回 `not_active_model` / `not_available_model`，KAI 访问码登录入口已关闭），用真实账号登录也未能验证成功。相关代码（`adot-legacy.mjs`、`adot-browser.mjs` 及对应登录方式、37 个模型和测试）已删除，需要时可在 git 历史中找回。

## 关于“调用一直吐韩文”

**原因**（2026-12-16 实测）：all.adot.ai 的上游 Agent 是 `b2c_core_agent`（韩国 SKT 的 에이닷올），**韩语优先**；新版网页协议没有独立的 `system` 角色、没有语言/`locale` 参数、也不看 `Accept-Language`，插件只能把调用方的 system prompt 拼进发给上游的一条用户消息里。当 Agent（例如 OpenCode）每次附带约 12 KB 的**英文** system prompt（外加 13 KB 的英文 tools 定义）时，上游模型会无视用户消息是中文，整段用韩语回答——实测用户问“你好”“你可以用中文和我交流吗”“can you speak English？”，上游分别回了 `안녕하세요! …`、`네, 물론이죠! …`、`네, 영어로 답변드릴 수 있어요! …`。

**插件的处理**（`adot-protocol.mjs` 的回复语言控制）：

1. 根据调用方 system prompt 中**明确**的语言要求（如 `Always reply in English` / `请用中文回答`）或用户最新一条消息的语言（中 / 英 / 韩 / 日）决定回复语言；
2. 在发给上游的文本里**前置语言规则**（`【回复语言规则·必须遵守】请始终使用简体中文回答…`）；
3. 新建会话时插入一组极短的**目标语言预热对话**（`User: 请始终使用简体中文回答…` / `Assistant: 好的…`）并给当前用户消息加语言前缀（`请用简体中文回答。`）；复用会话时只加语言前缀和规则。

实测同一组 OpenCode 形态请求（12 KB 英文 system prompt）下：`你好`、`你可以用中文和我交流吗`、`can you speak English？` 均按用户语言回答。

### 语言设置（插件选项，默认简体中文）

插件默认让上游**固定用简体中文回答**（即使你用英文提问）。在 magpie 里可以通过插件选项切换：

- **界面开关**（供应商编辑器的「插件选项」，都是 Off/On 开关，默认全关 = 简体中文）：
  - `跟随用户语言（关闭则固定中文）`（`reply_auto`）：开启后按客户端 system 提示 / 用户最新消息的语言（中/英/韩/日）回复；关闭时固定中文。
  - `用英文回复`（`reply_en`）、`用韩语回复`（`reply_ko`）、`用日语回复`（`reply_ja`）：开启后固定用对应语言回复，覆盖默认中文。同时开多个时优先级：`reply_auto` > `reply_en` > `reply_ko` > `reply_ja` > 默认中文。
- **JSON 选项 / 环境变量**（可指定任意别名，优先级高于开关）：`replyLanguage`（`zh` / `en` / `ko` / `ja` / `auto`，也接受 `中文` / `English` / `英文` / `日本語` / `한국어` 等）或环境变量 `ADOT_REPLY_LANGUAGE`。
  ```bash
  magpie plugin list                                    # 确认插件名（本地目录安装时为目录名 adot-magpie-plugin）
  magpie plugin options adot-magpie-plugin '{"reply_en": true}'
  magpie plugin options adot-magpie-plugin '{"replyLanguage": "en"}'
  magpie plugin options adot-magpie-plugin off          # 清空选项，回到默认简体中文
  ```
  选项在每次请求时现读，切换后下一条请求即生效。

**局限**：这是对提示词的软约束，不是服务端开关。天气查询、询问“你会说中文吗”这类元问题时，上游偶尔仍会夹带韩文或整段韩文（即使按要求用中文/英文回复）；如果你需要稳定可控的语言/工具能力，建议用其它供应商或 Featherless 的 `skt/A.X-4.0`。

## 安装

```bash
magpie plugin add opencode-adot-auth                      # npm（发布之后）
magpie plugin add github:luoye-cpu/adot-magpie-plugin    # 直接从 GitHub 仓库
magpie plugin add ./adot-magpie-plugin                    # 本地目录就地加载
```

或在 magpie 窗口里：**插件 → 发现** 搜 `adot`，或 **插件 → 已安装 → 添加插件** 填包名、`github:luoye-cpu/adot-magpie-plugin` 或本地目录路径。本地目录是就地加载，每次启动按目录当前内容加载，适合改代码调试。

## 登录

```bash
magpie plugin login adot
#   How do you sign in to Adot?
#     1. 访客会话（免登录）
#     2. 已登录账号的 Cookie
```

| 方式 | 说明 |
| --- | --- |
| 1. 访客会话（免登录） | 不需要输入，插件走 `/api/me` → `/login?type=anonymous` 拿 `SESSION` + `DEVICE_SERIAL_NUMBER` 并保存。匿名访客没有跨会话长期记忆，同一会话内上下文正常；Cookie 过期时自动重建匿名会话。 |
| 2. 已登录账号的 Cookie | 先在浏览器登录 all.adot.ai，开发者工具 → 任意请求的请求头 → 把 `Cookie:` 整段粘贴过来（至少 `SESSION=…`）。插件先用 `/api/me` 验证有效才保存；失效时提示重新登录，不会静默降级成访客。 |

登录信息保存在 magpie 的 `plugin-auth.json`（键为 `adot`），`key` 是插件自己的 JSON 串（`{"v":2,"guest":…,"cookies":{…}}`），不是厂商 API Key。**说明**：访客路径完整实测通过；“已登录账号的 Cookie”用匿名会话 Cookie 验证了完整流程，未用真实个人账号实测。旧版本保存的 key 里若带有 `legacy` 字段会被忽略并兼容读取。

验证：

```bash
magpie plugin                        # 应出现：adot (Adot, 1 model)  signed in
magpie provider test adot adot-chat  # 应出现：✓ chat   xxx ms · adot-chat
magpie quota                         # 显示：访客会话（免登录） / 已登录账号（Cookie）
```

## 使用

```bash
magpie claude adot/adot-chat          # 只适合问答/翻译/总结/代码问答，不支持工具调用
magpie codex  adot/adot-chat
```

任何 OpenAI 兼容客户端把网关当地址即可（本地网关默认 `http://127.0.0.1:3425/v1`，Key 用 `magpie`）：

```bash
curl http://127.0.0.1:3425/v1/chat/completions \
  -H "Authorization: Bearer magpie" -H "content-type: application/json" \
  -d '{"model":"adot/adot-chat","stream":true,"messages":[{"role":"user","content":"你好"}]}'
```

也可以把 `adot/adot-chat` 加入路由组，例如 `magpie group add free-chat models=adot/adot-chat,deepseek/deepseek-chat routing=order`。

## 工作原理（便于上游改版后排查）

上游是新版 all.adot.ai（Nuxt SPA，后端 `https://all.adot.ai`，前端只有 `b2c_core_agent` 一个文本 Agent）：

```
GET  /api/me                                              -> {anonymous|authenticated, ...}
GET  /login?type=anonymous&redirect_uri=%2Fapi%2Fme       -> 302，下发 SESSION cookie
POST /api/v1/conversations  {agent_id}                    -> {id: conversation_id}
POST /api/v1/events?agent_id=<agent>                      -> text/event-stream
     body: {dialog_id: <uuid7>, metadata: {conversation_id, agent_id},
            context: {client: {channel: "web"}, member: {is_guest}},
            message: {role: "user", content: [{type: "text", text}]}}
     答案文本在 block.delta -> delta.content[type=="text"].text
POST /api/v1/events/<dialog_id>/cancel?agent_id=<agent>   -> 取消进行中的回答
```

- 上游一个 `conversation_id` 保留多轮状态，只接收新用户消息；插件用 `ConversationStore` 比对 OpenAI 请求里的对话前缀，未变化时复用同一个 `conversation_id`，system prompt 或历史分支变化时另开新会话，并把 system + 历史 + 当前消息按 `[System]` / `[Conversation history]` / `[Current user message]` 压平成一条消息（见 `buildPrompt`、`buildUpstreamPrompt`）。
- 回复以 OpenAI `chat.completion.chunk`（流式）或 `chat.completion`（非流式）返回；上游 401/429 映射成 HTTP 401/429 供 magpie 切换账号或 failover。
- 回复语言控制见上一节。

## 限制

- **不支持工具调用（function calling）**。上游网页协议没有工具/函数调用能力，`tool_call: false`；Agent 发来的 `tools` 定义会被忽略，模型只回文本。因此 **OpenCode、Claude Code 这类靠工具读写文件/执行命令的编码 Agent 用它只能进行纯文本对话**（它们会收到一段文本后结束，无法执行工具）。适合问答、翻译、总结、分类、路由组成员/兜底。
- **单一模型**：新版只有 `b2c_core_agent`（`adot/adot-chat`），没有 GPT / Claude / Gemini 等模型切换。
- **没有独立 system 角色与采样参数**：`temperature`、`top_p`、`max_tokens`、`stop`、`n>1`（直接 400）等不会传给上游；system 只能拼进消息文本，于是长英文 system 会诱发韩文（插件已做语言纠正，但不能 100% 保证）。
- **仅文本**：图片内容被替换为 `[image omitted]` 占位符；不支持附件、语音。
- **访客限制**：匿名访客没有跨会话长期记忆；上游对访客有配额/限流但未公开，高频或批量调用可能 429；建议个人自用并遵守 adot.ai 服务条款。
- **协议为逆向所得**：上游前端改版可能失效。
- **登录 Cookie 方式**依赖浏览器会话，adot 若轮换 `SESSION` 需要在 magpie 里重新登录。

## 环境变量（可选）

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `ADOT_BASE` | `https://all.adot.ai` | all.adot.ai 上游基地址 |
| `ADOT_AGENT_ID` | `b2c_core_agent` | adot 的 Agent id（全站目前只有这一个文本 Agent） |
| `ADOT_REPLY_LANGUAGE` | `zh` | 回复语言：`zh` / `en` / `ko` / `ja` / `auto`（`auto` 跟随用户/客户端语言）；优先级高于插件选项开关，低于 `replyLanguage` JSON 选项 |

## 开发与测试

magpie 首次用插件时会下载 Bun；本机已缓存的话可直接用同一个二进制跑测试：

```bash
BUN=~/.cache/magpie/bun/1.4.2/magpie-bun.exe   # 视本机缓存版本而定
```

| 文件 | 作用 | 运行方式 |
| --- | --- | --- |
| `test/unit.test.mjs` | 25 个纯逻辑/翻译单测（126 expect）：uuid7、Cookie/凭据、parseMessages、buildPrompt、会话复用/丢弃、SSE 分块解析、`consumeDialog` 去重与兜底、`handleChat` 流式/非流式/错误映射、回复语言控制（语言检测、system 显式语言优先、规则/预热/前缀注入）、语言插件选项（默认中文、开关/别名/JSON/env 优先级、固定语言覆盖自动检测）、插件仅注册 `adot-chat` 并声明 4 个语言开关 | `$BUN test test/unit.test.mjs` |
| `test/live.mjs` | 直连真实 all.adot.ai 的插件对象检查（不经过 magpie）：访客 authorize、loader.fetch 非流式/流式、多轮 `fresh=false`、system 压平 `fresh=true`、Cookie 方法校验、usage、坏请求 400 | `$BUN test/live.mjs` |
| `test/gateway_e2e.py` | 对运行中的 magpie 网关做 12 项端到端检查：`/v1/models`、OpenAI Chat（流式/非流式/多轮/未知模型 404）、Anthropic Messages（流式/非流式）、OpenAI Responses（流式/非流式） | `python test/gateway_e2e.py http://127.0.0.1:3499`（只需标准库） |

### 在隔离沙箱里跑 magpie（不要拿日常在用的 magpie 配置做实验）

```bash
SB=$(mktemp -d)
m() { env HOME=$SB USERPROFILE=$SB XDG_CONFIG_HOME=$SB/.config XDG_CACHE_HOME=$SB/.cache \
          MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./adot-magpie-plugin </dev/null
printf '1\n' | m plugin login adot    # 1 = 访客会话
m plugin --json                       # 看 methods(2) / models(1) / 加载错误
m provider test adot adot-chat        # ✓ chat xxx ms · adot-chat
# 起带网关的沙箱实例（Web 面板放 3498，网关 3499，避免两个端口撞车）：
m web --gateway --no-open --addr 127.0.0.1:3498
# 另一个终端：python test/gateway_e2e.py http://127.0.0.1:3499
```

Windows 上 `HOME` + `USERPROFILE` + `XDG_*` 都要指到沙箱；`magpie web` 的 `--addr` 不要和 `MAGPIE_ADDR` 用同一个端口（Web 面板先占住端口后网关会误判“端口被别的 magpie 占了”）。

### 文件结构

```
adot-magpie-plugin/
├── package.json          # magpie 字段：name / icon / maxConcurrency 2 / summary；npm 包名 opencode-adot-auth
├── index.mjs             # 插件钩子：config / auth.methods(2 种) / auth.loader / auth.usage
├── adot-protocol.mjs     # all.adot.ai 网页协议客户端 + OpenAI Chat 翻译 + ConversationStore + 回复语言控制
├── icon.svg              # 插件卡片图标（package.json 的 magpie.icon）
├── LICENSE               # MIT
├── README.md
├── .github/workflows/
│   └── publish.yml       # 发布 GitHub Release 时自动 npm publish
└── test/
    ├── unit.test.mjs     # bun test
    ├── live.mjs          # 真实上游、不经过 magpie
    └── gateway_e2e.py    # 经过 magpie 网关（OpenAI Chat/Responses + Anthropic Messages）
```

## 卸载

```bash
magpie plugin rm adot      # 或在 magpie 窗口：插件 → 已安装 → Adot → 移除；也可以传添加时的目录路径
```

目录插件是就地加载的，移除插件只是从 magpie 的 `plugins.json` 里删掉这一项并清掉 `plugin-auth.json` 里的登录项，不会删这个文件夹；会话 Cookie 仅用于这个插件，没有其他残留。

## 发布与收录（维护者）

magpie 有三条发现渠道，互不冲突：

| 渠道 | 需要做什么 | 生效时间 |
| --- | --- | --- |
| **npm 搜索**（插件 → 发现里搜索） | `npm publish --access public`。magpie 搜索向 npm 查询 `<关键词> opencode`，展示名字或 keywords 同时含 `opencode` 与 `auth`/`plugin`/`provider` 之一的包。 | 发布后即可搜到 |
| **非官方插件 · GitHub**（插件 → 发现） | GitHub 公开仓库，根目录有 `package.json` 和可加载入口，并给仓库打上 `magpie-plugin` topic。 | 约 10 分钟刷新 |
| **推荐列表**（社区 registry） | 向 [magpie-community/plugins](https://github.com/magpie-community/plugins) 的 `registry.json` 提 PR 加一项。属人工审核，可选。 | 最多每 6 小时 |

发布命令：

```bash
git push -u origin main
# 给仓库打 topic：网页 About 齿轮，或 gh repo edit --add-topic magpie-plugin
npm publish --access public   # 或建 GitHub Release（需仓库 Secret NPM_TOKEN）
```

推荐列表条目（可选）：

```json
{
  "package": "opencode-adot-auth",
  "name": "Adot",
  "icon": "https://raw.githubusercontent.com/luoye-cpu/adot-magpie-plugin/main/icon.svg",
  "providers": ["adot"],
  "summary": {
    "en": "all.adot.ai (Adot / 에이닷올) chat as a provider for magpie.",
    "zh": "把 all.adot.ai（에이닷올）网页端接入 magpie 网关。"
  }
}
```
