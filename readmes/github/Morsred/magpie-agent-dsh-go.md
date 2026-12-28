# magpie-agent-dsh-go

Magpie Agent plugin for **DSH Go** (`~/.dsh-go`).

将 **DSH Go**（`~/.dsh-go`）作为独立 Agent 接入 [Magpie](https://github.com/yetone/magpie) 的 **Agents** 页面，自动把 Magpie 本地网关与模型列表同步为 DSH Go 的「模型渠道」（Model Channels），断开时无损清理。

> [!NOTE]
> 与 [`Hipple/dsh-go-magpie`](https://github.com/Hipple/dsh-go-magpie) 方向**相反**：
> - `dsh-go-magpie` 是装在 **DSH Go 内置 Linux/Ubuntu 引擎** 里的 Cordis 插件（用来在手机/Linux 端 DSH Go 里安装并启动 Magpie 网关）。它无法安装到 Magpie 插件宿主中（会报 `ctx.effect is not a function`）。
> - **`magpie-agent-dsh-go`** 是装在 **Magpie** 里的 Agent 插件，用来把 Magpie 网关接入桌面端 **DSH Go** 的模型渠道系统。

## 安装 / Install

```sh
magpie plugin add github:Morsred/magpie-agent-dsh-go
```

安装完成后，在 Magpie 的 **Agents** 页面找到 **DSH Go**，选择一个模型即可连接。

> 如之前误装了 `dsh-go-magpie`，可先卸载：`magpie plugin rm dsh-go-magpie`

## 工作原理 / How it works

1. **`agent.js`** 运行在 Magpie 的 `moejs` 沙箱中，声明 `dsh-go` Agent，由 Magpie 将当前网关地址、网关密钥、选中模型与模型目录写入 `~/.dsh-go/magpie-state.json`。
2. **`main.mjs` + `sync.mjs`** 运行在 Magpie 的 Bun 插件宿主中，监听 `~/.dsh-go/magpie-state.json` 并原子同步：
   - 在 `~/.dsh-go/agents/model-channels.json` 中维护一条 `id: "magpie"`、`name: "Magpie"` 的渠道，包含四协议端点：
     - `anthropic`: `<gateway.url>`
     - `openai`: `<gateway.v1>`
     - `responses`: `<gateway.v1>`
     - `gemini`: `<gateway.url>`
   - 本地回环或 HTTPS 地址使用默认 `direct` 模式（零多余代理跳转）；局域网 HTTP 地址自动切换为 `transport: "gateway"` 以通过 DSH Go 的 URL 校验。
   - 按 DSH Go 的作用域规则计算 token 引用名 `CHANNEL_DSH_GO_CH_<SCOPE>_MAGPIE_TOKEN`，写入 `$DSH_HOME/.credentials.yaml`（默认 `~/.dsh/.credentials.yaml`），保留文件内原有注释、`records` 与其他密钥。
3. **无损断开**：在 Magpie 中关闭/断开 `DSH Go` 后，仅移除 `id: "magpie"` 的渠道条目、指向 `"magpie"` 的 `bindings` 项以及对应的 `CHANNEL_DSH_GO_CH_<SCOPE>_MAGPIE_TOKEN`；其他渠道、绑定、OAuth 登录和密钥均不受影响。若 `model-channels.json` 变为空，则自动删除该文件。

## 后续启用 / Next step in DSH Go

同步完成后，打开 **DSH Go → 模型渠道（Model Channels）**，找到 **Magpie** 渠道，按需勾选要使用它的 Agent（如 `Claude Code`、`Codex`、`Pi`、`Gemini`、`OpenCode`、`Qwen` 或自定义 ACP Agent）。

## 开发与测试 / Development

```sh
bun test
```

## License

MIT © Morsred
