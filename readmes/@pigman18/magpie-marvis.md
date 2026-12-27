# 腾讯 Marvis · magpie 供应商插件

把**腾讯 Marvis**（应用宝 AI 助手）的模型网关接进 [magpie](https://usemagpie.ai) / OpenCode —— 不用粘贴 API key，用你的 **QQ / 微信** 登录。

> 非官方插件，与腾讯无关。Marvis 是腾讯的产品，本插件只是把本机已登录的 Marvis 会话接到 magpie。
> 许可与第三方署名见 [LICENSE](./LICENSE)、[NOTICE.md](./NOTICE.md)、[THIRD-PARTY.md](./THIRD-PARTY.md)。
>
> **维护状态：正常维护。** 上游若改协议，本仓库会跟着修；问题请提 issue。

---

## 前置要求（重要）

**必须安装最新版腾讯 Marvis 客户端**（Windows x64）。

- 本插件按 Marvis `1.60.3800.x` 适配；2026-12-25 实测最新客户端版本：`Application 1.60.3800.108`（`win32-native` 1.60.3800.813）/ `MarvisAgent 1.60.3800.870` / `MarvisHost 1.60.3800.89`。
- 客户端会静默升级；请保持客户端自动更新，插件每次请求会重新解析当前版本、安装目录和 `qimei36`。
- 默认（`MARVIS_USKEY_MODE=auto`）在 Windows + 最新客户端环境下会走**官方沙箱链路**现签 524 字符 uskey（`sandbox_launcher.exe` + 名为 `MarvisAgent.exe` 的 helper + 官方 `busiid=7800255`，2026-12-27 实测对齐官方客户端）；沙箱不可用时优先用**纯 JS 离线 524**（只需要 `qimei36`，不加载 DLL），再失败才回落旧 504。
- 自定义安装路径请设置 `MARVIS_CLIENT_ROOT` 指向**安装根目录**（不要写带版本号的 `Application\<版本>`）。
- 没有 Windows 客户端时：设置 `MARVIS_QIMEI36`（36 位 hex）并使用 `MARVIS_USKEY_MODE=offline`，纯 JS 在 Linux / macOS 也能生成同形状 uskey（2026-12-27 单次实测：经 magpie 请求 `deepseek-v4.1-flash-official` 返回 200；其他模型与长期稳定性未验证）。

> 高级用法：如果确实无法安装客户端，可以自行提供 `MARVIS_QIMEI36`（36 位 hex）并使用 `MARVIS_USKEY_MODE=offline`（纯 JS 524）或 `MARVIS_USKEY_URL`；纯 JS 签名不受官方支持，详见下文环境变量。

---

## 特性

- **11 个模型槽位**：`deepseek-v4.1-flash-official`（**默认 / 优先派遣**）、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-router`（2026-12-27 官方 main-auto 实际路由标签）、`deepseek-v4-pro-external`、`deepseek-v4.1-flash-h20`、`auto`（`main-auto` 动态路由）、`deepseek-v4-flash-volcengine`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`、`qwen3-vision`。
- **图片能力**（2026-12-19 / 2026-12-27 实测）：
  - 原生支持图片：`deepseek-v4.1-flash-official`、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-router`（待单测）、`deepseek-v4-pro-external`、`deepseek-v4.1-flash-h20`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`、`qwen3-vision`
  - 不支持图片：`deepseek-v4-flash-volcengine`、`main-auto`（动态路由，落点不保证原生识图）；插件不做视觉桥接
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

> **⚠ Linux 手动填写设备凭证的风险（2026-12-25 实测）**：Linux 上第一次用 QQ 登录并手动填写设备凭证可以正常使用；之后改用微信登录后触发 `4100404` 风控，并且提供这份设备凭证的原机器也被连带风控。请谨慎使用：不要用同一份设备凭证在多端 / 多种登录方式之间反复切换或连续重试；一旦出现 `4100404` 立即停止请求并等待冷却。

**设备身份**：从本机导入的账号使用真实设备 GUID；聊天请求的 `Ual-Access-Login-Type` 恒为 `6`，与账号是 QQ（1）还是微信（2）无关（1/2 只用于 `/v3` 业务接口）。

---

## 模型表

| 槽位（请求 `model`） | 显示名 | 默认 | 图片 | 能力 |
|---|---|---:|---|---|
| `deepseek-v4.1-flash-official` | 同名 | ✅ **优先派遣** | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `deepseek-v4.1-flash-external` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `deepseek-v4.1-flash-router` | 同名 |  | 待实测 | 官方 `main-auto` 实际路由标签；能力暂按 V4.1 Flash 家族声明 |
| `deepseek-v4-pro-external` | 同名 |  | ✅ 原生 | 客户端真实槽位；vision + tools 已实测，reasoning 按 V4.1 Flash 家族声明 |
| `deepseek-v4.1-flash-h20` | 同名 |  | ✅ 原生 | vision + tools 已实测，reasoning 按 V4.1 Flash 家族声明 |
| `main-auto` | `auto` |  | ❌ 不保证 | 服务端按难度动态路由（L1/L2）；工具 + 思考 |
| `deepseek-v4-flash-volcengine` | 同名 |  | ❌ 纯文本 | 工具 + 思考（low/high/max）；不支持图片 |
| `hy4` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `hy4-flash` | 同名 |  | ✅ 原生 | vision + tools + reasoning（low/high/max） |
| `hunyuan-turbos-vision` | `HY-Vision-2.0-instruct` |  | ✅ 原生 | 仅 vision（无工具/思考） |
| `venus-vision-llm` | `qwen3-vision` |  | ✅ 原生 | vision + tools（无思考） |

- **优先派遣**：`deepseek-v4.1-flash-official` 是插件默认模型（`DEFAULT_MODEL`）并排第一；缺省/未指定模型时优先使用它。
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
| `auto`（默认） | 先走**官方沙箱链路**现签 524 字符 uskey（`sandbox_launcher.exe` + `MarvisAgent.exe` helper，`busiid=7800255`）；沙箱不可用时优先用**纯 JS 离线 524**，再失败才回落 `local` 504 |
| `official`（`native` 为兼容别名） | 强制官方沙箱链路；失败不回退纯 JS，只允许外部出票/开发兜底 |
| `offline`（`js` / `js524` 为别名） | 强制纯 JS 离线 524：按已还原的官方 TLV 布局现签，不加载 DLL、不启动 sandbox；需要真实 36 位 hex `qimei36` |
| `local` | 纯 JS 本地签名 504 字符。需要真实 36 位 hex `qimei36`；缺失/格式错误直接报错，不静默随机 |
| `MARVIS_USKEY_URL` | 外部出票服务；可作 `local` / 官方链路失败时的兜底 |
| `MARVIS_ALLOW_RANDOM_USKEY=1` | 仅开发兜底；真实上游会 `4100404` |

> 官方链路说明（2026-12-27 实测）：官方 `_internal/CONFIG` 里 `client_env.uskey.busiid=7800255`；同样的 `getUskey("7800255", busInfo)` 在普通进程里返回 504，在官方 `sandbox_launcher.exe` 沙箱里以 `MarvisAgent.exe` 进程名运行返回 524（解码 392 字节）。插件因此通过官方 sandbox 启动一个名为 `MarvisAgent.exe` 的运行时 hardlink（缓存到 `%LOCALAPPDATA%\magpie-marvis\uskey-runtime\`）执行 `src/marvis/uskey-helper.mjs`。helper 会把 SDK `common_params.guid` 对齐账号的 guid（QQ/微信虚拟设备 guid 与客户端本机 guid 不同，不对齐会让 uskey 设备标识与请求头/Token 不一致而触发 4100404）；qimei36 为空时直接失败不回传异常串；uskey 长度必须严格等于 524，否则 `official` 模式报错、`auto` 模式告警并回落纯 JS。
>
> 纯 JS 524 说明（2026-12-27 实测）：官方 524 的 TLV 已完整还原；默认 10 字符产品版本（`1.60.38.12`）下 TLV 为 336 字节、uskey 为 524 字符，产品版本字符串长度变化时 TLV/uskey 长度会随之变化。外层加密与旧 504 相同；用抓包样本的 qimei36 / busInfo / 随机量可**逐字节复现**官方 uskey（样本值不入库）。实现见 `src/marvis/official-uskey.mjs`，只依赖 `qimei36` 与本次请求的 busInfo，不读客户端 DLL。`appVersion` 默认读注册表 `HKCU\Software\Tencent\Marvis\Version`（2026-12-27 = `1.60.38.12`），可用 `MARVIS_APP_VERSION` 覆盖。2026-12-27 单次实测：`offline` 模式经 magpie 请求 `deepseek-v4.1-flash-official` 返回 HTTP 200（日志 `actual=deepseek-v4.1-flash-external`），未触发 `4100404`；其他模型、多账号与长期稳定性未验证。

`qimei36` 读取顺序：`MARVIS_QIMEI36` → `native/qimei36.txt` / `native/qimei.txt` → 客户端数据目录 → Beacon `getQimei()`。如果来源是 40 位 hex，本地签名要求 36 位（请直接提供 36 位）。

`clientVersion` 读取顺序：`MARVIS_CLIENT_VERSION` → `MarvisAgent\<版本>` 目录 → `1.60.3800.870`（不要用 `MarvisHost.log` 的 `clientVersion`，那是应用版本）。`osVersion` 在 Windows 上取当前系统 release（如 `Windows-10-10.0.19045`），可用 `MARVIS_OS_VERSION` 覆盖。
`clientPlatformVersion`：`MARVIS_PLATFORM_VERSION` → 安装目录 `Application\<版本>` → `1.60.3800.92`。

---

## 图片输入

视觉桥接已移除；插件**只做图片输入格式归一**（URL / 裸 base64 / Anthropic image 转成 data URI），不再自动调用其他视觉模型生成描述。

- 原生支持图片的槽位：`deepseek-v4.1-flash-official`、`deepseek-v4.1-flash-external`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`、`qwen3-vision`。
- 不支持图片的槽位：`deepseek-v4-flash-volcengine`、`main-auto`（动态路由）。
- 图片输入无法转换（无效/私网 URL/超过 20 MiB 等）时，本地返回 `400 invalid_image`。
- 需要看图请直接选择原生视觉槽位；插件不再提供「视觉模型」面板或 `400 vision_model_required` 闸门。

---

## 首行改写（可选）

被上游内容过滤 403 拦截时，可只替换 system 提示词的**第一行**：

| 选项 | 默认 | 说明 |
|---|---|---|
| `first_line_fallback`（被拒绝时改写首行） | **开** | 403 时用你写的那句重试一次 |
| `first_line_always`（每个请求都改写） | 关 | 每个请求都替换首行（会先确认） |

文本写在插件选项的 JSON 键 `提示词首行替换`：

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

提供输入框的面板在供应商编辑器末尾；命令行更新插件后按 `Ctrl+R` 或重开窗口加载面板。开关本身点一下立即生效。

---

## 环境变量速查

| 变量 | 默认 | 作用 |
|---|---|---|
| `MARVIS_USKEY_MODE` | `auto` | `auto` 先官方沙箱（524）→ 纯 JS 524 → 旧 `local`（504）/ `official`（`native` 别名）强制官方 / `offline`（`js` 别名）强制纯 JS 524 / `local` 强制旧 504 |
| `MARVIS_QIMEI36` | 自动读取 | 36 位 hex qimei36（纯 JS 524 / 本地签名必需） |
| `MARVIS_APP_VERSION` | 注册表 / `1.60.38.12` | 纯 JS 524 的 TLV 客户端产品版本（不是 Agent 版本） |
| `MARVIS_USKEY_URL` | 空 | 外部出票服务地址 |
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
- **Linux 设备凭证实测警示（2026-12-25）**：Linux 上首次用 QQ 登录并手动填写设备凭证可用；之后改用微信登录触发 `4100404`，提供凭证的原机器也被连带风控。不要在 Linux 上频繁切换 QQ / 微信登录；详见 [FIX-4100404.md](./FIX-4100404.md)。
- **设备级自动冷却**：首次 4100404 冷却 10 分钟，上一轮结束后再次触发翻倍（20 / 40 / 80，封顶 2 小时；同一轮冷却内的并发重复不升级）；冷却期内同一设备（guid）的所有账号本地直接返回 `403 risk_blocked`、不再向上游发请求；补全请求上游成功（2xx，含流式）后清除冷却。状态文件在系统临时目录 `magpie-marvis-cooldown.json`，可用 `MARVIS_COOLDOWN_FILE` 覆盖，`MARVIS_COOLDOWN_DISABLE=1` 仅测试用。
- 先确认：**最新版 Marvis 客户端已安装并登录**、`qimei36` 可读取、`MARVIS_USKEY_MODE` 正确；再只发**一次**请求验证，不要连续重试或并发压测。
- 如果仍然 `4100404`：停用并等待冷却（数分钟到数小时，严重时 1–3 天），先在本机官方客户端确认恢复。
- 官方客户端当前仍可用原生 Beacon 协议；插件默认（`auto`）优先走官方 sandbox 链路复现 524 字符 uskey，找不到官方沙箱时才回落纯 JS 本地 uskey。真实风控下的放行情况仍以直连实测为准。
- 其他排错：`503 header_unavailable` = qimei36/出票缺失；`401` = 登录态过期（重新登录）；`403 非法请求` = 内容过滤（可看首行改写）。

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
node --test                 # 离线语义测试（232 条）
node --test tests/e2e-live.test.mjs  # 真实网关端到端（需有效登录态）
node scripts/probe-served-model.mjs  # 直连探测实际服务模型（只读账号，不改配置）
node scripts/modelprint-local.mjs --models ...  # 指纹探针（需要最新 Marvis 客户端）
```

---

## 许可

MIT。详见 [LICENSE](./LICENSE)；第三方署名与完整许可见 [NOTICE.md](./NOTICE.md) 和 [THIRD-PARTY.md](./THIRD-PARTY.md)。
