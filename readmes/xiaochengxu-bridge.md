# xiaochengxu-bridge

微信开发者工具「小程序桥接」Magpie / OpenCode 供应商插件：把你自己的微信小程序（成长计划）接进 Magpie，用**真实的小程序用户身份**调用 CloudBase 的免费模型。

> 非官方插件。每个使用者只使用自己的微信小程序 AppID、自己的云开发环境和自己的微信扫码登录态；不共享、不转售额度，账号风险自负。

## 它是怎么工作的

```
Magpie 网关 ── OpenAI 请求 ──▶ xiaochengxu-bridge 插件（本地 127.0.0.1:17890）
                                     │ 任务队列
                                     ▼
                       微信开发者工具里运行的小程序（随插件附带的模板）
                                     │ wx.cloud.callFunction
                                     ▼
                        云函数 aiProxy（user:{event,context}）
                                     │
                                     ▼
                        CloudBase AI（成长计划免费额度）
```

插件自己起本地桥接服务、自动拉起小程序项目、用官方 CLI 部署云函数；小程序页面主动轮询桥接取任务，流式对话由基础库直接调用模型并逐块回传，云函数只用于查询 Token 用量。

## 安装

```bash
magpie plugin add xiaochengxu-bridge
magpie plugin login xiaochengxu
```

前置条件：

- 本机已安装**微信开发者工具**（官方版，本插件不捆绑、不代替它）；
- 已在开发者工具里用微信扫码登录；
- 有一个**已报名「小程序成长计划」**的微信小程序，记下它的 AppID 和报名时绑定的云开发环境 ID。

## 首次使用（引导页）

登录 `xiaochengxu` 后，在 Magpie 里打开插件页面「Xiaochengxu Bridge 引导」，按四步走：

1. **微信开发者工具**：自动检测是否安装、是否已登录；未登录会提示先扫码；
2. **填 AppID 与云环境**：填你自己的小程序 AppID 和云环境 ID，点「保存并写入模板」（也可点「从开发者工具读取环境」）；
3. **部署云函数 aiProxy**：点「一键部署到云端」，确认 Active（云函数只用于用量查询）；
4. **打开小程序项目**：点「打开小程序项目」，小程序页面会自动连上桥接，显示「已连接」。

也可以直接用命令行完成同样的引导（桥接服务在跑时）：

```bash
curl -s -X POST http://127.0.0.1:17890/guide/config -H 'content-type: application/json' \
  -d '{"appid":"wx你的AppID","env":"你的云环境ID"}'
curl -s -X POST http://127.0.0.1:17890/guide/deploy -H 'content-type: application/json' -d '{"env":"你的云环境ID"}'
curl -s -X POST http://127.0.0.1:17890/guide/open
curl -s http://127.0.0.1:17890/guide/status
```

## 模型

三期成长计划（2027-01-01 ~ 2027-06-30）免费文本模型：

| 模型 ID | 上下文（声明值） | 图片 | 工具调用 | 说明 |
| --- | --- | --- | --- | --- |
| `xiaochengxu/hy4-flash` | 128000 | ✅ | ✅ | 混元轻量，默认关思考 |
| `xiaochengxu/hy4` | 128000 | ✅ | ✅ | 混元正式版，默认关思考 |
| `xiaochengxu/deepseek-v4.1-flash-1214` | 128000 | ✅ | ✅ | DeepSeek 指令模型 |

说明：模型本身窗口是 1M。**二期**成长计划（2026-07-01 ~ 2026-12-31）文档没有写 50k 单次输入限制，插件默认把 `limit.context` 声明为 128000、本地硬上限 120000（留余量给 token 估算误差）；**三期**（2027-01-01 起）官方写明「生文模型单次输入不能超过 50k」，三期用户请用环境变量 `XIAOCHENGXU_MAX_INPUT_TOKENS=45000` 调小，或把上下文声明理解为 50k。

## 选项

| 选项 key | 默认 | 作用 |
| --- | --- | --- |
| `port` | `17890` | 本地桥接端口（小程序轮询这个端口） |
| `ide_port` | `9420` | 微信开发者工具自动化端口 |
| `max_input_tokens` | `120000` | 输入 token 粗估上限（二期默认）；三期可设 `45000` |

## 用量卡片（成长计划 Token）

账号卡片会显示成长计划 AI 资源包的 Token 用量，例如：

```
成长计划 Token 4% (已用 3572.9 万 / 剩余 9.64 亿 / 总量 10.00 亿)
```

- 数据来自云函数 `aiProxy` 用自身临时凭证调用 `DescribeEnvPostpayPackage` 读取（不消耗 Token）；
- 插件通过本地桥接向小程序要一次用量，结果缓存 20 秒；
- 用量为 0 或读取失败时只显示「小程序桥接」状态，不影响聊天。

## 流式输出（只支持流式）

插件只处理 `stream: true` 的请求（OpenAI Chat Completions 流式）。非流式请求会返回 `400 STREAM_REQUIRED`——这是有意为之，没有非流式分支。

- 流式对话：小程序页面直接调用 `wx.cloud.extend.AI.streamText`，逐 token 把原始事件经 `/bridge/chunk` 回传桥接，桥接改写成标准 OpenAI SSE 转发给客户端，首字延迟不等整段生成；
- 工具调用：小程序把请求里的 `tools` 转成 `streamText` 的顶层 `tools.list`（`autoExecute: false`），模型返回的 `tool_calls` 分片原样转发给客户端执行；
- 云函数 `aiProxy` 只负责用量查询（`action: "usage"`），聊天不再经过云函数。

## 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `503 BRIDGE_OFFLINE` | 小程序没在跑：打开微信开发者工具并运行小程序模板（引导页第 4 步），等状态显示「已连接」 |
| `413 INPUT_TOO_LARGE` | 输入超过 120000 估算 token（二期默认）：压缩历史或开新会话；可用 `XIAOCHENGXU_MAX_INPUT_TOKENS` 调整 |
| `403 MODEL_NOT_ALLOWED` | 不是成长计划免费模型；只支持上表三个 |
| 小程序页面显示未连接 | 开发者工具里打开的是模板项目吗？确认 `app.js` 里 `bridgeUrl` 与插件 `port` 一致 |
| 登录失败「微信开发者工具还没有登录」 | 先打开微信开发者工具用微信扫码登录，再回 Magpie 点登录 |
| 云函数部署报 `Updating` | 云端正在更新，等十几秒重试（插件会自动重试一次） |

## 开发

```bash
npm run check   # 语法检查
npm test        # 单元测试（10 个用例，不联网）
```

目录：

| 路径 | 说明 |
| --- | --- |
| `opencode.mjs` / `opencode2.mjs` | 入口（只导出插件函数） |
| `src/plugin.mjs` | 插件装配：config / auth / provider |
| `src/bridge.mjs` | 本地桥接服务：OpenAI 兼容入口、队列、SSE、token 估算 |
| `src/devtools.mjs` | 微信开发者工具 CLI 封装 |
| `src/guide.mjs` | 引导页 HTTP 接口（`/guide/*`） |
| `src/state.mjs` | 保存用户自己的 AppID / 环境等非敏感配置 |
| `miniprogram/` | 随插件附带的小程序模板 + 云函数 `aiProxy` 源码 |
| `page/` | Magpie 里的引导页面 |
| `test/` | 单元测试 |

## 许可证

[MIT](LICENSE)
