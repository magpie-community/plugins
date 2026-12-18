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
| **系统提示词** | ✅ 完全可替换（`messages[0]`） |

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
`403 {"code":4100404}`。换账号、换网络、改 system 首行都过不了。

2026-12-18 起插件**默认用纯 JS 本地签**（`src/marvis/local-uskey.mjs`，504 字符）：
不需要任何 DLL / 外部服务，只要有一个 36 位 hex 的 `qimei36`：

- `native/qimei36.txt`（或 `native/qimei.txt`）放一个，或
- 环境变量 `MARVIS_QIMEI36`，或
- 装了 Marvis 客户端时自动从客户端数据 / Beacon SDK 里读。

`qimei36` 只是设备标识，不随账号变；同一台机器的所有账号可以共用。
算法来自 MiraiHub（MIT），署名与许可全文见 [THIRD-PARTY.md](./THIRD-PARTY.md)。

旧的 `beacon_napi.node` / `beacon_wrapper.dll` 现签路径仍在，`MARVIS_USKEY_LOCAL=0` 可回退；
但 2026-12-18 实测那条路已经出不了能过风控的票。`native/` 里的 DLL 不随本仓库分发。

## 已知边界

- **非官方**：Marvis 随时可能改协议。改了就提 issue。
- **登录态 30 天**：`refresh` 会**成对轮换** token，旧的立刻失效。插件已经串行化了刷新
  （同账号同时只允许一次），但如果你在 Marvis 客户端里也登录同一个号，两边会互相打掉。
- **跨平台**：不需要任何 Windows 二进制，「从本机 Marvis 导入」这条登录路仅在 Windows 可用。
- **`/v1/chat/completions` 不需要 UAL 签名**：那是 `/v3/*` 业务接口的事。把签名头加到模型
  网关上会从 `403 风控` 变成 `401 登录态过期`。

## 首行改写（供应商卡片里的两个开关）

被上游内容过滤拦下（403 `非法请求`）时，处理的是 system 提示词的**第一行**。
开关就在**腾讯 Marvis 的供应商编辑器**里（和账号、路由、模型同一张卡，标题「插件选项 / Plugin options」）：

| 开关 | 默认 | 打开后 |
| --- | --- | --- |
| 被上游拒绝时改写首行 / `first_line_fallback` | **开** | 被 403 拦下的请求，把 system 首行换成**你自己写的那句**重试一次；正常请求一个字节都不改 |
| 每个请求都改写首行 / `first_line_always` | 关 | 每个请求都把首行换成你自己那句（开了会先弹一次确认） |

两个都关 = 一个字节都不改，403 原样报错。

**首行只能你自己写**（2026-11-17 起不再做「已知客户端身份句 → 等价句」的自动改写）：
上游拦的是首行里的身份词对，而这套黑名单一直在长 —— 我们能猜到的等价句，过几天也会被加进去，
跟着猜只是军备竞赛。所以插件只做一件事：把**你写的那句**写进请求。

写在哪：设置 → 插件 → 腾讯 Marvis 那一行的「选项」框（值必须是一个 JSON 对象）

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

- 引号里那句就是会被写进 system 首行的文本；留空或删掉 = 内置兜底句
- 别写任何 agent 产品名（那正是被拦的东西）
- 老版本的形状仍然读：`{ "text": "…" }`、`{ "firstLine": { "text": "…" } }`，不用手动迁移

换掉的只是 system 消息的**第一行**，第二行起原样。

> 开关是 magpie 自己的扩展点（`auth.options`，#2038）：点一下立刻保存，插件下一个请求就读到，**不用重启**。

自定义首行那句除了 JSON，还有一个**输入框**（`magpie.panels` 面板）。⚠ 面板清单是窗口启动时拉的：
用命令行更新插件后要按 **Ctrl+R** 或关掉窗口重开，输入框才会出现；开关不受影响。

> 两个开关都带 `placement: "top"`，所以画在**账号下面、路由上面**（magpie #5269）。
> 面板（输入框）没有位置字段，只能追加在编辑器末尾；想让它也置顶需要 magpie 上游支持。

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
