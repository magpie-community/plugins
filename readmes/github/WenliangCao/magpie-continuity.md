# 长聊续航 · Magpie Continuity

一个 Magpie 网关插件，同时提供**上游 100 轮限制探测**、**按供应商白名单精准折叠旧历史**、Codex 长对话续接和空白进度消息过滤。按路由实际选中的 GPT 模型识别，支持直连、自动路由与自定义组。使用 strict TypeScript 开发，仓库内附可直接加载的 JavaScript，零第三方运行时依赖。

## 为什么需要探测再加入 `foldProviders`

并非所有中转站都卡 100 轮上限：对**不卡轮数**的上游做历史折叠反而会清掉早期工具输出与 Prompt 缓存，让长任务体验变差。建议先探测，再仅把真正卡轮数或静默截断历史的供应商加入 `foldProviders`；其余渠道仍可正常享受空白进度过滤与 `/compact` 续聊，且保留完整原生上下文。

### 方式一：在 Magpie 界面一键检测与可视化设置（推荐）

启用插件后，从 Magpie 侧栏进入 **「长聊续航」** 页面（由本机 `127.0.0.1:3486` 服务提供，支持桌面端与 `magpie web`）：

1. 页面会**自动为每家供应商选用其最新的 GPT 模型**（若一家供应商提供多个 GPT 模型，可在列表中下拉切换）。点击 **「检测所有上游」**，对每个已启用的 GPT Responses 渠道发送 `1 轮存活对照 + 105 轮极短消息 + 105 次极短工具调用`（带首轮口令校验，绕过本插件折叠中间件），并同步执行 `/v1/responses/compact` + 仅密封块口令回放的**云端原生压缩闭环检测**。
2. 页面会自动判定每个渠道属于 **卡轮数 / 静默截断（建议加入）**、**不卡（无需加入）** 或 **鉴权失败 / 暂不可用（保持原状）**，同步勾选建议项；实测支持云端原生压缩且闭环回放通过的供应商会自动标出 **`原生压缩`** 提示标签。
3. 在下方可视化设置面板中可直接配置全部选项（折叠开关、精准白名单 / 全局模式、阈值 `maxTurns`、保留轮数 `keepTurns`、空白过滤、日志、`textProviders` 与端口，无需手改 JSON），点击底部 **「保存全部设置」** 即刻热生效。

### 方式二：在终端运行探测命令

```sh
SETUP="${XDG_CONFIG_HOME:-$HOME/.config}/magpie/plugins/node_modules/magpie-continuity/dist/setup.js"
# 仅检测并输出推荐列表（不修改配置）
node "$SETUP" probe
# 检测并自动把受限渠道写入 foldProviders（不可用/鉴权失败的渠道保持原状）
node "$SETUP" probe --apply
# 可选：指定部分供应商、轮数或 JSON 输出
node "$SETUP" probe --provider keyruo,chatflowsai --turns 105 --json
```

## 安装

### 在服务器的 Magpie Web 界面安装

即使「发现」里搜不到插件，也可以直接从 GitHub 安装。请打开目标服务器的 Magpie 管理页。

1. 进入「插件 → 发现」，**清空右上角的搜索框**。在 Magpie Web 0.1.6465 中，有搜索词时会隐藏手动安装栏。
2. 滚动到页面最底部，找到「已有想装的？」。复制下面一行到旁边的输入框，点击「安装」。

   ```text
   github:WenliangCao/magpie-continuity
   ```

3. 在「插件 → 已安装」里确认「长聊续航 · Continuity」已启用，网关中间件列出了 `onProvider`、`onEvent`、`onResponse`。

### 在终端安装

在运行 Magpie 的机器上，用启动服务的同一用户执行。若使用 macOS 应用且没有 `magpie` 命令，可将其替换为 `/Applications/magpie.app/Contents/MacOS/magpie`。

```sh
magpie plugin add github:WenliangCao/magpie-continuity
magpie plugin list
```

