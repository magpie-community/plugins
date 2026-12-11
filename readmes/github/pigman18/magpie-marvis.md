# 腾讯 Marvis · magpie 供应商插件（多账号 · single 协议修复版）

> **本仓库是 [pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)**：
> 从 [zuanyhuan-sudo/magpie-marvis-fix](https://github.com/zuanyhuan-sudo/magpie-marvis-fix) 0.2.58 派生，
> 并把 [pigman18/magpie-marvis-single](https://github.com/pigman18/magpie-marvis-single) 的实测可用请求形状
> （`scene=chat`、`MarvisExt` 8 段含 `originOpenID`、Beacon 按 busInfo 现签 uskey、真实设备 guid）
> 移植回多账号版。原仓库 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis) 已暂停维护。
> 修复说明见 [FIX-4100404.md](./FIX-4100404.md)。

> 非官方插件。Marvis 是腾讯的产品，本插件只是把它自己的模型网关接到 magpie 上，
> 与腾讯无关。边界见下方「已知边界」。

把**腾讯 Marvis**（应用宝 AI 助手）背后的模型接进 [magpie](https://usemagpie.ai) /
OpenCode —— 不用 API key，用你的 **QQ 或微信** 登录。



## 它能给你什么

| | |
|---|---|
| **模型** | 18 个客户端槽位：DeepSeek V4.1 Flash / V4 Pro、Flash GA、Hy3、Hy4、Claude Sonnet/Opus 4.6、GPT-5.4、HY-Vision 2.0、Qwen 微调、官方/外部 Flash、auto 家族等（主用 8 个已验证对话槽位） |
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
magpie plugin add pigman18/magpie-marvis
```

> 这是 **0.2.59 single 协议修复分支**：上游 `MYCF711/magpie-marvis` 已暂停维护（停在 0.2.57，
> 含 4100404 缺陷），`zuanyhuan-sudo/magpie-marvis-fix` 0.2.58 仍未对准 single 的请求形状。
> 装不上或想手动装，直接下载本仓库 ZIP 解压到 `plugins/node_modules/magpie-marvis/` 即可。

装完在 magpie 设置里 **供应商 → 添加 → 腾讯 Marvis**，选登录方式：

- **QQ 登录** / **微信登录**：自动打开一个隔离浏览器窗口，授权完窗口自己关掉，不用复制任何东西
- **从本机 Marvis 导入**：装了 Marvis 客户端并正在运行、登录过的话，直接读进程内存
- **从本机 Marvis 登录日志导入（无需运行客户端）**：客户端登录过一次即可，之后关掉也能导入
  （single 的单账号导入路径，推荐用于 4100404 排查）
- **QQ / 微信登录（粘贴回调地址）**：magpie 跑在**没有浏览器、没有显示**的地方（NAS 容器、Linux 服务器、
  Docker/WSL）时用这条——授权页在你自己的浏览器里打开，登录完把地址栏那条
  `…marvis_oauth?login_type=…&code=…&state=…` 整条粘贴回 magpie 的输入框即可

**多账号与设备身份**：

- 「从本机 Marvis 导入」「从登录日志导入」得到的账号使用**本机真实设备 guid**，
  模型网关按 `login-type=6` 发请求 —— 与 single 完全一致，是 4100404 排查时最可靠的路径。
- QQ / 微信 OAuth 账号保留**每账号独立 guid**（token 与换取时那个 guid 绑定）和
  自己的 login-type（1/2）。这样多个号可以并存；如果某个号在新的风控下仍失败，
  优先改用上面的本机导入路径。

## 设备指纹（2026-12 single 实测形状）

请求形状与 [magpie-marvis-single](https://github.com/pigman18/magpie-marvis-single) 一致：

- `Marvis-Scene: chat`，`busInfo` 里的 `marvisScene=chat`
- `Ual-Access-MarvisExt` 只有 **8 个键**（字母序、紧凑 JSON）：
  `clientPlatformVersion` / `clientVersion` / `guid` / `nonce` / **`originOpenID`** /
  `qimei36` / `reqScene` / `uskey`
- `uskey` 由本机 Marvis 客户端的 Beacon SDK 按**本次请求的 busInfo** 现签
  （`marvisAgentTag` / `marvisConversationID` / `marvisResponseID` / `marvisScene` /
  `model` / `nonce` / `originOpenID`）
- 随机 uskey / 11 段旧 MarvisExt / `scene=agent_chat` 都会被上游 `4100404` 拦下

### 方式 A：本机 Marvis 客户端的 Beacon SDK（推荐，默认自动找）

插件按以下顺序找 `win32-native` 目录，**每一层都会取同一安装根下版本最高的
`Application\<版本>\win32-native`**：

1. `MARVIS_NATIVE_DIR`（兼容旧变量；指向旧版本也会自动升级到同根下的新版本）
2. `MARVIS_CLIENT_ROOT`（推荐：稳定安装根目录）
3. 插件根目录 `native/`
4. 注册表卸载项的 `DisplayIcon`（`…\Application\Uninstall.exe`）反推安装根
5. 常见安装路径

默认不需要设任何变量：客户端静默升级后，注册表 / 常见路径会找到新版本；如果插件进程
没重载，下一次出票发现旧目录失效也会自动重扫。

该目录必须同时有 4 个文件：

```text
beacon_napi.node
qimei.dll
beacon_sdk.dll
beacon_wrapper.dll
```

自定义安装 / 装在别的盘时，推荐指向**安装根目录**，不要写带版本号的路径：

```powershell
$env:MARVIS_CLIENT_ROOT = "E:\Program Files\Tencent\Marvis"
```

`MARVIS_NATIVE_DIR` 仍兼容，但只建议在非常规布局时使用；即使它指向
`…\Application\1.60.3700.78\win32-native` 这种旧版本目录，插件也会自动解析到
同一安装根下当前最高的版本，静默升级后不需要再改。

也可以运行（会搜索常见安装目录并复制到插件 `native/`）：

```bat
node tools\extract-native.mjs
```

`qimei36` 按 `MARVIS_QIMEI36` → `native/qimei36.txt` → 客户端数据目录
（`%APPDATA%\Tencent\Marvis` / `%LOCALAPPDATA%\Tencent\Marvis` / `%TEMP%\Tencent\Marvis`）
→ Beacon `getQimei()` 的顺序读取。`clientVersion` 同样从客户端日志读，取不到才用默认值。

### 方式 B：外部出票服务（Docker / 容器）

如果 magpie 跑在 Docker、NAS 或没有 Windows 客户端的环境，在能加载 Beacon SDK 的机器上
起一个出票服务，然后设置：

```bash
export MARVIS_USKEY_URL=http://127.0.0.1:4617/uskey
```

`MARVIS_USKEY_URL` 接受 POST：

```json
{"busid":"marvis","businfo":"marvisAgentTag=main&...","common":{"guid":"...","login_openid":"...","login_type":"6"}}
```

返回 `{"uskey":"..."}` 或纯文本 uskey。仓库里的 `tools/uskey-server.mjs` 就是一个最小的
Node 出票服务（需要 `native/` 的 4 个文件）。

### 开发兜底

**默认不随机出票**：没有 native / 外部服务时会直接报错（loader 返回 503
`header_unavailable`），避免看起来「请求发出去了」实际必被 4100404。

只有显式设置 `MARVIS_ALLOW_RANDOM_USKEY=1` 才会退回随机 uskey，仅用于开发。

### 相关环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `MARVIS_CLIENT_ROOT` | 自动发现 | 稳定安装根目录（推荐自定义安装用，如 `E:\Program Files\Tencent\Marvis`） |
| `MARVIS_NATIVE_DIR` | 自动扫描 | 兼容变量：可直接指 `win32-native` / 安装根 / `Application`；旧版本目录会自动升级到最新版本 |
| `MARVIS_QIMEI36` | 自动读取 | 真实 qimei36（36/40 位，以实际客户端为准） |
| `MARVIS_USKEY_URL` | 空 | 外部出票服务地址；也可写在 `native/uskey-url.txt` |
| `MARVIS_CLIENT_VERSION` | 读客户端日志 | MarvisExt / Beacon init 用的客户端版本 |
| `MARVIS_LOGIN_TYPE` | `6` | 模型网关的 Ual-Access-Login-Type（账号 metadata 优先） |
| `MARVIS_ALLOW_RANDOM_USKEY` | 关 | 设为 `1` 才允许随机 uskey（开发用） |

## uskey 每次请求现算

插件每次请求都会生成新的 `conv_` / `resp_` / `nonce`，用同一套值拼 `bus_info`，再调
Beacon SDK 出票；`Ual-Access-MarvisExt`、`Marvis-Conversation-ID`、`Marvis-Response-ID`、
`Marvis-Scene`、`Marvis-AgentTag` 共用这套值，不能中途重新生成第二套。

## 已知边界

- **非官方**：Marvis 随时可能改协议。改了就提 issue。
- **登录态 30 天**：`refresh` 会**成对轮换** token，旧的立刻失效。插件已经串行化了刷新
  （同账号同时只允许一次），但如果你在 Marvis 客户端里也登录同一个号，两边会互相打掉。
- **跨平台**：native/ 的 4 个文件是 Windows 二进制；非 Windows 环境请用 `MARVIS_USKEY_URL` 的进程外出票服务。「从本机 Marvis 导入」这条登录路也仅在 Windows 可用。
- **`/v1/chat/completions` 不需要 UAL 签名**：那是 `/v3/*` 业务接口的事。把签名头加到模型
  网关上会从 `403 风控` 变成 `401 登录态过期`。

## 视觉桥接（实验，供应商卡片里的「视觉模型」）

`deepseek-v4-flash-ga-260731` 是纯文本模型，不能原生识图。插件在协议层做桥接：

1. 在供应商卡片顶部的 **视觉模型** 面板里选一个视觉模型：插件从本地 `GET /v1/models`
   生成快照（`panel/vision-models.generated.js`，本地文件、已 gitignore），
   面板用「筛选框 + 分组 Tab + 单选 chip」，**按实际 provider 分组**（`腾讯 Marvis TENCENT` /
   `eazydata` / `Loomy（讯飞）` …），`auto/*` 单独放在「路由组」Tab，并在 chip 上
   同时显示「路由组」和网关默认 provider；每个 chip 末尾也显示 provider，搜索支持按
   provider 过滤。仓库里带一份 Marvis 原生视觉槽位的内置兜底，安装后插件会自动补全为完整列表。
2. 当请求里带图片、而主模型不是原生视觉槽位时，loader 先把每张图交给所选视觉模型，
   生成「描述 + 逐字 OCR」。
3. 图片 part 被替换成 `[图片 N 描述] ...` 文本，主模型只收到纯文本。

默认视觉模型是 **`marvis/HY-Vision-2.0-instruct`**：面板里默认显示它，可以改成任意视觉模型，
也可以选「关闭 / 不启用」。关闭后会显式写入空串；此时纯文本模型收到图片会返回
`400 vision_model_required`，不会把图直接发给 0731。

**会变慢**：每张图都会多一次上游请求，并额外消耗一次额度；面板和选择列表里都会提示。
结果按图片 hash 缓存 1 小时；视觉模型失败或被风控时 fail-fast，不重试。

| 选择的视觉模型 | 调用方式 |
|---|---|
| `marvis/*`（HY-Vision 2.0、venus-vision-llm、Claude、GPT-5.4） | 用当前 Marvis 账号 + 现签 uskey 直接打上游 |
| 其他 provider / 路由（`auto/*`、`eazydata/*`、`loomy/*` …） | 走本地网关 `127.0.0.1:3425/v1/chat/completions`，优先复用调用方鉴权头；也可设置 `MARVIS_GATEWAY_KEY` / `MAGPIE_GATEWAY_KEY` |

相关环境变量：

| 变量 | 默认 | 作用 |
|---|---|---|
| `MARVIS_VISION_MAX_IMAGES` | `4` | 单请求最多桥接几张图 |
| `MARVIS_VISION_TIMEOUT_MS` | `60000` | 单张图视觉请求超时 |
| `MARVIS_VISION_PROMPT` | 内置 OCR/描述提示词 | 覆盖视觉提示词 |
| `MARVIS_GATEWAY_KEY` / `MAGPIE_GATEWAY_KEY` | 空 | 非 Marvis 视觉模型走本地网关时的 Key |
| `MAGPIE_GATEWAY_URL` | `http://127.0.0.1:3425` | 本地网关地址 |

边界：原生视觉槽位（HY-Vision、venus、Claude、GPT-5.4）直通，不桥接；已知纯文本槽位
（`main-auto`、`deepseek-v4-pro-external`、auto 家族等）有图但没选视觉模型时，本地返回
`400 vision_model_required`，不会把图发给 0731。图片描述会损失细节，复杂图表/截图建议
仍用原生视觉模型。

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

## 你的号被降级了没有？跑一条命令

auto 家族（`main-auto` / `file-auto` / `computer-auto` / `browser-auto`）在服务端是**按账号**改路由的：
同一个槽位，A 号可能服务 `deepseek-v4-1-flash-261017`，B 号被换到某个**旧快照**。

⚠ **旧快照的名字不固定** —— 已知出现过 `deepseek-v4-flash-ga-260731`（issue #13）、
`deepseek-v4-flash-202605`（issue #43）。所以别记名字、也别信槽位名，
**只认响应体里的 `model` 字段**：

```bash
node scripts/probe-served-model.mjs          # 每个账号 × main-auto / 防降级槽位，各打一次
node scripts/probe-served-model.mjs --json   # 机器可读；退出码 2 = 有号被路由到别的快照
```

它绕开 magpie、直接用插件自己的 `llmHeaders()` 打上游（供应商关着也能跑），只读本机账号文件、不改任何配置。

被降级了怎么办：**换 `deepseek-v4-pro-external`（卡片上的 `deepseek-v4-1-flash-261017-antidowngrade`）** ——
那条是固定映射，不受账号级改路由影响。名字里的 `-antidowngrade` 只是显示后缀，上游回的仍是 `261017`。

## 开发

```bash
node scripts/check.mjs      # 合规检查（退出码非 0 就是不合规）
node --test                 # 语义测试
node tests/e2e-live.mjs     # 真实网关端到端（需要有效登录态）
```

## 许可

MIT。详见 [LICENSE](./LICENSE)，归属说明见 [NOTICE.md](./NOTICE.md)。
