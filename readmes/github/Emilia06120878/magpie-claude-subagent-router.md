# Claude Subagent Router

[English](README.en.md)

为 **Magpie** 中的 **Claude Code** 构建全局多模型子代理池。将你在 Magpie 中配置的任意提供商模型与路由组编排为具名 `router-*` 子代理，并通过**提示词注入 + 运行时 Hook 拦截**双重机制，明确约束主 Claude **禁止派遣 `haiku`、`opus`、`sonnet` 等内置或池外模型，只能派遣子代理池中的模型**。

仅作用于 Claude Code，不修改其他 Agent，零第三方依赖，不发送任何网络请求。

---

## 核心特性

- **池内模型独占约束（Pool-Only Enforcement）**
  - **`SessionStart` 策略注入**：在新会话启动及上下文压缩后，注入结构化 `<subagent-pool-policy>` 规则块，明确禁止派遣 `haiku`、`opus`、`sonnet`、`fable`、`claude-haiku*`、`claude-opus*`、`claude-sonnet*`、`claude-fable*` 及一切池外模型，要求省略 `model` 参数并仅选择池内 `router-*` 子代理。
  - **`UserPromptSubmit` 每轮提示词强化（可开关）**：每轮提交前追加约 40–80 token 的极简提醒，防止长对话中模型遗忘规则而回退派遣 `haiku` / `opus` / `sonnet` / `fable`。关闭或空池时自动卸载该 Hook，零额外开销。
  - **`PreToolUse` 硬性兜底拦截**：实时拦截所有试图通过 `model` 参数指定 `haiku`、`opus`、`sonnet`、`fable`、`inherit` 或非池内模型的 `Agent`/`Task` 调用；在严格模式下同时拦截 `general-purpose`、`Explore`、`Plan`、OMC 专家等池外代理，并按职责智能推荐 `[Recommended]` 的池内候选。
- **Claude Desktop 3P & CLI 双端自动兼容**
  - 当检测到 Magpie 已接管 Claude Desktop 3P（`Claude-3p/configLibrary`）时，自动将子代理 frontmatter 中的 `model` 映射为 3P 白名单（`availableModels`）认可的 Magpie 别名（如 `mythos-magpie-*[1m]`），避免 Claude Desktop 因 `availableModelsMatch: "exact"` 静默丢弃 `group/*` 并回退到主对话模型；同时在子代理名称、描述和 UI 中保留可读的原始模型 ID。纯 CLI 环境无 3P 配置时自动回退使用原始模型 ID。
- **精细化模型编排**
  - 支持从 Magpie 模型目录跨提供商、跨路由组自由选择多个模型。
  - 每个模型支持绑定 6 类职责标签：**快速执行、复杂推理、代码实现、代码审查、探索研究、通用任务**。
  - 支持为单个模型填写**自定义路由提示（Routing Hint）**（如「擅长长上下文文档分析」「适合前端 CSS 重构」），自动同步到子代理定义与注入提示词中。
  - 提供一键**智能推荐职责**，根据模型名称特征快速预填标签。
- **全新设计的 Magpie 原生配置界面**
  - 完整适配浅色 / 深色模式（自动继承 `--magpie-*` 主题变量）。
  - 支持按来源提供商（`GROUP` / `OPENAI` / `GOOGLE` / `DEEPSEEK` 等）、职责覆盖矩阵与关键词（快捷键 `/`）快速筛选。
  - 内置**注入提示词预览器（Prompt Inspector）**：点击右上角「预览提示词」，即可实时查看并复制 `SessionStart`、每轮强化与 `PreToolUse` 拦截反馈的完整原文。
- **安全与无损文件管理**
  - 通过 `agents/.claude-subagent-router.json` 记录生成文件的 SHA-256 校验值；绝不覆盖同名用户文件，被手动编辑过的定义会被永久保留。
  - 采用同目录临时文件 + `fsync` + 原子重命名写入（含 Windows 短暂文件锁重试），损坏配置或空池均安全回退（Fail-Open）。
  - Hook 通过显式标志 `--magpie-subagent-router` 识别归属，无论插件克隆或安装在任意目录名下均可准确同步与清理，并兼容旧版 Hook 自动迁移。

---

## 工作原理

```text
Magpie 配置页 (page/index.html)
  │  点击「应用配置」→ 保存至 Magpie 插件 options → 重载宿主 index.js
  ▼
插件宿主 (index.js)
  ├─ 1. 读取 ~/.claude/settings.json 的 modelPicker.options（仅提取 model 与 label）
  ├─ 2. 原子生成 ~/.claude/agents/router-*.md 与路由状态 .claude-subagent-router-route.json
  └─ 3. 维护 ~/.claude/settings.json 中的 3 个轻量 Hook：
         ├─ SessionStart      → 注入 <subagent-pool-policy>（禁 haiku/opus/sonnet，列全池名单）
         ├─ UserPromptSubmit  → 注入极简每轮强化提醒（可开关，空池自动移除）
         └─ PreToolUse        → 匹配 Agent|Task，拦截池外模型与违规委派，返回 [Recommended] 候选
```

