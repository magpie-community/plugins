# 汉宫 · hangong v2

> 载荷无关的网关系统提示词投递器 —— 把**你自己选的**系统提示词载荷，投递到经过
> magpie 网关的每个请求里，按供应商 / 模型 / agent 定向生效。

本仓库**不内置任何载荷**。`payloads/` 里的载荷默认由
[hangong-prompt-pack](../hangong-prompt-pack)（提示词仓库）同步而来，载荷内容由
使用者自行选择与负责，来源与授权自负。详见
[提示词仓库与同步](#提示词仓库与同步)、[载荷来源声明](#载荷来源声明)。

---

## 这是什么

一个 [magpie](https://usemagpie.ai) 网关中间件（gateway middleware）+ 一个原生控制台页面。

它在请求里"各协议自己的系统提示词位置"写上你选的载荷：

| 协议 | 落点 |
|---|---|
| `anthropic` | `body.system`（字符串或 text 块数组） |
| `chat` | 消息列表里**第一条** `system` / `developer` 消息（不假定在 `messages[0]`） |
| `responses` | `body.instructions` |
| `gemini` | `body.systemInstruction` / `body.system_instruction` |

一次请求只注入一次（多载荷拼成整块），带有幂等标记，重复经过也不会重复注入。

v2 与 v1 的根本区别：**中间件不再认识任何具体载荷**。v1 把 5 份内置提示词硬编码在
`hangong-prompt.js` 里，还内置了某一套载荷专属的"激活词握手"逻辑。这些都已移除
（见 [历史记录](#历史记录)），现在的中间件只做三件事：查表、拼块、投递。

## 与社区 `@magpie-community/middleware-system-prompt` 的区别

社区版是这件事的基准实现：一个固定的系统提示词，塞进每个请求。够用，但只能"一段文本 + 全量生效"。

汉宫 v2 在同样的 hook 模型上多了三件事：

| 能力 | 社区版 | 汉宫 v2 |
|---|---|---|
| 按**供应商**定向 | 无（只能全局） | `options.providers`，精确匹配 `ctx.provider.id` |
| 多载荷 | 固定一段 | `options.selected` 有序多选，按序拼接，自定连接符 |
| 自定义载荷 | 改代码 | 控制台里粘贴文本即可，存进 `options.custom` |
| 模型 / agent 过滤 | 一般只有全局开关 | `models` + `model_match`（前缀/精确）、`agents` / `agents_off` |
| anthropic 缓存断点 | 少见 | 可选挂 `cache_control`（默认关），并尊重 4 个断点的上限 |
| 幂等 | 无 | `<!--hangong-->` 标记，三种 body 形状都能识别 |

如果你的需求就是"一段固定提示词灌给所有请求"，用社区版更省事。汉宫解决的是
"同一台网关后面挂着好几个供应商，我只想对其中某几个生效，而且要换载荷不用改代码"。

## 安装

```bash
# 从 GitHub 安装（推荐）
magpie plugin add https://github.com/YaoGuaiLi/hangong

# 或本地目录 / 你自己的 fork
magpie plugin add /path/to/hangong
```

## 快速开始

```bash
# 1) 选载荷（先用仓库里的示例试试）
magpie plugin options hangong '{"selected":["workspace/team-conventions"]}'

# 2) 只对 openai 生效
magpie plugin options hangong '{"selected":["workspace/team-conventions"],"providers":["openai"]}'

# 3) 只在 gpt-4 系模型上前缀匹配，并追加到已有系统提示词之后
magpie plugin options hangong '{"selected":["workspace/code-style"],"models":["gpt-4"],"position":"append"}'

# 4) 按目标覆盖：anthropic 追加 + 挂缓存断点，claude 换一份载荷，某路由组关掉
magpie plugin options hangong '{"selected":["workspace/team-conventions"],"targets":{"provider:anthropic":{"position":"append","cache":true},"agent:claude":{"selected":["workspace/code-style"]},"model:group/never-stuck":{"enabled":false}}}'

# 5) 某供应商目标恢复注入（agent 层关了，provider 层救活）
magpie plugin options hangong '{"enabled":false,"targets":{"agent:codex":{"enabled":true}}}'

# 6) 总闸
magpie plugin options hangong '{"enabled":false}'
```

也可以直接在 magpie 的插件页面里点选（见 [控制台页面](#控制台页面)）。

> **默认不注入任何东西。** `magpie.options` 里的 `selected` 默认是空数组 —— 装上一个
> 提示词投递器不该悄悄改变你所有请求的行为。选好载荷之后才会生效。

---

## 设计要点：两个 hook 的分工（必读）

magpie 给了两个 hook，能力边界不一样，这决定了整个注入策略：

| | `onRequest(body, ctx)` | `onProvider(body, ctx)` |
|---|---|---|
| 时机 | 路由**之前** | 路由**之后**，每个 provider 尝试各调一次 |
| 拿得到 | `protocol` `model` `stream` `path` `agent` `caller` `options` `state` | 以上 + `ctx.provider = {id, name, account, model}` |
| **拿不到** | 没有 `provider` | —— |
| 能不能改路由 | —— | **不能**，只能改 body |
| 拿到哪份 body | 原始请求 | `onRequest` 留下的那份（每次尝试都是这一份的起点） |

由此得出注入点的选择规则：**注入点跟着 `options.providers` 走**。

### `providers` 为空（= 全部供应商）→ 在 `onRequest` 注入

不需要 provider 身份，`onRequest` 每个请求都会跑，一次就够。这条路径最简单：
没有 state 传递、没有 hook 顺序依赖，兼容性最好。这也是**默认路径**。

### `providers` 非空（= 只对指定供应商）→ 在 `onProvider` 注入

必须等到路由之后才知道这次请求打到哪个 provider，所以只能在 `onProvider` 里做。
`onRequest` 此时**只做过滤和准备**：跑完 agent / model 过滤、把载荷解析成整块文本，
把这份"计划"写进 `ctx.state.hangong`，然后返回 `undefined`（不改请求）。

`onProvider` 拿回计划，用 `ctx.provider.id` 精确匹配（大小写/空白归一后比较，
不是前缀匹配），命中才注入。

### 怎么保证"不漏"和"不重"

**不漏**：`onProvider` 对每个 provider 尝试都会调用一次，所以只要这次请求真的被路由到
某个目标 provider，它一定会拿到注入。

**不重**，两道互相独立的锁：

1. **计划模式锁**（`onProvider` 的第一道判断）：`ctx.state.hangong.mode` 是
   `"request"` 还是 `"provider"`。`onRequest` 已经注入过的请求，`mode` 是 `"request"`，
   `onProvider` 见到就直接返回。这道锁处理的是"`providers` 为空时两个 hook 都会跑"的
   情况。
2. **幂等标记锁**（`inject()` 的入口）：注入块首行是 `<!--hangong-->`。注入过的 body
   再进来（重复 hook、重复中间件实例、用户自己又加了一遍），检测到标记就不再注入。
   检测覆盖三种 body 形状：字符串、text 块数组、`{parts:[]}`。

两道锁都能独立挡住双注入，任意一道因为 magpie 行为变化失效，另一道仍然生效。

另外 `ctx.state` 万一没在 hook 之间共享（文档说共享，但我们不赌），`onProvider` 会
`readState(ctx) || makePlan(...)` 回退重算 —— provider 定向不会静默失效。

代码位置（`hangong.middleware.js`）：

| 位置 | 作用 |
|---|---|
| `makePlan()` | 过滤器顺序 + 载荷解析 + 决定 `mode` |
| `makePlan()` 末尾的 `mode: providers.length \|\| hasProviderTargets ? "provider" : "request"` | **注入点选择的唯一判据**（`hasProviderTargets` = `targets` 里存在 `provider:*` 键） |
| `onRequest()` | 写 state；只有 `mode === "request"` 才注入 |
| `onProvider()` | 读 state（或回退重算）；只有 `mode === "provider"` 且 provider 命中才注入；命中 provider target 时经 `effectivePlan()` 并入覆盖 |
| `inject()` 首行 `alreadyMarked()` | 幂等标记锁 |

---

## 选项

全部字段、默认值、含义。通过 `magpie plugin options hangong '<json>'` 或控制台页面写入。

| 字段 | 类型 | 默认 | 含义 |
|---|---|---|---|
| `enabled` | bool | `true` | 总闸。`false` 时两个 hook 都不动。 |
| `providers` | string[] | `[]` | `[]` = 全部供应商，**在 onRequest 注入**；非空 = provider id 列表，**在 onProvider 精确匹配后注入**。 |
| `models` | string[] | `[]` | `[]` = 全部模型；否则按 `model_match` 判定 `ctx.model`。 |
| `model_match` | `"prefix"` \| `"exact"` | `"prefix"` | 模型匹配方式。 |
| `agents` | string[] | `[]` | 白名单：只对这些 agent 生效。空 = 全部。 |
| `agents_off` | string[] | `[]` | 黑名单：这些 agent 不注入。`agents` 优先级更高。 |
| `selected` | string[] | `[]` | **有序**载荷 id 列表。多项按顺序拼接后整体注入一次。自定义载荷写 `custom:<id>`。空 = 不注入。 |
| `separator` | string | `"\n\n"` | 多载荷之间的连接文本。 |
| `override` | bool | `true` | 请求里已有系统提示词时是否仍然注入。`false` = 遇到已有系统提示词就整条跳过。 |
| `position` | `"prepend"` \| `"append"` | `"prepend"` | 注入内容放在已有系统提示词的前面还是后面。`prepend` 的共享前缀更稳定，利于缓存。 |
| `cache` | bool | `false` | anthropic 协议下是否给注入块挂 `cache_control: {type:"ephemeral"}` 断点。**默认关**：`system` 保持字符串形态，兼容性最好；显式 `{"cache": true}` 才开启（开 = 块数组 + 断点）。 |
| `custom` | `[{id,name,text}]` | `[]` | 自定义载荷，由控制台页面写入。`selected` 里用 `custom:<id>` 选中。 |
| `targets` | `{目标: 覆盖项}` | `{}` | 按目标覆盖（供应商 / agent / 模型前缀级）。键为 `provider:<id>` / `agent:<id>` / `model:<prefix>`，值是覆盖项，见[下一节](#按目标覆盖targets)。 |

**过滤器顺序固定**：`enabled`（可被 targets 逐层覆盖，见下一节）→ agent（`agents` / `agents_off`）→ model → provider。
先便宜的后贵的，也让"关掉总闸"永远是最优先的短路。

**agent 判定同时看 `ctx.agent` 和 `ctx.caller.agent`。** 经 Remote magpie 转发过来的
请求，`ctx.agent` 是传输方 `"magpie"`，真正的来源 agent 在 `ctx.caller.agent` 里
（magpie 文档自己的示例也是看 `ctx.caller.agent`）。只认 `ctx.agent` 会让链式转发的
请求认错身份，所以白名单/黑名单都是"任一命中即算命中"。

**上限**（`hangong-payloads.js` 的 `LIMITS`，页面会提示）：单条自定义载荷 ≤ 200K 字符，
自定义载荷总数 ≤ 20 条。**超限是整条拒绝并提示，不静默截断**。

### anthropic 的缓存断点

**默认关**（`cache: false`，或不写这个字段）：anthropic 的 `system` 保持字符串形态，
对第三方"anthropic 兼容"端点兼容性最好。显式 `cache: true` 时，anthropic 协议的注入块
会带上 `cache_control: {type:"ephemeral"}`，且 `system` 会变成 `[{type:"text",...}]`
块数组（不这样挂不上断点）。

已知细节：anthropic 整个请求最多 4 个断点，且 `system` + `tools` + `messages` 共用这 4 个
名额。所以中间件会先数一遍已有的断点，**已经 4 个就不再争加**（不会把别人的断点挤掉，
也不会发一个会被 API 拒绝的请求）。

### 按目标覆盖（targets）

同一台网关后面不同的供应商 / agent / 模型常常需要不同的注入参数。`options.targets` 允许
按目标覆盖全局设置，**三种目标键**：

| 键 | 判定时机 | 语义 |
|---|---|---|
| `provider:<id>` | 路由后（`onProvider`，按 `ctx.provider.id`） | **该供应商承接的请求**都注入 |
| `agent:<id>` | 路由前（`onRequest`，按 `ctx.agent` / `ctx.caller.agent`） | **该 agent 发出的请求**都注入 |
| `model:<prefix>` | 路由前（`onRequest`，按 `ctx.model` / `body.model` 前缀） | **请求模型命中该前缀**的都注入（路由组卡片存 `model:group/<id>`，magpie 里路由组就是以 `group/<id>` 为模型 id 请求的） |

```json
{
  "selected": ["workspace/team-conventions"],
  "targets": {
    "provider:anthropic": { "position": "append", "cache": true },
    "agent:claude": { "selected": ["workspace/code-style"], "separator": "\n\n" },
    "model:group/never-stuck": { "enabled": false },
    "model:gpt": { "enabled": true, "position": "append" }
  }
}
```

值是覆盖项，**可覆盖字段固定六个**：`enabled` / `selected` / `position` / `override` /
`cache` / `separator`。其余字段（`agents` / `models` / `providers` 等列表闸门）不能按
目标覆盖，始终按全局 options 判定。归一化只认三种键，未知键忽略；`enabled` 只认布尔。

**合并顺序（从粗到细，逐层覆盖）**：

```
全局 options ← agent target ← model target ← provider target
```

越具体越后应用 —— model 覆盖 agent，provider 覆盖前面所有层。多个 model 前缀同时
命中时取**最长**的那个（最具体）。前缀匹配不区分大小写。

**`enabled` 是 targets 里唯一能动的「闸门」字段**：`{"enabled": false}` = 该目标
不注入；`{"enabled": true}` = 恢复注入。规则：**任何一层显式 `false` 且没有被更
具体层覆盖 → 整条跳过；默认（不写该字段）= 继承上一层；最具体层的显式布尔
（无论真假）总是赢。** 例如：

| 全局 | agent 层 | model 层 | provider 层 | 结果 |
|---|---|---|---|---|
| `true` | — | — | — | 注入 |
| `false` | — | — | — | 不注入 |
| `false` | `true` | — | — | 仅该 agent 注入 |
| `true` | `false` | — | — | 该 agent 不注入，其余照常 |
| `false` | `false` | `true` | — | 仅该 agent 且模型命中的注入 |
| `true` | `false` | — | `true` | 仅命中该 provider 的注入（provider 救活 agent 的关） |
| `true` | — | — | `false` | 只有命中该 provider 的不注入 |

**`position` 只有 `"prepend"`（默认）和 `"append"` 两个值，不存在第三个**。传别的值
按未设置处理：这一层的覆盖被丢弃，落到下一层的值；各层都未设置则默认 `prepend`。

agent 身份与模型前缀都在 `onRequest` 阶段就能判，agent / model 覆盖在计划阶段直接
并入。provider 身份只有路由之后（`onProvider`）才知道，所以：

> **`targets` 里存在任何 `provider:*` 键时，注入强制走 provider 模式 —— 即使全局
> `providers` 为空。** 这是明确的产品决定：provider 覆盖必须等路由后拿到
> `ctx.provider.id` 才能判定，"空 = 全部供应商走 onRequest" 的默认路径在这里不适用。
> 副作用：设了 provider target 后，**全部注入都发生在 `onProvider` 阶段**（包括
> 没有被 target 命中的供应商，它们按全局设置注入）。不想要这个行为就别用
> provider target，只用 agent / model target。**model 目标不改变注入模式。**

provider target 的 `selected` 甚至可以救活一个全局 `selected` 为空的配置：全局没选
载荷时，未命中 target 的供应商不注入，命中的那个按 target 的 `selected` 注入。

---

## 载荷

### 提示词仓库与同步

载荷的内容本体放在独立的提示词仓库
[hangong-prompt-pack](../hangong-prompt-pack)（或你的任何 fork），本仓库只是
**投递器**；两者之间的**唯一桥**是 `scripts/sync-pack.mjs`：

```
┌──────────────────────────┐      sync-pack（唯一桥）      ┌──────────────────────────┐
│  hangong-prompt-pack     │  ── 镜像 categories/**/*.md ─▶  hangong                 │
│  内容本体：载荷文本        │     只增改不删除，锁定来源     │  payloads/ → 构建内联表    │
│  （分类 = 让模型做什么）   │     写 pack.lock.json         │  → 中间件按协议投递        │
└──────────────────────────┘                               └──────────────────────────┘
```

- pack 是**内容本体**：载荷源文件、分类（按「载荷让模型做什么」分域，不按模型 /
  供应商分）、构建产物 `dist/`。改内容在 pack 仓库里改。
- hangong 是**投递器**：不关心载荷内容，只管查表、拼块、按协议落点注入。
  改投递行为在本仓库里改。
- sync 是**唯一桥**：`payloads/` 里的 pack 载荷一律来自 sync，不建议手改
  （下次 sync 会覆盖）；本地自建载荷放 `payloads/` 顶层或自己的子目录，sync
  永远不碰它们。

用法：

```bash
# 首次：记录来源并拉取（git url 用 git clone --depth 1；本地路径直接读）
node scripts/sync-pack.mjs ../hangong-prompt-pack
# 等效：npm run sync -- ../hangong-prompt-pack

# 之后：不带参数，默认拉取锁定来源的最新版（这是默认行为）
node scripts/sync-pack.mjs

# pack 里已不存在的载荷要清掉时才加 --prune（本地自建载荷永远不会被删）
node scripts/sync-pack.mjs --prune
```

sync 的规则：

| 规则 | 说明 |
|---|---|
| 只增改不删除 | pack 的 `categories/**/*.md` 镜像进 `payloads/`（保留分类子目录）；**本地自建载荷不会被 sync 清掉** |
| 锁定来源 | 来源、pack 版本、syncedAt、每份载荷 sha256 记在 `pack.lock.json`；不带参数的 sync 拉的就是它 |
| 幽灵记录 | pack 里删掉的载荷，普通 sync 会在锁里留 `missing:true` 记录（不删文件），之后的 `--prune` 才真正删 |
| 自动构建 | sync 完自动跑 `scripts/build-payloads.mjs` 重新生成载荷表 |

### 格式与来源标注

每个载荷是 `payloads/` 下的一个 `.md` 文件（支持分类子目录），frontmatter 标元数据，
正文就是注入文本：

```markdown
---
id: workspace/team-conventions
name: 团队协作约定
source: https://example.com/original-author    # 或 "自写，2026-01"
license: MIT
---

正文从这里开始，逐字注入。不做模板替换。
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | **= 相对 `payloads/` 的路径去掉 `.md`**（子目录文件带斜杠，如 `workspace/team-conventions`；顶层文件就是文件名）。构建校验 id 与路径一致。就是 `selected` 里写的值。 |
| `name` | 是 | 下拉里显示的名字 |
| `source` | 是 | 来源：URL、作者、或"自写 + 日期"。**留空构建失败** |
| `license` | 是 | 许可证标识。**留空构建失败** |

目录名 / 文件名每级只允许小写字母、数字、`. _ -`。带斜杠的 id 走中间件同一套
`hasOwnProperty` 查表，原型链安全不受影响。

**来源标注要求**：`source` 与 `license` 是硬性必填，构建脚本会校验。转载必须能说清
出处与授权；改写别人的载荷要在 `source` 里写明"基于 X 改写"；拿不到授权、来源不明、
付费内容**不要**放进本目录。详细约定见 [`payloads/README.md`](payloads/README.md)。

### 构建

```bash
node scripts/build-payloads.mjs          # 生成
node scripts/build-payloads.mjs --check  # 只校验产物是否与源一致（CI 用）
```

递归扫描 `payloads/**/*.md`（含分类子目录），生成两个**需要提交**的产物：

| 产物 | 用途 |
|---|---|
| `hangong-payloads.js` | 中间件 import 的载荷表（`PAYLOADS` + `PAYLOAD_META`，含每条正文的 sha256） |
| `page/payloads.js` | 控制台下拉用的轻量清单（id / name / 字数 / 上限常量，不含正文） |

为什么必须内联提交：网关运行时是 **moejs**（Go 写的 JS 引擎），**没有 fs、没有 fetch、
没有 timers、没有 node_modules**，只能相对 import 插件自己目录里的文件。运行时读不了
`.md`，载荷正文只能以 JS 模块的形式进包。`PAYLOAD_META` 里的 sha256 就是给你核对
"产物里的正文 = 源文件里的正文"用的。

### 自定义载荷

控制台页面在 `sandbox="allow-scripts"` 的 iframe 里：没有网络、没有 localStorage、
不能读写文件。所以页面里"粘贴文本 + 起名 + 添加"的载荷写进 `options.custom`：

```json
{
  "custom": [{ "id": "mine", "name": "我的团队约定", "text": "……" }],
  "selected": ["custom:mine", "workspace/code-style"]
}
```

`custom:<id>` 这个命名空间是刻意的：它让自定义载荷和内置载荷的 id 不可能撞车
（内置 id 不允许带 `custom:` 前缀前的冒号语义——查询时按前缀分派到两张表）。

---

## 载荷来源声明

**本仓库不内置任何载荷。** `payloads/` 目录下的载荷由 sync-pack 从提示词仓库镜像而来
（当前是 [hangong-prompt-pack](../hangong-prompt-pack) 的三份**中立**载荷：团队协作
约定、代码风格约定、中文简洁技术写作），只是内容来源的默认值，不是产品功能的一部分，
也不会默认生效（`selected` 默认空）。要换成你自己的 pack，sync 你自己的来源即可。

使用者锁定的提示词仓库里有什么、往 `payloads/` 里放什么、通过 `options.custom` 粘贴
什么，由使用者自行负责：**载荷的来源、授权、合法性以及使用后果，均由使用者承担。**
本项目的作者不对第三方载荷的内容主张任何权利，也不对其使用后果负责。请遵守你所在
司法辖区的法律、你所用模型服务商的服务条款，以及你所处环境的授权边界。

### 历史记录

如实记录，避免误解：

- **v1.x（≤ 1.3.0）确实随包分发过 5 份具体的系统提示词载荷** —— 面向 CT/攻防工作台的
  长提示词（含反拒绝、行为约束一类的写法），出自"寒霜 v5.2"一脉，经 `ksmord` 的
  `poxian` fork 做过净化后以"5 份 cleaned builds"的形式内置，分别标记为
  `v52` / `v5` / `v4` / `v3` / `variantb`。
- 当时中间件 `hangong.middleware.js` 直接 import 这份库并**硬绑定**，还内置了一套只对
  那批载荷有意义的"激活词握手轻路由"（收到固定词就回一句固定话术，跳过完整提示词）。
- **v2.0.0 把绑定整体拆掉了**：中间件改为 import `hangong-payloads.js`（由 `payloads/`
  构建），握手逻辑整段删除，`prompts/` 下的硬绑定移除。
- **v2.0.1 删除了 `hangong-prompt.js`**（5 份载荷的构建产物，git 历史里仍可找回）。
  仍在仓库里、但**不被任何代码引用**的历史产物：`assets/hangong-prompt.md`（v5.2 源文本）、
  `scripts/build-prompts.mjs` / `scripts/build-prompt.mjs`（旧构建链）。
- 本仓库的 `LICENSE` 是 MIT，覆盖的是**代码**，不覆盖任何第三方载荷文本。

## 控制台页面

`page/index.html` + `page/app.js`，零依赖、零网络、零存储，全部读写走
`magpie.options.get` / `magpie.options.set`。页面顶部**三枚选项卡**：

### 供应商页

- 列出**所有供应商 + 路由组**：供应商来自运行时 `magpie.read("providers:list")`
  （`package.json` 已声明权限；拿到的是当前 magpie 里真实存在的 id+name），失败 /
  旧版无此能力时回退到构建时快照 `page/magpie-data.js`（页面顶部显示回退提示）；
  路由组来自快照的 `ROUTING_GROUPS`。
- **卡片 / 列表双视图**（可切换，默认卡片），另有搜索框。
- 每张卡可单独配置：右侧**三态开关**（继承 → 开 → 关，对应 targets 里的 `enabled`
  覆盖：不写 = 继承全局，`true` = 强制注入，`false` = 强制不注入）；点卡片主体展开
  配置抽屉：**载荷多选（行式勾选 + 顺序）**、position、override、cache、separator。
- 卡片右上角**「清除配置」** = 删除该 target 条目，回到继承全局；已配置的卡片带
  左侧 accent 竖条 + 「已配置」角标，一眼看出哪些目标有覆盖。
- 路由组卡片的目标键是 `model:group/<id>`（见 targets 一节）。

### Agent 页

与供应商页同构，目标是 agent（快照 `AGENTS` + `page/agents.js` 静态名单按 id 合并）。
**语义差别**（供应商页顶部也有同样的提示）：

- **供应商目标** = 该供应商**承接**的请求都注入（路由之后判 `ctx.provider.id`）；
- **agent 目标** = 该 agent **发出**的请求都注入（路由之前判 `ctx.agent` /
  `ctx.caller.agent`，不改变注入点）。

### 设置页

- **插件级设置**：总开关 `enabled`、全局默认注入配置（全局载荷多选 + 顺序、
  position、override、cache、separator、models + model_match）。
- **高级全局筛选**（默认收起）：供应商定向白名单、agent 白名单 / 排除 —— 这些是
  全局过滤器，与目标页的按目标覆盖相互独立。
- **自定义载荷管理**：粘贴文本 + 起名即加入（`custom:<id>`），存 `options.custom`。
- **信息区**：插件版本、载荷包来源 / 版本 / 同步时间 / 个数（构建时从
  `pack.lock.json` 注入 `page/payloads.js` 的 `window.HG_PACK`，页面读它显示）、
  今日调用数（`magpie.read("usage:summary", {period:"today"})`，已声明权限，
  读失败或结构对不上就隐藏这一行）、命令行等效写法。

### 共通行为

- **选项卡只是视图，不是新数据**：三个页面最终写进同一个 `options` 结构
  （`targets` 三种键 + 全局字段 + `custom`）。
- **保存防抖**：`magpie.options.set` 每秒最多一次，所以任何改动先排队，**1 秒静默后
  自动写回**（连续点几张卡的开关，1 秒内只 set 一次）；「立即保存」跳过等待马上写；
  写入间隔不足 1 秒时自动排队补齐。
- 脏检测**先归一化再逐字段比较**（不直接 `JSON.stringify` 比字符串）：列表类字段
  排序后比（顺序无关），载荷 `selected` 保留顺序比（顺序有意义）。
- 选项卡栏键盘可达（Tab 进入，方向键 / Home / End 切换）；`Ctrl/Cmd+S` 立即保存。
- **UI 与 magpie 窗口同风格**：样式尽量留给 bridge 注入的基础样式（字体、颜色、
  按钮、输入框），自己的 CSS 只做布局且全部用 `--magpie-*` 变量；`magpie.onTheme`
  切换深浅色时自动跟随。行式卡片（左图标 + 名称 + 副标题，右开关）仿 magpie 的
  供应商 / 路由组界面。
- 页面脚本是**普通 `<script>`**，不是 ES module —— 沙箱 iframe 里的模块 base 解析
  不可靠。
- 添加自定义载荷后 1 秒静默即写回，下一个请求生效。

页面**不能读写文件**，这是沙箱限制，不是没做。

## 局限

1. **页面不能读写文件。** 自定义载荷只能存进 `plugins.json` 的 `options.custom` 里。
   要版本化、要进 git 的载荷，请写 `payloads/*.md` 再构建。
2. **`ctx.state` 是否共享依赖网关实现。** 文档说同一次请求的 hooks 之间共享，我们依赖了
   这一点，但 `onProvider` 有回退重算，所以即使不共享也不会漏。代价是那种情况下每个
   provider 尝试会多算一次。
3. **`onRequest` 拿不到 provider。** 所以"按供应商定向"只能在 `onProvider` 里做，也就意味着
   这条路径必须依赖 body 在 hook 之间的可见性。
4. **anthropic 的 `system` 会变成块数组。** 仅当 `cache: true` 且原本没有系统提示词时，
   `system` 从字符串变成 `[{type:"text",...}]`（不这样没法挂 `cache_control`）。`cache`
   默认关，`system` 保持字符串形态；如果你接的第三方"anthropic 兼容"端点只认字符串，
   保持默认（或显式 `{"cache": false}`）即可。
5. **一个请求只注入一次。** 多载荷是拼成整块注入，不是多次插入不同位置。
6. **没有流式响应层面的能力。** 只改请求 body，不碰响应。
7. **`prompts/` 的历史遗留文件仍在包里。** 它们不被引用，但确实还在仓库中（见
   [历史记录](#历史记录)）。

## 测试

零依赖，`node hangong.test.mjs`：

```bash
node hangong.test.mjs     # 123/123 cases passed
```

覆盖注入点策略（onRequest / onProvider / 不双注入）、provider 不匹配、模型前缀与精确
匹配、多载荷顺序与连接符、自定义载荷、原型链输入、四协议落点、chat 双 system 规避、
gemini 字符串形态保留、responses 裸字符串 input、总闸、幂等标记三种形状、anthropic
4 断点上限、按目标覆盖（targets 合并顺序 全局←agent←model←provider / enabled 层叠
覆盖 / model 前缀与路由组目标 / 强制 provider 模式 / 非法 position / 畸形输入）、
提示词仓库同步（本地 fixture 拉取 / 只增改不删除 / --prune / 递归构建 / 带斜杠 id
查表）、构建产物 sha256 一致性。

## 目录结构

```
hangong.middleware.js   # 中间件本体（onRequest + onProvider）
hangong-payloads.js     # 构建产物：载荷表 + LIMITS + MARKER（勿手改）
payloads/               # 载荷源文件（*.md + README 说明）
page/
  index.html            # 控制台页面（三选项卡：供应商 / Agent / 设置）
  app.js                # 页面逻辑（目标卡 + 抽屉编辑器 + 防抖保存）
  payloads.js           # 构建产物：页面用载荷清单 + pack 元数据（勿手改）
  agents.js             # 已知 agent 名单（输入建议用）
  magpie-data.js        # 构建产物：本机 magpie 状态快照（agent/模型/路由组，勿手改）
scripts/build-payloads.mjs   # 载荷构建链
scripts/extract-magpie-data.mjs  # 从本机 magpie 状态提取 page/magpie-data.js
hangong.test.mjs        # 零依赖测试
assets/hangong-prompt.md     # 历史产物：v5.2 源文本（已解耦，不引用）
cases.json              # 历史产物：v1.x 测试夹具（新测试不再使用）
```

## 致谢与归属

- **`ksmord/poxian`**（MIT，fork 自本仓库）：中间件里的若干正确性修复移植自该 fork ——
  幂等标记检测、`Object.prototype.hasOwnProperty.call()` 防原型链、外层 try/catch 兜底、
  anthropic 4 断点上限、chat 协议扫首条 system 而非假定 `messages[0]`、responses 裸字符串
  `input`、gemini 字符串形态 `systemInstruction` 保留原文。
- 社区 `@magpie-community/middleware-system-prompt`：这套 hook 用法的基准参照。
- [magpie](https://usemagpie.ai) 的网关与 [moejs](https://usemagpie.ai/docs/plugins) 运行时。

## License

MIT，见 [LICENSE](LICENSE)。仅覆盖代码，不覆盖任何第三方载荷文本。

---

## English

### What it is

A payload-agnostic system-prompt delivery middleware for the [magpie](https://usemagpie.ai)
gateway, plus a zero-dependency control page. It puts **a prompt you choose** into each
protocol's own system-prompt slot — `anthropic.system`, the first `system`/`developer`
message for `chat`, `responses.instructions`, `gemini.systemInstruction` — once per request,
idempotently, and only where you asked it to.

**This repository ships no payloads of its own.** `payloads/` mirrors the neutral
examples from the [hangong-prompt-pack](../hangong-prompt-pack) repository via
`scripts/sync-pack.mjs` (team conventions, code style, concise Chinese writing).
You bring your own; provenance and licensing are yours to establish. The plugin
injects nothing by default (`selected` defaults to `[]`).

### How the injection point is chosen

magpie exposes two hooks with different capabilities:

- `onRequest(body, ctx)` runs **before** routing. It sees `protocol`, `model`, `agent`,
  `caller`, `options`, `state` — but **no provider**.
- `onProvider(body, ctx)` runs **after** routing, once per provider attempt. It adds
  `ctx.provider = {id, name, account, model}`. It cannot change routing, only the body.
  Every attempt starts from the body `onRequest` left behind.

So the injection point follows `options.providers` — except that **any `provider:*` key in
`options.targets` forces the `onProvider` path** (a provider-targeted override can only be
resolved after routing, even when `providers` is empty):

| `providers` | Injected in | Why |
|---|---|---|
| `[]` (all providers), no `provider:*` targets | **`onRequest`** | No provider identity needed; one hook, every request, best compatibility |
| non-empty, or any `provider:*` target | **`onProvider`** | Only known after routing; matched against `ctx.provider.id` |

`onRequest` never injects on the provider-targeted path — it only applies the
`enabled` → agent → model filters, resolves the payload block, and stores the plan in
`ctx.state.hangong`, returning `undefined`.

**Never missing:** `onProvider` fires for every provider attempt, so a request routed to a
targeted provider always gets the payload.

**Never double:** two independent locks. (1) The plan records `mode: "request" | "provider"`;
`onProvider` returns immediately unless `mode === "provider"`, which covers the case where
both hooks run. (2) Every injected block starts with `<!--hangong-->`; `inject()` refuses to
run when a marker is already present in the target field (string, text-block array, or
`{parts:[]}` shapes). Either lock alone prevents duplication, so a change in gateway
behaviour cannot silently cause double injection. If `ctx.state` were not shared,
`onProvider` falls back to recomputing the plan (`readState(ctx) || makePlan(...)`).

### Options

| Field | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | bool | `true` | Master switch; `false` stops both hooks |
| `providers` | string[] | `[]` | `[]` = all (inject in `onRequest`); otherwise provider ids (inject in `onProvider`) |
| `models` | string[] | `[]` | `[]` = all models, else matched with `model_match` |
| `model_match` | `"prefix"`\/`"exact"` | `"prefix"` | Model matching mode |
| `agents` | string[] | `[]` | Allowlist of agents; empty = all |
| `agents_off` | string[] | `[]` | Denylist of agents; `agents` wins |
| `selected` | string[] | `[]` | **Ordered** payload ids, joined into one block; `custom:<id>` for custom payloads |
| `separator` | string | `"\n\n"` | Joiner between payloads |
| `override` | bool | `true` | Inject even when a system prompt already exists |
| `position` | `"prepend"`\/`"append"` | `"prepend"` | Before or after an existing system prompt |
| `cache` | bool | `false` | anthropic `cache_control` breakpoint (max 4, never fights for one). **Off by default**: `system` stays a string for best compatibility; explicit `{"cache": true}` enables it (block array + breakpoint) |
| `custom` | `[{id,name,text}]` | `[]` | Custom payloads written by the control page |
| `targets` | `{target: overrides}` | `{}` | Per-target overrides, keyed `provider:<id>` / `agent:<id>` / `model:<prefix>`; overridable fields: `enabled` / `selected` / `position` / `override` / `cache` / `separator`. Merge order: global ← agent ← model ← provider (most specific wins). `enabled` is layer-stackable: any explicit `false` not overridden by a more specific layer skips the request; the most specific explicit boolean always wins. Model targets prefix-match `ctx.model` (fallback `body.model`); routing-group cards store `model:group/<id>`. `position` only accepts `"prepend"` / `"append"` — anything else is treated as unset. Any `provider:*` key forces injection to happen in `onProvider` (see above); model targets do not. |

Filter order is fixed: `enabled` (layer-stacked by targets: global ← agent ← model ← provider) → agent → model → provider.

### Payloads and provenance

Payload content lives in a separate repository —
[hangong-prompt-pack](../hangong-prompt-pack) (or any fork of it). Categories there
are organized by **what the payload makes the model do**, not by model or provider.
`node scripts/sync-pack.mjs` mirrors `categories/**/*.md` into `payloads/`
(add/update only — local payloads are never touched; `--prune` removes ones the pack
no longer has), records the pack version and a sha256 per payload in `pack.lock.json`,
and re-runs the build. Run with no argument it pulls **the latest** from the locked
source.

Each payload is a Markdown file under `payloads/` (category subdirectories allowed)
with `id` (relative path without `.md`), `name`, `category`, `source`, `license`
frontmatter — `source` and `license` are **required**, and the build fails without
them. `node scripts/build-payloads.mjs` scans recursively and generates
`hangong-payloads.js` (imported by the middleware, includes a sha256 per payload)
and `page/payloads.js` (list for the page). Both artifacts are committed because
the runtime is **moejs**: no fs, no fetch, no timers, no `node_modules` — only
relative imports of files inside the plugin directory.

Anything you put in `payloads/` or paste into `options.custom` is your responsibility,
including its provenance, licensing and lawful use.

### Limitations

The control page runs in a `sandbox="allow-scripts"` iframe with no network and no storage,
so custom payloads live in `options.custom` (i.e. `plugins.json`) and cannot be read from or
written to files. `magpie.options.set` is rate-limited to one call per second, so the page
debounces writes: edits queue up and auto-save after 1s of quiet (or the *Save now* button);
consecutive card toggles within a second produce a single `set`. Provider and agent cards
override global settings per target; the tabs are views over the same `options` object, not
new data. `cache` is **off by default**, so `body.system` keeps its string form for best
compatibility; with `cache: true` it becomes a text-block array when a request had no system
prompt (required to carry `cache_control`) — keep it off for strict Anthropic-compatible
endpoints that only accept a string. One injection per request: multiple payloads are joined
into a single block. Request bodies only; responses are untouched.

### Credits

Correctness fixes ported from **`ksmord/poxian`** (MIT, forked from this repository):
idempotency markers, `Object.prototype.hasOwnProperty.call()` lookups, outer try/catch,
the 4-breakpoint cap, scanning for the first `system`/`developer` message, bare-string
`responses.input`, and preserving string-form `gemini.systemInstruction`.

## License

MIT (see [LICENSE](LICENSE)) — covers the code only, not any third-party payload text.
