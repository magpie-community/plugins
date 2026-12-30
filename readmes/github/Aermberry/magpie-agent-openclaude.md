# magpie-agent-openclaude

[English](#english) · [中文](#中文)

<a id="english"></a>

## English

**OpenClaude ([@twigpine/openclaude](https://github.com/Twigpine/openclaude)) as a [magpie](https://usemagpie.ai) agent.** With this plugin installed, magpie recognizes OpenClaude on its Agents page and can put any magpie model behind it, over OpenClaude's native Anthropic Messages protocol.

### Install

```bash
magpie plugin add github:Aermberry/magpie-agent-openclaude
```

Then pick OpenClaude from the Agents page and choose a magpie model for it.

### What it writes

When OpenClaude is on one of magpie's models, the plugin patches `~/.openclaude/settings.json`:

| Key | Value |
| --- | --- |
| `env.ANTHROPIC_BASE_URL` | magpie gateway (trailing `/` and `/v1` stripped) |
| `env.ANTHROPIC_AUTH_TOKEN` | magpie key |
| `env.OPENCLAUDE_USE_OPENAI` | `"0"` — native Anthropic protocol, never the OpenAI shim |
| `env.ANTHROPIC_MODEL` + `ANTHROPIC_DEFAULT_OPUS/SONNET/HAIKU_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `OPENCLAUDE_SUBAGENT_MODEL`, `TWIGPINE_CUSTOM_MODEL_OPTION`(+`_NAME`/`_DESCRIPTION`) | the picked model everywhere openclaude reads one |
| `env.DISABLE_TELEMETRY`, `env.OPENCLAUDE_DISABLE_NONESSENTIAL_TRAFFIC` | `"1"` (telemetry only; `openclaude update` still works) |

Taking the agent off a magpie model undoes only what magpie wrote. Your own settings are kept.

The Library is wired too: instructions into `~/.openclaude/CLAUDE.md`, MCP servers into `~/.openclaude.json` (`mcpServers` shape), skills into `~/.openclaude/skills`.

### Development

```bash
bun test
```

No build step, no dependencies: the plugin is a single ES module that runs under magpie's `moejs` engine (no Node API, no fetch, no timers).

### License

[MIT](LICENSE)

<a id="中文"></a>

## 中文

**把 [OpenClaude](https://github.com/Twigpine/openclaude)（`@twigpine/openclaude`）接入 [magpie](https://usemagpie.ai) 的 agent 插件。** 安装后，magpie 的 Agents 页可以识别 OpenClaude，并把 magpie 的任意模型供给它——走 OpenClaude 原生的 Anthropic Messages 协议。

### 安装

```bash
magpie plugin add github:Aermberry/magpie-agent-openclaude
```

然后在 Agents 页选择 OpenClaude，并为它挑选一个 magpie 模型。

### 它写什么

OpenClaude 跑在 magpie 模型上时，插件会补丁 `~/.openclaude/settings.json`：

| 键 | 值 |
| --- | --- |
| `env.ANTHROPIC_BASE_URL` | magpie 网关地址（去掉尾部 `/` 与 `/v1`） |
| `env.ANTHROPIC_AUTH_TOKEN` | magpie 密钥 |
| `env.OPENCLAUDE_USE_OPENAI` | `"0"` —— 原生 Anthropic 协议，绝不走 OpenAI shim |
| `env.ANTHROPIC_MODEL` + `ANTHROPIC_DEFAULT_OPUS/SONNET/HAIKU_MODEL`、`ANTHROPIC_SMALL_FAST_MODEL`、`OPENCLAUDE_SUBAGENT_MODEL`、`TWIGPINE_CUSTOM_MODEL_OPTION`(+`_NAME`/`_DESCRIPTION`) | 把选定的模型填入 openclaude 读取模型的每一个位置 |
| `env.DISABLE_TELEMETRY`、`env.OPENCLAUDE_DISABLE_NONESSENTIAL_TRAFFIC` | `"1"`（仅遥测；`openclaude update` 自更新不受影响） |

把 agent 从 magpie 模型上取下时，只撤销 magpie 写入的部分，你自己的设置全部保留。

Library 同样接线：指令写入 `~/.openclaude/CLAUDE.md`，MCP 服务器写入 `~/.openclaude.json`（`mcpServers` 形状），技能链接到 `~/.openclaude/skills`。

### 开发

```bash
bun test
```

无构建步骤、无依赖：插件是单文件 ES 模块，运行在 magpie 的 `moejs` 引擎下（无 Node API、无 fetch、无 timers）。

### 许可

[MIT](LICENSE)
