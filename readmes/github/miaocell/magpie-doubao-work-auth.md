<div align="center">

<img src="https://raw.githubusercontent.com/miaocell/magpie-doubao-work-auth/main/assets/icon.svg" width="120" alt="magpie-doubao-work-auth" />

# magpie-doubao-work-auth

**无需登录豆包客户端，本机无需下载豆包工作**

把豆包工作（Doubao Work）的订阅额度接成 [magpie](https://usemagpie.ai) 网关上的一组模型

[![LINUX DO 社区](https://img.shields.io/badge/LINUX%20DO-%E7%A4%BE%E5%8C%BA-FFB003?style=flat-square)](https://linux.do)
[![Release](https://img.shields.io/github/v/release/miaocell/magpie-doubao-work-auth?style=flat-square)](https://github.com/miaocell/magpie-doubao-work-auth/releases)
[![License](https://img.shields.io/badge/license-MITNC--1.0-red?style=flat-square)](LICENSE)

[安装](#装) · [登录](#登录) · [模型](#拿到的模型) · [功能](#功能) · [风控](#风控方面的处理) · [致谢](CREDITS.md) · [声明](NOTICE.md)

</div>

---

登录一次之后，~~Claude Code~~、Codex、OpenCode 或任何走 OpenAI 兼容接口的客户端都能直接调用，消耗的是这个豆包工作账号的积分。

- **不用装客户端。** 模型调用、积分查询、签到状态全走 HTTP。登录用浏览器扫码或粘贴 Cookie 即可。
- **能看图片。** 截图改 UI、图片解读、文字提取都能用，png / jpeg / webp / gif，单张 20MB 以内。
- **多账号，自动轮换。** 每次登录一个独立账号，凭据各自加密；一个被限流会自动换下一个。
- **带真实倍率。** 账号订阅里有什么就出什么，`DeepSeek V4.1 Flash` 和 `豆包 2.1 Lite` 只要 **0.01x**。
- **不要中间层。** 不需要 Agent2API，不需要浏览器常驻。

## 有预览版在找测试

主线（你想从市场里装的那个）是 **0.5.10**。另外有个预览版 **0.6.0-rc.3.1** 在做新东西：模型 id 带 `acp-` 前缀的那些，走本机的豆包 CLI，**能读写你项目里的文件**——网页那条路的模型跑在服务端沙箱里，碰不到本地。预览版至今的东西：`rc.2` 开了这条路，`rc.3` 起可以挂多个 CLI 账号（串行切换），`rc.3.1` 点了「从本机豆包 CLI 账号添加」会先检测装没装 CLI、没装可以帮装。

预览版不在主线上，要自己指定 tag 装：

```sh
magpie plugin add github:miaocell/magpie-doubao-work-auth#0.6.0-rc.3.1
```

不装它的话，0.5.10 什么都不缺，`acp-` 模型压根不会出现。两者可以来回切，账号和配置都不受影响。

### 装了预览版之后，还要装豆包 CLI

这个是字节官方发布的命令行版（[npm 页面](https://www.npmjs.com/package/@bytedance/doubao-cli)），不是第三方的东西：

```sh
npm i -g @bytedance/doubao-cli
doubao login          # 出二维码，用豆包 App 扫一下
doubao auth status    # 想确认的话，这条能看出登没登上
```

装完 `doubao --version` 能出版本号就对了。安装包 200MB 出头，要下运行时，慢的时候多等一会儿。

**它跟插件是两套登录，各管各的。** 插件的账号走网页 Cookie，CLI 的账号走它自己的扫码；两边可以不是同一个豆包账号。ACP 那条路消耗的是 **CLI 登录的那个账号**的额度。

装的时候可能撞上这几件事：

- **Windows 报「解压 ZIP 安装包需要 Windows 系统 tar.exe」**：官方安装脚本写死了要用 `C:\Windows\System32\tar.exe`，精简过的系统可能没这个文件（我自己的机器就没有）。这跟插件无关，是安装脚本的问题。两条退路：装一个 tar 进去，或者手动来——先 `npm view @bytedance/doubao-cli version` 拿到版本号，从 `https://lf-flow-web-cdn.doubao.com/obj/flow-doubao/doubao_cli/<版本>/doubao-cli-<版本>-win-x64-signed.zip` 下载，解压后把里面那层目录里的东西放进 `%LOCALAPPDATA%\doubao_cli\app\current\`。
- **只有 Windows x64、Linux x64、Apple Silicon Mac 有构建包**。Intel Mac 和 Linux arm64 现在装不上。
- 下载中途失败就重跑一次，它会接着下。

### 装好之后

插件列表里会多出十几个 `acp-` 开头的模型。

这条路我很希望能有人帮忙试，原因是它全靠我自己实测：单轮、多轮、流式、工具调用、跨进程续会话都是我一个人的环境跑出来的，还没遇到第二个人的用法。**你用出问题的概率比我自测发现问题的概率大得多。**

已知的取舍写在 [预览版说明](https://github.com/miaocell/magpie-doubao-work-auth/releases/tag/0.6.0-rc.3.1) 里，主要两条：不支持 function calling（工具由 CLI 自己决定和执行，外层 agent 插不上手）、不支持图片输入。

用着有问题、或者觉得哪里别扭，[开个 issue](https://github.com/miaocell/magpie-doubao-work-auth/issues) 就行，把报错和场景贴上来。

## 功能

### 对话

- OpenAI 兼容的 `/v1/chat/completions`，以及 Codex 用的 `/v1/responses`
- 流式与非流式，首字和官网客户端持平
- 工具调用（`tool_calls`），开推理档时也不会丢
- 思考过程通过 `reasoning_content` 透传，客户端支持就能看到
- 推理档位可选（low / medium / high / xhigh / max / auto），按账号给的档位

### 图片

直接把图片放进消息即可，走 `image_url` 字段：

```json
{
  "messages": [{
    "role": "user",
    "content": [
      { "type": "text", "text": "这张图里是什么" },
      { "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }
    ]
  }]
}
```

支持 `data:` 内联和 `http(s):` 远程地址。格式 png / jpeg / webp / gif，单张 20MB 以内。

### 多账号

每次登录就是一个独立账号，凭据各自加密、互不干扰。magpie 里可以设故障切换或轮询。被风控的账号会在本地进 5 分钟冷却，magpie 收到 403 自动换下一个，不会因为一个账号被限就整批失败。

### 额度与签到

订阅额度、活动赠送额度分开显示，用积分计数：

```
订阅额度                              0 / 500 积分
活动赠送额度                        5 / 1,500 积分  不足 1%
每日签到（今日未签 · 可领 200 额度）   请去豆包电脑版签
```

已签时变成 `每日签到（今日已签 · 连续 7 天）`。签到状态缓存 10 分钟。

## 拿到的模型

模型**不是写死的**，每次从账号的模型菜单现取：读 `action_bar` 里 office 模式的 `model_list`，界面上带豆包自己的扣费倍率。账号订了什么就有什么，带 `need_upgrade` 的条目会列在清单里但不暴露给客户端，订阅生效后自动出现。

| 模型 | 倍率 | 上下文 | 前置条件 |
| --- | --- | --- | --- |
| 自动 | 小额免费 | 256K | 免费 |
| 豆包 2.1 Lite | 限时优惠 0.01x | 256K | 免费 |
| DeepSeek V4.1 Flash | 限时优惠 0.01x | 1M | 免费 |
| Kimi K3.1 Pro | 0.95x | 1M | 免费 |
| Kimi K3.1 Pro 高速 | 1.44x | 1M | 免费 |
| Kimi K3 | 1.48x | 1M | 免费 |
| GLM 5.3 | 0.80x | 1M | 免费 |
| GLM 5.3 Flash | 0.08x | 1M | 免费 |
| DeepSeek V4 Pro | 0.46x | 1M | 免费 |
| Qwen 3.8 Flash | 0.05x | 300K | 订阅 |
| Qwen 4 Max | 新上线 0.47x | 1M | 订阅 |
| Qwen 3.8 Max | 0.74x | 300K | 订阅 |
| 豆包 2.1 Pro | 0.65x | 256K | 订阅（`need_upgrade`，当前不暴露） |

前 9 个是内置基线，任何账号都能用。后面 4 个靠服务端下发——菜单按账号给，订阅账号能拿到，免费和飞书账号拿不到，就退回基线那 9 个。

**一批模型已经开放 1M 上下文。** 豆包工作网页版给 `DeepSeek V4.1 Flash` / `V4 Pro`、`GLM 5.3` / `5.3 Flash` / `5.4`、`Kimi K3.1 Pro` / `Pro 高速` / `K3`、`Qwen 4 Max`、`MiMo V2.6 Flash` 的上下文选择器加了 256K / 300K / 1M 三档。切到 1M 时 `model_extra_params` 不变，只在 `model_config` 里多带一个 `memory_profile_key: "1m"`。插件照同样的形状发，同时把它们对 magpie 声明的 `limit.context` 扩到 1000000——不扩的话 agent 不会把超过 300K 的会话发进来。如果在线菜单下发了 `context_length_config.option_list` 且带 `1m`，以它为准（服务端收回档位就不会误发）；拿不到这份列表时才用内置的已知模型表兜底。

**倍率越低越省额度。** `DeepSeek V4.1 Flash` 和 `豆包 2.1 Lite` 是 0.01x，跑同样的量只扣百分之一的额度，日常优先用这两个；`Kimi K3` 是 1.48x，一倍半的价。

倍率来自豆包返回的 `tag_list`，放在 magpie 的 `rate` 字段由界面渲染成徽章。magpie 的 `cost` 语义是「每百万 token 单价」，豆包给的是相对订阅的扣费系数，量纲不同，所以 `cost` 一律填 0 不编造价格。

**模型 ID 是稳定的。** 上游的 key 写法不固定（`person-qwen4-max` 和 `person-qwen3-8-max` 一个不带连字符一个带），插件用固定对照表映射，上游换写法也不会让你的模型列表多出一份重复条目。

## 装

在 magpie 里：**插件 → 添加插件**，来源填

```
github:miaocell/magpie-doubao-work-auth
```

想锁定版本就加 `#` 和 tag，例如 `github:miaocell/magpie-doubao-work-auth#0.5.2`。

装完在「豆包工作」那一行点登录，选一种登录方式（见下），然后到用量页确认积分显示正常。

命令行也行：

```sh
magpie plugin add github:miaocell/magpie-doubao-work-auth
magpie plugin login doubao
magpie provider test doubao
magpie quota
```

改完代码在插件页关掉再打开即可生效（宿主常驻，只改文件不重载）。

### 平台支持

| 平台 | 状态 | 登录方式 |
| --- | --- | --- |
| Windows | 完整支持 | 浏览器登录 / 粘贴 Cookie / 从本机浏览器读取 / 从客户端读取 |
| macOS | 完整支持 | 同上 |
| Linux | 支持，仅「粘贴 Cookie」 | 从浏览器开发者工具复制 Cookie |

Linux 上对话、流式、工具调用、图片、额度、签到都和 Windows 一样——这些只依赖 `https://www.doubao.com`。

Linux 上**没有**的是「浏览器登录」和「从客户端读取」：它们要按 Chrome / 豆包工作的安装路径找数据，那些路径只覆盖 Windows 和 macOS。菜单里直接不显示，免得点进去才失败。

保管库默认落在 `~/.config/magpie-doubao-work-auth/vault/`，每个账号一个 `.bin`（AES-256-GCM 密文），旁边一个 `vault.key`（权限 600）。想换位置设 `DOUBAO_WORK_VAULT` 或 `XDG_CONFIG_HOME`。

## 登录

四条路，都不强制装客户端：

| 方式 | 需要客户端 | 说明 |
| --- | --- | --- |
| 用浏览器登录豆包 | 不需要 | 插件开一个带调试端口的窗口，登录后自动抓取 |
| 粘贴 Cookie | 不需要 | 从开发者工具复制，最省事 |
| 从本机浏览器读取 | 不需要 | 读 Chrome / Edge 里已登录的豆包 |
| 从客户端读 | 需要 | 装了豆包工作才有的选项，数据目录留空会自动查找 |

**「从客户端读」留空就行。** 豆包工作不同版本装的目录名不一样（见过 `Doubao` 和 `DoubaoWork`，也可能在 Roaming 下），插件会挨个试。都找不到时报错会列出试过哪些位置，并提示两个办法：先在客户端登录一次，或者去 `%LOCALAPPDATA%` 下面找名字带 Doubao、里面有 `User Data` 的文件夹，把完整路径填进去。

读不到还有一种常见原因：**客户端装了但没登录**。插件只读本地配置，客户端自己没登录过，里面就没有可读的会话。

**导入后与客户端解耦。** 登录那一刻就把 Cookie 存进插件自己的保管库（Windows 用 DPAPI，其他平台用本地 key + AES-256-GCM，磁盘上都不是明文）。此后客户端退出登录、切号、甚至卸载，已导入的账号照常工作。只有 Cookie 在服务端过期（通常几个月）才需要重新登录。

非 Windows 的 key 单独存在同一目录下的 `vault.key`（权限 600）。它能挡住同机其他用户和误拷贝，但挡不住同一用户下运行的恶意程序——Windows 的 DPAPI 也一样。

## 签到只能在豆包电脑版完成

这条实测过，结论是硬的：**网页会话签不了，而且试图代签会有代价**。

**先说代价，这是最要紧的。** 试图代签失败不是「没签上」这么简单，它会**吃掉当天的额度**。实测过程：账号当天还没签到，插件发了一次 `POST /alice/ug/campaign/landing/checkin` 拿到 `710010702`；服务端状态看起来没变（`checked_in_today` 仍是 `false`），但之后去客户端点签到，弹的是「当前暂不符合领取条件」，今天这一次已经作废了。

也就是说：**失败写入不可回滚、不可补救，用户只能等第二天。** 所以插件在任何情况下都不发这个请求，标成只读不是保守，是唯一正确的选择。看到这条说明的人也不要再「试着签一下看看」。

**为什么 Web 侧签不了。** 网页里根本没有签到按钮：账号菜单 →「免费用豆包工作」→ 弹出的窗口写着「每天签到领 200 额度，周一额度翻倍」，下面只有一个「立即下载电脑版」按钮。页面上挂不到任何签到请求，因为压根没得点。直接调接口一律被拒：

```
POST /alice/ug/campaign/landing/checkin  {"scene":"pc_incentive_task_mvp_v3"}
→ 710010702
```

**插件做什么。** 查状态，不代签。每次刷额度时读 `/alice/ug/campaign/v3/detail/` 里签到任务的 `checked_in_today`，在额度卡片上显示：

```
已签 → 每日签到（今日已签 · 连续 7 天）    已领取
未签 → 每日签到（今日未签 · 可领 200 额度）  请去豆包电脑版签
```

查不到活动就不显示这个窗口，不猜也不谎报。没签时也不会替用户发那个注定失败的请求。

**两个容易搞混的点。** 换 `item/reward/claim/` 同样拿不到，只回 `biz_error.code: 3`。另外账号显示「连续签到 4 天」不代表 Web 能签，那 4 天是在电脑版签的；活动组非空只说明账号被投放了活动，不说明 Web 侧能领。

## 风控方面的处理

反代类工具最容易出问题的地方在这，所以设计上有几处刻意保守。

**只读优先，写请求克制。** 签到先读状态，已签就完全不发写请求；未签也不代签。不做「失败重试」——那正是风控最敏感的模式。

**同账号串行。** 一个账号同一时刻只跑一个对话会话，靠队列串行化。锁只覆盖「建会话 + 拿到响应头」，读流时不占锁，避免长回复堵死队列。

**缓存压掉重复请求。** 模型菜单 60 秒、失败后 10 分钟不再重试；签到状态 10 分钟；账号信息 60 秒。

**即用即焚。** 每个请求一个临时会话，结束（成功/报错/取消都算）就删并核对结果。清理记录落盘，进程被杀后下次请求前补做。跑一天下来客户端侧边栏不会堆满对话。

**不伪造参数。** 不做假设备指纹、不做假 `biz_params`、不刷邀请、不批量注册。

**被拦后进冷却。** 一旦收到人工验证要求，5 分钟内这个账号不再打上游，直接本地返回提示。风控按账号和出口 IP 记，验证没过之前每多打一次都可能让解除时间推后。

**风控时不挡换账号。** magpie 的 `retryable()` 对 401/402/403/404/408/429 和 5xx 一律判成可重试。但这里**不带** `X-Magpie-Refused`：带了之后 magpie 会放弃整次请求，连带不再尝试同一供应商的其他账号。正确做法是让被限的账号由插件按账号记冷却挡在本地，magpie 收到 403 继续换下一个。

**风控时自动过验证。** 一旦收到人工验证要求，插件会拿这个账号的 Cookie 开一个临时浏览器窗口停在聊天页，自动发一句话去过验证（就是豆包要的「在网页上发一句话」），然后在背后每 30 秒探测一次，服务端放行就立刻恢复——不用等满 5 分钟冷却，也不用自己去翻网址、找账号。要关掉自动开窗设 `DOUBAO_VERIFY_WINDOW=off`。同一个账号 60 秒内只开一次，用户手动关掉的窗口这一轮冷却里不会再重开。

**如果中途弹了验证码，帮我个忙。** 插件会检测页面上有没有验证码（iframe / 元素），有的话把那一屏整屏截图存到数据目录的 `verify\` 下（文件名 `captcha-<时间戳>.png`），日志里也会有一行 `验证窗口里出现验证码`。**这一步自动不了**——我还没见过弹出来的验证码长什么样，写不出准的自动解。要是你遇到了，把 `verify\` 里那张截图发到 [issues](https://github.com/miaocell/magpie-doubao-work-auth/issues)（或者本仓库任何能贴图的地方），再顺手说一句当时是什么账号 / 什么操作触发的，我照着它的结构把自动解加上。没有截图的话这一步只能手动点一下。

**遇到风控怎么办。** 这是豆包侧按账号投的限制，插件绕不过去，正确做法是：打开 https://www.doubao.com/chat/ 手动发一句话，完成出现的验证；如果网页端也一直提示，说明限制还没解除，等一段时间再试。不建议换着法子重试或换 IP 硬闯，那只会让限制更久。

## 一些实现细节

**模型菜单没有前端接口。** 那份数据由网页 SSR 的 loader 在服务端取好内联进页面。前端调 `/alice/slot/action_bar_v3/brief_list` 只返回 `entry_list`（底部工具条），`/alice/bot/action_bar_v3/brief_list` 直接 404。`get_item_conf`、`input/list`、`launch.model_list` 都试过，都不是模型菜单。

所以现在的做法是拿 `/chat` 页面的 HTML 解析 `modeSelectData`。**难点在于这份数据按账号类型给**：有订阅的账号菜单里有 Qwen 4 Max / Qwen 3.8 Max / Qwen 3.8 Flash，飞书账号只有自动和 2.1 Lite 两档。直接用它替换会让飞书账号的模型从 9 个掉到 2 个，所以插件把它和内置基线取并集，只增不减。

**图片上传走四步。** `/alice/resource/prepare_upload` 拿临时凭据 → `ApplyImageUpload` 拿 TOS 地址 → 直传 → `CommitImageUpload` 提交。签名用 **AWS S3 V4**（`x-amz-date` / `x-amz-security-token`，scope 为 `cn-north-1/imagex/aws4_request`），不是火山引擎原生那套。提交后要按服务端认的结构组装附件（`type` / `identifier` / `image.uri` / `upload_status` 等），形状不对的话服务端能读出尺寸但内容全是空白。

**会话复用。** 按「除最后一条外的全部消息」算一个键，复用 `conversation_id`，只发这一轮的新内容，历史由服务端持有。上下文变长也不会每轮重传全部历史。历史被改（编辑、重生成、换分支）或换模型时会换会话。

**`aid` 必须是 497858。** 用错成 1044603 会让所有请求落到另一条产品线：拿不到工作版模型菜单，`launch` 里的 `ug_campaign_info.campaign_group_code` 也是空字符串。

**读浏览器 Cookie 为什么走调试端口。** 浏览器运行时用独占锁占住 Cookies 数据库，`copyFile`、流式读、`esentutl`、`robocopy /B` 全部 `EBUSY`，VSS 快照要管理员权限。调试端口可以直接问浏览器要 Cookie，不碰文件。两个坑：`Network.getCookies` 是页面级命令，连浏览器级 websocket 会报 `wasn't found`，得先挂到 page target；不传 `urls` 参数拿到的是默认上下文，必须显式传 `https://doubao.com/`。

**流式回复按补丁语义还原。** `STREAM_CHUNK` / `CHUNK_DELTA` / `STREAM_MSG_NOTIFY` 的 block 增量拼回去，`block_type=10040` 及其子块归到 `reasoning_content`。流提前结束或没有正文就报错，不把半截回答当成功。

**token 用量用上游的真实值。** 豆包在 `patch_object=50` 的 `context_window_usage` 里报了 `system_prompt` 和 `messages`，接入后客户端显示的是真实数字。按字符估的话会差一个量级——豆包在请求之外自己还拼了约 1.2 万 token。

**慢的时候有分段日志。** 超过 10 秒的请求会打一行 `[doubao] 请求完成 总耗时 xxxms（sessionReady=… models=… upstreamHeaders=… upstreamFirstDelta=…）`，一眼能看出卡在哪一段。

## 已知边界

风控验证码（`710022004`）返回 403 但保留账号；登录失效（`710012001`）返回 401，magpie 会把账号标成需要重新登录。

豆包在我们的消息之外会额外拼约 1.2 万 token（自己的系统提示词 4790 + 额外上下文），这是他比直连官方 API 的中转慢的物理原因，插件层绕不过去。

上游不提供缓存命中数据（`usage` 里没有 `cached_tokens`）。插件按「这一轮没重发的部分」估算一个值填给客户端，但豆包实际计费不看这个——它的额度是按次扣的。

模型上下文里报的 `limit.context` 是账号实际窗口（2026-12 起 DeepSeek V4.1 Flash / V4 Pro、GLM 5.3 / 5.3 Flash / 5.4、Kimi K3 系、Qwen 4 Max、MiMo V2.6 Flash 已开放 1M，其余 256K/300K）。1M 档通过 `model_config.memory_profile_key: "1m"` 切换，和网页版选择器的请求形状一致；在线菜单的 `context_length_config` 优先，离线基线才用已知模型表判断。

Linux 支持只在「粘贴 Cookie」这条路上验过。

走网页接口的模型跑在豆包的云端沙箱里：服务端会告诉模型它在 `/home/user/Doubao/chats/<id>`（工作区 `/home/user/.super_doubao/super-doubao-runtime/workspace`），请求体里没有能覆盖这个路径的字段。模型可能因此声称读不到本地文件，甚至编造 `ls` 的结果——要碰本机文件就用 `acp-` 开头的模型（见上面预览版的说明）。

## 路径

| 文件 | 位置 |
| --- | --- |
| 账号保管库 | `%LOCALAPPDATA%\magpie-doubao-work-auth\vault\`（Windows）<br>`~/.config/magpie-doubao-work-auth/vault/`（macOS / Linux） |
| 会话上下文 | `%LOCALAPPDATA%\magpie-doubao-work-auth\contexts\` |
| 登录用浏览器配置 | `%LOCALAPPDATA%\magpie-doubao-work-auth\browser-profile\` |
| 临时会话清理记录 | `%LOCALAPPDATA%\magpie-doubao-work-auth\conversations\` |
| 诊断文件（400 时落盘） | `%LOCALAPPDATA%\magpie-doubao-work-auth\diagnostics\` |

可用 `DOUBAO_WORK_VAULT` 覆盖保管库位置。每个账号一个 `.bin`，Windows 上是 DPAPI 密文，其他平台是 AES-256-GCM 密文（key 在 `vault.key`）。

可用 `DOUBAO_MIN_GAP_MS` 设同一账号两次请求的最小间隔（默认 0，不限制）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.mjs` | 插件入口：`config` / `auth` / `provider` 三个钩子 |
| `lib/models.mjs` | 模型菜单解析、倍率提取、稳定 ID 映射、基线兜底 |
| `lib/session.mjs` | 会话：桌面参数、Cookie jar、串行队列、模型缓存、风控冷却 |
| `lib/protocol.mjs` | 请求组装、回复解析、长度压缩 |
| `lib/stream.mjs` | 豆包事件流翻译成 OpenAI 增量，含真实 token 用量提取 |
| `lib/chat.mjs` | chat completions 端点，含 SSE 输出与分段耗时日志 |
| `lib/responses.mjs` | Codex 的 Responses 协议转换 |
| `lib/context.mjs` | 会话复用：前缀键、conversation_id 持久化 |
| `lib/image.mjs` | 图片上传四步与 S3 V4 签名、格式嗅探 |
| `lib/image-source.mjs` | 图片地址解析（data: / http(s):） |
| `lib/verify.mjs` | 半自动过验证窗口 |
| `lib/lease.mjs` | 临时会话的建立与清理 |
| `lib/quota.mjs` | 额度换算、签到状态做成额度窗口 |
| `lib/checkin.mjs` | 签到状态读取（只读） |
| `lib/desktop.mjs` | 读客户端 Chromium 配置、DPAPI 解 Cookie |
| `lib/cookie-import.mjs` | Cookie 解析、浏览器库扫描 |
| `lib/cdp.mjs` | 调试端口读 Cookie、启动登录窗口 |
| `lib/sqlite.mjs` | 自写的 SQLite 页面读取器 |
| `lib/vault.mjs` | 账号保管库（DPAPI / AES-GCM） |
| `lib/errors.mjs` | 错误码映射 |
| `lib/diag.mjs` | 400 诊断文件落盘 |

## 测试

```sh
node --test "test/*.test.mjs"
```

198 个测试，覆盖模型解析与倍率、稳定 ID 映射、流翻译、协议组装与长度压缩、图片格式嗅探与 S3 签名、会话复用键计算、额度换算、多账号隔离、Cookie 解析、串行化与签到只读保证。

不需要构建，不装依赖——只用 Node/Bun 内置模块，包括自写的 SQLite 页面读取器（插件安装时不跑构建脚本，原生模块装不上）。

## 与豆包的关系

非官方插件，与豆包开发方无关。上游是客户端内部协议，随客户端版本变化可能失效。验证于 2026-11。

## 许可

代码按 [MITNC-1.0](LICENSE)（MIT + NO CLAUDE）授权：除 Anthropic 及其关联方、代理、
产品与自动化系统（Claude、Claude Code 等）之外，复制、修改、商用、再分发都可以；
要求是保留 LICENSE 里的版权声明、许可声明和 §2 排除条款。2026-12-20 之前发布的版本
按 MIT 授权，不受这次改动影响。

图标、插件显示名和简介不在此列——它们是使用者认出这个插件的标志，基于本项目开发
时请换成你自己的。细节和原因见 [NOTICE.md](NOTICE.md)。
