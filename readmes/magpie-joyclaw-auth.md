# magpie-joyclaw-auth

[Magpie](https://github.com/yetone/magpie) 原生供应商插件：将 **JoyClaw（京东 JoyAI）** 的对话模型接入 Magpie。支持**每天签到领取 10,000 积分（当天可用、次日清零不累计）**、实时积分余额查询、多账号轮换与故障转移。

## 特性

- **每天纯 HTTP 自动签到领 10,000 积分（免打开客户端、全平台可用）**
  - 实现 Magpie 原生 `auth.checkin` 签到钩子：先查询当日积分是否已到账，若未到账则直接调用 JoyClaw 官方纯 HTTP 唤起接口（`POST https://joyclaw-api.jd.com/api/saas/joyclawbase/v1/report-client-wakeup`，`triggerMoment: "daily_first_wakeup"`）领取当日 10,000 积分。
  - **无需安装或启动本地 JoyClaw 桌面客户端**，也不再需要配置任何环境变量，Windows / macOS / Linux 均可直接全自动签到；积分当天可用、次日 00:00 清零不累计。
  - 启动时会自动清理 `0.1.0` 遗留在系统临时目录下的 `magpie-joyclaw-instances` 文件夹。
- **三种登录方式（已适配 Magpie 宿主登录契约）**
  1. **从本机 JoyClaw 客户端导入（推荐，一键导入）**：跨平台自动扫描 Windows / macOS / Linux 的 JoyClaw 状态目录（兼容 `team-auth.json`、`team-user.json`、`joyteam.json` 及 `agents/*/agent/models.json`），不打开浏览器直接导入 `apiKey` 与 `ptKey`。
  2. **粘贴 `ptKey` 登录**：无需装客户端，支持裸 `ptKey` 或整段 `pt_key=...;` Cookie 自动提取并换取 `Bearer` API Key，支持实时查积分与每日签到。
  3. **粘贴 JoyClaw API Key**：纯 API Key 接入（自动剥离 `Bearer ` 前缀；可选填 `ptKey` 以显示实时积分与开启签到）。
- **实时积分卡片与多号自动切换**
  - 通过 `/api/saas/coupon/v1/getUserAmount?channelCode=JoyClaw` 展示实时 `availablePoints`；积分为 0 时自动标记满额沉底。
  - 上游 `403 / 1058`（积分不足）自动映射为 `429 rate_limited`，触发 Magpie 多账号自动切换。
- **内置协议兼容与对话模型目录**
  - 自动强制 `stream: true`（调用方请求非流式时自动重组标准 OpenAI JSON），内置 SSE 截断 JSON 修复与空帧过滤。
  - 支持对话模型：`Kimi-K2.5`（256K，支持视觉）、`DeepSeek-V4-Flash`（1M，支持视觉）、`DeepSeek-V4-pro`（1M）、`JoyAI-1.3T`（320K），并自动合并本机 `models.json`。

## 安装

### 从 npm 安装

```bash
magpie plugin add magpie-joyclaw-auth
```

### 从 GitHub 安装

```bash
magpie plugin add github:441777523/magpie-joyclaw-auth
```

### 从本地源码目录安装

```bash
magpie plugin add /path/to/magpie-joyclaw-auth
```

## 登录与使用

1. 安装后打开 Magpie → **插件** → 找到 **JoyClaw**，点击 **登录**。
2. 若本机已登录 JoyClaw 桌面客户端，直接选择 **「从本机 JoyClaw 客户端导入（推荐）」**；也可重复登录多个账号组成号池。
3. 每日积分清零后，Magpie 会按北京时间自动触发签到（或点击账号旁的 **「立即签到」** 领取当天 10,000 积分）。

## 更新日志

详见 [CHANGELOG.md](./CHANGELOG.md)。

- **v0.1.3**：修复所有 3 种登录方式在 Magpie 中报错 `joyclaw's sign-in gave nothing to finish it with` 的宿主协议不兼容问题（本机导入改为标准 `oauth` 立即返回 `opened: true` + `callback()`，粘贴 `ptKey` / `API Key` 改为 `type: "api"` 密码表单）；补充扫描 `joyteam.json`（`env.PT_KEY` 与 `models.providers`）、支持粘贴 `pt_key=...;` Cookie 自动提取，移除无效 `refresh()` 存根并透传取消信号。
- **v0.1.2**：每日 10,000 积分签到升级为纯 HTTP 接口（免启动桌面客户端、全平台可用），启动时自动清理 `0.1.0` 遗留临时目录。
- **v0.1.1**：隔离目录收拢至用户私有目录（`0700`/`0600`）并自动清理。

## 开发与测试

```bash
npm test
```

## License

[GNU AGPL-3.0](./LICENSE) — 个人与开源项目可免费使用；任何修改、二次分发或对外提供网络/商业服务须按 AGPL-3.0 开源全部源码。如需闭源商业授权，请联系作者。
