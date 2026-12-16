# magpie-bohrium-scix · 玻尔·科学空间 Magpie 插件（isheng-eqi 仓库）

Magpie / OpenCode 玻尔·科学空间（Bohrium SciX）插件：402→SciX 自动降级、光子到期优先、只显示剩余的光子额度。版本 **0.7.5**，自包含、零运行时依赖。

- **安装：** `magpie plugin add github:isheng-eqi/magpie-bohrium-scix`
- **Provider id：** `bohrium-scix`
- **模型：** `bohrium-scix/deepseek-v4.1-flash-1214`（402 降级时 served `dsflash-high`）
- **源码：** 自包含快照。上游 `juyou1/opencode-bohrium-scix-auth`（UNLICENSED，版权归原作者）原仓库已不可访问；本仓库保留完整源码与署名，不重新授权上游。

## 功能

1. **玻尔仍有光子但模型网关返回 HTTP 402 `insufficient_funds`**：保留 `cpa_` 网关主通道，`/chat/completions` 遇 402 自动用账号 `brmToken` 改投 SciX 光子通道 `dsflash-high`。只覆盖聊天补全；不解决无光子、登录过期、图片/视频接口。
2. **光子按到期优先**：从账号 `integral_page` 月度流水重建到期批次，向 Magpie 上报标准窗口「限时光子（按到期）」的 `runsOutAt`/`runsOut`。分组保持 **`routing=smart stays=auto`**，Smart 先选最早到期的账号。实测六号 `runsOutAt=2027-01-15T15:59:59.999Z`、`runsOut≈8237–8851`。
3. **额度只显示剩余，尽量简洁**：正常拿得到流水时，额度只显示**一行**「限时光子（按到期）」：`约剩 38,752 光子；最早到期 2027-01-15（约 8,752）`。只留两项有效信息：当前约剩总量、最早哪批到期（还有多少）；不带 `limit`/`amount`，不显示原入账额、原始套餐额度或重复的到期批次行。`used` 仅保留给 Magpie 判断账号健康，界面会自动在末尾附一个占用百分比。**邀请链接不再显示**，只保留可选的简短邀请进度。
4. **多账号、签到、奖励**：支持网页 Cookie 粘贴、邮箱验证码、手机验证码登录；可在 Magpie 使用签到/任务中心、邀请有礼、桌面端光子领取、导出账号。

> 估算边界：`runsOutAt` 来自真实入账到期日；`runsOut` 及批次剩余是按“先到期先消耗”的 FIFO 估算，不是官方财务值。玻尔站内单账号扣批顺序未获公开证实；本插件只影响 Magpie 在账号之间选谁。

## 额度显示（0.7.5）

- 2026-12-17 00:17 起，玻尔流水出现 `eventType=3 过期光子`，此前赠予的限时光子被平台集中记为过期，官方 `quota/info` 显示 `extraTotal=0`、只剩约 4,000 的本月套餐额度。旧版仍按早已写入的未来 `expireAt` 估算，会把剩余的 4,000 误标成 2027-03-16 到期、已用约九成。0.7.5 检测到官方过期记录后停止用旧批次估算，回退到官方套餐额度窗口。
- 注意：过期是账号光子流水中的官方记录，并非插件扣费；出现官方过期记录后，本插件不再用历史 `expireAt` 做到期路由估算。

## 签到说明（0.7.4）

- 签到会调用玻尔实际可读的奖励渠道；平台维护、已领取/不可领、不适用于该账号的渠道不再让 Magpie 报红色错误。没有可领奖励时返回简短的「done」说明，例如 `每日任务：平台维护中，暂不可领；当前账号没有新手任务；客户端注册赠送：已领取或不可领；学术写作升级赠送：本次未领到，已跳过；邀请活跃档：不适用`。
- 如果每日任务不是维护、而是真实失败，仍会如实返回 `failed`。插件不会伪造到账；平台临时下线期间无法产生奖励。
- 想每天自动检查，在 Magpie 的设置里打开 `bohrium-scix` 的每日签到（本机目前该开关是关的，可自行开启）。

## 安装 / 登录 / 更新

```powershell
magpie plugin add github:isheng-eqi/magpie-bohrium-scix
magpie plugin login bohrium-scix      # 用户本人执行，每个账号登录一次
magpie quota refresh bohrium-scix
magpie quota bohrium-scix --json
```

已装旧版时：`magpie plugin rm github:isheng-eqi/magpie-bohrium-scix` 再 `add`。升级后登录与分组保留。0.7.3 在 0.7.2 移除试验性独立页面的基础上，精简了额度显示和邀请信息。

## 分组

```powershell
magpie group add "V4.1 Flash · 玻尔科学空间" "models=bohrium-scix/deepseek-v4.1-flash-1214#ACCOUNT_A,bohrium-scix/deepseek-v4.1-flash-1214#ACCOUNT_B" routing=smart stays=auto
```

用 `magpie accounts bohrium-scix --json` 的 `.user` 替换 ACCOUNT。已有分组用 `magpie group set <组id> "models=..."`。详情看 [AGENTS.md](AGENTS.md)、[EXPIRY_ROUTING.md](EXPIRY_ROUTING.md)、[NOTES.md](NOTES.md)。

## 选项

- `expiry-routing`（默认 On）：上报简洁的到期优先窗口（总量 + 最早到期）。
- `invite`（默认 On）：显示简短邀请进度，并提供邀请操作；不再显示邀请链接。
- `desktop-photons`（默认 On）：桌面端光子领取操作。
- `novice-claim`（默认 Off）：新手任务自动完成；开启才代跑任务。

## 安全与许可

- 仓库不含账号、Cookie、JWT、API key 或邀请码。不要提交 `plugin-auth.json`、`.cookies` 或截图。
- 上游代码版权归 juyou1（UNLICENSED），本仓库不改变原许可、保留署名，不主张上游代码为原创。非官方协议，使用风险自担并遵守玻尔条款。

关键词：magpie 玻尔插件，玻尔科学空间 magpie，玻尔反代，Bohrium SciX，光子到期优先，runsOutAt，402 insufficient_funds，DeepSeek V4.1 Flash 1214，多账号号池。
