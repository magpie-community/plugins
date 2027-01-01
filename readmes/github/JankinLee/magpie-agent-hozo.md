# Magpie Agent plugin: Hozo

> 独立分发仓库（`JankinLee/magpie-agent-hozo`）；同一插件源码也在 Hozo 主仓库 `integrations/magpie-hozo-agent` 维护。**未发布 npm**，通过 GitHub topic `magpie-plugin` 供 Magpie 发现/安装。本插件只管理 Hozo 的 Judge/Prepare 模型配置；不接收、不转发 Hozo 的注意力请求、审批、提问、回复或回执，也不是 Magpie 的 Source/工具插件。

## 安装

```sh
magpie plugin add github:JankinLee/magpie-agent-hozo
# 或从本地 Hozo 仓库文件夹：
# magpie plugin add ./integrations/magpie-hozo-agent
```

## 已验证行为（2027-01-02，Magpie 0.1.8185）

- Hozo 行出现在 `magpie ls`；`magpie hozo deepseek/deepseek-flash` 写入真实 `~/.hozo/hozo.config.json`：`model.name=deepseek/deepseek-flash`、`provider=deepseek`、`baseURL=http://127.0.0.1:3425/v1`、`apiKey=magpie-hozo`（长度 11），`attention.judge` 与 `attention.prepare` 同值。
- `magpie hozo disconnect` 恢复原配置；SHA-256 与连接前备份一致；重复 connect/disconnect 同样恢复。
- 经该配置的 Hozo 模型层真实 smoke：`pnpm smoke:magpie -- --live` 两阶段返回 `OK`（Judge 390ms、Prepare 385ms），无重试/无 fallback；详见 Hozo 主仓库 `docs/MAGPIE-GATEWAY.md`。
- 本机 Magpie 0.1.8185 首次下载 Bun 1.5.0 时 GitHub 下载超时，验证时用 `MAGPIE_BUN` 指向已有缓存 Bun 1.4.5；这是本机环境变通。
- 纯 Agent 插件只声明 `magpie.agent`，不声明 OpenCode 的 `main`/`exports`。

## 边界

- 只管理 Hozo 的 Judge/Prepare 模型配置，不写 Frame、账本、注意力事件、回执或来源配置，不提供 MCP tools，不成为 Source。
- 不绕过 Magpie 的备份/恢复机制；插件只返回需要写的 key 路径。
- 未验证项：其他 Magpie 模型（非 `deepseek/*`）经网关调用、route/group 模型、usage 归因、thinking 参数与上游限制；单模型选择器导致 Judge/Prepare 共用所选模型是已知限制；未做 UI Agents 页点击验收；未发布 npm。

## 文件

- `agent.js`：Agent 元数据与 `connect()`。
- `package.json`：`magpie.agent=./agent.js`、keywords、Apache-2.0；无 `main`/`exports`。
- `LICENSE`：Apache-2.0。
