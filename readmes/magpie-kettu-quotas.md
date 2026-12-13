# magpie-kettu-quotas 0.4.1

在 **Magpie** 安装一次，在 **Kettu → 用量 → 套餐限额** 查看各账号的剩余额度、同套餐汇总和即将重置的额度。原有卡片会保留，新增卡片以 **Magpie ·** 开头。

## 安装与升级

**启用前请了解**　此插件包含非官方的 Kettu 适配功能。首次成功读取 Magpie 额度后，插件会检测匹配的 Windows Kettu 0.1.65。需要接入或升级适配时，插件会等待 Kettu 完全退出，再弹出 Windows 本机确认窗口。只有选择「是」才会备份并修改 `resources/app.asar`，包括用量页和设备会话模块。选择「否」、关闭窗口或 120 秒超时均不会写入 Kettu。向已配对 Android 设备发送额度默认关闭。无需另装补丁或执行命令。

**账号与权限**　本项目是带本机服务的 Magpie 页面插件，采用 OpenCode 插件入口格式，仅在 Magpie 中启动。不提供模型、登录入口或供应商，不接管请求和路由。请先在 Magpie 中登录需要查看的账号，登录凭据仍由 Magpie 和相应的供应商插件管理。页面不调用 `magpie.read`，无需申请桥接读取权限。后台服务使用本机 Magpie 额度接口。插件不保存登录令牌或网关密钥。

**Windows integration notice**　This unofficial plugin waits for Windows Kettu 0.1.65 to exit and asks for local confirmation before installing or upgrading the integration. Only an explicit Yes allows it to back up and modify the matching `resources/app.asar`, including the device session module. Sending quota cards to all paired Android devices is off by default. If enabled, email addresses are masked but aliases may remain visible. To restore the backup, quit Kettu and choose **移除** on the plugin page before uninstalling.

