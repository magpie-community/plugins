# Atlas for Magpie

在 [Magpie](https://usemagpie.ai/zh/) 的「Agent」页为 [Atlas](https://github.com/gvenusleo/Atlas) 选择默认模型。Atlas 可以直接使用你在 Magpie 中配置的供应商和订阅，无需重复填写密钥，也可以随时切回原有模型。

## 快速开始

先在 Magpie 中[添加供应商或登录订阅](https://usemagpie.ai/docs/zh/start)，然后打开[插件详情页](https://usemagpie.ai/p/github/gvenusleo/magpie-agent-atlas)在 Magpie 中安装，或在终端运行以下命令。

```sh
magpie plugin add github:gvenusleo/magpie-agent-atlas
```

<details>
<summary>macOS 终端提示找不到 magpie 命令？</summary>

如果 Magpie 安装在 `/Applications/magpie.app`，在当前终端运行以下命令，然后重试安装。

```sh
export PATH="/Applications/magpie.app/Contents/MacOS:$PATH"
```

</details>

1. 打开 Magpie 的「Agent」页，在 **Atlas** 一行选择模型。
2. 保持 Magpie 网关运行，在 Atlas 中新建会话。输入框下方应显示刚选的模型。

已有会话优先使用上次保存的模型。要在当前会话中切换，点击输入框下方的模型名称。

**从旧版升级**时，请在 Magpie 中为 Atlas 重新选择一次模型。Atlas 不会自动将旧的 `model` 字段迁移到 `default_model`。

## 在终端切换模型

运行 `magpie models atlas` 查看可选模型。将下面的 `demo/deepseek-chat` 换成列表中的完整模型 ID，第一条命令切换模型，第二条查看当前设置。

```sh
magpie atlas demo/deepseek-chat
magpie atlas
```

输出中的 `magpie/` 前缀表示 Atlas 会通过 Magpie 网关使用该模型。

```text
Atlas  magpie/demo/deepseek-chat  ~/.atlas/settings.json
```

## 切回原有模型

要改用 Atlas 自己配置的模型，直接在 Magpie 的「Agent」页选择它。要恢复接入前的默认模型和服务配置，关闭 Atlas 开关，或在终端运行以下命令。

```sh
magpie atlas disconnect
```

如果还要卸载插件，断开后运行 `magpie plugin rm github:gvenusleo/magpie-agent-atlas`。

## 配置说明

Magpie 自动更新 `~/.atlas/settings.json` 中的 `default_model` 和 `providers.magpie`，保留其他服务。无需手动编辑配置文件。

- **思考深度**由 Atlas 管理。插件保留 `default_thinking`，将模型支持的 `none` 映射为 `off` 并放在末尾。未设置默认档或模型不支持该档位时，Atlas 使用第一个可用档位。
- **网关密钥**写入 `providers.magpie.api_key`。如果 `~/.atlas/auth.json` 中已有 `magpie` 条目，Atlas 会优先使用其中的密钥。
- **全局指令和技能**可通过 Magpie 资源库同步到 `~/.atlas/AGENTS.md` 和 `~/.atlas/skills/`。
- **子代理、旁白与外部 Agent**：Atlas 内置的子代理和旁白通道自动沿用当前会话的模型；在 Atlas 中通过 `~/.atlas/agents.json` 接入的外部 ACP Agent 由 Magpie 对应 Agent 行单独配置。

<details>
<summary>如何选择请求协议？</summary>

插件按下表顺序匹配所选模型的 `native_endpoints`，使用第一个匹配的协议。没有匹配项时使用 OpenAI Responses。

| Magpie 网关端点 | Atlas 服务协议 |
| --- | --- |
| `/v1/responses` | `openai-responses` |
| `/v1/messages` | `anthropic-messages` |
| `/v1/chat/completions` | `openai-completions` |

`providers.magpie` 下的模型共享同一协议。在 Atlas 内切换到其他模型时，Magpie 会按需转换请求。

</details>

## 开发与测试

在仓库根目录运行 `bun test`。要用本地源码验证插件加载，在独立沙箱中执行以下命令，避免改动日常配置。

```sh
(
  set -e
  sb=$(mktemp -d)
  export HOME="$sb" XDG_CONFIG_HOME="$sb/.config" XDG_CACHE_HOME="$sb/.cache"
  export MAGPIE_ADDR=127.0.0.1:3499 MAGPIE_NO_ACCOUNTS=1
  magpie plugin add . </dev/null
  magpie atlas --help
)
```

看到 `fields: model` 即表示 Magpie 已识别插件。接口约定见 [Magpie Agent 插件文档](https://usemagpie.ai/docs/zh/plugins#agents)。
