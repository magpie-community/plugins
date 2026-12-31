<p align="center">
  <img src="https://raw.githubusercontent.com/DaBinBinah/orcaterm-bridge/main/page/icon.png" width="96" height="96" alt="OrcaTerm Bridge">
</p>
<h1 align="center">OrcaTerm Bridge</h1>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

**腾讯云 [OrcaTerm（遨驰终端）](https://orcaterm.com/) AI 反代插件**：微信扫码登录，把 OrcaTerm 自带的 AI 积分接进 **Magpie**，在各种客户端里使用 DeepSeek、GLM、Kimi、MiniMax 和混元

> 已用真实账号测过 DeepSeek-V4.1-Flash、DeepSeek-V4-Pro 和 MiniMax-M4 的对话与工具调用，其余模型只通过了本地模拟测试

## 怎么用（3 步）

1. **安装**：`magpie plugin add orcaterm-bridge`
2. **登录**：`magpie plugin login orcaterm-bridge`，选“微信扫码登录”，在弹出的窗口里扫码
3. **选模型**：选 `orcaterm-bridge/…`

## 模型

倍率越高，扣的积分越多，模型名后面会直接标出来：

| 模型 | 倍率 | 上下文 | 看图 |
|---|---|---|---|
| Hy3 | 免费，官方标注“即将下线” | 256K | |
| Hy4.1-flash（默认） | x0.1 | 1M | ✓ |
| GLM-5.3-Flash | x0.16 | 1M | ✓ |
| DeepSeek-V4.1-Flash | x0.2 | 1M | ✓ |
| Hy4 | x0.6 | 1M | |
| Minimax-M4 | x1 | 1M | ✓ |
| GLM-5.3 | x1.6 | 1M | |
| GLM-5.4 | x1.6 | 1M | ✓ |
| Deepseek-V4-Pro | x2.4 | 1M | |
| Kimi-K3.1-Pro | x2.6 | 1M | ✓ |
| Kimi-K3 | x4 | 1M | ✓ |

都会思考。倍率来自 OrcaTerm 官方模型表（2026-12-30 版），官方调价后以 OrcaTerm 客户端显示的为准。上下文来自[腾讯云官方模型列表](https://cloud.tencent.com/document/product/1823/130051)（2026-12-29 版）

## 有什么

- 扫码登录后自动续期，快到期时提前续，电脑睡眠醒来后也会接着续
- 用量页显示积分用了多少、还剩多少，与 OrcaTerm 官网同一个来源
- 自动限速：每个账号每分钟最多 10 次，被限流后自动暂停一会儿
- 额度用完、登录失效时返回正确的错误，Magpie 可以自动换账号
- 支持工具调用：编程助手和 Hermes 这类软件可以通过它读写文件、执行命令。工具在你自己的软件里运行，要不要先问你也由那个软件决定

## 限制

- **工具调用一次一个，步子偏慢**：OrcaTerm 没有标准的工具接口，插件把工具清单写进提示词，再把模型的回答转成标准格式。模型偶尔会叫错工具，插件会自动纠正，最多重来两次，每次都会扣积分
- **写长文件比较慢**：模型常常先在思考里把文件写一遍，再正式写一遍，要等一到几分钟。把长文件拆成几次写会好一些
- **回答不是逐字蹦出来的**：插件等 OrcaTerm 答完再一次性显示，长回答要多等一会儿
- 单次输出按最多 8096 tokens 声明
- 对话超过模型的最大输入（Hy3 为 192K，Hy4 和 Hy4.1-flash 为 960K，其余 1M）时，会丢掉最早的内容
- 对话越长，每次提问扣的积分越多。想省一点，可以设置 `ORCATERM_CONTEXT_TOKENS=200000`，让客户端更早压缩对话
- `temperature`、`top_p` 这类参数 OrcaTerm 不支持，填了会被忽略

## 登录方式

| 方式 | 能访问什么 | 有效期 |
|---|---|---|
| 微信扫码（推荐） | 只有 OrcaTerm | 自动续期，长时间关机后可能要重新扫码 |
| 粘贴 Cookie、扫腾讯云的码 | **整个腾讯云控制台**，包括服务器和账单 | 直到退出控制台 |

除非微信扫码用不了，否则不要用第二种

扫码时会打开一个独立的 Edge 或 Chrome 窗口，不会动你平时用的浏览器。没有这两个浏览器时，会改用本机网页扫码，也可以设置 `ORCATERM_LOGIN_MODE=capture` 强制使用

## 提醒

登录信息由 Magpie 保存在本机，插件另外在 `~/.orcaterm-bridge` 存一份加密的续期记录。对话和登录信息只发给腾讯的 `orcaterm.com` 和 `cloud.tencent.com`，另外会向腾讯的 `doh.pub` 查询域名地址。这是非官方插件，与腾讯无关，使用的是非公开接口，可能违反其服务条款并导致账号受限，请自行判断

---

## English

An **unofficial reverse proxy plugin for Tencent Cloud [OrcaTerm](https://orcaterm.com/)**. Use its built-in AI credits in **Magpie** with DeepSeek, GLM, Kimi, MiniMax and Hunyuan models. Chat and tool calls were tested with a real account on DeepSeek-V4.1-Flash, DeepSeek-V4-Pro and MiniMax-M4; the other models have only been tested against local mocks.

1. **Install**: `magpie plugin add orcaterm-bridge`
2. **Sign in**: `magpie plugin login orcaterm-bridge`, then scan the QR code with WeChat.
3. **Pick a model**: any `orcaterm-bridge/…` model. The credit rate is shown in each name. Context is 1M tokens for every model except Hy3 (256K), as listed by Tencent Cloud.

Automatic renewal, a credit card, image input on some models and per-account rate limiting are included. Tool calls work, one per step: the tool list goes into the prompt and the reply is converted to standard `tool_calls`, which your own client runs. Each answer is delivered in one piece once it is complete, so writing a long file can take a few minutes. Pasting the `uin` + `skey` cookie also works, but it grants access to your whole Tencent Cloud console, so prefer the QR code. It relies on a private API and may break or put your account at risk.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/DaBinBinah/orcaterm-bridge/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。如果这个项目帮到了你，欢迎点个 ⭐

## License

[MIT](LICENSE)。代码主体来自 [magpie-orcaterm](https://github.com/nircikt/magpie-orcaterm)（MIT，Copyright (c) 2026 cat-clash），在此基础上修改。工具调用的做法参考了 [orcaterm-model-proxy](https://github.com/lyp0709/orcaterm-model-proxy)（MIT）
