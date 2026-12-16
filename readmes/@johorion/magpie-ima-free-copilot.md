<p align="center">
  <img src="icon.png" width="96" alt="ima">
</p>

# magpie-ima-free-copilot

登录 **ima**（腾讯 ima.copilot，`ima.qq.com`）——AI 知识工作台——并把它账号下的模型
交给 Agent 使用，消耗的是该账号自己的**算力**。

语言：**简体中文**（本页） · [English](README.en.md)

一个 provider，id 是 `ima`。magpie 没有内置它，所以 Agent 里设成 `ima/<模型名>`
就直接连 ima。

> **非官方。** 本项目是第三方插件。ima 与 ima.copilot 属于腾讯，本仓库与腾讯无隶属
> 或背书关系。它靠调用 ima 未公开的接口工作——这些接口随时可能变化或消失，届时本插件
> 会失效。你的凭据归你自己：插件只把它们发往 `ima.qq.com`，存在 magpie 或 OpenCode
> 自己的 auth 文件里，这里没有任何东西回传。

## 这个插件在做什么

ima 没有 OpenAI 兼容接口，本插件也不假装有。它做了三件事：

1. **把一段 Agent 对话映射成一个 ima 会话。** ima 的问答接口每次只收一个字符串，
   没有 messages 数组。插件先开会话，再把整段对话压成那一个问题，把 ima 返回的 SSE
   翻译成 `chat.completion` 的流式分片。
2. **模型是 `(model_type, model_id)` 二元组，不是名字。** 例如 `deepseek-v4-flash`
   对应 `model_type: 3` + `model_id: "official_3"`。
3. **业务错误藏在 HTTP 200 里。** 登录过期是 `code 41`，被拒绝是 `600001`，会话失效
   是 `5` / `51`——全都在 200 的 body 里。只看状态码会让一个死账号看起来还活着，
   所以插件按 body 里的 code 判定，不猜。

协议细节（字段、错误码、模型 ID 全表）见 [English 版](README.en.md)，那边是完整的。

## 登录

两条路，都不需要粘 cookie：

| 方式 | 怎么做 | 说明 |
| --- | --- | --- |
| **扫码登录（推荐）** | 点链接打开二维码页，用微信扫 | 走微信网站应用授权，拿到 code 后用 `/cgi-bin/auth_login/login` 换 token，全程不碰 HttpOnly cookie |
| **免费档 · 读取本机 ima.copilot** | 点「继续」，插件自己解密本机登录态 | 用当前用户的 DPAPI 密钥解出 ima.copilot 客户端的登录态；要求本机装过并登录过 ima.copilot |

扫码那条路会拉起一个本地守护进程（`qr-daemon.mjs`）来接收回调；端口被占时插件会
直接把启动命令打给你，而不是静默失败。

免费档那条路有个真实坑：**登录后建议正常退出一次 ima.copilot，让凭证落盘**，
否则插件读到的还是空的。读不到时插件报的是「没找到本机 ima.copilot 的登录态」并
给出处置步骤，不会假装成功。

## 模型

未登录时显示静态表里的 8 个知识库模型（裸 id）：

```
deepseek-v4-flash        deepseek-v4-flash-think
hy3                      hy3-think
hy4-preview              hy4-preview-think
glm-5.3-flash            glm-5.3-flash-think
```

登录后按账号实际返回的目录重排，id 分成三组（实测形状）：

| 组 | id 形状 | 说明 |
| --- | --- | --- |
| 知识库（不扣算力） | `free/deepseek-v4-flash`、`free/hy3` | `free/` 前缀一眼标出哪条不花钱 |
| 知识库的 thinking 兄弟 | `deepseek-v4-flash-think` | 沿用静态表里的裸 id，不重复加前缀 |
| Copilot（扣算力） | `copilot/hy3`、`copilot/auto` | 倍率写在名字里，例如 `×0.2`、`×4.5`、`×0.9` |
| 自定义模型 | `deepseek-flash` | 你在 ima 里自己加的，裸名只列一次（两边都能答） |

同一个模型在两套目录里是**不同的 ima 模型**——`Hy3` 在知识库是 `official_0`（免费问答），
在 Copilot 是 `official_paid_hy3`（×0.2 计费）——所以必须用前缀分开，不能共用一个 key。

