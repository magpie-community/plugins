# MuseWork

把 MuseWork（Muse AI 的 AI 工作伙伴）接进 magpie。npm 包名 `@baijiu666/magpie-musework`。

## 能力

- 两种登录：打开 museai.im 浏览器登录；从本机 MuseWork 客户端导入（Windows / macOS / Linux，多账号）
- 模型目录与思考档位跟随账号实时目录（真机 5 个对话模型全部列出，含套餐不可用的，标「订阅门槛」；另有 1 个生图模型），目录失败时用清单兜底
- 流式对话与非流式对话；多轮按 `session_id` 复用上游会话，只发新增消息，历史被改写时新建会话并重发全文
- 图片输入：逐模型实测。`gpt-6-luna` 能读图；`deepseek-v4-1-flash` 实测忽略图片，不显示图片标记；单张 8 MiB，单轮总计 16 MiB
- 生图：目录额外提供图像模型 `gpt-image-2`（上游对话里的 `generate_image` 工具），支持 `/v1/images/generations` 与 `/v1/images/edits`（参考图编辑）；1K/2K/4K，单张 10–12 积分、30–150 秒
- 多账号：本机多个账号逐个导入，额度与并发按账号隔离
- 额度卡片，登录态自动续期

## 使用

作为 magpie 插件加载后，在 provider 列表选择 **MuseWork**，按提示登录。

```bash
magpie plugin add github:baijiu666/magpie-MuseWork
```

## 模型与计费

- 模型来自 `GET /api/v1/sessions/models`，全部展示（2026-12-09 真机 5 个对话模型，另加 1 个生图模型 `gpt-image-2`）；`available === false` 的标 `available:false` 与 `tag:"订阅门槛"`，请求照常发出，由上游降级。
- 倍率来自目录字段 `credit_usage_rate`。调用按积分扣费，没有免费模型。
- 目录没有上下文字段时，`limit.context` / `limit.output` 用同族保守值 128000 / 8192。未实测到该档，见 `docs/REQUEST-CHAINS.md`。
- 并发上限来自 `GET /api/v1/subscription` 的 `quota.max_concurrent_sessions`（缺失时用 `max_tasks`），每个账号一个闸门。2026-12-09 实测该套餐上限为 1：1 档 3/3 成功；2 档每轮出现 `CONCURRENT_SESSION_LIMIT_EXCEEDED`。清单因此不写 `maxConcurrency`。

## 已知限制

- 宿主 Chat 协议只透传图片；PDF、Office、文本附件的内容不会到达上游，插件不声称支持这些附件。
- 不支持客户端工具调用：MuseWork 的工具由它自己的页面 / MCP 提供，宿主传入的 `tools` 不会被上游接收（2026-12-09 实测，`toolcall` 为 false）。
- 生图尺寸只有 1K/2K/4K 三档（1024²、2048²、2176²），精确像素由 `size`+`aspect` 决定，宿主会再缩放；chat 里选中 `gpt-image-2` 返回 400。
- 参考图编辑要求上游工作区可写（先 `POST /api/v1/workspace/files/upload` 上传到 `uploads/<i>`）；参考图会留在上游工作区。
- Free 套餐请求 advanced 模型时，上游静默降级到默认模型。插件不拦截，按上游返回的回答交付。
- 浏览器登录需要 Chromium 内核浏览器；可用 `MAGPIE_MUSEWORK_BROWSER` 指定 exe。

## 测试

```bash
npm test
```

## 许可

MIT
