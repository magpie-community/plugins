# magpie-plugin-teleai-maas

把中国电信「天翼星辰MaaS」（天翼 AI 开放平台）接进 magpie / OpenCode 的供应商插件。

- 接口文档：<https://www.teleai.com.cn/doc/cQo5DXMRNoHECdaPasOv/hjQ3zhABy0YZFlT3o42b>
- 端点：`https://api-maas.teleai.com.cn/v1`（OpenAI 兼容 Chat Completions）
- 鉴权：API Key（天翼 AI 控制台 → 应用及API Key）。点一次「浏览器登录控制台」会自动把这个账号已有的 Key 领回来，也可以自己贴
- 除 3 个对话模型外，还接入了 **Xing-Image2.0（图像生成）** 与 **Xing-Video2.1（视频生成）**：magpie 侧仍按 OpenAI 的图像 / 视频协议调用，插件在本地把请求翻译成电信的自有端点（详见下文「图像与视频生成」）
- 另外接入了 **Xing-VL2.0（视觉理解）** 与 **TeleOCR-Parse / TeleOCR-KIE（文档解析、字段抽取）**：宿主仍按 OpenAI chat 形状调用，插件按模型名分流到电信的视觉 / OCR 端点（详见「视觉与文档解析」）

重复执行 `magpie plugin login teleai-maas` 会多出一个 `teleai-maas#xxxx` 账号，不是替换旧 key。

## 模型

### 对话（OpenAI 兼容 Chat Completions）

| 模型 | 思考 | 工具调用 | 结构化输出 |
| --- | --- | --- | --- |
| Xing4.1-Preview | 默认开，可关 | 支持 | json_object / json_schema |
| Xing4.0-29B-A4B | 无 | 支持 | json_object |
| TeleChat3-438B-A24B | 无 | 支持 | json_object / json_schema |

模型 id 用小写（与平台 `/v1/models` 一致），发请求时自动转成文档写法。上下文与最大输出按 131072 / 32768 估算，文档未写明。

### 视觉与文档解析（chat 形状，插件负责分流）

| 模型 id | 输入 | 输出 | 说明 |
| --- | --- | --- | --- |
| `Xing-VL2.0` | 文本 + 图片 | 文本 | 视觉理解对话，思考可关；单图 ≤40M、单上下文 ≤50 图 |
| `TeleOCR-Parse` | 图片 / PDF | Markdown | 文档解析：提交后轮询 `asyncResult/query`，PDF 支持多页，文件 ≤10M |
| `TeleOCR-KIE` | 图片 | 键值文本 | 字段抽取：同步返回，默认身份证字段组，PDF 只处理首页 |

用法：在 magpie 对话里把模型选成上面任一个，消息里**附上图片**发出去即可（VL 也可以只发文字）。三个模型都要求 `config.json` 里有 `consoleAppId`（图像 / 视觉 / OCR 共用同一个 `X-APP-ID` 头，手动贴 Key 的登录没有它会快速失败并提示补）。OCR 两个模型如果没有图片会直接 400。

几条使用细节：

- **OCR 只取消息里的第一张图片**，多图会被忽略（接口一次处理一份文档）。
- `TeleOCR-Parse` 是异步任务：插件提交后轮询最多 120 秒（`timeoutMs`），解析完成但没有 markdown 时报 `502 empty_result`，真超时才报 `504`。
- `Xing-VL2.0` 的单次请求超时默认 **120 秒**（视觉问答比纯文本慢，真机一次约 23 秒）；可用插件选项 `vlTimeoutMs` 调整。**流式请求不挂超时**，避免 SSE 被半路掐断。
- 账户无余额 / 订单失效（网关 `code=10011041`）统一报 `429 insufficient_quota`，不管是 HTTP 429 还是 HTTP 200 带这个 code。

`TeleOCR-KIE` 的字段可以自定义：在消息文本里写一段 JSON schema（只要 `type:"object"` 带 `properties` 就认，接口只支持 String 字段），例如：

```
请抽取以下字段：{"type":"object","properties":{"发票号":{"type":"string"},"金额":{"type":"string"}}}
```

不写就用默认的身份证字段组（姓名 / 性别 / 民族 / 出生 / 住址 / 公民身份号码）。解析不了就当没写、用默认，不会报错。字段类型**一律按 string 发**（接口 V1.0 只支持 String），写 `number` / `boolean` 也会被强制成 `string`。