自定义模型的数量因账号而异，代码里没有硬编码：每个用户只看到自己账号下的，
不会串到别人的列表里。

## 额度

卡片上的**算力**余额是实时读的（ima 的余额接口本身偏慢，所以这张卡刷新会等一下）。
ima 不公布限流窗口，因此这里只有余额、没有进度条——插件不会编一个上限出来。

## 每日签到

ima 每登录一天给 50 算力（活动期 70 / 90），福利以流水行的形式落账，title 含
「每日登录福利」。插件的签到按证据顺序判定：

```
流水里今天已有福利 → done（是服务端发的，不是我们领的）
日历说今天可领     → 调 /cgi-bin/daily_login_activity/check_in
日历说已领/已过期  → done / ineligible
什么都读不到       → failed（可重试）
```

调 `/check_in` 必须带请求头 `from_browser_ima: 1`，不带会被回 `code 41`。

**⚠ 关于自动签到，说清楚三件事：**

1. **实测所有合法 `reward_type` 都被服务端 403**——ima 只放自己的客户端领。
   被拒时插件报 `ineligible`（不是 `failed`），附上日历显示的面额，并指路去 ima
   客户端点一次；下次运行会复核流水，把它变成 `done`。同一账号同一天 30 分钟内
   不重复打上游。
2. 插件附带一条**代点**路径：`scripts/claim-via-client.ps1` 用 UI 自动化在本机
   ima.copilot 窗口里点「签到 / 领取」。它只对客户端当前正登录的那个账号生效
   （uid 一致才代点），其他账号不冒领。不需要可以关掉：`IMA_CLAIM_VIA_CLIENT=0`。
3. **ima 加强了签到鉴权，非 ima 客户端有概率被取消签到资格。** 这句话不是免责声明，
   它已经写进 provider 的显示名里，你在 magpie 界面上每天都能看到。想稳，就在官方
   客户端手动点。

## 不支持

**工具调用（tools）。** ima 的问答接口一次只收一个字符串，没有工具通道，所有模型都
声明不支持工具。这是 ima 的限制，不是 bug。有其他插件用「把 schema 写进 prompt、
解析打标签的回复」来模拟，但那依赖模型本来就没训过输出那些标签，这里刻意没做。

**知识库定向。** ima 的问答跑在会话打开时绑定的知识库上，本插件开的是普通会话，
不是绑定某个知识库 id 的。

## 排查

| 现象 | 原因 |
| --- | --- |
| 报 `41 登录过期` | token 过期；插件会先试滚动续期，续不上才要求重新登录 |
| 报 `600001 服务繁忙` | ima 拒绝了这段会话，不是它在忙 |
| 模型列表只有 8 个 | 没登录。登录后会多出 copilot / free 模型和你自己的自定义模型 |
| 没有 `copilot/` 开头的模型 | 没登录，或该账号的 Copilot 没开通 |
| 签到一直 `ineligible` | 上游只放官方客户端领；去 ima 客户端点一次，或用代点脚本 |
| 免费档读不到登录态 | ima.copilot 没登录过，或登录后没正常退出一次让凭证落盘 |
| Agent 报工具错误 | 预期内，不支持工具 |

## 自查

```sh
npm test          # 45 个测试，含对假服务器的一次端到端对话
npm run smoke     # 10 项检查：magpie 调的每个钩子，形状按 magpie 源码
npm run scan      # 这个仓库要发出去的东西里没有个人信息
```

## 安装

在 magpie 的 **设置 → 插件**，把下面任意一条粘进「已有想装的？」输入框，点**安装**：

```
github:Johorion/magpie-ima-free-copilot        从 GitHub
@johorion/magpie-ima-free-copilot              从 npm
D:\path\to\magpie-ima-free-copilot             本机文件夹
```

或者命令行：

```powershell
magpie plugin add github:Johorion/magpie-ima-free-copilot
magpie plugin login ima
```

OpenCode 用户在 `opencode.json` 里写 `{ "plugin": ["@johorion/magpie-ima-free-copilot"] }`，
然后 `opencode auth login`。

## 许可

MIT。详见 [LICENSE](LICENSE)。
