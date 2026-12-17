# magpie-emrank-plugin (EMRank Magpie 插件)

适用于 [Magpie](https://usemagpie.ai/docs/plugins) 与 OpenCode 的 [EMRank](https://emrank.tech/) Provider 插件，支持 **浏览器一键登录（含 LinuxDo OAuth）**、**自动提取/创建 API Key**、**Embedding / Reranker / Decision 模型同步**、**Token 余额查询** 与 **每日自动签到**。

## 功能特性

- **三种登录方式**：
  1. **浏览器登录 EMRank（推荐）**：点击后以无调试端口的普通浏览器模式弹出独立 Chromium 窗口（支持 Chrome / Edge / Brave / Chromium / Vivaldi / Arc），避免触发 `navigator.webdriver` 导致 LinuxDo 的 Cloudflare 人机验证无限循环。支持 **LinuxDo 授权登录** 或 **账号密码登录**；登录成功后窗口自动关闭并在后台校验会话、读取现有可用 API Key（若无则创建 `magpie-auto` 密钥），解锁余额看板与每日自动签到。
  2. **粘贴 Session Cookie**：适合无桌面浏览器的服务器 / Docker 环境，或当前网络/IP 下 Cloudflare 验证持续阻拦时，从日常默认浏览器登录后按 F12 复制 `__Host-gateway_session` 即可同样支持自动取 Key、查额度与签到。
  3. **仅使用 API Key**：仅填写 EMRank API Key，支持调用 `/v1/models`、`/v1/embeddings`、`/v1/rerank`、`/v1/decisions`。
- **每日自动签到（`auth.checkin`）**：
  - 自动查询 `GET /api/account/check-ins` 状态（`ready` / `already_claimed` / `before_open`），可签到时自动携带 `X-Gateway-CSRF: 1` 调用 `POST /api/account/check-ins` 领取每日 Token 奖励。
  - 在 Magpie 的 Usage 卡片上提供「立即签到」快捷按钮（`auth.action`）。
- **Token 余额看板与过期提醒（`auth.usage`）**：
  - 调用 `GET /api/account` 获取原子 Token 余额，按 `1 M Token = 1,000,000 Tokens` 格式化展示；当会话过期时自动标记 `signIn: "expired"` 提醒重新登录。
- **非对话模型精准分类（`provider.models`）**：
  - 优先拉取控制台完整目录 `GET /api/catalog/models?page=0`（包含计费倍率 `rate`、向量维度标签 `tag`、上下文长度与图片输入能力），降级时回退到 `GET /v1/models`。
  - 自动为 `embedding` / `reranker` 模型声明 `capabilities.output.text = false`（不污染对话模型列表），为 `decision` 模型声明 `decides: true` 并将 `/systemone` 自动路由至 `/v1/decisions`。

## 安装与使用

### 1. 安装到 Magpie

通过 GitHub 仓库直接安装：

```bash
magpie plugin add github:yxr1995-maker/magpie-emrank-plugin
```

或使用本地目录安装（更新代码后在 Magpie 插件页关闭再开启即可热重载）：

```bash
magpie plugin add ./magpie-emrank-plugin
```

### 2. 登录 EMRank

在 Magpie 界面点击 **EMRank** → 选择 **「浏览器登录 EMRank（推荐：持久化记住 LinuxDo 登录态、自动取 Key 与签到）」**，在弹出的窗口中按提示完成 Cloudflare 人机验证并用 LinuxDo 或账号密码登录即可，无需手动复制粘贴任何密钥或 Cookie。

若遇以下情况：
- 在 macOS 上手动关闭登录窗口但后台未立即结束，可按 `Cmd+Q` 完全退出该窗口；
- 若当前网络/IP 环境导致 Cloudflare 验证持续要求重试，可关闭窗口并改用 **「粘贴 Session Cookie」**（在日常已登录 LinuxDo 的默认浏览器中打开 `https://emrank.tech` 并复制 `__Host-gateway_session`）。

若自定义了便携版浏览器路径，可通过插件选项指定：

```bash
magpie plugin options magpie-emrank-plugin '{"browser": "/Applications/Google Chrome.app"}'
```

### 3. 开启每日自动签到

在 Magpie 中打开 **Settings → Usage → Plugins**，开启 `EMRank` 的每日签到开关。

## 一键开源发布到 GitHub

项目内置了 `publish-github.sh` 脚本（支持自动初始化 Git、调用 `gh` 登录并创建公开仓库及标签）：

```bash
bash ./publish-github.sh
```

## 运行单元测试

```bash
node --test test/emrank.test.mjs
# 或
bun test
```

## License

[MIT](./LICENSE)
