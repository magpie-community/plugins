# 百度搭子Dumate (`magpie-dumate-auth`)

OpenCode 与 [Magpie](https://usemagpie.ai/docs/zh/start) 的 **百度搭子Dumate**（`console.bce.baidu.com` / `dumate.cn`）个人积分供应商插件。重点解决原版浏览器登录后**无法自动获取 Cookie 必须手动 F12 复制**，以及**第二个账号登录不完善 / 桌面端切换后串号**的问题。

> 非官方社区集成项目，与百度及 Magpie 官方无隶属关系；调用消耗百度搭子账号个人积分。

---

## 核心改进

- **浏览器自动抓 Cookie 登录（零 Playwright 依赖）**：
  - 主登录方式通过零依赖原生 WebSocket CDP 拉起本机 Edge / Chrome / Chromium（Windows 优先匹配系统默认浏览器内核）。
  - 用户扫码或输入账号完成百度登录后，插件自动采集完整 Cookie（含 `httpOnly` 的 `BDUSS`、`bce-sessionid`、`bce-user-info`），校验 `/api/dumate/user/info` 后自动关闭窗口并完成登录，**无需按 F12 手动复制 Cookie**。
- **彻底完善多账号 / 第二个账号支持**：
  - **临时隔离环境**：每次自动浏览器登录都在临时 `--user-data-dir` 中启动并在结束后立即销毁，添加第二个账号时绝不会沿用第一个账号的百度登录态。
  - **`uid` 严格隔离**：所有登录方式（浏览器 / 桌面端 / 手动粘贴）均写入稳定 `uid`（`bceAccountId`），同名账号不互相覆盖，同一账号重登可精准更新。
  - **桌面端多账号识别与防串号刷新**：支持读取 `qianfan-desktop-app/auth.json` 中 `accountProfiles[]` 全部个人版账号（多账号时弹窗单选导入）；`auth.refresh` 严格比对 `uid` / `profileId`，桌面端切换了账号也绝不会把账号 B 的 Cookie 覆写到账号 A。
  - **默认浏览器清会话切换**：备用默认浏览器方式在检测到已有账号时自动打开 `/oauth/start` 引导清除百度 Passport 与百度云控制台旧会话；且支持留空自动扫描 Firefox / macOS / Linux 可解密 Cookie 库，或直接粘贴 Cookie-Editor JSON。
- **OpenCode 2.x 与 Magpie 双重兼容**：拆出标准 [opencode.mjs](opencode.mjs)（`main`）与 [`opencode2.mjs`](opencode2.mjs)（`exports["."]`），同时满足 OpenCode 1.x/2.x 与 Magpie 插件规范。

---

## 名字与包信息

- **Magpie 显示名称**：`百度搭子Dumate`（`package.json` `magpie.name`，`18` 字节，满足 ≤80 字节限制；同步作 `provider.dumate.name`）。
- **包名与 GitHub 仓库名**：`magpie-dumate-auth`。
- **Provider ID**：`dumate`（模型入口格式 `dumate/<模型ID>`）。

---

## 登录方式（四选一）

| 方式 | 适用场景 | 说明 |
| --- | --- | --- |
| **百度账号浏览器登录（自动获取 Cookie，隔离窗口不串号）** | **推荐**：首次登录与添加第二个账号 | 打开干净隔离的 Edge/Chrome 登录页，完成登录自动捕获含 `httpOnly` 的全部 Cookie 并自动完成接入 |
| **百度账号（系统默认浏览器 / 切换第二个账号先清旧会话）** | 无 Chromium 内核或使用 Firefox / 默认浏览器 | 已有账号时先打开 `/oauth/start` 清除百度会话；支持留空自动找回 Firefox/macOS/Linux Cookie，或粘贴请求头/JSON |
| **百度搭子桌面端登录态（自动识别多账号 / 只读 auth.json）** | 本机已安装百度搭子桌面端 | 只读解密 `qianfan-desktop-app/auth.json`；存在多个账号时弹出选择页按需导入，不破坏已有账号 |
| **手动粘贴 Cookie / JSON 字符串** | 跨机器/手动管理 Cookie | 支持 `Cookie: name=val; ...` 请求头原文或 Cookie-Editor 导出的 JSON 数组（自动过滤过期与非百度域条目） |

---

## 模型目录、上下文与 V4.1 推理档位

插件优先从当前激活桌面账号的 `qianfan_desk_xdg/<bceAccountId>/config/opencode/opencode.json` 提取纯模型元数据（**绝不导入密钥、本地代理或指令**），并保存到配置目录 `magpie-dumate-auth/models.snapshot.json`（兼容只读回退旧版 `dumate-rance/models.snapshot.json` 与内置 `models.default.json`）。

- 内置 `22` 个主流对话模型元数据快照（含 1M 上下文模型 `deepseek-v41-flash`、`deepseek-v4-pro` 等）。
- **V4.1 推理映射**：前台统一暴露 `none` / `low` / `high` / `max`；对 `deepseek-v41-flash` 自动映射为百度网关支持的 `thinking` / `enable_thinking` 与 `reasoning_effort`（`low → high`，`none` 显式关闭推理）。
- 网关请求严格限定 `https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions` 且禁用重定向（`redirect: "error"`），不会将凭证发往任何第三方地址。

---

## 余额与每日签到

- **积分用量 (`auth.usage`)**：读取 `/api/dumate/points/quota_overview` 与 `loginBonusInfo`，展示剩余积分、已用进度及最近到期资源包的 `runsOutAt` / `runsOut`。
- **每日签到 (`auth.checkin`)**：自动识别当日是否已签到；未签时携带 `csrftoken` 调用 `POST /api/dumate/points/loginBonus` 并按账本增量计算本次领取积分数。

---

## 安装

### Magpie

通过命令直接安装：

```bash
magpie plugin add github:makise2060/magpie-dumate-auth
```

或在 Magpie 配置目录 `plugins.json` 中添加：

```json
{
  "plugins": [
    { "spec": "github:makise2060/magpie-dumate-auth" }
  ]
}
```

### OpenCode

在 `opencode.json` 的 `plugin` 数组中添加：

```json
{
  "plugin": ["github:makise2060/magpie-dumate-auth"]
}
```

---

## 桌面端数据路径与环境变量

| 系统 | 默认数据目录 |
| --- | --- |
| Windows | `%APPDATA%\qianfan-desktop-app\` |
| macOS | `~/Library/Application Support/qianfan-desktop-app/` |
| Linux | `$XDG_CONFIG_HOME/qianfan-desktop-app/`（或 `~/.config/qianfan-desktop-app/`） |

可选环境变量：
- `DUMATE_USER_DATA_DIR`：覆盖桌面端数据目录
- `DUMATE_OPENCODE_CONFIG`：指定模型目录配置文件绝对路径
- `DUMATE_NO_BROWSER=1`：禁止启动自动捕获浏览器（常用于测试）

---

## 开发与测试

Node.js >= 20 或 Bun，零第三方运行时依赖：

```bash
npm test
```

Windows 受限沙箱环境下关闭测试隔离运行：

```powershell
node --test --test-isolation=none test/*.test.mjs
```

---

## 致谢与许可证

- [makise2060](https://github.com/makise2060)：重构浏览器零依赖 CDP 自动抓 Cookie 登录、多账号 `uid` 隔离、默认浏览器清会话切换、桌面多账号选择与防串号刷新、OpenCode 2.x 适配。
- [RanceLee233](https://github.com/RanceLee233)：原 `dumate-rance` 跨平台路径、模型发现与持久快照、V4.1 推理映射与测试套件。
- [R227BOUT](https://github.com/R227BOUT)：原 `magpie-dumate` 实现。
- [magpie-community/plugins](https://github.com/magpie-community/plugins)：`opencode2.mjs` 通用适配层。

详细声明见 [`NOTICE.md`](NOTICE.md)，本项目基于 [MIT License](LICENSE) 开源。
