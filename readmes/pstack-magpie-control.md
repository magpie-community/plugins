# pstack-magpie-control

> A magpie page plugin for pstack: adjust pstack role models across Claude Code, Codex, Pi and other agents, and change the model magpie gives each agent, from one page in magpie's window.

在 magpie 窗口里集中查看和调整本机各个 agent 的 pstack 角色模型指向。

它读取并写回各运行时自己的 `pstack-models.md`：

| Agent | 模型表 |
| --- | --- |
| Claude Code | `~/.claude/pstack-models.md`，以及项目里的 `.claude/pstack-models.md` |
| Codex | `~/.codex/pstack-models.md` |
| Pi | `~/.pi/agent/pstack-models.md` |
| GitHub Copilot | `~/.copilot/pstack-models.md` |
| Muse | `~/.config/muse/pstack-models.md` |
| Antigravity | `~/.gemini/config/pstack-models.md` |
| MiniMax Code | `~/.minimax/pstack-models.md` |
| Kimi Code | `~/.kimi-code/pstack-models.md` |
| Grok Build | `~/.grok/pstack-models.md` |
| OMP | `~/.omp/pstack-models.md` |
| OpenCode | `~/.config/opencode/pstack-models.md` |
| Gemini CLI | `~/.gemini/pstack-models.md` |

只显示本机已经存在配置目录的运行时；没有模型表的运行时可以一键初始化。

## 安装

从 npm 安装：

```sh
magpie plugin add npm:pstack-magpie-control
```

或者从仓库拿到目录后用本地路径安装：

```sh
git clone https://github.com/lei1024/pstack-magpie-control.git
magpie plugin add ./pstack-magpie-control
```

然后在 magpie 的 Plugins 里打开 **pstack 模型控制**。

本地开发可以直接跑服务：

```sh
node index.mjs
# 打开 http://127.0.0.1:3773
```

端口可用 `PSTACK_CONTROL_PORT` 改；项目覆盖的扫描根目录可用 `PSTACK_PROJECT_ROOTS`（冒号分隔）改，默认扫描
`~/IdeaProjects`、`~/orca/workspaces`、`~/.omp/wt`。

## 能改什么

- 每个 agent 在 magpie 里的主模型与 `effort` / `thinking`，模型选项来自 `magpie models <agent>`。
- Claude Code 的 `opus` / `sonnet` / `haiku` / `fable` 家族落点（读自 `~/.claude/settings.json`，写回走 `magpie claude <family> <model>`）。
- 每个 pstack 角色的模型列表（面板角色可以填多个，写成 `opus @xhigh, sonnet`）。
- `default effort` 与 `session hook`。
- 运行时专用行，例如 Pi 的 `pi models: opus=provider/model, …`。
- 新表初始化：写入 pstack 的默认角色表；Claude Code 与 Gemini CLI 还会补上 include 行。

角色行只写别名时会显示实际落点：Pi 按 `pi models:` 映射，Claude Code 按家族落点或主模型；agent 列表里也会直接显示 magpie 当前主模型。

### Codex

Codex 实际读取的是 `~/.codex/AGENTS.md` 里的角色行和 `default effort`，模型表本身只是记录。因此：

- 在插件里保存 Codex 角色时，会同时写模型表和 AGENTS.md。
- 保存时会清理 pstack 已退役的角色行（`how explorer`、`why investigators`、`reflect tooling`、`architect runners` 等）。
- 角色值使用 Codex 模型目录（`~/.codex/magpie-desktop-models.json`，由 `config.toml` 的 `model_catalog_json` 指定）里的 slug；slug 可以带空格和括号，格式以本机 Codex 模型目录为准。
- 「同步到 AGENTS.md」按钮可以在不改表的情况下手动做一次镜像和清理。

每张表保存前会先写一份同目录 `.bak-<时间>` 备份，再用临时文件原子替换；注释、未知设置和文件里的其他行保持原样。写回时保留原文件的 UTF-8/UTF-16 编码、BOM 与 CRLF/LF 换行。magpie 模型写入只接受 `magpie models <agent>` 列出的 ID，避免把 `opus` 之类的家族名误当成主模型而发生断连。

## 安全

页面运行在 magpie 的沙箱 frame 里，不能直接读文件；所有读写都走本插件在 `127.0.0.1` 起的本地服务。服务用每次启动随机生成的令牌校验 API，并检查 Host 与 Origin，只接受本机页面。API 只写服务端发现的模型表路径，页面不能指定任意文件。

插件不会读取或上传 magpie 的供应商 key、账号凭据或供应商配置；Claude Code 的 `settings.json` 只读 `ANTHROPIC_DEFAULT_*_MODEL` 这几个模型键，Codex 只读 `config.toml` 里的模型目录路径和模型 slug。

## 文件

- `index.mjs`：插件入口，启动本地服务。
- `lib/server.mjs`：HTTP 服务与令牌校验。
- `lib/state.mjs`：发现 agent、保存与初始化。
- `lib/sheets.mjs`：模型表解析、渲染、原子写入。
- `lib/magpie.mjs`：调用 magpie CLI 读取/写入各 agent 的主模型、家族模型与可选模型列表。
- `lib/runtimes.mjs`：各运行时的路径与加载方式。
- `lib/catalog.mjs`：从已安装的 pstack `models.json` 取角色表，找不到时用内置默认。
- `page/`：magpie 启动页，把 frame 跳到本地服务。
- `ui/`：控制面板。