### 图像 / 视频（独立协议，插件负责翻译）

| 模型 id | 类型 | 上游能力 | 说明 |
| --- | --- | --- | --- |
| `Xing-Image2.0` | 图像生成 | 文生图 | 批量 1~4 张，支持 1:1 / 16:9 / 9:16 等宽高比 |
| `Xing-Video2.1` | 视频生成 | 文生视频 / 首帧图生视频 | 时长 5~15 秒，720P / 480P |

用法：装好后在 **设置 › 模型** 里把「图像模型 / 视频模型」选成上面两个（也可以在 `~/.config/magpie/settings.json` 里把 `imageGen` / `videoGen` 指到 `teleai-maas/Xing-Image2.0`、`teleai-maas/Xing-Video2.1`）。之后在 magpie 里画图、出片即可，模型名无需手填。

> 模型能力是通过 `provider.models` 钩子返回的 `capabilities` 声明的（`output.image` / `output.video`）。`config` 里那份模型是 OpenCode 的 config 形态，只认 `modalities`/`tool_call` 这些顶层字段，不读 `capabilities`——所以 `lib/models.mjs` 的 `staticModels()` 两份形态都写，缺一不可。只写 `capabilities` 会让两个生成模型被当成纯文本。

## 安装

```sh
# 从本仓库装（也可以给一个本地目录的绝对路径）
magpie plugin add github:Linmord/teleai-maas-magpie-plugin
magpie plugin login teleai-maas
# 选一种登录方式，然后完全退出 magpie 再启动
```

三种登录方式（供应商设置 → 天翼星辰MaaS）：

| 方式 | 拿到 Key | 显示额度 | 说明 |
| --- | --- | --- | --- |
| API key only | ✅ | ❌ | 最省事，面板里看不到余量 |
| API key + console sign-in | ✅（没填就自动领） | ✅ | 开个专用浏览器登控制台，插件读 Cookie |
| API key + paste cookie | ✅（没填就自动领） | ✅ | 自己贴 `operToken=…`，只要这一段 |

```sh
magpie plugin list          # 列出的是插件目录（…\teleai-maas-magpie-plugin  on）
magpie providers            # teleai-maas  signed in as API key …xxxx
```
## 额度显示

电信控制台有真额度接口，插件直接读它，每个模型一行余量：

```sh
magpie quota teleai-maas      # 最简单的一条
magpie statusline             # 状态栏那一行（网关会缓存，可能慢一拍；要看准数用上一条）
```

不想开界面、也不想经 magpie 的话，还有两条：

```sh
node quota.mjs                # 插件目录里的独立脚本，直接问控制台（--json 给脚本用）
curl http://127.0.0.1:11262/v1/magpie/quotas   # 网关的 HTTP 接口，没有则用 magpie status 里的端口
```

```text
teleai-maas · 免费资源包（控制台） · API key …xxxx  subscription
  Xing4.0-29B-A4B      0% (99.9994 / 100 百万Tokens)
  TeleChat3-438B-A24B  0% (100 / 100 百万Tokens)
  Xing4.0-29B-Intent   0% (100 / 100 百万Tokens)
  Xing4.1-Preview      0% (99.9952 / 100 百万Tokens · 付费 1,000 / 1,000)
```

每个模型的免费包是**各自 100 百万 Tokens**（不是总共十亿）；`Xing4.1-Preview` 还多一份 1000 的付费包，也会一起显示。

上面这两条命令每次都去控制台取真数。magpie **界面里那张卡片显示的是宿主自己的快照**（`~/.config/magpie/quotas.json`，带时间戳），只有它去刷新时才重新问插件——所以发完消息数字没动是正常的，点一下刷新（或跑一次 `magpie quota`）就对上了。插件这边不做本地缓存。

额度分两个目录拉：`Semantic`（对话模型）与 `Multimodal`（`Xing-VL2.0`、`TeleOCR-Parse`、`TeleOCR-KIE`），合并后一起显示。**单位各不相同**：对话与 VL 是「百万Tokens」，OCR 是「页」「次」；面板按原单位显示，`429 free_pack_exhausted` 的 token 求和只算「Tokens」单位的包——页 / 次的包不会混进去误拦对话，OCR 请求本身也不走 token 额度闸（余量由上游判定）。

### 三种登录方式

供应商设置 → 天翼星辰MaaS → 登录方式里三选一：