使用 [Magpie 官方 Docker 镜像](https://usemagpie.ai/docs/zh/docker) 时，可在宿主机执行以下命令。若容器名不同，请将 `docker exec` 后的第一个 `magpie` 换成实际容器名。

```sh
docker exec magpie magpie plugin add github:WenliangCao/magpie-continuity
docker exec magpie magpie plugin list
```

### 迁移与续聊设置

从旧版迁移时，请在新插件正常加载后停用已有的百轮折叠、续接和空白过滤插件，避免重复处理。无须清空对话。普通历史折叠和进度过滤从下一次新请求开始生效，已经显示的历史空行不会被删除。

**中断后续聊需要核对供应商的压缩开关。** 在 Magpie 0.1.6465 上，默认摘要路径可能跳过中间件。请为需要接管的 GPT Responses 供应商启用 `native` 压缩。路由组中每个可选成员都要检查。已启用的供应商可以跳过这一步。

```sh
magpie provider set YOUR_PROVIDER_ID compaction=native
```

如果同时提供多个模型家族，请在插件选项的 `textProviders` 数组中加入这家供应商的 ID，再打开该开关。这样同一供应商的其他模型仍可使用文本摘要。也可以按下节自动配置。

### 可选的批量配置

通过 GitHub 安装到默认配置目录后，有 Node.js 的机器可运行以下命令。`check` 只检查，`apply` 只补齐已启用、明确列出 GPT 模型、使用标准 Responses 接口的供应商，也会记录混合供应商的兼容设置。以后新增供应商时可再次执行。

```sh
SETUP="${XDG_CONFIG_HOME:-$HOME/.config}/magpie/plugins/node_modules/magpie-continuity/dist/setup.js"
node "$SETUP" check
node "$SETUP" apply
```

也可以在本仓库根目录执行 `node dist/setup.js check` 和 `node dist/setup.js apply`。命令通过 Magpie CLI 写设置，可用 `MAGPIE_BIN` 指定其位置。中间件本身不启动 Node.js，也不运行后台同步任务。安装和执行中间件无需编译器。

## 如何工作

- **日常对话**按助手消息与工具调用保守计数。超过 85 轮后分批折叠，默认每批 55 轮，预留一条助手历史摘要。105 轮串行工具调用会保留最后 50 轮及配对结果。遇到并行工具，折叠边界会避开跨界的 `call_id`。
- **旧历史**保留系统和开发者消息、已有压缩项、折叠区的首条和末四条用户消息。其他旧消息只保留有限文字摘录和工具计数，早期工具参数与输出可能丢失。最近的记录和当前请求保留原文。普通折叠全程在本地完成，不额外调用模型。
- **上下文压缩**遇到 Codex 的 `compaction_trigger` 时先执行相同的折叠，再让当前选中的模型生成单条摘要。Magpie 用 `magpie1:` 和 Base64 存放可读文本，Base64 不提供保密性。与普通模型请求一样，摘要请求会送到当前供应商，可能产生费用。若没有有效摘要或出现多条独立最终消息，已测试的 Codex 客户端会拒绝替换历史。
- **空行过滤**在首次有效文字出现前暂缓创建进度行。只过滤已完成、仅含一段无标注空白文字的进度或未标明阶段的助手消息，保留代码缩进、工具调用和标为最终回答的消息。

## 选项

推荐直接在 Magpie 侧栏的 **「长聊续航」可视化页面** 中修改所有选项；也可以在 Magpie 已安装插件列表中打开「长聊续航」的选项 JSON 手动编辑（手动修改时请保留 `configuredProviders` 等字段）。

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `maxTurns` | `85` | 折叠阈值，整数 4 至 99 |
| `keepTurns` | `30` | 近期保留目标，应大于零且小于阈值。工具配对优先 |
| `filterBlanks` | `true` | 过滤空白进度 |
| `foldHistory` | `true` | 折叠旧历史总开关。关闭后仍会处理显式压缩请求 |
| `foldProviders` | *(未设置)* | 仅对该数组内的供应商 ID 折叠旧历史；未设置时向后兼容为折叠全部 GPT 渠道；设为空数组 `[]` 表示全部不折叠。建议通过探测页面或 `setup.js probe --apply` 生成 |
| `textProviders` | `[]` | 手动配置的混合供应商 ID（非 GPT 模型显式 `/compact` 摘要回退） |
| `configuredProviders` | `[]` | 由批量配置工具维护的供应商 ID |
| `logCounts` | `false` | 在本地记录折叠前后计数，插件不记录消息正文 |
| `port` | `3486` | 探测页面本机回环服务端口（仅监听 `127.0.0.1`） |

## 适用范围与回退

适用于 Magpie 识别为 `codex` 的 Responses 请求，实际模型末段需带有可识别的 GPT 名称，如 `gpt-4o`、`gpt-5.4-mini` 或 `openai/gpt-4o`。只带远程会话引用的输入无法在本地完整折叠。本插件按轮数估算，不处理独立的 token 预算、服务端限流、账户配额、Chat Completions 或 Anthropic Messages。摘要与摘录都可能遗漏细节，请保留重要任务的原始记录。

停用前，用 `node dist/setup.js restore` 撤回工具管理的压缩开关。如果手动切换过某家供应商，请按原设置恢复，如 `magpie provider set YOUR_PROVIDER_ID compaction=magpie`。然后在插件列表中停用「长聊续航」。若切回旧插件，请恢复对应的旧设置。

## 开发与验证

源码位于 `src/`，Magpie 只加载 `dist/middleware.js` 和它的相对导入。变更源码后请同步提交 `dist/`。建议用 Node.js 22 或更高版本进行开发。

```sh
npm ci
npm run check
npm run build
npm test
npm run bench
git diff --exit-code -- dist
```

`npm run bench` 在 Node.js 中重复执行合成输入，报告每批均摊时间。真实延迟还取决于本机网关、网络和供应商。中间件接口与加载方式可参阅 [Magpie 插件文档](https://usemagpie.ai/docs/plugins)。
