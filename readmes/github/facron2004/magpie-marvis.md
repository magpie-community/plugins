# 腾讯 Marvis · magpie 供应商插件

> 从已暂停维护的 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)（0.2.57，MIT）继续。
> 2026-12-18 起用纯 JS 本地签 uskey（504 字符）；官方 Beacon SDK 现签的 524 字符票会被 4100404 拒。

> 非官方插件。Marvis 是腾讯的产品，本插件只是把它自己的模型网关接到 magpie 上，
> 与腾讯无关。边界见下方「已知边界」。

把**腾讯 Marvis**（应用宝 AI 助手）背后的模型接进 [magpie](https://usemagpie.ai) /
OpenCode —— 不用 API key，用你的 **QQ 或微信** 登录。



## 它能给你什么

| | |
|---|---|
| **模型** | **8 条，名字按 2026-12-18 逐槽位实测**：`auto`（按难度自动路由）、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-official`、`deepseek-v4-flash-volcengine`、`hy4`、`hy4-flash`、`HY-Vision-2.0-instruct`、`qwen3-vision` |
| **额度** | 一个号每天 1000 万**计费** token（缓存免费 + 输入输出五折，实际能跑 2000 万～5000 万+） |
| **流式** | ✅ SSE 逐 token |
| **思考** | ✅ `reasoning_content` 可见 |
| **工具调用** | ✅ 完整 function calling |
| **系统提示词** | ✅ 完全可替换（出网前 `system` / `developer` 自动转 `user` 角色，正文原样保留） |

## 计费 / 额度

Marvis 免费账号 **一个号每天 1000 万计费 token**（`total_tokens`）。

**计费公式**：

```
计费 token = 缓存读取（cache_read）× 0
           + （输入 + 输出）× 0.5
```

- **缓存命中完全免费** —— `prompt_tokens_details.cached_tokens` 那部分 × 0，一个 token 都不扣
- **输入、输出都打五折** —— 实际跑 2 个 token，才扣 1 个计费 token
- 「输入」指**未命中缓存**的输入；命中缓存的部分已经乘 0，不会重复算

⚠ **1000 万是「计费 token」，不是「你能用的 token」** —— 实际可用量远不止这个数。
一次 10,000 token 的对话，按缓存命中算下来只扣 2,000：

| 一次对话 | 实际 token | 计费 token |
|---|---:|---:|
| 缓存命中 | 6,000 | 0 |
| 新输入 | 2,000 | 1,000 |
| 输出 | 2,000 | 1,000 |
| **合计** | **10,000** | **2,000** |

**实际 : 计费 = 5 : 1** —— 1000 万计费额度 **≈ 5000 万实际 token**；
缓存命中越多，实际能跑得越多（全无缓存也还有 2 : 1，即 2000 万）。

卡片上的数字来自 `POST /v3/marvis_get_wallet`，四个字段：

| 字段 | 含义 | 典型值 |
|---|---|---|
| `total_tokens` | 总额度（**计费** token） | `10,000,000` |
| `used_tokens` | 已用（**计费** token） | `6,432,691` |
| `avail_tokens` | 可用（上游直接给；拿不到时按 `total - used` 兜底） | `3,567,309` |
| `frozen_tokens` | 冻结中（并发请求预扣，结算后释放） | `0` |

⚠ **卡片刻度条上的百分比看的是 `used_tokens / total_tokens`**（magpie 的 `usage.used`
语义就是「用了多少」），所以数字越大表示**用得越多**。想核对真实剩余，看卡片文本里的
`X 可用 / 共 Y` 更准。

额度耗尽后上游回 **403**，magpie 会按路由策略切到别的账号 —— 不是封号，
换个账号或等额度刷新即可。

## 装

```bash
magpie plugin add github:facron2004/magpie-marvis
```

装完在 magpie 设置里 **供应商 → 添加 → 腾讯 Marvis**，选登录方式：

- **QQ 登录** / **微信登录**：自动打开一个隔离浏览器窗口，授权完窗口自己关掉，不用复制任何东西。
  微信用的是官方客户端自带的公开 appid（`wxb650708317d56f88`），插件已内置，GitHub 源装完就能用。
  要换别的值：设环境变量 `MARVIS_WX_APP_ID`，或在插件目录 `native/wx-appid` 写一行（这个文件不入库，更新后要重写）
- **从本机 Marvis 导入**：装了 Marvis 客户端并且登录过的话，一条命令读出来
- **QQ / 微信登录（粘贴回调地址）**：magpie 跑在**没有浏览器、没有显示**的地方（NAS 容器、Linux 服务器、
  Docker/WSL）时用这条——授权页在你自己的浏览器里打开，登录完把地址栏那条
  `…marvis_oauth?login_type=…&code=…&state=…` 整条粘贴回 magpie 的输入框即可

## 设备指纹（2026-12-18 起用纯 JS 本地签 uskey）

`/v1/chat/completions` 会校验 `Ual-Access-MarvisExt.uskey` 是否按**这次请求**的
`bus_info` 现签。随机串、以及官方 Beacon SDK 现签的 524 字符票都会被上游直接回
`403 {"code":4100404}`。换账号、换网络、换提示词都过不了。

2026-12-18 起插件**默认用纯 JS 本地签**（`src/marvis/local-uskey.mjs`，504 字符）：
不需要任何 DLL / 外部服务，只要有一个 36 位 hex 的 `qimei36`：

- `native/qimei36.txt`（或 `native/qimei.txt`）放一个，或
- 环境变量 `MARVIS_QIMEI36`，或
- 装了 Marvis 客户端时自动从客户端数据 / Beacon SDK 里读。

`qimei36` 只是设备标识，不随账号变；同一台机器的所有账号可以共用。
算法来自 MiraiHub（MIT），署名与许可全文见 [THIRD-PARTY.md](./THIRD-PARTY.md)。

### 在线申请 qimei36（多账号各自独立，可选）

没有 Marvis 客户端、或者想让每个账号用一台独立虚拟设备时，设 `MARVIS_QIMEI36_MODE=openid`：
插件会按 `originOpenID` 派生固定 MAC（`sha256("marvis-local-mac:" + openid)[0:6]`），
向 `snowflake.qq.com/ola/v2` 在线申请 qimei36，按 openid 落盘缓存
（`%TEMP%/magpie-marvis-qimei36.json`，可用 `MARVIS_QIMEI36_FILE` 覆盖）。
同一台机器上的多个账号各自一台虚拟设备，重启不换指纹。

- 首次申请约 300–600ms，之后命中缓存 1ms
- 2026-12-20 实测：纯 JS 在线 qimei36 + 纯 JS uskey 连续 28 轮全部 200（无 403/4100404）
- 默认（不设该变量）仍是上面的固定 qimei36；在线申请只作为本地取不到时的最后兜底
- 需要能访问 `snowflake.qq.com`；失败时自动回退到原有取值顺序（失败后 5 分钟内不重试，避免每条请求都等满超时）
- 不想让插件访问 `snowflake.qq.com` 就设 `MARVIS_QIMEI36_ONLINE=0`：完全不联网，只用本地取值 + 已有缓存
- 协议实现来自 [@zhuweiyou/magpie-marvis-fallback](https://www.npmjs.com/package/@zhuweiyou/magpie-marvis-fallback)（MIT），署名见 THIRD-PARTY.md

旧的 `beacon_napi.node` / `beacon_wrapper.dll` 现签路径仍在，`MARVIS_USKEY_LOCAL=0` 可回退；
但 2026-12-18 实测那条路已经出不了能过风控的票。`native/` 里的 DLL 不随本仓库分发。

## 已知边界

- **非官方**：Marvis 随时可能改协议。改了就提 issue。
- **登录态 30 天**：`refresh` 会**成对轮换** token，旧的立刻失效。插件已经串行化了刷新
  （同账号同时只允许一次），但如果你在 Marvis 客户端里也登录同一个号，两边会互相打掉。
- **跨平台**：不需要任何 Windows 二进制，「从本机 Marvis 导入」这条登录路仅在 Windows 可用。
- **`/v1/chat/completions` 不需要 UAL 签名**：那是 `/v3/*` 业务接口的事。把签名头加到模型
  网关上会从 `403 风控` 变成 `401 登录态过期`。

## system 角色自动转 user（2026-12-28 起）

上游接入网关现在**直接拒收 `role: "system"` / `role: "developer"` 消息本身**（403 `4100406 非法请求`），
与提示词首句写什么无关。所以插件出网前会自动把 `messages` / `input` 里的 system、developer 消息
转成 `user` 角色：**只改 `role` 字段，提示词正文一个字符不动**。

- 你不需要改任何提示词或设置；旧的「首行兜底 / 每个请求改首行」开关与「提示词首行替换」选项已退役并从卡片上移除
- 出网前还会给最后一个 user 消息里的 `ply` / `lsf` 字面量（上游内容过滤黑名单词）在中间插一个零宽字符 U+2060，
  模型照常理解（2026-12-25 实测）
- 若转换后上游仍回 `4100406` / `非法请求`，插件只打一次、返回 HTTP 400 `upstream_request_rejected`（`invalid_request_error`，
  不可重试，不写冷却），不再触发宿主的 7 次重试风暴

## 自定义上游（可选）

默认不设置任何 `MARVIS_UPSTREAM_*` 时，插件仍直连官方 `https://yybadaccess.3g.qq.com/v1`。
如果本机有官方客户端网关、企业代理或其他 OpenAI-compatible 中转，可以显式改走它：

| 环境变量 | 默认 | 作用 |
| --- | --- | --- |
| `MARVIS_UPSTREAM_BASE_URL` | 官方 `BASE_V1` | 自定义 base（要含版本路径，例如 `http://127.0.0.1:18080/v1`） |
| `MARVIS_UPSTREAM_API_KEY` | 空 | 可选；自定义上游的 `Authorization: Bearer …` |
| `MARVIS_UPSTREAM_MODEL` | 空 | 可选；发往自定义上游前覆盖请求体里的 `model` |
| `MARVIS_UPSTREAM_ACCOUNT_HEADER` | 空 | 可选；把当前账号 openid 放进这个请求头 |
| `MARVIS_UPSTREAM_ACCOUNT_FIELD` | 空 | 可选；把当前账号 openid 放进请求体这个字段 |

例如，本机网关按请求体里的 `_marvis_openid` 选账号：

```powershell
$env:MARVIS_UPSTREAM_BASE_URL = "http://127.0.0.1:18080/v1"
$env:MARVIS_UPSTREAM_API_KEY = "你的本机网关 token"
$env:MARVIS_UPSTREAM_ACCOUNT_FIELD = "_marvis_openid"
$env:MARVIS_UPSTREAM_MODEL = "deepseek-v4-1-flash-261017"
```

安全边界：

- 自定义分支**不会**发送 Marvis 专用的 `Ual-Access-*`、`Marvis-*`、`X-Device-GUID` 头，也不会调用本地 uskey 出票；
  只保留通用 OpenAI-compatible 头、可选 Bearer 和显式配置的账号标识。不要把 `MARVIS_UPSTREAM_ACCOUNT_HEADER` 设成 `Authorization`。
- `MARVIS_UPSTREAM_ACCOUNT_FIELD` 会拒绝 `model` / `messages` / `input` / `stream` / `tools` / `temperature` / `max_tokens`
  等 OpenAI 核心字段，非法值会被忽略，请求不会被改坏。
- 自定义上游只应指向你信任的本机或自有网关。自定义分支不读取、不写入官方直连网关的共享设备/账号冷却；
  它返回的 `4100404` 仍会作为 `503 risk_blocked` 报出，但不会污染官方路径的冷却状态。
- 环境变量在启动 Magpie 的进程里设置；改完需要重启 Magpie 才能让宿主进程看到。

## 模型表（2026-12-18 实测重写）

模型条目的**显示名 = 上游实际服务的模型名**（响应体 `model` / 响应头 `marvis-actual-model`），
槽位 id 是发给上游 `model` 字段的值。8 条里 6 条两者相同，只有两条例外：

| 显示名（卡片 / 路由上看到的） | 发给上游的 model | 实际服务 |
|---|---|---|
| `auto` | `main-auto` | 按难度自动路由：L1 `deepseek-v4.1-flash-external`、L2 `server:290773`（自报通义千问 Qwen）；响应体 model 是 `default` |
| `deepseek-v4.1-flash-external` | 同名 | `deepseek-v4.1-flash-external` |
| `deepseek-v4.1-flash-official` | 同名 | `deepseek-v4.1-flash-official` |
| `deepseek-v4-flash-volcengine` | 同名 | `deepseek-v4-flash-volcengine`（原 `hy3-preview-agent` 槽位，12-17 还是 `deepseek-v4-flash-ga-260731`） |
| `hy4` | 同名 | `hy4` |
| `hy4-flash` | 同名 | `hy4-flash` |
| `HY-Vision-2.0-instruct` | 同名 | `HY-Vision-2.0-instruct`（能识图，不吐 reasoning、不调工具） |
| `qwen3-vision` | `venus-vision-llm` | `server:279790`（自报 Qwen3；能识图、能调工具，无 reasoning） |

⚠ 客户端 UI 上写的「Hy4、Deepseek V4.1 flash 自动匹配」是 11-22 的旧披露文案：
2026-12-18 约 20 次 `main-auto` 探测**没有一次落到 hy4 / hy4-flash**。
要用 Hy4 请直接选 `hy4` / `hy4-flash`。

### 已删掉的槽位（实测 400 无效模型id / 500 RPC）

`claude-sonnet-4-6`、`claude-opus-4-6`、`claude-opus-4-6-thinking`、`gpt-5.4`、
`glm-5v-turbo-thinking`、`memory-compress`、`kimi-k2.5` 已从模型表删除并加入
`UNAVAILABLE_MODEL_IDS`：旧配置里的这些条目会被清掉，旧路由再指向它们会在**本地** 404
（不出网，不把账号拖进重试）。`hy4-pro` / `hy4-turbo` / `hy4-flash-preview` 同样 400，也进了名单。

旧显示名（`deepseek-v4-1-flash-261017`、`…-antidowngrade`、`deepseek-v4-pro-external`、
`deepseek-v4-flash-ga-260731`、`hy3` 等）仍能归一，已有路由不会断：

| 旧显示名 / 旧槽位 | 现在归一到的槽位 |
|---|---|
| `deepseek-v4-1-flash-261017` | `main-auto`（显示 `auto`） |
| `deepseek-v4-1-flash-261017-antidowngrade` / `deepseek-v4-pro-external` / `deepseek-v4-pro-202606` | `deepseek-v4.1-flash-external` |
| `deepseek-v4-flash-ga-260731` / `hy3-preview-agent` | `deepseek-v4-flash-volcengine` |
| `hy3-preview-agent-real` / `hy3` | `hy4-flash` |
| `hunyuan-turbos-vision` | `HY-Vision-2.0-instruct` |

### 自查实际服务的是哪个模型

```bash
node scripts/probe-served-model.mjs          # 每个账号 × main-auto / external / hy4 / hy4-flash
node scripts/probe-served-model.mjs --json   # 机器可读；退出码 2 = 显示名与实测不一致
```

它绕开 magpie、直接用插件自己的 `llmHeaders()` 打上游（供应商关着也能跑），只读本机账号文件、不改任何配置。
`main-auto` 按难度路由、没有固定落点，探针只打印实测值、不断言。
若某个账号的 `auto` 被换到别的模型，想固定用 DeepSeek 就选 `deepseek-v4.1-flash-external`。

## 开发

```bash
node scripts/check.mjs      # 合规检查（退出码非 0 就是不合规）
node --test                 # 语义测试
node tests/e2e-live.mjs     # 真实网关端到端（需要有效登录态）
```

## 许可

MIT。详见 [LICENSE](./LICENSE)，归属说明见 [NOTICE.md](./NOTICE.md)。