| 方式 | 拿到什么 | 什么时候用 |
| --- | --- | --- |
| **API Key** | 只有对话凭证，额度栏直接说「未登录控制台」 | 只想赶紧聊天 |
| **API Key + 浏览器登录控制台** | Key（那栏可以留空，登录后自动从控制台领回）+ 真实资源包余量 | **推荐**，一次点完 |
| **API Key + 手动填 Cookie** | 同上，Cookie 自己贴进去 | 浏览器起不来、想用自己日常那个浏览器、或者在没图形界面的机器上 |

命令行等价：`magpie plugin login teleai-maas` 然后选 2 或 3；`login.cmd` 等于选 2。

**方式二的流程：**

1. 弹出一个**只给插件用**的浏览器窗口（Edge/Chrome，配置目录在数据目录的 `browser\` 下，跟你日常浏览器完全分开，不读你的记录和登录态）；
2. 打开天翼 AI 控制台的模型概览页，你在里面登录（密码、短信都行）；
3. 插件从浏览器里读 Cookie，**真去打一次额度接口**——只有能查到额度才算登录成功；
4. 顺手调控制台的「应用及API Key」列表（`/teleai-api/surfing-api/change/applicationList`），把这个账号已有的 **API Key 领回来**交给 magpie。已经配过 Key 的保留原来那个，不会被覆盖；控制台里一个应用都没有时会提示你去 `console.teleai.com.cn/application` 点一次创建，再登录就自动拿到了；
5. 写进 `config.json`、把每个模型的余量打出来、自己关窗。

超时（默认 10 分钟）没读到有效登录态就退出，重跑一次即可。只读 Cookie，不碰账号密码，也不上传任何东西。

**关于浏览器路径与跨平台：**

方式二需要本机有一个 Chromium 系浏览器。插件按平台自己找：

| 平台 | 找哪些 |
| --- | --- |
| Windows | Edge（系统级 + 用户级）、Chrome（Program Files / Program Files (x86) / LocalAppData） |
| macOS | `/Applications` 与 `~/Applications` 下的 Edge、Chrome、Chromium、Brave、Vivaldi（取 `.app/Contents/MacOS/` 里那个可执行文件） |
| Linux | `/usr/bin` 与 `/opt` 下的 `microsoft-edge(-stable/-beta)`、`google-chrome(-stable)`、`chromium`、`chromium-browser`，以及 snap / flatpak 的 Chromium 与 Chrome，`brave-browser`、`vivaldi` |

装在别处就设环境变量指过去，任何平台都行：

```sh
TELEAI_MAAS_BROWSER=/path/to/chrome        # Linux / macOS
```

```powershell
$env:TELEAI_MAAS_BROWSER = "D:\Apps\Chrome\chrome.exe"   # Windows
```

CDP over WebSocket 本身与平台无关，所以三端用的是同一套登录流程。

> **验证范围**：v0.3.3 的浏览器登录**只在 Windows 11 + Edge 上实测通过**。macOS / Linux 的路径表是按各平台标准安装位置写的，逻辑与 Windows 共用同一份 CDP 代码，但**没有在真机上跑过**——第一次在 Mac/Linux 上用如果报「没找到浏览器」，先设 `TELEAI_MAAS_BROWSER` 指到绝对路径；还是不行就退回方式三（手动贴 Cookie），那条路跟平台无关。

**方式三的流程：**

1. 浏览器打开 <https://console.teleai.com.cn/product/overview/TeleModel/Semantic>（先确认自己是登录状态）
2. F12 → 网络 → 刷新 → 找 `productResource/list` 这条请求 → 请求标头里 `Cookie` 那一行的值，整段复制
3. 回 magpie 选「API Key + 手动填 Cookie」，贴进 Cookie 那栏（Key 栏留空就自动从控制台领）

粘贴后插件会**先真去打一次额度接口**：查得到资源包才算成功，查不到会直接说原因（少了哪一段、是不是掉登录了），不会把一段没用的 Cookie 存下来。

**其实只有 `operToken` 是必需的。** 实测（把控制台那份 14 项 Cookie 拆开逐项试）：

| 给的 Cookie | 结果 |
| --- | --- |
| 全部 14 项 | 200，4 个模型 |
| 去掉 UM_distinctid / CNZZDATA / sensorsdata / CZ_UUID 等统计项 | 200，4 个模型 |
| **只有 `operToken`** | 200，4 个模型；领 API Key 也成功 |
| 其余单项（consoleDataKey / cna / loginSuccessFlag / 各种统计 id…） | 401 code=4001 |

所以从 F12 里只复制 `operToken=…` 那一段、甚至只复制 `operToken` 的值（不带 `operToken=`）都能用，插件会自己补上前缀。

不想进界面的话，也可以直接写进数据目录的 `config.json`：

```text
%USERPROFILE%\.local\share\teleai-maas\config.json
```

```json
{"consoleCookie": "复制出来的那一整串"}
```

注意：

- 这是控制台的**登录态**，等于账号密码，别外传、别提交到仓库。
- 登录态会过期（几周量级）。过期后额度那里会显示「未登录控制台」，重跑一次 `login.cmd` 就好。
- 插件的日志和报错里不会出现这个 Cookie（测试里有专门一条守着），额度缓存文件里也不放它。
- 查到的结果缓存 60 秒，不会每个请求都去打控制台。

### 用完了会怎样

免费包和付费包的余量合起来为 0 时，插件才回 429（`free_pack_exhausted`）不再转发；**付费包还有量时不会误判成用完**。这也意味着付费包会被正常消耗——不想自动烧付费包的话，把 `allowOverage` 留 `false` 并自己盯免费包余量，或者只配免费资源。确认还有额度、或者接受计费时，把 `allowOverage` 设为 `true`。

读不到额度（没登录、控制台挂了、缓存过期）时**不拦**——宁可放行，也不误伤正常请求。

### 供应商设置页的开关

`auth.options` 声明了四个开关，magpie 的「供应商设置」里直接勾，不用改文件。改完立刻生效（每次用到时才读，不缓存），不用重新登录。

| 开关 | 默认 | 作用 |
| --- | --- | --- |
| `reclaimKey` | 开 | 浏览器登录后，把这个账号已有的 API Key 领回来存下。关掉后只用你自己填的那把——账号下挂着多个应用时，不会被悄悄换成列表里的第一把 |
| `syncAppId` | 开 | 写进 `consoleAppId` 的应用 ID 跟着**真正通过上游校验的那把 Key**走，而不是永远取控制台列表第一个。关掉后应用 ID 完全不动，手工配的每次登录都活下来 |
| `keepProfile` | 开 | 保留专用浏览器配置：下次登录不用再输账号，Cookie 快过期时能无头续期。关掉则每次用一个一次性配置，用完立刻删，本机不留控制台登录态 |
| `allowOverage` | 关 | 免费包用完继续按量转发。关掉时请求被 429 拦住，不会不知情地产生计费 |

命令行也能设（写进 magpie 的 `plugins.json`，跟界面勾的是同一处）：

```powershell
magpie plugin options magpie-plugin-teleai-maas '{\"allowOverage\": true}'
magpie plugin options magpie-plugin-teleai-maas off          # 清空
```

排障时用环境变量，优先级最高，不用改任何文件：

```powershell
$env:TELEAI_MAAS_KEEP_PROFILE = "0"   # 这一次登录不留配置
$env:TELEAI_MAAS_SYNC_APP_ID = "0"    # 这一次不按 Key 同步应用 ID
```

名字规则：camelCase 或 snake_case 都认；`0/false/no/off` 当假，`1/true/yes/on` 当真。

其余选项（这些只能写文件或环境变量，界面上没有）：

| 选项 | 作用 |
| --- | --- |
| `consoleCookie` | 控制台的 Cookie；`login.cmd` 会自动写，也可以手动填 |
| `vlTimeoutMs` | Xing-VL2.0 单次请求超时（毫秒），默认 `120000`；流式请求不受它约束 |

优先级：环境变量 > `plugins.json` 的 `options` > `settings.json` 的 `pluginOptions` > `config.json` > 默认值；数据目录可以用 `TELEAI_MAAS_DATA` 覆盖，登录用的端口可以用 `TELEAI_LOGIN_PORT` 指定。

**为什么不用 `magpie plugin options` 之外还自己读文件：** 宿主的 `magpie.option(provider, key)` 对**没设过**的选项返回 `false`，跟「用户明确关掉」分不开。默认开着的三个开关靠它，用户没动过就会被当成关掉。文件里有这个键才算设过，这是唯一分得清的读法。

### 那个接口长什么样

留着以后维护用：

```http
POST https://console.teleai.com.cn/teleai-api/console/productResource/list
content-type: application/json
cookie: <控制台登录态>

