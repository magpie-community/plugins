# atelier-magpie

让 [magpie](https://usemagpie.ai/) 的 **Agent 页**认出 [atelier](https://github.com/atelier-cj/atelier)：
在 magpie 里给 atelier 选一个模型，atelier 的请求就经 magpie 网关发出，用量、账号轮换、
路由组都按 magpie 的规则走。

这是一个 **magpie Agent 插件**（不是供应商插件）：不转发模型请求，也不改变 atelier 本体。

## 要求

- 装有 [magpie 桌面版](https://usemagpie.ai/)（本机版有 Agent 页；Docker 网关模式没有）。
- 已安装 `atelier` CLI 并在 `PATH` 上，版本包含全局 `--model` 选项（`0.1.24` 及之后的发布；
  更早的版本没有这个选项，启动会把它当未知子命令）。
- `~/.atelier.toml` 里有一个可用的 `[[agent]]`（工具、提示词等按你自己的配置来）；
  magpie 启动时用 `--model` 覆盖模型与 provider，所以你原来配的模型/provider 不会被使用。

## 安装

在 magpie 应用里：插件 → 添加插件 → 填入本仓库路径 / GitHub 地址 / npm 包名。

命令行（等价）：

```sh
magpie plugin add ./atelier-magpie
# 或从 GitHub
magpie plugin add atelier-cj/atelier-magpie
```

## 使用

1. 打开 magpie 的 **Agent 页**，找到 **Atelier** 一行。
2. 选择一个 magpie 模型并打开开关。magpie 会把模型记进 `~/.atelier-magpie.toml`，
   并在你的 shell profile（zsh / bash / fish / PowerShell）里放一个 `atelier()` 函数。
3. **开一个新的终端**，输入 `atelier`（或 `atelier tui` / `atelier run ...`）。包装函数会经
   `magpie atelier run` 启动 atelier：注入 `OPENAI_BASE_URL`、`OPENAI_API_KEY`，并在参数前
   加 `--model <magpie 模型 id>`。

关闭开关或把模型选回 atelier 自己的模型时，magpie 会把 shell 函数移除，`~/.atelier-magpie.toml`
里的值也会恢复原样。

> 交互 TUI 自带工具审批；`atelier run` 是非交互的，使用工具需要自己声明可信目录：
> `ATELIER_TRUST_DIR="$PWD" atelier run "..."`。

## magpie 会写什么

| 位置 | 内容 |
|---|---|
| `~/.atelier-magpie.toml` | `model = "<magpie 模型 id>"`（magpie 的接入状态；atelier 不读它，模型由 `--model` 传入） |
| shell profile | `atelier()` 函数，运行 `magpie atelier run "$@"` |

`atelier` 本体不需要读任何 magpie 文件：全局 `--model <id>` 会覆盖模型并把 provider 切到
`default`，而 magpie 注入的 `OPENAI_BASE_URL` / `OPENAI_API_KEY` 正是 `default` provider 的来源。

## 与 Docker 版 magpie

Docker 镜像是纯网关，没有 Agent 页，本插件不适用。把容器里的 magpie 在另一台装有桌面版
magpie 的电脑上添加为「远程 magpie」，再由那台电脑的 magpie 管理本机 atelier 即可。

## 开发与测试

```sh
node --test
```

## 许可

MIT

## 被发现/上架

- 发布到 npm（包名 `atelier-magpie`）并在 GitHub 仓库打上 `magpie-plugin` topic 后，会出现在
  magpie 的「插件 → 发现 → 非官方插件 · GitHub」卡片里（节点由仓库内容安装）。
- 插件详情/分享链接：`https://usemagpie.ai/p/atelier-magpie`（发布 npm 之后可用）、
  `magpie://plugin?name=atelier-magpie`。
- 想进「插件 → 发现 → Agent」分组需要把包放进 magpie-community/plugins
  （包名 `@magpie-community/agent-atelier`，registry.json 里 `"kind": "agent"`、`"community": true`）。
- **自动发布**：atelier 仓库推送 `v*` tag 时，`.github/workflows/publish-npm.yml` 会用 npm
  Trusted Publishing（GitHub OIDC）发布本包，npm 版本跟随 atelier 的 tag 版本
  （如 `v0.1.25` → `atelier-magpie@0.1.25`）。来源仍是本仓库的 `master`，所以插件改动先推这里。
