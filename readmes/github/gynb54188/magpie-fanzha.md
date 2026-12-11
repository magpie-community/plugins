<div align="center">

<img src="https://raw.githubusercontent.com/gynb54188/magpie-fanzha/main/assets/icon.svg" width="120" alt="magpie-fanzha" />

# magpie-fanzha

**账号密码登录，不用过滑块**

把国家反诈 AI（官方智脑平台）接成 [magpie](https://usemagpie.ai) 网关上的一组模型

[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

[安装](#装) · [登录](#登录) · [模型](#拿到的模型) · [功能](#功能) · [限制](#已知限制) · [免责](#免责) · [上游笔记](docs/upstream-notes.md) · [致谢](CREDITS.md)

</div>

---

## ⚠ 先读这一段

**本项目仅用于协议研究与个人学习，不提供任何账号、不共享额度、不代问、不商用。**

- 用的是**你自己实名注册的账号**，消耗的是你自己的周期额度
- 上游的额度限制、内容审核、注册条件**完全适用**，本项目不替你争取任何例外
- **禁止**：商业转售、代充、按次收费、批量注册、薅额度、把额度提供给第三方
- 本项目与公安部、国家反诈中心、上海市公安局及上游运营方**无任何隶属、授权或合作关系**
- 因使用本项目导致的账号限流、封禁、额度损失，**后果由使用者承担**

完整条款见 [DISCLAIMER.md](DISCLAIMER.md)。不同意就别装。

---

登录一次之后，Claude Code、Codex、OpenCode 或任何走 OpenAI 兼容接口的客户端都能直接调用，消耗的是这个账号自己的周期额度。

- **账号密码登录。** 不用开浏览器、不用过滑块、不用手动复制令牌。填账号密码就行。
- **不用跑进程。** 原项目要 `python main.py` 起一个 8088 端口；这个插件跑在 magpie 进程里，没有端口、没有守护。
- **令牌归 magpie 管。** 多账号各自独立，一个账号被限流 magpie 会自动换下一个。
- **配额进路由。** 真实剩余额度直接进 magpie 的看板和路由排序，不是假的进度条。
- **方言语音。** 普通话、沪语、东北话、广西话、重庆话、英语六种音色，加语音转文字。

## 近期更新


| 版本 | 内容 |
| --- | --- |
| 0.2.0 | 登录改为账号密码直连，不再走浏览器；新增邮箱验证码注册；补免责声明与上游接口笔记 |
| 0.1.0 | 首个版本：四条对话通道、深度研判两段式、方言 TTS、ASR、真实配额。详见 [CHANGELOG](CHANGELOG.md) |

## 功能

### 对话

- OpenAI 兼容的 `/v1/chat/completions`，以及 Codex 用的 `/v1/responses`
- 流式与非流式，逐字输出
- 工具调用（`tool_calls`）：上游没有原生 function calling，插件按约定把回复解析成调用；解析不出来就退化成纯文本，不让整轮失败
- 深度研判（`fanzha-ai-deep`）：调用官方 `xxhd` 推演引擎，做定性与推演分析
- 每个请求独立上游会话，历史整段随请求带上，不同账号之间不会串话

### 图片

把图片放进消息即可，走 `image_url` 字段：

```json
{
  "messages": [{
    "role": "user",
    "content": [
      { "type": "text", "text": "这张截图里的话术是诈骗吗？" },
      { "type": "image_url", "image_url": { "url": "https://example.com/shot.png" } }
    ]
  }]
}
```

支持 `data:` 内联和 `http(s):` 远程地址。**代理本身不下载图片**，URL 原样转给上游，实际图像理解能力取决于上游。`detail` 只支持 `auto`。

### 语音

合成支持六种音色：

| `voice` | 语言 |
| --- | --- |
| `mandarin` | 普通话（默认） |
| `shanghainese` | 沪语 |
| `dongbei` | 东北话 |
| `guangxi` | 广西话 |
| `chongqing` | 重庆话 |
| `english` | 英语 |

```sh
curl http://127.0.0.1:3425/v1/audio/speech \
  -H "Authorization: Bearer <magpie key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"fanzha/tts-1","input":"不轻信、不透露、不转账","voice":"shanghainese"}' \
  --output warning.wav
```

只出 **WAV**、只支持 `speed=1`。`alloy`、`echo`、`fable`、`onyx`、`nova`、`shimmer` 六个 OpenAI 兼容名都映射到普通话，不代表复刻同名音色。

长文本按标点优先切段（每段 ≤150 字符），逐段验 RIFF/PCM 头再拼接。任一段坏了整次失败——返回缺字音频比报错更糟。

语音识别接 `whisper-1`，返回 `json` 或 `text`。

### 配额

卡片上直接显示这个账号的周期额度：

```
反诈 AI · personal
周期提问额度                    6 / 20 次    30%
```

被风控封禁时另起一条提示，带剩余解封时间。上游数据不完整时显示「剩余额度未知」——不猜。

## 拿到的模型

| 模型 | 上游模式 | 说明 |
| --- | --- | --- |
| `fanzha-ai` | `answer_mode=normal` | 中文标准问答，速度快 |
| `fanzha-ai-deep` | `detailed` + `special_type=xxhd` | 中文深度研判，走官方推演引擎 |
| `fanzha-ai-en` | `answer_mode=english` | 国际版英文标准问答 |
| `fanzha-ai-en-deep` | `answer_mode=english_detailed` | 英文深度研判 |
| `gpt-4o-mini` | 同 `fanzha-ai` | 兼容性别名，方便只认这个 id 的客户端 |

**深度模式是两段式。** 上游的 `detailed` 不是「答得更细」，而是「把已经存在会话里的那条简答展开」。所以插件先发一次 `normal` 让简答落进会话，再发 `detailed` 展开，第一段正文丢弃。代价是每轮消耗两次额度，换来的是真正的推演正文。

`cost` 一律填 0：上游按账号周期额度计费，没有每百万 token 的单价，填了就是编价格。

## 装

在 magpie 里：**插件 → 添加插件**，来源填

```
github:gynb54188/magpie-fanzha
```

想锁版本就加 `#` 和 tag，例如 `github:gynb54188/magpie-fanzha#0.2.0`。

命令行也行：

```sh
magpie plugin add github:gynb54188/magpie-fanzha
```

本地开发可以直接指路径：

```sh
magpie plugin add E:\工作区\magpie-fanzha
```

装完应该看到：

```
fanzha (国家反诈 AI, 5 models)  not signed in · magpie plugin login fanzha
```

## 登录

三种方式，在 magpie 的账号面板里选。

### 方式一：账号密码登录（推荐）

填注册时用的**邮箱或手机号** + 密码。插件直接调上游登录接口拿令牌，不开浏览器、不过滑块。

```sh
magpie plugin login fanzha
```

**为什么不用过滑块**：上游的滑动验证只拦网页前端交互，登录接口本身不校验它。插件带正确的请求签名直接 POST 就能拿到令牌。细节见 [上游笔记](docs/upstream-notes.md)。

密码在前端做一次 SHA-256 后发给上游，插件**不保存明文密码、也不保存密码哈希**。

### 方式二：注册新账号（邮箱验证码）

没账号就选这个：

1. 填邮箱、昵称、密码
2. 提示发码时会往那个邮箱发验证码
3. 把收到的 6 位数字填进「验证码」，提交

建号成功后插件自动登录一次拿令牌。**同样不需要滑块。**

### 方式三：粘贴访问令牌

已经有令牌、或想手动接管时用。自己在浏览器登录后：

1. `F12` → **Application** → **Local Storage** → 点站点域名
2. 找到键名 `user`，展开 JSON，复制 `accessToken`（可选 `refreshToken`）
3. 粘进 magpie 的登录框

填完立刻调一次配额接口验证。令牌不可用当场报错。

### 可选：X-Chat-Key

2026-10-14 的前端样本显示，聊天请求除 Bearer 令牌外还发一个 `X-Chat-Key` 头（由 `znt-chat-2026-09` 的 SHA-256 算得）。插件默认不发——旧接口不带也能聊。如果哪天聊天被拒，可以先试补这个头。细节见 [上游笔记](docs/upstream-notes.md)。

## 令牌续期

上游的 refresh token 是**一次性的**：用过一次就换新的。

插件处理了三个点：

- 并发请求共用一个刷新结果，不会拿着已作废的 refresh token 去换第二次
- 同一套失败凭证进 5 秒冷却，不打爆上游
- 轮换后的凭证落盘到 `~/.config/magpie/fanzha-token-state.json`，重启后继续用

已经输出过正文的聊天不重试——重试会把内容重复一遍。

## 已知限制

- **工具调用是 prompt 级约定**，不是原生 function calling。上游只回一段文本，插件按 JSON 解析成 `tool_calls`；上游若改拒答措辞，解析会退化成纯文本（不报错，但不调工具）。
- **代理不下载图片**。URL 原样转给上游，实际理解能力取决于上游。
- **不给 token 用量**。上游没有可靠的计数，`usage` 字段如实给 `null`，不编数字。
- **同一账号串行**（`maxConcurrency: 1`）。上游按账号处理同一会话，并发高了会互相干扰。
- **深度模式消耗双倍额度**。两段式决定的，没法省。
- **注册需要能收信的邮箱**。上游会给该邮箱发验证码。

## 排查

`magpie plugin list` 里显示 `not signed in` → `magpie plugin login fanzha`。

| 状态码 | 含义 | 怎么办 |
| --- | --- | --- |
| `401 sign_in_required` | 账号密码错，或令牌失效 | 重新登录 |
| `403 audit_blocked` | 上游内容风控 | 换个问法 |
| `404 model_not_found` | 模型 id 不对 | 从 `/v1/models` 里选 |
| `429 rate_limited` | 限流或账号冷却 | 等，或换账号 |
| `504 upstream_timeout` | 到不了政务域名 | 见下 |

**`504 upstream_timeout`**：全局 TUN 代理会把发往政务域名的请求分流到不可达节点。把 `xzfzznt.gaj.sh.gov.cn` 设成直连，或关掉全局代理再试。

**配额卡片显示「剩余额度未知」**：上游返回的数据不完整，插件不猜。直接查：

```sh
curl -s "https://xzfzznt.gaj.sh.gov.cn/api/v1/conversations/usage" \
  -H "Authorization: Bearer <access-token>" -H "channel: web"
```

**登录报「签名错误」**：上游换了签名密钥。`lib/config.mjs` 的 `AUTH_SECRET` 要更新，重新摸的方法见 [上游笔记](docs/upstream-notes.md) 第七节。

**注册页滑块拖不动**：网页注册页的滑动验证只拦前端，插件走接口注册，不受影响。直接用「注册新账号（邮箱验证码）」即可。

## 免责

**完整条款见 [DISCLAIMER.md](DISCLAIMER.md)。** 这里是要点：

| 项 | 说明 |
| --- | --- |
| 账号 | 你自己实名注册的，不是本项目提供的 |
| 额度 | 消耗你自己账号的周期额度，没有额外来源 |
| 规则 | 上游的额度、审核、注册条件完全适用，本项目不争取例外 |
| 后果 | 限流、封禁、额度损失，由账号持有人承担 |
| 禁止 | 商业转售、代充、按次收费、批量注册、薅额度、提供额度给第三方 |
| 关系 | 与公安部、国家反诈中心、上海市公安局及上游运营方无任何隶属、授权或合作关系 |

本项目按 MIT 许可「按现状」提供，不含任何明示或暗示担保。

## 开发

```sh
# 100 项单元与集成测试（模拟上游 + 登录签名 + leveldb 解析）
node --test test/sse.test.mjs test/protocol.test.mjs test/e2e.test.mjs test/browser.test.mjs test/login.test.mjs

# 10 项真实链路验收（走 loader.fetch，打本地假上游）
node test/fake-upstream.mjs &
bun run test/live.mjs

# 发布自检
node tools/check.mjs
```

`test/fake-upstream.mjs` 是一个只实现上游那几个端点的本地假上游，不需要真账号、不消耗额度。`test/live.mjs` 用 magpie 自带的 Bun 跑，验证的是真实运行时下 `fetch` / `FormData` / `ReadableStream` 的行为。

接口细节、签名算法、上游改版后怎么重新摸，见 [docs/upstream-notes.md](docs/upstream-notes.md) 与 [docs/maintenance.md](docs/maintenance.md)。

## 许可

代码按 [MIT](LICENSE) 授权。图标、插件名、简介不随 MIT 授权，详见 [NOTICE](NOTICE.md)。
