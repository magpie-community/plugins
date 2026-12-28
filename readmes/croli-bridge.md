<img src="croli-icon.png" width="96" alt="croli-bridge logo">

# croli-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

**GitHub：[DaBinBinah/croli-bridge](https://github.com/DaBinBinah/croli-bridge)**

这是鳄鱼头 Croli Ai 的反代喜鹊 Magpie 插件，支持 MacOS、Windows、Linux，不用下载客户端，就能代理 token 到 DeepSeekHarness、hermes、Claude Code、CodeX 等终端中使用，并且有每日自动签到。

> 社区项目，不是 Croli 官方出的。走的是 Croli 客户端的私有协议，账号有被限制的可能，自己掂量。

## 怎么装

```bash
magpie plugin add croli-bridge
```

装完在 Magpie 的供应商里找到 **Croli Bridge**，点“登录 Croli 账号（网页授权）”，浏览器里点一下 Allow 就好了。模型名是 `croli-bridge/<模型>`，在 Magpie 接好的终端里直接选。

Magpie 跑在服务器上、没有浏览器？选“粘贴回调地址登录”：在自己电脑上打开登录链接点 Allow，浏览器会跳到一个打不开的 `127.0.0.1` 页面，把地址栏那一整串复制回来粘贴就行。

## 能干什么

- 不用装 Croli 客户端，三个系统都能用
- 每天自动签到 +100 积分。装好登录就生效：只要 Magpie 开着，插件自己在后台签，不用聊天，也不用点任何开关
- 当天聊过一次后，自动领首次对话奖励 +200 积分，加上签到一天 300 积分。没聊过不会上报，不拿账号冒险
- 电脑一整天没开 Magpie 就签不了。也可以在用量卡片上点“立即签到”手动领，或者打开 Magpie 自带的每日签到开关（设置 → 用量 → 插件）指定固定时间
- 默认只用每天的免费额度，用完就停，不会偷偷扣你的积分
- 能看积分余额和今天还剩多少免费额度
- 可以登多个账号，互不干扰
- 流式输出、工具调用都支持

四个开关（在插件选项里）：

| 开关 | 默认 | 干什么 |
|---|---|---|
| 只使用每日免费额度 | 开 | 免费额度用完就拒绝，不扣积分 |
| 自动每日签到 | 开 | Magpie 开着就每天在后台签到，不用聊天 |
| 自动领取每日首次对话 | 开 | 当天真正聊完一次后，自动领首聊奖励 |
| 显示不稳定模型 | 关 | 把容易报错的模型也列出来 |

## 不用 Magpie 也行

自带一个 OpenAI 兼容的本地代理，Cherry Studio 之类的客户端可以直接接（需要 Node 22.19+）：

```bash
npx croli-bridge login    # 服务器上加 --paste
npx croli-bridge serve
```

然后把客户端的 Base URL 填成 `http://127.0.0.1:18620/v1`，API Key 随便填。

`serve` 开着的时候也会每天自动签到。`status` 看余额，`checkin` 手动签到，`logout` 退出，`--help` 看全部参数。代理默认只允许本机访问；要给局域网用，必须加 `--host 0.0.0.0 --api-key <你定的密码>`。

## 常见问题

**登录时 macOS 为什么弹窗要我输密码？**
只有装了 Croli 官方客户端的 Mac 会遇到。插件想复用客户端已经注册好的设备钥匙，它存在钥匙串里（服务名 `croli`、账户 `secret:free-device-key`），系统读取前会弹窗。密码是输给 macOS 的，插件拿不到，也读不到钥匙串里的其他内容。这样做是为了不多占设备名额（Croli 每个账号限 3 台）。不放心可以点“拒绝”，或在插件选项里关掉“复用 Croli 客户端的设备钥匙”，插件会自己注册一台设备，照样能用。

**提示“已经绑定了 3 台设备”怎么办？**
Croli 每个账号最多 3 台设备。到 Croli 的设置里移除一台不用的旧设备，再重试。

**登录报“Croli 积分接口 HTTP 404”？**
把插件更新到 0.1.7 或更高版本后重新登录。

**报“Croli 的服务器暂时连不上（HTTP 530）”？**
是 Croli 那边的网关故障，和账号、插件都没关系，过几分钟再试。

**报“账号已被 Croli 封禁”？**
是 Croli 封的，插件解不了，需要联系 Croli 官方。积分还能查到不代表没被封：封禁只作用在聊天这一侧。短时间内请求过密是已知的诱因，所以插件默认开着“请求限速”（每个账号每分钟最多 20 个请求，多的排队），建议不要关。

**为什么今天只有 100 积分，没有首次对话的 200？**
从 0.1.11 起，当天通过插件聊完一次才会去领。随便聊一句，等回答结束就会自动到账。

**为什么报“只使用每日免费额度的保护已拦截本次请求”？**
当天的免费额度用完了。插件默认不动你的积分余额；确实要用积分，就在插件选项里关掉“只使用每日免费额度”。

**需要一直开着 Croli 官方客户端吗？**
不需要，连装都不用装。

**插件会改我的提示词吗？**
不会。消息、工具和系统提示词原样转发；唯一的改动是流式请求会加上 `include_usage` 以便统计 token，可以在选项里关掉。

**Magpie 里看不到每次对话的 token 数？**
确认插件选项里的“回传 Token 用量”是开着的。

## 安全

- 登录信息和设备钥匙只存在你自己电脑上，文件权限只有你能读
- 只跟 Croli 官方域名（`*.croli.net`）通信
- 仓库和日志里没有任何密钥

细节见 [SECURITY.md](./SECURITY.md)。

## 开发

```bash
npm test && npm run check
bun test tests/
```

## 致谢

MIT 许可。基于 [quinn929/magpie-croli-free](https://github.com/quinn929/magpie-croli-free)（上游 [GYSoaring/magpie-croli-local](https://github.com/GYSoaring/magpie-croli-local)），参考了 [MYCF711/magpie-croli](https://github.com/MYCF711/magpie-croli)。见 [NOTICE.md](./NOTICE.md)。

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/croli-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/croli-bridge/issues)。