{"muluRoute":"Semantic","pageNum":1,"pageSize":100,"prodName":""}
```

- `muluRoute` 必填，缺了报「muluRoute和muluRoutes不能同时为空」；
- 取值是目录路由，概览页路径 `/product/overview/TeleModel/<路由>` 的最后一段。实测可用：`"Semantic"`（4 个对话模型）、`"Multimodal"`（Xing-VL2.0 / TeleOCR-Parse / TeleOCR-KIE）；填 `"TeleModel"` 只回空列表，填别的报「目录路由不存在」；
- 除了 Cookie 别的头都不用给，`AUTH_TOKEN_TY` / `operToken` 留空即可；
- 响应里每个模型一份 `yuLiangList`：`balanceInit` 总量、`balanceValue` 剩余、`unitName` 单位、`isFree` 是不是免费包；付费包也在里面（`isFree: false`）。

## 图像与视频生成

magpie 宿主对生成类模型只认 OpenAI 的两套协议，插件在 `loader.fetch` 里按路径把请求翻译成电信自有端点（`lib/generate.mjs`）：

| 宿主调用 | 实际转发到 | 说明 |
| --- | --- | --- |
| `POST {base}/images/generations` | `POST /aipaas/mllm/v1/aiGeneratedImage/multimodal` | 提交后按 `seq_id` 轮询 `GET /aipaas/lm/v1/asyncResult/query?requestId=…`，结果转回 `data[].url` / `data[].b64_json` |
| `POST {base}/videos` | `POST /v1/services/aigc/video-generation/video-synthesis` | 返回 OpenAI 视频对象，`id` 就是电信的 `task_id` |
| `GET {base}/videos/{id}` | `GET /v1/tasks/{task_id}` | `PENDING/RUNNING/SUCCEEDED/FAILED` → `queued/in_progress/completed/failed` |
| `GET {base}/videos/{id}/content` | 取 `video_url` | 完成后拉视频字节回传 |
| `POST {base}/images/edits` | — | Xing-Image2.0 不支持图像编辑，明确返回 400 |

图像和视频产物都是电信的「带签名相对路径」，下载时插件会自动拼上 `https://api-maas.teleai.com.cn/aipaas-file/lm`。图像接口需要 `X-APP-ID` 头，登录控制台时插件会把应用 appId 一起存进 `config.json` 的 `consoleAppId`。**手动贴 API Key 的登录不会带出这个字段**：缺它时图像请求会被网关 403（code=10011013）拒掉，插件会在本地快速失败并提示——用控制台登录重新登录一次自动获取，或手动把控制台「应用及API Key」里的应用 ID 补进 `consoleAppId`。

