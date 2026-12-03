# magpie-joyclaw-auth

[Magpie](https://github.com/yetone/magpie) 原生供应商插件：将 **JoyClaw（京东 JoyAI）** 的对话模型接入 Magpie。支持**每天签到领取 10,000 积分（当天可用、次日清零不累计）**、实时积分余额查询、多账号轮换与故障转移。

## 特性

- **每天签到领 10,000 积分（当天可用，不累计；后台启动客户端默认关闭、需手动开启）**
  - 实现 Magpie 原生 `auth.checkin` 签到钩子，先通过 HTTP 接口查询当日积分是否已到账。
  - 积分**仅限当天可用，次日 00:00 清零不累计**。由于纯 HTTP 请求不会触发官方每日积分发放，**默认情况下插件不会自动启动任何本地桌面程序**（当日积分为 0 时会提示手动打开 JoyClaw 客户端）。
  - 如需开启全自动签到，请显式设置环境变量 **`JOYCLAW_AUTO_LAUNCH=1`**（可选 `JOYCLAW_EXE` 指定客户端路径）：开启后，当检测到当日积分为 0 时，插件会在后台串行拉起供应商的本地 JoyClaw 桌面客户端独立隔离实例（`--user-data-dir`，Windows 下会隐藏窗口最长 120 秒），确认积分到账后自动关闭进程并立即清理临时凭证文件（隔离目录位于用户私有数据目录，目录权限 `0700`、凭证文件权限 `0600`）。
- **三种登录方式**
  1. **从本机 JoyClaw 客户端导入（推荐）**：跨平台自动扫描 Windows / macOS / Linux 的 JoyClaw 状态目录，读取 `apiKey` 与 `ptKey`。
  2. **粘贴 `ptKey` 登录**：无需装客户端即可自动换取 `Bearer` API Key，并支持实时查积分。
  3. **粘贴 JoyClaw API Key**：纯 API Key 接入（可选填 `ptKey` 以显示实时积分）。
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

## 开发与测试

```bash
npm test
```

## License

[GNU AGPL-3.0](./LICENSE) — 个人与开源项目可免费使用；任何修改、二次分发或对外提供网络/商业服务须按 AGPL-3.0 开源全部源码。如需闭源商业授权，请联系作者。
