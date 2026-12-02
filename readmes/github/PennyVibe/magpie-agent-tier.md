# Agent Service Tier

[English quick start](#english-quick-start)

在 Magpie 里按 **Agent 和模型**设置请求的速度档位。比如让 Codex 用 GPT-6.2 Sol 时走 **Ultrafast**，让 Alma 用同一个模型时走 **Fast**。换模型或改档位，只需要更新插件选项。

插件处理发给 Magpie 的 **OpenAI Responses** 请求。安装后需要保存自己的规则，规则才会生效。

## 1. 安装插件

如果 **Magpie 跑在本机**，在本机终端执行这条命令。

```sh
magpie plugin add github:PennyVibe/magpie-agent-tier
```

如果 **Magpie 跑在服务器的 Docker 容器里**，登录服务器后执行这条命令。`docker exec` 后面的第一个 `magpie` 是容器名，按实际名称替换。

```sh
docker exec magpie magpie plugin add github:PennyVibe/magpie-agent-tier
```

如果本机 Magpie 会把请求转给远端 Magpie，想在服务器统一管理档位，只在远端安装即可。想在本机管理，就装在本机。

## 2. 保存规则

本机安装后打开 Magpie 桌面应用，Docker 安装后打开服务器的 Magpie 网页。进入 **插件 → 已安装 → Agent Service Tier → 选项**，粘贴下面的 JSON，然后点 **保存**。

```json
{
  "agents": ["codex", "alma"],
  "models": {
    "codex/gpt-6.2-sol": "ultrafast",
    "codex/gpt-6.2-astra": "fast"
  }
}
```

这份配置让 Codex 和 Alma 使用 Sol 时走 Ultrafast，使用 Astra 时走 Fast。把 `agents` 改成 `["*"]`，就能让共享规则适用于所有有来源 ID 的 Agent，范围仍限于 `models` 列出的模型。

**模型名要和安装插件的那台 Magpie 收到的名字完全一致。** 同一台 Magpie 上即使先运行了 `model-map`，档位插件也按映射前的名字匹配。比如客户端直接传 `remote-magpie/codex/gpt-6.2-sol`，本机选项就写全名。如果远端收到的是 `codex/gpt-6.2-sol`，远端选项就写后者。Agent ID 和模型名都区分大小写。

### 给某个 Agent 单独设档位

用 `agentModels` 为指定 Agent 和模型设置例外。下面是一份可以直接保存的完整示例：

```json
{
  "agents": ["codex", "alma"],
  "models": {
    "codex/gpt-6.2-sol": "ultrafast",
    "codex/gpt-6.2-astra": "fast"
  },
  "agentModels": {
    "alma": {
      "codex/gpt-6.2-sol": "fast"
    },
    "openclaw": {
      "codex/gpt-6.2-sol": "fast"
    }
  }
}
```

| Agent | GPT-6.2 Sol | GPT-6.2 Astra |
| --- | --- | --- |
| Codex | Ultrafast | Fast |
| Alma | Fast | Fast |
| OpenClaw | Fast | 保留请求原档位 |

专属规则先匹配，找不到才用共享规则。OpenClaw 可以只写在 `agentModels` 里。要让某个 Agent 跳过某个模型的共享规则，把对应的专属档位设为 `passthrough`，插件就会保留请求原有的档位。专属档位填错时也会保留原值。共享规则支持 `fast`、`priority` 和 `ultrafast`，其中 `fast` 和 `priority` 都会发出 `priority`。

## 3. 验证是否生效

用配置里的 Agent 和模型发一条请求，再打开 Magpie 的 **请求详情 → Service tier → Sent**。Fast 应显示为 `priority`，Ultrafast 应显示为 `ultrafast`。如果经过两台 Magpie，可以在最后一台查看实际发给上游的档位。

如果没有看到预期档位，先确认请求使用 Responses 接口，Agent ID 和模型名也与配置一致。网关密钥的固定档位、协议转换及上游的档位支持都会影响最终结果。**Sent** 表示网关发出的值，**Served** 只有上游回报时才有值。

从旧的单文件版本迁移时，先复制旧插件的选项。安装新版后停用旧插件，把选项保存到新版，再按上面的步骤确认。

## English quick start

Agent Service Tier sets Fast or Ultrafast for selected agents and models on OpenAI Responses requests in Magpie.

1. On a desktop Magpie, run `magpie plugin add github:PennyVibe/magpie-agent-tier`. For Docker, run `docker exec magpie magpie plugin add github:PennyVibe/magpie-agent-tier` on the host, using your container name.
2. Open **Plugins → Installed → Agent Service Tier → Options**, paste a JSON example above, and save. `agents` selects who shares the `models` rules. Use `["*"]` for all agents with an origin ID. An exact `agentModels` rule takes precedence, including for agents outside `agents`. Use `passthrough` in an override to preserve the caller's tier.
3. Match the exact model ID received by the Magpie instance that runs the plugin, before that instance applies model mapping. Send a matching Responses request and check **Service tier → Sent** for `priority` or `ultrafast`.

## 开发

从源码试装时，进入仓库根目录，运行 `magpie plugin add "$PWD"`。Magpie 和这个目录需要在同一台机器上。从源码运行测试可用 `npm test`。 [Magpie 中间件文档](https://github.com/yetone/magpie/blob/v0.1.5234/docs/subsystems/gateway-middleware.md)

[MIT 许可证](LICENSE)
