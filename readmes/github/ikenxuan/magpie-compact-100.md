# Magpie 供应商自动压缩

按供应商设置会话整理轮数，提供「历史合并」和「原生压缩」两种模式，支持 Codex、Claude Code，带中文配置页，无需独立摘要服务。

## 安装

在实际转发请求的 Magpie 网关上安装：

```sh
magpie plugin add github:ikenxuan/magpie-compact-100
```

也可在 Magpie「插件」页面的添加入口填写 `github:ikenxuan/magpie-compact-100`。仓库已包含预构建文件，无需运行 npm 或手动构建。

## 配置

1. 打开侧边栏「自动压缩」，添加目标供应商。
2. 选择「历史合并」或「原生压缩」。
3. 设置触发轮数并保存。供应商限制 100 轮时，建议设为 **90**。

规则匹配网关实际使用的供应商 ID，默认没有规则。原生压缩要求客户端开启自动压缩：Codex 使用标准 Responses 网关，Claude Code 使用 Anthropic Messages 网关。

也可在插件选项中填写 JSON：

```json
{
  "enabled": true,
  "rules": [
    {
      "providerId": "your-provider-id",
      "mode": "native",
      "threshold": 90
    }
  ]
}
```

`providerId` 为实际供应商 ID；`mode` 可选 `archive`（历史合并）或 `native`（原生压缩）；`threshold` 为触发轮数，范围 2–10000。内部参数自动处理。

## 实现原理

插件通过 Magpie 网关中间件，在确定供应商后匹配规则，根据请求携带的模型回复历史计数；工具调用也计入，客户端自身的压缩请求会跳过。

- **历史合并**：将旧文本和工具记录合并为一份用户历史，保留近期消息结构，并更新支持的请求体会话标识。不额外调用模型，能保留支持的可读内容，但会改变旧消息结构，不保证减少 token。
- **原生压缩**：在达到轮数的成功回复中调整 `usage` 信号，触发 Codex 或 Claude Code 自身的摘要流程。摘要由客户端完成，无需另配摘要接口；信号会影响客户端用量显示，实际费用以供应商账单为准。

轮数取自可见历史，不是供应商的私有累计计数。仅发送历史引用的请求无法完整计数；依赖服务端会话 ID 或 HTTP 头累计的限制，不保证被重置。Codex 自带账号登录的 `/backend-api/codex/responses` 直通路径不在支持范围。
