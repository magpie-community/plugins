# 腾讯 Marvis · magpie 供应商插件

> [!NOTE]
> **本仓库为个人自用维护。** 优先推荐使用 [zhuweiyou/magpie-marvis](https://github.com/zhuweiyou/magpie-marvis)（`magpie plugin add @zhuweiyou/magpie-marvis`）——它功能更全、更新更勤。本仓库只保留作者自用所需，不保证及时跟进上游协议。

把**腾讯 Marvis**（应用宝 AI 助手）的模型网关接进 [magpie](https://usemagpie.ai) / OpenCode —— 不用粘贴 API key，用你的 **QQ / 微信** 登录。

> 非官方插件，与腾讯无关。Marvis 是腾讯的产品，本插件只是把本机已登录的 Marvis 会话接到 magpie。
> 许可与第三方署名见 [LICENSE](./LICENSE)、[NOTICE.md](./NOTICE.md)、[THIRD-PARTY.md](./THIRD-PARTY.md)。
>
> **维护状态：个人自用。** 优先推荐 [zhuweiyou/magpie-marvis](https://github.com/zhuweiyou/magpie-marvis)；上游若改协议，本仓库视自用需要跟进。

---

## 前置要求（重要）

**必须安装最新版腾讯 Marvis 客户端**（Windows x64）。

- 本插件按 Marvis `1.60.3800.x` 适配；2026-12-25 实测最新客户端版本：`Application 1.60.3800.108`（`win32-native` 1.60.3800.813）/ `MarvisAgent 1.60.3800.870` / `MarvisHost 1.60.3800.89`。
- 客户端会静默升级；请保持客户端自动更新，插件每次请求会重新解析当前版本、安装目录和 `qimei36`。
- 默认的纯 JS 本地 uskey 需要客户端安装目录/数据里的真实 `qimei36` 和客户端版本；没有安装客户端时默认无法正常出票。
- 自定义安装路径请设置 `MARVIS_CLIENT_ROOT` 指向**安装根目录**（不要写带版本号的 `Application\<版本>`）。

> 高级用法：如果确实无法安装客户端，可以自行提供 `MARVIS_QIMEI36`（36 位 hex）；运行时使用纯 JS 离线 524 算法出票，不调用本地 exe。

---

## 特性

- **11 个模型槽位（10 个对话 + 1 个文生图）**：`deepseek-v4.1-flash-official`（**默认 / 优先派遣**）、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-router`、`deepseek-v4-flash-official`、`auto`（`main-auto` 动态路由）、`deepseek-v4-flash-volcengine`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`、`qwen3-vision`、`marvis-image`（文生图）。
- **图片能力**（2026-12-19 实测）：
  - 原生支持图片：`deepseek-v4.1-flash-official`、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-router`、`deepseek-v4-flash-official`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`、`qwen3-vision`
  - 不支持图片：`deepseek-v4-flash-volcengine`、`main-auto`（动态路由，落点不保证原生识图）；插件不做视觉桥接
- **文生图**：`marvis-image` 走 `/v1/images/generations`（Marvis A2A `vedas.image`），返回 OpenAI images 形状的 `b64_json`；详见下文「文生图」。
- **流式** SSE、**思考** `reasoning_content`、**工具调用** function calling、**系统提示词**可替换。
- **多账号**：QQ / 微信 OAuth、从本机 Marvis 导入、从客户端登录日志导入、无浏览器粘贴回调登录。
- **面板设置「设备凭证」**：供应商卡片面板里可填写 36 位 hex 的 qimei36；打开设置时默认填入本机 Marvis 客户端的 qimei36（可直接复制到 Linux / Docker 手动填写），留空或保持本机值 = 自动从客户端读取，环境变量 `MARVIS_QIMEI36` 优先级更高。
- **响应头观测**：读取 `Marvis-Actual-Model` / `Marvis-Model-Level` / `Marvis-Routed-Model` 等，能看见每次实际落点。

---

## 安装

从 npm 安装：

```bash
magpie plugin add @pigman18/magpie-marvis
```

或直接从 GitHub 安装：

```bash
magpie plugin add pigman18/magpie-marvis
```

装完在 magpie 设置里 **供应商 → 添加 → 腾讯 Marvis**，选择登录方式：

| 登录方式 | 适用场景 |
|---|---|
| **QQ 登录 / 微信登录** | 本机有 Chromium 内核浏览器（Windows / macOS / Linux 桌面 Chrome、Chromium、Edge 等）：自动打开隔离窗口，授权完自动关闭；Linux 以 root 运行时自动加 `--no-sandbox` |
| **从本机 Marvis 导入** | 已安装并登录 Windows Marvis 客户端：读取本机登录态 |
| **从本机 Marvis 登录日志导入** | 客户端登录过一次即可，无需保持客户端运行 |
| **QQ / 微信登录（粘贴回调地址）** | 无浏览器环境（Docker / NAS / 没有 Chrome 的 Linux）：授权后粘贴 `…marvis_oauth?…` 回调地址 |

**设备身份**：从本机导入的账号使用真实设备 GUID；聊天请求的 `Ual-Access-Login-Type` 恒为 `6`，与账号是 QQ（1）还是微信（2）无关（1/2 只用于 `/v3` 业务接口）。

---

## 模型表

| 槽位（请求 `model`） | 显示名 | 默认 | 图片 | 能力 |
|---|---|---:|---|---|
| `deepseek-v4.1-flash-official` | 同名 | ✅ **优先派遣** | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `deepseek-v4.1-flash-external` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `deepseek-v4.1-flash-router` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `deepseek-v4-flash-official` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max）；思考量偏大，首字可能较慢 |
| `main-auto` | `auto` |  | ❌ 不保证 | 服务端按难度动态路由（L1/L2）；工具 + 思考 |
| `deepseek-v4-flash-volcengine` | 同名 |  | ❌ 纯文本 | 工具 + 思考（low/high/max）；不支持图片 |
| `hy4` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `hy4-flash` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `hunyuan-turbos-vision` | `HY-Vision-2.0-instruct` |  | ✅ 原生 | 仅 vision（无工具/思考） |
| `venus-vision-llm` | `qwen3-vision` |  | ✅ 原生 | vision + tools（无思考） |
| `marvis-image` | 同名 |  | — | 文生图（`/v1/images/generations`）；不能当对话模型用 |

- **优先派遣**：`deepseek-v4.1-flash-official` 是插件默认模型（`DEFAULT_MODEL`）并排第一；缺省/未指定模型时优先使用它。
- 0.5.0 新增的 `deepseek-v4-flash-official` 与 `marvis-image` 文生图移植自 [zhuweiyou/magpie-marvis](https://github.com/zhuweiyou/magpie-marvis) 的模型表；其 2026-12-29 实测去掉了只转发到同一后端的旧槽位（pro-external / pro-official / hy3-preview-agent-real / 4 个 `*-auto`），本仓库同步去掉。
- 0.4.0 是全新实现：不再兼容旧版 18 槽位、旧模型显示名、旧数字下标别名或旧请求形状。
- `main-auto` 没有固定模型；实际落点看响应头/流式首帧。

---

## 请求协议与设备指纹

0.4.0 对齐 Marvis `1.60.3800.x`：

- `Marvis-Scene: agent_chat`、`agentTag=main`、`reqScene=0`、`taskType=user`、`clientPlatform=Windows`、`isIoa=false`
- `Ual-Access-Login-Type` 与 uskey 的 `login_type` 恒为 `6`
- `Ual-Access-MarvisExt` 紧凑 JSON，字段顺序：
  `qimei36, osVersion, guid, uskey, nonce, reqScene, taskType, clientVersion, clientPlatform, clientPlatformVersion, [subScene], isIoa`
  （不含 `originOpenID`；它只在 `busInfo` 七段里）
- `clientVersion` / `clientPlatformVersion` 默认取当前客户端版本，也可用环境变量覆盖
- `Marvis-Model-Level` 默认**不发送**（参考 facron2004 2026-12-17 线格式抓包核对：官方请求头里没有此头，非本仓库抓包；其注释称多发会被判风控，按风险最低处理）；仅显式 `MARVIS_MODEL_LEVEL` / `opts.modelLevel` 或 `MARVIS_MODEL_ROUTE=1` 路由返回 `model_level` 时才发送；`Marvis-Experiment-Id` 有值才带
- 每次请求生成新的 `conv_` / `resp_` / `nonce`，uskey 按本次 `busInfo` 现签

### uskey 模式

| 模式 | 说明 |
|---|---|
| `local`（默认） | 纯 JS 本地签名 504 字符。需要真实 36 位 hex `qimei36`；缺失/格式错误直接报错，不静默随机 |
| `native` | 官方 Beacon SDK 现签（需要客户端 `win32-native` 四件套） |
| `MARVIS_USKEY_URL` | 外部出票服务；可作 `local` 失败时的兜底 |
| `MARVIS_ALLOW_RANDOM_USKEY=1` | 仅开发兜底；真实上游会 `4100404` |

`qimei36` 读取顺序：`MARVIS_QIMEI36` → `native/qimei36.txt` / `native/qimei.txt` → 客户端数据目录 → Beacon `getQimei()`。如果来源是 40 位 hex，本地签名要求 36 位（请直接提供 36 位）。

`clientVersion` 读取顺序：`MARVIS_CLIENT_VERSION` → 客户端日志 → `1.60.3800.870`。
`clientPlatformVersion`：`MARVIS_PLATFORM_VERSION` → 安装目录 `Application\<版本>` → `1.60.3800.92`。

---

## 图片输入

视觉桥接已移除；插件**只做图片输入格式归一**（URL / 裸 base64 / Anthropic image 转成 data URI），不再自动调用其他视觉模型生成描述。

- 原生支持图片的槽位：`deepseek-v4.1-flash-official`、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-router`、`deepseek-v4-flash-official`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`、`qwen3-vision`。
- 不支持图片的槽位：`deepseek-v4-flash-volcengine`、`main-auto`（动态路由）。
- 0.5.0 新增的 `deepseek-v4-flash-official` 按模型表声明支持 vision。
- 图片输入无法转换（无效/私网 URL/超过 20 MiB 等）时，本地返回 `400 invalid_image`。
- 需要看图请直接选择原生视觉槽位；插件不再提供「视觉模型」面板或 `400 vision_model_required` 闸门。

---

## 文生图

`marvis-image` 是图像生成模型，走 `/v1/images/generations`（OpenAI images 形状），不走 `/v1/chat/completions`（对话里选它会本地 404，提示去「图像生成」）。

- 在 magpie 的「设置 → 模型 → 生图模型」里选 `marvis-image`；也可直接调用 `http://127.0.0.1:3425/v1/images/generations`。
- 后端是 Marvis 的 A2A `vedas.image`（`/marvis-vedas-image/rpc`）：`SendStreamingMessage` 提交（SSE 取 `task.id`）→ `GetTask` 轮询 → 下载产物，返回 `{"created":…,"data":[{"b64_json":"…"}]}`（PNG base64）；这条链路不用 uskey / MarvisExt。
- `size` 写 `宽x高`（如 `1024x1024`；`auto`/空 = 上游自定），尺寸只通过提示词文字里的「尺寸 WxH」传给上游。
- `n` 最多 4（逐个串行生成，时间翻倍）；512×512 实测约 50 秒，尺寸越大越慢（上游实测）。
- 不支持 `/images/edits`（返回 400）。
- 错误分流：402/3000001 → 429 `quota_exhausted`；401 → 401 `sign_in_expired`；403 4100404 → 403 `risk_blocked`；403 4100406 → 403 `content_filtered`；上游失败/超时 → 502/504。

---

## system 折叠与首行改写

上游返回 `403` + `4100406 非法请求`（上游不接受 system 角色里的非空白文本，与首行写什么无关）时，插件把 `system` / `developer` 折叠成 `user` 角色后重试一次：`messages[]` 里的 system / developer 原位改成 user（原文一字不改、消息不动），顶层 `system`（/v1/messages）与 `instructions`（/v1/responses）折入首条 user。代价是失去原生 system 的优先级保护。

其他 403 内容过滤（响应里没有 4100406）仍走首行改写：只替换 system 提示词的**第一行**。首行文本由插件内置维护，固定为官方客户端 `main-auto` / `agent_chat` 抓包日志中的 `# 角色定位`，不再读取用户自定义文本：

| 选项 | 默认 | 说明 |
|---|---|---|
| `first_line_fallback`（被拒绝时改写首行） | **开** | 403 且不是 4100406 时用内置首行重试一次 |
| `first_line_always`（每个请求都改写） | 关 | 每个请求都替换为内置首行（会先确认） |

设置面板只保留设备凭证（qimei36）编辑，不再显示「首行文本」输入项。开关本身点一下立即生效。

---

## 环境变量速查

| 变量 | 默认 | 作用 |
|---|---|---|
| `MARVIS_USKEY_MODE` | `offline` | 运行时固定纯 JS 离线 524；本地 504/exe 仅单元测试使用 |
| `MARVIS_QIMEI36` | 自动读取 | 36 位 hex qimei36（纯 JS 524 必需） |
| `MARVIS_CLIENT_ROOT` | 自动发现 | Marvis 安装根目录 |
| `MARVIS_CLIENT_VERSION` | 客户端/`1.60.3800.870` | Agent 版本 |
| `MARVIS_PLATFORM_VERSION` | 客户端/`1.60.3800.92` | 平台/应用版本 |
| `MARVIS_OS_VERSION` | Windows 当前系统 release（fallback `Windows-10-10.0.19045`） | `MarvisExt.osVersion` |
| `MARVIS_LOG_SERVED` | 开 | 设为 `0` 关闭 `[marvis-served]` 响应头日志 |
| `MARVIS_MODEL_ROUTE` | 关 | 设为 `1` 启用实验性 `/v3/marvis_model_route`（未实测，默认关闭） |
| `MARVIS_MODEL_LEVEL` | 空（不发送） | 显式设置后请求头才带 `Marvis-Model-Level`；默认不发 |
| `MARVIS_COOLDOWN_FILE` | 系统临时目录/`magpie-marvis-cooldown.json` | 设备级 4100404 冷却状态文件路径 |
| `MARVIS_COOLDOWN_DISABLE` | 关 | 设为 `1` 禁用冷却判定与状态写入（仅测试用） |

更多环境变量见 [src/marvis/protocol.mjs](./src/marvis/protocol.mjs) 与 [src/marvis/fingerprint.mjs](./src/marvis/fingerprint.mjs) 顶部注释。

---

## 额度与计费

Marvis 免费账号每天 **1000 万计费 token**：

```text
计费 token = 缓存读取（cache_read）× 0 +（输入 + 输出）× 0.5
```

- 缓存命中免费；输入/输出五折；实际可用量通常是计费额度的 2–5 倍。
- 额度耗尽上游回 403，magpie 会按账号路由；不是封号。
- 插件不会调用任何刷额度/探测接口。

---

## 4100404 / 风控与排错

- `4100404`（插件返回 `403 risk_blocked`）是上游请求风控拦截，**不是登录失效或密钥错误**。插件对 `4100404` fail-fast，不自动重试，避免放大风控。
- **设备级自动冷却**：首次 4100404 冷却 10 分钟，上一轮结束后再次触发翻倍（20 / 40 / 80，封顶 2 小时；同一轮冷却内的并发重复不升级）；冷却期内同一设备（guid）的所有账号本地直接返回 `403 risk_blocked`、不再向上游发请求；补全请求上游成功（2xx，含流式）后清除冷却。状态文件在系统临时目录 `magpie-marvis-cooldown.json`，可用 `MARVIS_COOLDOWN_FILE` 覆盖，`MARVIS_COOLDOWN_DISABLE=1` 仅测试用。
- 先确认：**最新版 Marvis 客户端已安装并登录**、`qimei36` 可读取、`MARVIS_USKEY_MODE` 正确；再只发**一次**请求验证，不要连续重试或并发压测。
- 如果仍然 `4100404`：停用并等待冷却（数分钟到数小时，严重时 1–3 天），先在本机官方客户端确认恢复。
- 官方客户端当前仍可用原生 Beacon 协议；插件默认用纯 JS 本地 uskey。两者实现不同，真实风控下的放行情况以直连实测为准。
- 其他排错：`503 header_unavailable` = qimei36/出票缺失；`401` = 登录态过期（重新登录）；`403 非法请求` = 内容过滤（`4100406` 走 system 折叠重试；其余看首行改写）。

详细说明见 [FIX-4100404.md](./FIX-4100404.md)。

---

## 实测记录（2026-12-19）

- **直连读图**（绕开本地网关，直接用插件 `llmHeaders()` 打 Marvis 上游）：
  - `deepseek-v4.1-flash-external`：200，准确识别测试图 `VISION-7F3A-92`，`prompt_tokens=240`（含图片），约 1.7s。
  - `deepseek-v4.1-flash-official`：200，准确识别 `VISION-7F3A-92`，`prompt_tokens=240`，约 5.8s。
  - `deepseek-v4-flash-volcengine`：直连 300s 超时；对照请求里模型只收到 `<image_base64>` 文本占位、无法识图，因此按纯文本处理，不支持图片。
- **指纹**（14 项 modelprint 探针 + 20 题推理链；opencode 1214 为参照）：五个 DeepSeek 模型 tokenizer 均为 `49/53/62/83`，同网关 GLM（47/56/不稳定/90）与 HY4（48/49/63/82）对照有区分；template-offset：raccoon +5、Marvis external/official 与 opencode +31、volcengine +84；推理链形态和错误题详见方法文档。
- 完整方法、判读、对照和原始结果路径见 [scripts/modelprint-fingerprint-method.md](./scripts/modelprint-fingerprint-method.md) 第 9.3 节。

---

## 开发 / 测试

```bash
node scripts/check.mjs      # 合规检查
node --test                 # 离线语义测试（272 条）
node --test tests/e2e-live.test.mjs  # 真实网关端到端（需有效登录态）
node scripts/probe-served-model.mjs  # 直连探测实际服务模型（只读账号，不改配置）
node scripts/modelprint-local.mjs --models ...  # 指纹探针（需要最新 Marvis 客户端）
```

---

## 许可

MIT。详见 [LICENSE](./LICENSE)；第三方署名与完整许可见 [NOTICE.md](./NOTICE.md) 和 [THIRD-PARTY.md](./THIRD-PARTY.md)。
