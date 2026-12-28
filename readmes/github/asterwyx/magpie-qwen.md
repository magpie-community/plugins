# magpie-qwen

千问办公（QwenWork）国内公有云订阅的 [Magpie](https://usemagpie.ai) /
[OpenCode](https://opencode.ai) 提供商插件。它以 OpenCode v1 插件形状导出，
提供商 ID 为临时值 `qwenwork-magpie`。

这是非官方插件，与千问办公或 Magpie 官方无隶属关系。运行时只有单文件
`index.js`，不引入第三方依赖。

展示名为 **QwenWork**（中文产品名即千问办公），本仓库与千问办公或 QwenWork
官方无隶属关系。

提供商 ID 暂用 `qwenwork-magpie`，避免与同时安装的上游
`@magpie-community/opencode-qoder-auth`（其 provider 列表包含 `qwenwork`）
冲突，两个插件的 provider 可以同时加载、互不覆盖。该 ID 是临时值，仅代表
本仓库；上游协议字段（如 `qoder_work`、`qwork`）保持不变。模型 ID 前缀为
`qwenwork-magpie/`（例如 `qwenwork-magpie/flash`）。Magpie 按 provider ID
保存登录态，升级自旧 ID `qwenwork` 的版本后旧登录态不会命中新 ID，需要在
Magpie 中重新登录一次。

## 安装

### GitHub

```sh
magpie plugin add github:asterwyx/magpie-qwen
```

### 本地目录或文件

```sh
git clone https://github.com/asterwyx/magpie-qwen.git
magpie plugin add ./magpie-qwen
# 或者直接加载入口文件
magpie plugin add ./magpie-qwen/index.js
```

### npm

本仓库目前不发布 npm 包，`npm publish` 需另行授权。发布后可使用：

```sh
magpie plugin add magpie-qwen
```

仓库已设置 `magpie-plugin` topic，因此会出现在 Magpie 的
Plugins → Discover → Unofficial, on GitHub 中。

## 使用

1. 安装插件并重启或重新加载 Magpie。
2. 在 Plugins 中找到 **QwenWork**，点击 **Sign in with QwenWork**。
3. 按打开的浏览器页面登录千问办公账号并授权设备；插件每 2 秒轮询一次，
   最多等待 15 分钟。登录方式为设备登录（PKCE），不提供 PAT，也没有每日签到。
4. 登录后提供商标识为 `qwenwork-magpie`，模型 ID 前缀为
   `qwenwork-magpie/`，可在模型列表中选择账号可用的模型。

## 登录与凭据

- 插件只访问 `https://gateway.qwenwork.cn`，使用千问办公桌面客户端的
  device flow，`redirect_uri` 为 `qwenwork-cn://`。
- Magpie 把登录信息保存在 `~/.config/magpie/plugin-auth.json`（权限 `600`；
  设置了 `$XDG_CONFIG_HOME` 时为 `$XDG_CONFIG_HOME/magpie/plugin-auth.json`），
  形状与 OpenCode 的 `auth.json` 一致；在 OpenCode 中使用时保存在
  `auth.json`。
- 保存的内容包括访问令牌、刷新令牌、设备令牌、过期时间、用户 `uid`、
  账号名称、设备 `machineId` 等。刷新令牌会轮换且只能使用一次，插件会串行
  续期并避免重复提交已消费的令牌。
- Magpie 会在令牌过期前 10 分钟通过 `auth.refresh` 自动续期；对话请求、
  模型列表和用量查询需要令牌时也会按需刷新。

## 模型与用量

- 默认内置模型为 `flash`（标准）、`pro`（高级）和 `Qwen3.8-Max`。
  登录后通过 `/algo/api/v2/model/list` 的 `qwork` 场景刷新账号实际可用的模型，
  并根据模型列表启用图像输入、推理档位和工具调用能力；所有模型都使用
  OpenAI 兼容的 chat completions（`@ai-sdk/openai-compatible`）。
- 用量卡片读取账号的 `/api/v1/adapter/user/account-context`，展示套餐、
  剩余额度与已用额度。卡片账号名优先使用 `account-context` 的 `user` 昵称
  （`nickname`、`nick_name`、`nickName`、`display_name`、`displayName`，
  以及非 4 位尾号的 `name`），没有昵称时回退到手机号；完整手机号会掩码为
  `138****8000`，真实邮箱（包括出现在 `name` 或昵称字段里的邮箱）一律不
  作为账号名展示，两者都没有时保持为空并交由 Magpie 使用账号默认标签。
  登录写入的 `cardName`、续期与用量读取保持同一规则。
- 账号标识（`accountId`，Magpie 的账号键，也是用量卡片上昵称旁的账号名）
  不使用邮箱：登录时优先使用掩码手机号，没有手机号时直接使用供应商 `uid`；
  `phone_<uuid>@phone.local` 合成邮箱和真实邮箱都会被跳过，昵称只用于
  `usage.user` / `cardName` 展示。`uid` 本身形似邮箱时才用
  `qw-<sha256 前 12 位>` 兜底。昵称变化不会新建账号：插件实现 `auth.same`，
  按 `uid` 判断两个登录是否为同一账号，并由 Magpie 沿用旧的 `accountId`。
  旧版本保存的邮箱型 `accountId` 会在下次用量读取、续期或加载登录态时自动
  迁移为上述非邮箱标识，不需要重新登录；极少数缺少手机号与 `uid` 的旧记录
  会保留原值直到下一次成功登录。
- 用量卡片只展示两个钱包窗口：`每月积分`（`monthly_credits`）与
  `长期积分`（`longterm_credits`），金额单位统一为 `积分`。`daily_credits`
  仍会读取并参与批次归属，但不再作为窗口展示，也不参与路由。企业账号
  不查询钱包接口。
- 个人账号的 `quota.total/used/remaining` 不再生成 `Credits` 百分比或
  余额窗口，也不再有 `no credits left` 行；`plan` / `until` 仍照常展示。
  钱包接口也返回不了任何窗口、且 quota 显示仍有余额时，不报错也不编造
  窗口；quota 已耗尽才报 `账号未返回可用积分`。这样钱包接口
  偶发失败不会被误报成耗尽。
- 企业账号没有钱包接口，仍保留一个中文 `积分` 窗口：百分比窗口的
  `display` 为 `已用 … / 共 … 积分 · 剩余 …`，余额窗口为 `… 积分`，
  耗尽时为 `积分已用完`；不再出现英文 `Credits` / `credits` /
  `no credits left`。这样企业卡片不会完全没有数据。
- 钱包接口只返回各池余额（`total_balance`）与
  `active_wallets.wallets[].{balance, valid_to}`，没有总量或已用字段，
  因此窗口只诚实展示余额与有效期，不编造总量、已用或百分比。
- 用量返回只通过 `windows` 展示数据，不再设置顶层 `balance` 字段，
  卡片底部不会多出一行重复的余额。
- 钱包窗口的时间来自 `active_wallets.wallets[].valid_to`，不额外推测：
  - `monthly`：`resetsAt` 取该笔额度的 `valid_to`；只有它落在月初时，
    才按“到期前一个自然月”给出 `span` / `startsAt`。
  - `long-term`：上游只给 `valid_to`，没有发放起始时间；因此
    `startsAt` 取本次读取时刻、`span` 取到实际到期的剩余秒数，不伪造
    过去的发放时间。
- 钱包批次不带池名，按各池 `total_balance` 与批次 `balance` 的精确合计
  归属到 `daily` / `monthly` / `long-term`（`daily` 也参与对账，批次才对
  得上）；合计对不上时，只把月初到期的批次作为 `monthly` 的重置点，其余
  池不编造时间。`valid_to` 缺失、无法解析、已过期或余额不为正的批次被跳过，
  对应窗口只显示余额。
- 余额为 0 的池仍输出一个 `0 积分` 的窗口（不带 `resetsAt`），这是路由
  判定“耗尽”的依据：Magpie 的 `Allowance.Left` 取所有窗口余额的最小值，
  `Allowance.Full` 把 0 记作 `Used: 100`；若省略该窗口，`Left` 会读到
  另一个仍有余额的池，账号就不会被视为耗尽。没有余额为正的池时，零窗口
  同样会显示。
- 两个窗口都不带 `aside: true`，即都参与 Magpie 的路由与账号可用性判断：
  `balance` / `unit` 进入 `Allowance`，`Allowance.Left` 取两者余额的较小值；
  `resetsAt` / `span` 进入 `Renewal`；由于窗口只带余额，Magpie 以
  `1 / balance` 记用量百分比，余额为 0 时记为 `Used: 100`，`Full` 即按
  该窗口的重置时间判定耗尽。余额越少，用量百分比越高：只统计使用中的账号时，
  余额最少的账号会先被 Smart 放到 `LowShare = 90%` 之后。`daily_credits`
  不参与路由。

## 范围

本仓库只包含国内公有云 `qwenwork-magpie` 提供商。它不包含上游包里的
`qoder`、`qoder-cn`、`qoder-team`、`qwenwork`、`qwenwork-intl`、
`qwenwork-enterprise`，也不提供企业专属域、VPC、PAT 或签到功能。

## 许可与来源

- 本仓库代码以 MIT 许可发布，见 `LICENSE`。
- 从 [magpie-community/plugins](https://github.com/magpie-community/plugins)
  的 `packages/qoder` 0.2.113（提交
  `dbfeb82a3c9ff4388e4751bcf417fc87c34dfa24`）提取 `qwenwork` 提供商，
  本仓库以临时 ID `qwenwork-magpie` 注册。
- 协议与 COSY 签名实现来自 [CLIProxyAPI](https://github.com/ufec/CLIProxyAPI)，
  其 MIT 许可与署名见 `LICENSE-CLIProxyAPI`。
- `index.js` 头部保留了上述上游版权与 MIT 许可声明。
- 图标为 Qoder 官方图标，取自 Qoder 官网 `https://qoder.com/favIcon.svg`
  （206×206 SVG，浅色圆角底配 Qoder 图形，深浅主题下均可辨认），去除换行后
  以 `data:image/svg+xml;base64` 内嵌于 `package.json` 的 `magpie.icon`。
  图标版权归 Qoder 官方所有，仅用于标识本插件所连接的服务，不在本仓库 MIT
  许可范围内。
