<img src="croli-icon.png" width="96" alt="croli-bridge logo">

# croli-bridge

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
- 每天自动签到 +100 积分，顺手把首次对话奖励 +200 也领了，一天 300 积分。装好登录就生效：只要 Magpie 开着，插件自己在后台签，不用聊天，也不用点任何开关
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
| 自动领取每日首次对话 | 开 | 签到后自动领首聊奖励 |
| 显示不稳定模型 | 关 | 把容易报错的模型也列出来 |

## 不用 Magpie 也行

自带一个 OpenAI 兼容的本地代理，Cherry Studio 之类的客户端可以直接接（需要 Node 22.19+）：

```bash
npx croli-bridge login    # 服务器上加 --paste
npx croli-bridge serve
```

然后把客户端的 Base URL 填成 `http://127.0.0.1:18620/v1`，API Key 随便填。

`serve` 开着的时候也会每天自动签到。`status` 看余额，`checkin` 手动签到，`logout` 退出，`--help` 看全部参数。代理默认只允许本机访问；要给局域网用，必须加 `--host 0.0.0.0 --api-key <你定的密码>`。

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
