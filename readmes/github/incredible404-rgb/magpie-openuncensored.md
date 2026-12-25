# magpie-openuncensored

[English](README.en.md) | 简体中文

面向 [magpie](https://usemagpie.ai) 与 [OpenCode](https://opencode.ai) 的 [OpenUncensored](https://openuncensored.com) 非官方供应商插件（`https://api.openuncensored.com/v1`）。

## 功能

- **预付密钥登录**：填入在 [openuncensored.com/credits](https://openuncensored.com/credits) 获取的 `ou-` API Key（无需注册账号）。
- **原生 Chat Completions 协议**：通过 `@ai-sdk/openai-compatible` 对接 `https://api.openuncensored.com/v1`，直连 OpenUncensored 唯一原生上游协议，避免经 `/v1/responses` 或 `/v1/messages` 发生双重转译。
- **实时模型与单价**：自动拉取 `GET /v1/models` 中的可用文本模型、上下文长度、视觉能力、`*-thinking` 推理标记与每百万 token 输入/输出价格（失败时回退内置种子列表并标记 `magpie.fellBack`）。
- **美元余额卡片**：实现 `auth.usage` 调用 `GET /v1/credits`，显示 `remaining_usd`（有待结算金额时附带 `pending_usage_usd`），HTTP `401` 时标记重新登录。
- **官方图标**：引用 `https://openuncensored.com/icon.svg`。
- **可选仅 ZDR 路由**：配置 `options.zdr: true` 后携带 `X-OU-Compliance: zdr` 请求头并查询 `/v1/models?compliance=zdr`。

## 安装

在 magpie 插件页「发现 → 非官方插件 · GitHub」搜索安装，或执行：

```sh
magpie plugin add github:incredible404-rgb/magpie-openuncensored
magpie plugin login openuncensored
magpie provider test openuncensored
magpie quota
```

> 若此前已手动添加过 ID 为 `openuncensored` 的自定义供应商，请先移除或改名避免冲突。

## 可选参数（`~/.config/magpie/plugins.json`）

```json
{
  "spec": "github:incredible404-rgb/magpie-openuncensored",
  "options": {
    "zdr": true,
    "title": "my-app"
  }
}
```

- `zdr`（布尔值，默认 `false`）：仅路由至零留存节点（携带 `X-OU-Compliance: zdr` 并过滤模型列表）。
- `title`（字符串，可选）：请求未带 `X-Title` 时附带应用标识。

## 说明

- 图像/视频等非文本模型会自动从 `/v1/models` 过滤。
- `/v1/models` 目前仅返回 `pricing.prompt` 与 `pricing.completion`，缓存读单价仅对已核实的内置种子模型预设。
- 非官方社区插件，与 OpenUncensored 及 magpie 官方无隶属关系。

## 开发测试

```sh
bun test
```

## 许可

[MIT](LICENSE)
