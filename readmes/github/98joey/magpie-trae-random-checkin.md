# Magpie Trae Random Check-in

一个给 [Magpie](https://usemagpie.ai) 的 **Trae CN** 每日随机错峰签到插件：内置严谨的单 Leader 调度引擎，以及 **Apple Liquid Glass（液态玻璃）** 风格可视化管理控制台，直接集成在 Magpie 左侧边栏菜单中。

> A [Magpie](https://usemagpie.ai) plugin for automatic, randomized daily **Trae CN** check-ins inside a configurable time window (default `11:00–17:00` Beijing time), featuring a single-leader serial scheduler and an Apple Liquid Glass sidebar management console.

## 核心特性

- **精准时间窗口随机排期（默认北京时间 `11:00 – 17:00`）**
  - 使用**均匀随机单形（Order-Statistics Simplex）**算法批量生成时间槽，彻底解决高账号密度下传统随机撒点因空间碎片溢出到次日的问题。
  - 支持数十甚至上百个 Trae CN 账号在 6 小时窗口内 100% 当日排满，自动平滑调节最小间隔并保留 ~28% 随机自由度。
- **严格串行 & 单 Leader 容错守护**
  - 同一时刻最多执行 1 个签到任务，内存互斥 + 跨进程文件锁双重防重；
  - 新晋 Leader 自动静默 60 秒（`LEADER_GRACE_MS`），避免 `magpie plugin list` 等短命命令进程抢跑签到；UI 手动「立即签到」可随时即时触发；
  - 进程崩溃或重启后自动清理遗留的 `running` 脏状态。
- **直接复用官方签到协议**
  - 依赖并复用 `@magpie-community/opencode-trae-auth` 的 `auth.checkin`（状态查询、积分领取、设备参数与 Token 安全刷新写回），不重复实现私有协议；
  - 临时失败在当日剩余窗口内随机退避重试（默认 15–35 分钟，最多 6 次）；登录失效、设备受限、人机验证当日立即收口并高亮提醒。
- **Magpie 原生侧边栏菜单 + Apple Liquid Glass 控制台**
  - 在 Magpie 左侧边栏「插件」分组注册独立菜单项 **Trae 随机签到**；
  - 控制台内置浮动液态玻璃侧边栏、今日完成进度环、下一次签到实时倒计时、`11:00–17:00` 交互式分布时间轴、单账号即时签到 / 自定义改时间 / 暂停开关、近 7 天趋势柱状图与 SSE 实时日志终端；
  - 自动跟随 Magpie 明暗主题与壁纸透明模式，支持无障碍降级（减少动态效果 / 降低透明度 / 高对比度）；
  - 本地管理服务仅监听 `127.0.0.1` 回环地址，所有接口**零 OAuth 凭据暴露**。

## 前置要求

1. 已安装 [Magpie](https://usemagpie.ai) 桌面端或 `magpie web`；
2. 已安装官方 Trae 插件 `@magpie-community/opencode-trae-auth` 并登录至少一个 **Trae CN** 账号；
3. **建议关闭 Magpie 内置的 Trae 自动签到开关**，避免批量并发签到与本插件重复。

## 安装方式

### 方式一：一键直达链接（推荐）

点击或在浏览器打开以下链接，在 Magpie 中点击 **Install** 即可安装：

- https://usemagpie.ai/p/github/98joey/magpie-trae-random-checkin

### 方式二：CLI 安装

```sh
magpie plugin add github:98joey/magpie-trae-random-checkin
```

### 方式三：本地源码安装（开发调试）

```sh
git clone https://github.com/98joey/magpie-trae-random-checkin.git
magpie plugin add ./magpie-trae-random-checkin
```

安装并启用后，重启 Magpie（或在 **Plugins** 页将插件关闭再打开），左侧边栏「插件」分组下即可看到 **Trae 随机签到** 菜单。你也可以直接在浏览器访问 `http://127.0.0.1:3489/` 打开独立控制台。

## 数据文件与配置

所有状态与日志均保存在 Magpie 默认配置目录（`~/.config/magpie/`）下：

- 状态与策略配置：`~/.config/magpie/plugin-trae-random-checkin.json`
- 运行日志：`~/.config/magpie/plugin-trae-random-checkin.log`（超过 2 MB 自动轮转为 `.1`）
- Leader 锁：`~/.config/magpie/plugin-trae-random-checkin.lock`

如需自定义本地控制台端口（默认 `3489`），可在 Magpie 插件选项中设置：

```sh
magpie plugin options magpie-trae-random-checkin '{"servicePort": 3489}'
```

支持用于调试与测试的环境变量：

- `MAGPIE_TRAE_RANDOM_CHECKIN_DIR`：覆盖配置目录（默认 `~/.config/magpie`）
- `MAGPIE_TRAE_RANDOM_CHECKIN_PORT`：覆盖本地控制台监听端口（默认 `3489`）
- `MAGPIE_TRAE_RANDOM_CHECKIN_DISABLE=1`：跳过调度器与本地服务自动启动
- `MAGPIE_TRAE_RANDOM_CHECKIN_QUIET=1`：关闭普通调试日志写入

## 开发与测试

```sh
MAGPIE_TRAE_RANDOM_CHECKIN_DISABLE=1 node --test
```

测试全部在隔离临时目录与模拟 `checkin` 回调下运行，不会访问真实 Trae 接口，也不会修改本机 `plugin-auth.json`。

## 已知边界

- 仅覆盖 **Trae CN**（`trae-cn`）的 `type: "oauth"` 账号（Trae Global 目前无每日签到接口）。
- 本地管理界面通过 `magpie.page.service` 连接到插件在 `127.0.0.1` 启动的回环 HTTP 服务，不会向外部服务器发送任何账号信息。

## License

[MIT](./LICENSE)
