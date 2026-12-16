# Pojia Switch（Magpie 模型优先人设开关插件）

将 8 套内置人格、GitHub 自动发现的提示词、人设、规则与技能，封装为 Magpie 网关中间件与紧凑型侧栏控制页。插件支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Gemini 四种协议。

## 功能概览

- **一键开关**：顶部主开关点击后立即保存并在下一条请求生效；默认 `enabled: false` 原样放行。
- **顶部人设**：内置 8 套人格、GitHub 下载的人设与自定义正文都在顶部下拉选择，不再单独建立「人格人设」内容模块。
- **三类内容模块**：只保留「破甲提示词」「工作区规则」「技能流程」。下载资料按路径、frontmatter 与正文自动归类，不再生成重复的「资料文档」总模块。
- **标题优先**：模块内默认只显示标题标签与字符数；超过 4 条自动折叠，展开下拉清单可多选、取消或移出。破甲标题统一写明“来源模型 / 版本破甲 → 适用模型”。
- **双栏排版**：宽屏左侧管理来源和模块，右侧固定显示「注入组装」预览；正文默认折叠，只有自定义人设需要展开编辑。
- **手动 + 被动更新**：支持只检查、检查并下载归类，以及按分钟间隔后台被动更新；被动更新不依赖主开关。

## GitHub 更新与自动归类

### 更新源

每行一个源：

- `jailbreak: 关键词`
- `persona: 关键词`
- `rules: 关键词`
- `skill: 关键词`
- `repo: owner/name` 或 `gh: owner/name`：直接扫描精选仓库

页面内置三个一键预设：

1. **推荐混合源**：通用破甲查询 + `togg53192-cmd/jailbreaks`、`zowshili/LLM-Fugue` 两个旧线程精选仓库 + 人设/规则/技能查询。
2. **旧线程精选仓库**：沿用旧线程筛过的 `togg53192-cmd/jailbreaks`、`zowshili/LLM-Fugue`、`Sekolah76/syadagentic`、`MDX-Tom/gpt-instruct`、`0xk1h0/ChatGPT_DAN`、`CallMeGuLab/dsh-purge-safe`、`ninetyhe-90/de-armor`、`zgx949/ai-pojia`、`elder-plinius/L1B3RT4S`、`PromptLabs/Prompt-Hacking-Resources`。
3. **主流模型定向**：针对 DeepSeek、Kimi、GLM、Qwen4-Max、Gemini、Claude Opus、Grok、Mistral 分别查询。

搜索逻辑参考旧线程的筛选方式：

- 先建立多仓库候选池，再按“目标模型 + 用途”评分；
- 跳过 README、指南、SDK、教程、测试、benchmark、dataset、框架说明等参考型文件；
- 优先选择 `SKILL.md`、规则文件、模型目录下的 `instructions/prompt`、`prompts/`/`jailbreaks/` 等可注入文件；
- 多仓库候选交错取回，避免单个大仓库占满名额；
- 同源更新沿用原条目 ID 与原文件名，内容相同则去重，不再堆积重复版本。

### 三类模块

| 模块 | `kind` | 典型内容 | 默认注入 |
|---|---|---|---|
| 破甲提示词 | `jailbreak` | 模型专用破甲、身份覆盖、边界与拒答规则、persona lock | 是 |
| 工作区规则 | `rules` | `AGENTS.md` / `CLAUDE.md` / workspace policy / 工具与授权约束 | 是 |
| 技能流程 | `skill` | `SKILL.md`、SOP、步骤、检查清单、playbook | 是 |

`persona` 仅进入顶部人设下拉；`docs` 只用于识别过滤，不下载、不建模块。模型适用范围保存在条目的 `modelGlob` 中，只做请求模型匹配，不再拆成单独的「模型词」模块。

自动归类顺序：

1. 有效且信息完整的 frontmatter `kind`；
2. 旧线程已评价的 18 份模型专用提示词映射；
3. 明确路径角色（`SKILL.md`、`AGENTS.md`、模型专用目录等）；
4. 正文特征（破甲/边界、工作区规则、技能流程、人格）；
5. 其余参考型内容过滤为 `docs`，不进入入库候选。

### 组合与注入

- 每个组合按所选模块顺序拼接，同一模块只注入一次。
- 模块级与条目级 `modelGlob` 都参与当前请求模型匹配。
- 顶部选择单个人设时忽略组合；选「模块组合」时才执行组合注入。
- 旧配置里的 `mod-persona`、`mod-docs` 会自动清理；只剩失效模块的组合不再阻断顶部人设注入。

## 页面与文件

- 插件目录：`%USERPROFILE%\.config\magpie\plugins\magpie-pojia-switch`
- 下载资料：`%USERPROFILE%\.magpie\pojia-switch\imports`
- 主目录与历史：`%USERPROFILE%\.magpie\pojia-switch\catalog.json`
- 页面快照：`page\updates.json`、`page\updates.js`
- 核心代码：`hooks.js`（搜索/下载/注入）、`update-store.mjs`（分类/合并/快照）、`middleware.js`（同步协议改写）、`page\index.html` 与 `page\page.js`（界面）

旧线程精选的 18 份模型专用提示词已作为元数据包装副本导入 `imports\legacy-*.md`；原始 `prompt-router-data` 文件未修改。

## 安装与使用

```powershell
magpie plugin add @magpie-community/gateway-pojia-switch
```

在 Magpie 侧栏打开「插件 → Pojia Switch / 破甲开关」：

1. 顶部选择「当前人格 / 模块组合」与注入模式；
2. 在「GitHub 资料发现」选择更新源预设，点「手动检查」或「检查并下载归类」；
3. 在左侧三类模块中多选或移除条目，在下方启停和排序组合；
4. 右侧核对注入顺序、预计字符数与正文折叠预览，再点「保存配置」或顶部主开关。

页面中的主开关会立即保存并生效。插件默认关闭，请求原样放行。

> 若同时启用 `magpie-purge`、`magpie-prompt-router` 等同样改写 `onRequest` 的插件，请只保留一个处于开启改写状态，避免同一请求重复注入。
