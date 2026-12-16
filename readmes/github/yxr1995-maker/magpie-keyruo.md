# magpie-keyruo

面向 [Magpie](https://usemagpie.ai/) 与 OpenCode 的 **KEY RUO (`keyruo.com`)** 提供商插件，支持持久化浏览器登录、**自动为每个可用分组创建与路由 API Key**、手动签到与每日自动签到。

## 功能特性

- **持久化浏览器一键登录**：自动启动独立浏览器窗口打开 `https://keyruo.com/keys`（支持 LinuxDo OAuth 一键登录与邮箱密码登录），登录态持久化保存在 `~/.config/magpie/keyruo-browser-profile`；同时提供本地回环授权页，兼容 Safari / Firefox 或远程无头环境粘贴凭证登录。
- **每个可用分组自动创建并路由专属 API Key**：
  - 自动读取 `/api/v1/groups/available`，为账号下**每一个可用分组**自动补齐一把 `magpie-<分组名>` 密钥（无订阅权限的受限分组会自动跳过，不影响其余分组）；已登录账号也可直接在用量卡片点击 **「补齐各分组密钥」** 或在供应商编辑页点击 **「重新获取模型」** 一键补齐。
  - 按分组所属平台自动匹配原生协议（OpenAI / DeepSeek / Composite → Chat Completions、Claude → Anthropic `/v1/messages`、Gemini → `/v1beta`、Antigravity → `/antigravity/v1` & `/antigravity/v1beta`、Grok → `/v1/responses`）。
  - 多个分组包含同名模型时，默认优先选用低倍率（`rate_multiplier`）分组并在 `429/5xx` 时跨分组自动故障切换；也可在供应商设置页打开 **「同时列出带 @分组 后缀的模型别名」** 手动锁定指定分组。
- **「高级 → 签到」定时签到 + 内置每日自动签到兜底**：
  - 原生对接 Magpie **供应商页 → 点开 `KEY RUO (keyruo.com)` → 展开底部「高级（Advanced）」→「路由 → 签到（Check in）」** 开关（支持配置每日签到时间、单账号开关与立即签到）。
  - 同时在供应商编辑页提供 **「插件选项（Plugin options）」** 开关，内置北京日每日自动签到兜底，并在用量卡片提供 **立即签到**、**补齐各分组密钥**、**开启 / 暂停自动签到**、**管理密钥 (`/keys`)** 按钮。
- **并发安全的 Token 自动续期与双余额监控**：接入 `client.auth.lock` 跨进程续期锁，实时展示主账户余额与专属余额（`dedicated_balance`）。

## 安装与更新

```bash
# 安装
magpie plugin add github:yxr1995-maker/magpie-keyruo

# 更新到最新版
magpie plugin update
```

## 在「高级」中开启每日签到与补齐分组 Key

1. **补齐所有分组的 API Key**：
   - 更新插件后，在 **用量（Usage）** 页面的 KEY RUO 卡片点击 **「补齐各分组密钥」**（或在 **供应商 → KEY RUO** 编辑页点击 **「重新获取模型」**），插件即会自动为所有未建 Key 的可用分组各创建一把 `magpie-<分组名>` 密钥并拉取全部分组模型。
2. **在设置页「高级」中打开每日定时签到**：
   - 在最新版 Magpie 中，每日签到开关已迁入该供应商自身的设置弹窗：打开 **供应商（Providers） → 点击 `KEY RUO (keyruo.com)` → 展开底部「高级（Advanced）」 → 在「路由」下找到「签到（Check in）」**，将 **`KEY RUO (keyruo.com) · 每日签到`** 切为 **开（On）** 即可设置每日定时签到时间。
   - *注：若首次刚登录自动弹出的编辑框里还未刷新出「高级 → 签到」行，先点一下左侧全局「设置」切回「供应商」再点开 KEY RUO（或重启一次插件），即可正常显示；另外请确保没有手动创建过 ID 同为 `keyruo` 的旧自定义中转站。*

## 可选环境变量

- `MAGPIE_BROWSER_PATH`：指定 Chrome / Edge / Brave / Arc / Helium / Chromium 可执行文件路径。
- `MAGPIE_KEYRUO_PROFILE_DIR`：自定义持久化浏览器 Profile 目录（默认 `~/.config/magpie/keyruo-browser-profile`）。

## 开发与测试

```bash
npm test
```

## 开源协议

MIT
