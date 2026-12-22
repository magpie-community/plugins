# 腾讯文档（Tencent Docs）Magpie 插件

本插件把 **腾讯文档（Tencent Docs，docs.qq.com）** 的 AI 助手接入 Magpie / OpenCode，提供浏览器登录、动态 16 模型目录、思考档位、OpenAI 兼容流式聊天、图片输入、模拟工具调用、AI 积分额度、VIP 套餐、每日任务签到和账号导出。

---

## 一、登录与账号

- 唯一登录入口为浏览器登录：打开 `https://docs.qq.com/desktop` 的受控一次性窗口，在窗口内完成腾讯文档登录即可，无需手动复制 Cookie。
- 插件从该窗口读取 `docs.qq.com` 登录 Cookie，并经 `user_info` 校验身份与账号名；成功后凭据立即写入 Magpie 账号库，重启宿主无需重复登录。
- 登录窗口使用独立的临时 Chromium 配置，成功、失败、取消或超时都会关闭窗口并清理临时数据；账号身份取腾讯文档 `tinyid`，多账号在 Magpie 中分别保存、独立使用。

---

## 二、模型目录与思考档位

- 模型目录读取 `GET /api/v6/agentgateway/models?channel=home`，当前提供 16 个模型：`auto`、`hy4std`、`hy4flash-free`、`minimax-m4`、`deepseek-v4.1-flash`、`glm-5.4`、`glm-5.3`、`glm-5.3-flash`、`glm-5.2`、`minimax-m3.1-flash`、`kimi-k3.1-pro`、`kimi-k3-2`、`kimi-k2.8-preview`、`deepseek-v4-pro`、`step-5`、`mimo-v2.6-pro`。
- `limit.context` 取目录 `context_windows` 最大档与 `max_input_tokens` 的较大值，`limit.input` 取 `max_input_tokens`；`limit.output` 只声明有依据的 `hy4std` 64000、`hy4flash-free` 40000。
- `reasoning` / `variants` 来自目录 `thinking_levels`、`default_thinking_level`，`can_disable_thinking:true` 时增加 `disabled` 档；`x-magpie-effort` 只有在模型 `variants` 中才发给上游 `model.thinking_level`。
- 模型目录按账号缓存 5 分钟，`refresh` 可强制刷新，刷新失败回退上次目录并显示原因；`rate` 取 `billing.multiplier`（>0 才写），`hy4flash-free` 为 `free:true`，`limited_free` / `night_discount` 徽章按目录字段展示。
- `toolcall` 只对已实测的 `deepseek-v4.1-flash`、`deepseek-v4-pro` 声明为 true，其余 14 个模型不声明；`auto` 由腾讯文档按账号策略选择实际模型。

---

## 三、聊天、图片与工具调用

- 支持 OpenAI 兼容 `chat/completions`（流式 SSE 与非流式 JSON），把腾讯文档 agentgateway 的 AG-UI 事件流转换为 OpenAI chunk：文本/思考增量、工具调用、`usage` 与 `finish_reason`，上游错误保留真实状态和原文。
- `x-tdocs-session` 按账号 + 会话复用 `thread_id`（最多 500 条），同会话并发串行；请求取消会向 `cancel` 接口发一次取消，避免继续生成扣积分。
- 图片支持公网 `http(s)` 链接或 base64 data URL：支持 PNG/JPEG/GIF/WebP/BMP、单张 ≤10 MB，按真实字节判型；data URL 上传到腾讯文档图片接口后以 CDN 地址发送，同账号相同图片缓存 12 小时。其它附件与视频不支持（400）。
- 工具调用为提示词模拟的 JSON 转换器，非上游原生 function calling：每次请求带一次性 `request_id`，仅接受整段 JSON 或匹配 `request_id` 的 `<tool_call>` 标签；用户/工具结果中的字面工具标签会转义，`tool_choice` 的 none/required/指定名称按规则处理。

---

## 四、积分、额度、套餐与每日任务