## 做了哪些适配

- `max_tokens` → `max_completion_tokens`（`max_tokens` 已弃用）
- 删除 `reasoning_effort`（三个模型都不支持）；取值为 none / minimal / off 时改用 `chat_template_kwargs.enable_thinking=false` 关闭思考
- `stream: true` 时补 `stream_options.include_usage`，流式响应里才能拿到用量
- `messages[].content` 数组只保留文本部分（接口只支持 text）
- 401 响应带 `X-Magpie-Sign-In: expired`，magpie 会提示重新登录
- 图像 / 视频：把 OpenAI 的 `/images/generations`、`/videos` 协议翻译成电信自有端点（见「图像与视频生成」）
- 视觉理解：`xing-vl2.0` 的 chat 请求改写到 `telemm30b/completions`、带 `X-APP-ID`，请求 / 响应原样透传（见「视觉与文档解析」）
- 文档解析：`TeleOCR-Parse` / `TeleOCR-KIE` 是伪对话模型——从 `messages` 里取图片，转 OCR 端点，结果包成 `chat.completion` 返回

## 开发

```sh
node --test          # 136 个用例
```

目录：`index.mjs` 入口（`config` + `auth` + `provider.models` 钩子）；`login.mjs` 登录控制台取 Cookie（`login.cmd` 双击跑）；`lib/models.mjs` 模型表（config / capabilities 两份形态）；`lib/request.mjs` 请求改写；`lib/generate.mjs` 图像 / 视频协议翻译；`lib/console.mjs` 控制台额度 + 从控制台领 API Key；`lib/browser-login.mjs` 用 CDP 开浏览器登控制台读 Cookie（含三端浏览器路径表）；`lib/options.mjs` 插件开关读取（环境变量 / 工厂选项 / `plugins.json` / `settings.json`）；`lib/paths.mjs` 数据目录与 `config.json`。