1. 在 Windows 的 Magpie「插件 → 添加插件」中输入 `npm:magpie-kettu-quotas`。已从 npm 安装的用户可在插件管理中更新。也可下载 [GitHub Release](https://github.com/zxn091651/magpie-kettu-quotas/releases/latest) 中的插件 ZIP，解压到固定位置后添加含 `package.json` 的本地目录。切换安装来源时先在插件管理中移除旧条目，避免端口冲突。启用后确认页面显示 v0.4.1 或更新版本。
2. 若 Kettu 正在运行，请保存工作并从系统托盘完全退出一次，保持 Magpie 运行。插件每 5 秒检查一次，不会强制关闭 Kettu。
3. 核对 Windows 弹窗中的安装路径，接受修改时选择「是」。取消后本次运行不会自动再次询问，可在插件页手动接入。在 Magpie 的「Kettu 额度」看到 **已接入** 后打开 Kettu，进入「用量 → 套餐限额」，选择「剩余」。

**从 0.4.0 升级**　如已接入，只需更新 Magpie 插件。Kettu 端适配文件未变，无需再次写入。已有的 Android 同步设置保持不变。

**从 0.3.x 升级**　保留原版备份，无需在旧控制页点「移除」。新版会校验旧版接入和原版备份，等待 Kettu 退出并经你确认后从备份重新生成适配文件。若已手动还原过 Kettu，需在控制页手动接入。

0.3.3 起本机服务默认端口为 43827，避免与 Nowledge Mem 共用端口。若曾在选项中手动指定 3479，请删除该选项或改为可用端口。

## Android 手机的套餐限额

1. 在电脑的 Magpie → Kettu 额度 → 连接中勾选 **同步到已配对的 Android 设备**。此选项默认关闭。请确认所有已配对的 Android 设备均可信。
2. 让电脑端 Magpie 和 Kettu 保持运行。手机打开已配对的 Kettu，选择这台 Windows 电脑或「全部」，进入「用量 → 套餐限额」。如已在用量页，请刷新或重新连接。无需在手机上另装插件。
3. 若看不到，请先单独选择这台电脑。确认电脑端显示「已接入」、至少有一个已启用的智能体，且手机版本支持[供应商额度卡片](https://github.com/KettuAI/android/blob/9a33bda347c24740344a3294ed8684b37716811b/kettu-kit/src/main/kotlin/sh/kettu/kit/model/UsageTypes.kt)。所有已选账号都有本机原生额度时，切换「账号与汇总」才能额外显示符合条件的汇总卡。

手机只接收选中的订阅额度、账号显示名、套餐、时间窗口及汇总。邮箱强制遮挡，别名和来源可能可见。不会同步 API 余额、登录密钥或账号匹配值。Android 可能缓存最近一次状态，关闭同步后请让手机在线刷新。插件不会清除离线设备上的缓存。

电脑端接入会更新 Kettu 的设备会话模块。开启后，插件通过现有配对连接将卡片附在已启用智能体的供应商列表上。手机可能在该智能体详情中也显示这些条目。每 15 秒检查本机快照，额度变化时推送。插件只与本机原生额度去重，多台电脑各自提供的同一账号仍可能重复。不改变主机的智能体配置、新建模型或监听额外端口。0.4.0 已通过模拟会话和 Android 手机实测，其他手机版本的兼容性仍取决于 Kettu 客户端。

## 重复账号和自动刷新

- Kettu 有有效额度时，同厂商、同邮箱只显示原生账号卡。「即将重置」和账号数量也会去重。匹配使用遮挡前的邮箱生成本地比对值，显示别名和遮挡不会影响判断。原生读取失败、缺少有效额度时保留 Magpie 卡片。
- 无邮箱的 Codex 原生卡仅在套餐、额度窗口、重置时间和用量唯一对应时去重。无法确定的账号继续显示，避免误删。多账号汇总独立保留，仍按所选 Magpie 读数计算。控制页列出的是去重前的同步范围。
- 保持 Magpie 和插件运行即可，无需一直打开插件页。默认每 30 秒同步 Magpie 已读额度。在「Kettu 额度 → 显示方式 → 高级设置」关闭「只用已读额度」，可改为每 30 秒向 Magpie 请求最新读数。手动「刷新」立即请求一次。实际数据时效受 Magpie 缓存和厂商频率限制影响。
- Kettu 打开用量页时立即读取，之后每 15 秒读取快照。保留的原生卡片继续按 Kettu 自身的频率刷新。

## 显示设置

- **账号与汇总** 是全新安装的默认值。同厂商、套餐和类型有多个选中账号时，额外显示一张汇总卡。顶部数量也包含汇总卡。
- **智能** 默认每家最多 4 个账号时逐个显示，超过阈值按套餐合并。还可选择 **合并**、**逐个** 或 **仅在用**。在用状态取自 Magpie 的 `last`。
- 可按厂商或模型查看，按厂商、套餐或账号勾选同步范围。模型视图的勾选也作用于整个账号。默认同步新账号并遮挡部分邮箱。其他厂商的 API 余额默认只在控制页查看，可在高级设置打开同步。
- 同一时间窗口、模型池、通道和单位才会合并。百分比取有效读数平均值，有明确计数上限时按总容量计算。未读取、报错或已过期的窗口不计入。长周期用尽时，受其限制的短周期可用量为 0。共享余额按来源去重，分币种相加。余额不生成百分比圆环。
- 默认仅在各账号重置时间相同时显示汇总卡重置时间。可选最晚、最早或平均时间。控制页预览默认按 5 分钟分组，最早和平均时间不代表全部恢复。

## 连接状态和还原

- **等待 Kettu 退出** 时请检查系统托盘。仅关闭主窗口可能仍在后台运行。插件会在写入前再次检查进程。
- **未找到或发现多个 Kettu** 时，可在插件选项中将 `kettuDir` 设置为包含 `Kettu.exe` 的绝对目录，例如 `D:\Kettu`，再重新加载插件。自动查找范围包括当前用户的 LocalAppData 下的 Programs、Program Files 以及 C、D、E 盘根目录下的 Kettu。
- **未接入或自动接入未完成** 时请检查本机 Magpie 网关、安装目录写入权限和备份状态。修复后可以在控制页点「手动接入」，在 Windows 窗口确认。版本不匹配或备份异常时插件停止写入。Kettu 升级后可能需要更新插件，请勿用旧备份覆盖新版。
- **移除接入** 时先完全退出 Kettu，再在 Magpie 的「Kettu 额度」点「移除」并确认。插件校验并还原原版，保留同目录的 `app.asar.magpie-0.1.65.bak`，防止下次启动自动重新接入。请保留备份。随后可停用或移除 Magpie 插件。单独停用插件只会停止更新额度。
- `autoConnect` 默认开启自动检测和本机确认提示。设为 `false` 可关闭自动提示，手动接入仍需确认。只有在适配成功后，Kettu 的[套餐限额组件](https://github.com/KettuAI/Kettu/blob/v0.1.65/src/renderer/src/features/usage/plan-cards.ts)才会读取 Magpie 卡片。

## 本机数据

服务仅监听 `127.0.0.1:43827`，可用插件选项 `port` 修改。默认每 30 秒向本机 Magpie 请求 `GET /v1/magpie/quotas?kept=1`。手动刷新或关闭「只用已读额度」时会请求新读数。网关地址依次取 `magpieUrl`、`MAGPIE_URL`、`MAGPIE_ADDR` 或 `127.0.0.1:3425`。需要认证时可给 Magpie 进程提供只读的 `MAGPIE_API_KEY`。插件不读取 OAuth 凭据。

卡片和偏好保存在用户目录下的 `.config/magpie-kettu-quotas/cards.json` 和 `preferences.json`。关闭遮挡会把完整显示名保存至本地快照。打开用量页时，Kettu 每 15 秒读取一次同一用户的本地快照，超过 105 秒未更新的快照不再显示。只看远端电脑时不显示本机卡片。

## 开发验证

发行包不含 Kettu 本体、账号快照或用户配置。适配仅支持 SHA-256 为 `37c70ac4f8b2307a80394f609e8d4ff1d8a6c58a1494530fa387bff7a290b597` 的原版资源。改动涉及主进程、预加载脚本、套餐卡片、用量页与设备会话模块。不会修改 Kettu.exe、模型路由或用量数据库。

在 Windows 和 Node.js 24 下用 `npm test` 运行模拟网关测试。以下命令仅供开发验证，读取原件后在内存或临时目录操作，无需启动 Kettu。

```powershell
node scripts/verify.mjs "D:\Kettu\resources\app.asar"
node scripts/verify-install.mjs "D:\Kettu\resources\app.asar"
```

参考 [magpie-t3code-quotas](https://github.com/uiuing/magpie-t3code-quotas) 的安装与聚合方式。[Kettu](https://github.com/KettuAI/Kettu) 是独立的 AGPL-3.0 项目。