- 额度卡片显示会员积分、扩容包积分、任务积分及 Buddy One 积分分组；有周期发放量的池显示「已用 / 上限」与百分比，其余非零余额显示余额窗口；总余额优先 `combinedBalanceAvailable=true` 的合并余额，否则取文档剩余额度。
- VIP 套餐按 `vip_level` 映射：免费版、文档会员、文档超级会员、文档超级会员Plus、不可用。额度读取失败显示真实错误，不写成 0；可确认的登录失效才标记需重新登录。
- `auth.checkin` 自动读取并完成腾讯文档 AI 任务：对话任务发「你好」、PPT 任务生成 5 页季度项目复盘 PPT（等待上限 5 分钟）、在线文档任务创建文档后继续总结；完成后重新拉列表确认并调用 `ack`，未知任务跳过，单任务失败不阻断其它任务。
- 有新增积分返回 `outcome:"claimed"` 并带本次积分，今日任务已完成返回 `outcome:"done"` 并显示今日累计积分。账号卡片「立即做任务」动作（带确认）会真实创建文档或 PPT；「导出账号」动作（带确认）会将 `tdocs` 账号导出到 `Downloads`，文件含有效登录凭据且尽量设为 `0600`（Windows 实际取决于 Downloads ACL），请勿分享。

---

## 五、错误处理与稳定性

- 业务码 `12100`/`439902` → 401 登录失效（`X-Magpie-Sign-In: expired`）；`439903` → 403；`439904` → 502；`439905`/`11607`/`11007`/`439966` → 400；`439906` → 429（保留 `Retry-After`）；`439907` → 402 积分不足（登录态 kept）；`439923` → 404 模型未开放；`11510` → 404 runtime not found。
- 裸 HTTP 401 不擅自写 `X-Magpie-Sign-In`，只有正文有明确登录失效证据才标 `expired`；429 保留 `Retry-After`；非 2xx 原样透传状态和正文前 300 字符；读取 body 重建 Response 时清掉压缩头。
- 流式空闲超时 60 秒；只有上游心跳、无正文/推理/工具进展时另有 180 秒无进展兜底；聊天生成请求不自动重试，避免重复扣费。

---

## 六、本地数据与隐私

- 登录 Cookie、账号 id、uid 等凭据由 **Magpie 账号库**的 `tdocs` 账号项保存；登录临时 Chromium 配置在结束、失败、取消或超时后回收。
- 图片上传缓存和 thread 映射只在进程内存，不写盘；不读取其他 provider 的账号，也不上传本地文件。
- 「导出账号」文件包含有效登录凭据，请自行妥善保管并在用完后删除。请保护 Magpie 配置目录与账号凭据。

---

## 七、安装与启用

```bash
magpie plugin add github:5115qwq/magpie-tdocs
magpie provider on tdocs
```

- provider id：`tdocs`；模型格式：`tdocs/<模型 id>`，例如 `tdocs/hy4std`、`tdocs/deepseek-v4.1-flash`。
- 需要 Node.js `>=22.19.0`；插件文件：`index.mjs`、`src/`、`README.md`、`CHANGELOG.md`。
- 如已安装其它占用 `tdocs` provider id 的插件，请先关闭避免冲突。

---

## 八、已知限制与免责声明

- 本插件为独立第三方开源工具，与腾讯公司、腾讯文档官方无隶属、授权、合作或背书关系；仅限本人真实账号或已获授权账号使用，请遵守平台条款及所在地法律法规。
- 16 个模型的上下文与输出上限未逐模型压测：`limit.output` 只有 `hy4std`、`hy4flash-free` 有依据，其余不写；`can_disable_thinking` 分支只按目录定义处理；工具调用依赖提示词模拟，不是原生 function calling，各模型成功率可能不同。
- 每日任务会真实创建文档或 PPT 并消耗账号积分/次数，请先确认；图片仅支持上述 5 种位图格式和 10 MB 以内，不支持视频生成。
- 积分、额度、套餐、每日任务奖励由腾讯文档单方决定并可随时调整，插件不保证到账或可用；在法律允许的最大范围内，作者不对因使用本插件导致的积分损失、账号受限、数据丢失或其它直接、间接损失承担责任。如不同意本声明，请停止使用并删除本插件。
- 使用本插件即表示已阅读并理解本声明。
