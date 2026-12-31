# magpie-usage-reminder

Magpie 侧边栏独立页面插件：统一展示所有账号的积分余额、逐笔到期时间倒计时、周期限额与钱包余额，自动过滤停用/失效/僵尸缓存账号，并支持零宿主重启的单号实时强刷与多台 Magpie 跨机汇总。

## 核心特性

- **普通侧边栏页签**：挂在 Magpie 左侧栏 Plugins 分组，不覆盖原版「用量」页。
- **零宿主重启操作**：采用 Magpie 官方 `magpie.page.service` 架构（内置本地 HTTP 服务，端口冲突自动避让、`magpie web` 自动鉴权反代）。高频单号强刷、隐藏账号、保存过滤偏好全部落盘到独立 `usage-reminder/prefs.json`，绝不调用 `magpie.options.set()`，**永不重启 Magpie 插件宿主，零影响正在运行的 AI 请求**。
- **逐笔积分到期展开（只读，不刷新 Token）**：
  - **WorkBuddy / WorkBuddy AI**：直读 `/billing/meter/get-user-resource`，完整展开 `Check-in Bonus Credits`（含 `TCACA_code_053_E7ena9i4Ov`）、`Free Plan Subscription`（区分月度重置）、`Bonus Pack` 等全部批次与精确到期时间。
  - **Trae CN / Trae Global**：直读 `/trae/api/v2/pay/ide_user_ent_usage`，展开 `user_entitlement_pack_list` 每一笔权益包到期日。
  - **商汤小浣熊（Raccoon）**：直读 `/api/web/points/v1/balance` 与 `/api/web/points/v2/bills?type=income`，按到期顺序拆分每日免费池 7 天滚动到期明细与长期积分。
  - **其余全部 Magpie 供应商**：自动读取 `quotas.json`、`logins.json`、`providers.json`、`credits-daily.json`，自动归类为「积分与到期」「周期限额」「余额钱包」。
- **动态观测供应商卡片**：顶部仅渲染本机或跨机已启用且激活的积分供应商（WorkBuddy AI、WorkBuddy 国内版、Trae CN、商汤小浣熊、豆包及未来任意新增积分平台），未启用或未登录的平台绝不渲染空白卡片；支持通过「观测供应商」开关按需启停。
- **实时自动同步（永不卡旧缓存）**：打开或切回页面自动通过 `/api/snapshot?live=1` 拉取最新上游余额；页面打开期间由 SSE `/api/events` 与后台 20 秒过期自动续拉持续保持最新；同时监听 `quotas.json` 文件变更并在 0ms 内按 FIFO 扣减校正，杜绝旧缓存误导。
- **按日到期明细展开**：展开账号即展示按天合并的到期日期表（今天 / 明天 / 具体日期，自动跳过无到期日期，不重复显示积分总额）；同时保留「周期限额」「余额钱包」与自定义过滤/隐藏管理。
- **同步与多机汇总**：
  - 单插件零外部依赖，通过 GitHub 或 Magpie 内置同步即可在任意 Windows / macOS / Linux / Docker Magpie 上安装运行。
  - 内置只读脱敏快照接口 `/api/public-snapshot`，可在界面「多机汇总」中填入其他机器的地址，一页汇总多台 Magpie 的账号到期情况。

## 安装

```bash
magpie plugin add github:KianaMei/magpie-usage-reminder
```

或本地目录开发加载：

```bash
magpie plugin add ./magpie-usage-reminder
```

## 本地开发与测试

```bash
npm test
node index.mjs --standalone
```
