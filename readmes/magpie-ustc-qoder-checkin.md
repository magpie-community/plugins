# USTC Qoder 签到 · Magpie 插件

把中科大 `tokenworks.ustc.edu.cn/qoder/` 的每日签到和「今天刷一次校园卡」奖励，接入 Magpie 里已经登录的 **Qoder CN** 账号。

> 非官方、非中科大发布的社区插件。它不替代 Magpie 的 Qoder 登录或模型服务，只在原来 Qoder CN 插件的每日签到钩子上追加 USTC 的任务。

npm 包：<https://www.npmjs.com/package/magpie-ustc-qoder-checkin>

## 功能

- **每日签到**：使用 Magpie 的 `auth.checkin` 钩子。既调用原 Qoder 官方签到，也调用 USTC 的 `task_id=checkin`。
- **今天刷一次校园卡**：每天北京时间 **12:30** 和 **18:00** 各尝试一次。先重新读取任务页；出现「领取奖励」按钮才提交，否则只记录状态。
- **用量卡片信息**：在 Qoder CN 的用量卡上增加「USTC 待发放积分」「USTC 未完成任务」「USTC 自动续领」三行。任务行只列未完成的名称（包括进行中的任务）。
  - 「打开 USTC 任务页」按钮会用浏览器打开 <https://tokenworks.ustc.edu.cn/qoder/>。
  - 「关闭自动续领 / 开启自动续领」按钮会根据页面当前状态显示，点击会真实提交 USTC 的 `/qoder/wallet` 开关并重新核对状态。
- 只提交 `checkin` 和 `card` 这两个 `data-task`，不会碰 iWan、NFC、邀请、月任务等。
- USTC 的奖励进入**待发放**，之后由网页的「自动续领」决定何时发放。插件不检查 85% 用量，也不轮询余额。

## 前提

- macOS（当前版本通过 macOS Chrome 的 Cookie 数据库和钥匙串读取 USTC 登录，尚未测试 Windows/Linux）。
- Magpie，已登录 Qoder CN 账号。
- Chrome 里仍然登录着 <https://tokenworks.ustc.edu.cn/qoder/>。
- 本插件在 `package.json` 中固定依赖 `@magpie-community/opencode-qoder-auth@0.2.111`，沿用它的 Qoder 登录、模型、请求和用量逻辑。

## 安装

从 GitHub：

```bash
magpie plugin add github:raykiz/magpie-ustc-qoder-checkin
```

从 npm 安装（当前版本 0.2.0）：

```bash
magpie plugin add magpie-ustc-qoder-checkin
```

如果同时装了社区版 `@magpie-community/opencode-qoder-auth`，两个插件都会为 `qoder-cn` 提供 auth。第三方插件**不会自动**从社区插件手里夺走这个 provider，需要手动选一次：

```bash
magpie plugin use magpie-ustc-qoder-checkin qoder-cn
```

等价操作是在 Magpie 的插件页面给 `qoder-cn` 选择 **Use for Qoder CN**。如果只装了本插件，它自己会提供 Qoder CN 的 auth。

然后在 **Settings → Usage → Plugins → Daily check-in** 打开 **Qoder CN**。本机把 Qoder CN 的签到时间设成了 **08:00**：

```json
"checkinAtOf": {
  "plugin:qoder-cn": "08:00"
}
```

这项也可以在 Magpie 设置里改。关闭 Qoder CN 的 Daily check-in 开关后，每日循环和校园卡定时器都会停下；手动「Check in now」仍可执行每日签到。

## 校园卡的两个时段

插件每 30 秒看一次时钟。进入北京时间 12:30 或 18:00 之后，如果当天的该时段还没记录，就执行一次：

1. 重新读取任务页；
2. 有可用的「领取奖励」按钮才提交 `task_id=card`；
3. 已经领取，或还没有校园卡交易，则只记录结果，不反复 POST。

如果那刻 Mac 在睡眠，醒来且仍是同一天会补一次；跨过零点不会补昨天的。每个「日期 + 时段」的尝试都在 `~/.config/magpie/ustc-qoder-card/` 下留一个 JSON 文件（如 `2026-12-23-lunch.json`、`2026-12-23-dinner.json`），用原子独占创建占位来去重。若宿主刚好在请求中被杀，文件会停在 `state: "running"`，10 分钟后的下一个 tick 会再试该时段。

12:30 已经领取成功时，18:00 会再读取一次页面，看到「已领取」后只记 `already_claimed`，不会重复提交。

## 手动验证

```bash
# 立即尝试今天的每日签到
magpie accounts checkin --json

# 查看最近的每日签到结果
python3 -m json.tool ~/.config/magpie/plugin-checkin.json | grep -A5 'qoder-cn'

# 查看校园卡两个时段的记录
ls ~/.config/magpie/ustc-qoder-card/
```

`plugin-checkin.json` 里 `outcome: "done"` 表示今天已签到；真正第一次领取时可能看到 `claimed` 和 `credit`。校园卡记录的 `outcome` 有 `claimed`、`already_claimed`、`not_eligible`、`sold_out`、`failed`，`message` 是对应的中文说明。

## 数据与权限

- 插件在本机读取并解密 Chrome 的 macOS Cookie 数据库，只会把这些 Cookie 用来访问 `tokenworks.ustc.edu.cn`。
- 解密 Chrome Cookie 需要读取钥匙串里的 `Chrome Safe Storage`；第一次使用允许访问即可。
- 插件不会把 Cookie 写入文件或发到其他站点。状态文件只保存签到结果，不保存 Cookie。
- 想确认插件真的在服务 Qoder CN：`magpie plugin` 会显示 `qoder-cn served by .../magpie-ustc-qoder-checkin`。

## 兼容性与升级

`package.json` 把上游固定在已测试的 `@magpie-community/opencode-qoder-auth@0.2.111`。上游更新不会悄悄改变本插件实际运行的代码；需要升级时，明确更新依赖并运行测试。插件启动时也会检查上游是否仍导出 `QoderCNAuthPlugin`，以及 `auth.provider === "qoder-cn"` 和 `auth.checkin` 是否存在，不兼容时会给出明确错误。

上游包根 `exports["."]` 是 OpenCode 2.x 的入口，不导出 v1 的 `QoderCNAuthPlugin`。插件通过依赖解析找到包目录后加载它旁边的 `opencode.mjs`（v1 入口），不再依赖 Magpie 配置目录里硬编码的路径。

## 开发与测试

```bash
bun install --frozen-lockfile
bun test
```

本机使用 Magpie 自带的 Bun。测试覆盖：任务表单识别、USTC 返回值映射、合并 Qoder 官方签到、北京时间 12:30 / 18:00 时段、每时段仅执行一次、补跑、Qoder CN 开关联动、待发放/任务/自动续领解析和自动续领提交。

源码结构：

- `index.mjs`：包装 `QoderCNAuthPlugin`，增加 `auth.usage` 用量行和 `auth.action` 按钮，替换 `auth.checkin`，启动校园卡调度。
- `lib/ustc-qoder.mjs`：任务页解析、`checkin` / `card` 领取、待发放/未完成任务/自动续领解析和自动续领切换。
- `lib/card-scheduler.mjs`：北京时间两个时段、文件去重、定时器。
- `lib/chrome-cookies.mjs`：macOS Chrome Cookie 读取与解密。

## License

[MIT](LICENSE)
