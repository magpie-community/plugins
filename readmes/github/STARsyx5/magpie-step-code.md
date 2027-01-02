# Step Code · 喜鹊插件

**建议还是使用step-code，因为 step 提供这些鸡蛋就是想通过用户完善step-code；如果可以如果使用step自身模型时可以留在step-code。**


在喜鹊（Magpie）里通过浏览器登录 Step Code，直接选模型聊天，查看**套餐、赠额和 DeepSeek** 的剩余金额。保留本机安装的 Step Code 即可，桌面端完全退出后仍可对话和自动领取福利。

![套餐、赠额和 DeepSeek 三环示意图，使用模拟金额](preview.png)

<p align="center">
  <a href="https://github.com/STARsyx5/magpie-step-code/archive/refs/heads/main.zip"><strong>下载插件</strong></a>
  · <a href="#安装与升级">安装与升级</a>
  · <a href="#登录与使用">登录与使用</a>
  · <a href="#额度与搜索">额度与搜索</a>
</p>

## 安装与升级

请先安装喜鹊和 [Step Code 桌面端](https://platform.stepfun.com/step-code)。以下命令在 Windows PowerShell、喜鹊 0.1.8045 和 Step Code 1.1.3 上验证。

**首次安装**　在 PowerShell 执行下面的命令，保留克隆的目录。

```powershell
git clone https://github.com/STARsyx5/magpie-step-code.git
cd magpie-step-code
magpie plugin add (Get-Location).Path
magpie plugin login stepfun-plan 1
```

也可下载源码压缩包，在解压后包含 `package.json` 的目录执行最后两条命令。

**从旧版升级**　在原仓库目录执行 `git pull --ff-only`，使用压缩包安装时将新版文件覆盖到原安装目录。重启喜鹊即可沿用已有绑定。仅连接过套餐密钥的用户可执行 `magpie plugin login stepfun-plan 1` 添加 Step Code 账号。

**首次授权**　根据喜鹊提示，在官方网页上确认登录。授权完成后可关闭浏览器。插件直接加载安装目录中的运行库，使用与本机 Step Code 共享的登录状态。在 Step Code 中注销或切换账号后，请重新绑定。

## 登录与使用

在喜鹊里选择 **Step Code**，再选择 Step 5 等模型。新版沿用 `stepfun-plan` 标识，原有套餐模型、路由组和客户端配置可继续使用。曾手动配置 `stepcode/step-5` 的客户端请改用 `stepfun-plan/step-5`。

| 操作 | 命令 |
| --- | --- |
| 使用本机账号，首次使用时打开登录页 | `magpie plugin login stepfun-plan 1` |
| 浏览器登录国内站 | `magpie plugin login stepfun-plan 2` |
| 浏览器登录国际站 | `magpie plugin login stepfun-plan 3` |
| 连接或更换阶跃套餐密钥 | `magpie plugin login stepfun-plan 4` |
| 查询套餐、赠额和 DeepSeek 额度 | `magpie quota stepfun-plan` |
| 查看可选模型 | `magpie models` |

Step Code 账号和套餐密钥可按任意顺序连接到同一个喜鹊账号。使用同一阶跃账号可让用量信息与实际调用对应。更换账号时，请同步更新两种登录方式。

## 额度与搜索

- **套餐和赠额**各显示一个环。按 100 万积分折合人民币 1 元展示剩余金额与总额。多笔有效赠额合并计算，过期和未生效的赠额自动排除。进度按原始积分计算，金额保留两位小数。上方示意图使用模拟数据，实际样式随喜鹊主题和显示设置变化。
- **DeepSeek 额度环**默认开启，可在「显示与搜索」中关闭。总额为有效赠额总额加套餐月总额的 10%。可用金额为全部赠额余额，加上套餐余额、套餐月总额的 10% 和官方 DeepSeek 额度池余额三者中的最小值。仅连接套餐密钥等情况下，若接口缺少专属余额，付费部分按可用上限估算，环上标注「预估」。三个环共享额度，金额不能相加。
- **自动领取福利**　绑定 Step Code 账号后，请保持喜鹊运行。插件加载约 10 秒后开始检查，此后约每 5 分钟检查一次。登录、刷新额度和发起对话也会触发检查，同一进程内每个账号共用 5 分钟间隔，遇到平台限流会延后。插件只提交平台标记为可领取的活动赠额和被邀新人礼。需要实名、填写邀请码或完成首次调用时，请先按活动要求操作。邀请人奖励由平台自动发放。
- **赠额到期提醒**　在喜鹊的 Step Code 设置页打开「赠额提醒」，可关闭通知或改成提前若干分钟、小时或天，默认提前 24 小时。点击「保存设置」生效。请保持喜鹊运行，并允许 Windows 发送喜鹊通知。到时会重新查询余额，按本地时间显示到期时间和剩余金额。同时到期的赠额合并提醒一次，已过期或用完的赠额跳过。重新启动喜鹊时会补发仍在提醒期内的通知。
- **对话计费**　优先通过本机 Step Code 运行库使用赠额。赠额用尽或该账号缺少所选模型时，已连接的套餐密钥会接手。若未绑定密钥，插件会提示暂停。额度查询失败或账号不匹配时暂停调用，已发送的请求不会自动转给套餐重发。实际计费由阶跃平台结算。
- 仅连接套餐密钥时，模型调用直接使用套餐。联网搜索及独立语音等非对话接口也使用套餐密钥。
- 设置页可修改套餐显示名和联网搜索结果数（1 至 20 条，默认 8 条）。

<details>
<summary>本机数据、故障排查与卸载</summary>

Step Code 管理登录凭据。喜鹊保存账号指纹及用户选填的套餐密钥。插件通过运行库获取模型和授权，直接向对应站点发送对话。请将本机凭据、用量账本和个人设置留在用户目录。

- 桌面端安装在自定义目录时，可设置环境变量 `MAGPIE_STEPCODE_DIR` 指向含 `StepCode.exe` 的目录，然后重启喜鹊。
- 从 0.6 系列升级后，可在退出桌面端后删除用户目录中旧版安装的 `.stepcode/agent/extensions/magpie-stepcode.js` 和 `.stepcode/magpie-desktop.json`。
- 解除绑定可执行 `magpie plugin logout stepfun-plan`。卸载时，在喜鹊移除插件。

</details>

<details>
<summary>离线测试</summary>

在插件目录使用 Node.js 运行。测试使用示例数据。

```powershell
node test/stepcode.mjs
node test/runtime.mjs
node test/usage.mjs
node test/quota.mjs
node test/reminders.mjs
node test/retry.mjs
node test/search.mjs
```

</details>

这是社区维护的插件。Step Code 图标取自桌面端 1.1.3 的 `resources/tray.ico`，用于标识所连接的产品。