---

## 两种路由模式对比

| 委派场景 | 严格模式（`strict`，默认） | 宽松模式（`prefer`） |
| --- | --- | --- |
| 池内 `router-*` 子代理（省略 `model`） | 放行 | 放行 |
| 任意调用传入 `model: "haiku" / "opus" / "sonnet"` 或池外模型 | **拦截** | **拦截** |
| 对 `router-*` 传入冲突的 `model` 或 `inherit` | **拦截** | **拦截** |
| 省略 `subagent_type` 的默认委派 | **拦截**并列出池内候选 | **拦截**并列出池内候选 |
| 显式 `general-purpose` | **拦截**并引导改用池内代理 | 放行（不可带禁用的 `model`） |
| `Explore` / `Plan` / OMC 专家等池外具名代理 | **拦截**并按职责推荐池内替代 | 放行（不可带禁用的 `model`） |
| 模型池为空或路由文件缺失 | 不注入、不拦截（完全回退原生） | 不注入、不拦截（完全回退原生） |

> **与 OMC 等 Agent 团队插件协作说明**：OMC 的具名专家定义常在自身 frontmatter 中固定了 `sonnet` / `opus` / `haiku`。若希望强制所有子任务都走你的 Magpie 模型池，请使用**严格模式**（主 Claude 会把原专家职责写入被选中的 `router-*` 提示词中）；若希望保留 OMC 完整的多阶段具名专家流程，请切换到**宽松模式**。

---

## 安装与使用

### 环境要求

- Node.js **20+**（命令行可直接执行 `node`）
- Magpie（已为 Claude Code 配置提供商 / 路由组并应用 Agent 设置）
- 支持子代理 `model` frontmatter 及 `SessionStart` / `UserPromptSubmit` / `PreToolUse` Hook 的 Claude Code

### 从 GitHub 安装

```powershell
magpie plugin add github:Emilia06120878/magpie-claude-subagent-router
```

### 本地开发安装

```powershell
git clone https://github.com/Emilia06120878/magpie-claude-subagent-router.git
magpie plugin add .\magpie-claude-subagent-router
```

本地目录以原地方式加载。修改源码后，在 Magpie 中将插件先关闭再开启，然后重新打开配置页即可。

### 快速上手

1. 在 Magpie 中配置好提供商、路由组与 Claude Code，并点击应用 Agent 设置。
2. 在 Magpie 侧边栏打开 **Claude 子代理路由**（或在 Agents 页的 Claude Code 菜单中打开）。
3. 勾选希望加入子代理池的模型，按需分配职责标签与自定义路由提示（或点击**智能推荐职责**）。
4. 选择路由模式（推荐默认**严格 · 仅限池内**）并保持开启**每轮提示词强化注入**。
5. 可点击右上角**预览提示词**检查最终注入给 Claude Code 的完整规则。
6. 点击**应用配置**，然后**启动一个新的 Claude Code 会话**即可生效。

恢复原生单模型行为：点击**清空模型池** → **应用配置**，并重启 Claude Code。

---

## 卸载与完整清理

### 方式一：仅停用并卸载插件

1. 在插件页面点击**清空模型池** → **应用配置**。
2. 运行 `magpie plugin rm magpie-claude-subagent-router`。

### 方式二：彻底清理所有 Hook、路由状态与未修改的生成定义

在卸载插件前运行（不会删除任何手动修改过的子代理或你的其他自定义子代理）：

```powershell
node "<插件安装目录>\uninstall-hook.js"
magpie plugin rm magpie-claude-subagent-router
```

---

## 隐私与安全

- **零外部依赖、零网络请求**：页面通过本地静态快照（`catalog.js` / `status.js`）读取状态，严格适配 Magpie 的 `connect-src 'none'` 沙盒 CSP。
- **敏感字段隔离**：从 Claude Code `settings.json` 读取模型目录时，仅投影 `model` 与 `label`，绝不将 `env`、Token、账号标识或 `description` 写入页面快照。
- **不落盘对话内容**：Hook 进程仅读取标准输入并即时返回决策 JSON，不写日志文件，不保存任务文本。

---

## 开发与测试

无需安装任何依赖，直接运行内置 `node:test` 套件：

```powershell
npm test
npm run test:coverage
```

测试全部在系统临时目录中运行，不会修改你真实的 `~/.claude` 配置。

---

## 许可证

[MIT](LICENSE)
