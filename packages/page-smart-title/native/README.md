# 原生会话标题 · Native session names

为常用的客户端单独启用一次。新建会话，提问「修复登录错误」，回复结束后回到该客户端的会话列表。如果回复是「已修复，请验证」，标题会显示「(待验证) BUG-修复登录错误」。随后发送「验证通过」，完成回复后会更新为「(已完成) BUG-修复登录错误」。进度由本地规则估计，不能替代测试。

These are optional client-side adapters. Installing the Magpie page alone does not register them. They use local session events, never a session ID provided by gateway traffic. They run even outside Magpie. Removing or disabling the Magpie page does not unregister them. Uninstall adapters first if you move or remove their directory.

在稳定、可信的插件目录运行下列命令，工作目录是含有 `title-policy.mjs` 的那一层。需要 Node.js 22 或更高版本。只为你要使用的客户端执行相应命令。不要在有其他自动改名工具的同一个客户端上同时启用两个写入器。先备份相应配置，运行中的客户端可能需要重载或重启。

## Codex

需要 Python 3.10+、Node.js 和 PATH 中的 Codex CLI。示例将运行文件和状态放在独立目录。请替换为自己的路径。

```powershell
python -B -X utf8 native/codex/scripts/install.py --install-root F:\AI\codex-smart-title-native
```

安装器保留其他 Hook，在 Codex 用户级 hooks.json 加入 UserPromptSubmit 和 Stop。请在 Codex 中审核并信任这两条命令。以新建会话测试。默认在每次回复结束后更新主会话，通过桌面桥接或 Codex app-server 写入。桌面侧栏可能需要切换会话才刷新。默认保护旧会话和后续手动改名。新会话最初 120 秒内出现的首个标题可能被识别成自动标题，手动命名请等首轮结束。

默认 `generation: local` 不额外调用模型。保持此值即可。上游兼容模式 `model` 会在临时只读分支中额外请求模型。卸载时用相同命令加 `--uninstall`，会保留运行目录中的状态与备份。

## DeepSeek Harness

在要启用的配置中找出当前使用的标题提供器 ID。以启用多轮标题的桌面配置为例，替换下方路径。如果当前用的是默认提供器，把最后一项换成 `session-title-llm`。DSH 只能同时使用一个标题提供器。

```sh
node native/setup.mjs install dsh /path/to/profiles/desktop/cordis.patch.yml optional-session-title-all-prompts
```

重新打开 DSH。适配器通过原生标题服务处理每次提问和回复。手动改名后保留该名称。[更多说明](dsh/README.md)

## Pi

```sh
node native/setup.mjs install pi
```

安装器会在 Pi 的用户扩展目录创建 smart-title.ts。执行 `/reload` 或重启 Pi。回复结束后用 `/resume` 查看名称，用 `/name` 手动命名。已验证 Pi 1.7.0。

## Claude Code

```sh
npm install --prefix native/claude --omit=optional --ignore-scripts --legacy-peer-deps --no-package-lock
node native/setup.mjs install claude
```

安装独立的 Claude Agent SDK，并在 Claude Code 用户设置中追加 UserPromptSubmit 和 Stop。重新打开 Claude Code 并审核 Hook。首轮开始时设置进行中标题，结束时用 SDK 的 renameSession 更新本机会话。在 `/resume` 中查看，`/rename` 手动命名。仅适用于本机 Claude Code 会话，不涉及 claude.ai 网页聊天。请勿把第三方 SDK 或会话状态提交到版本库。

## OpenCode 2

```sh
node native/setup.mjs install opencode
```

重新打开 OpenCode 2。在会话列表查看标题。默认写入全局 opencode.json 的 plugins 数组。使用 JSONC、项目配置或自定义插件路径时，按[手动配置说明](opencode/README.md)添加，避免丢失注释。已验证 2.4.5。

## 停用和隐私

对 Pi、Claude Code、DeepSeek Harness 和 OpenCode 2，按安装时的路径执行同一命令，将 `install` 换成 `uninstall`，然后重载客户端。清除注册不会还原已经写入的标题。使用不同的 Node 路径时，请检查 Claude Code 设置，确认只移除了原有 Smart Title 命令。

客户端适配器可读取当轮提问和可见回复，也会处理未经过 Magpie 的会话。生成的标题可能含敏感片段，并会随原会话保存或同步。Codex 在独立运行目录的 var 下保存会话状态、日志和 Hook 备份，Claude Code 在 native/claude/state 下保存短标题和话题，Pi 和 OpenCode 使用客户端自己的存储。DSH 在内存中跟踪当前回合。Magpie 中的过滤条件只影响网关页面。
