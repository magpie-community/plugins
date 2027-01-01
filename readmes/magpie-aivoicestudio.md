# magpie-aivoicestudio

[magpie](https://usemagpie.ai/) 的供应商插件：把云端 **AI Voice Studio**（[aivoicestudio.app](https://aivoicestudio.app/)）接进 magpie —— 浏览器登录、每日自动签到领积分、积分余额卡片。

> 注意：这里说的是云端站点 aivoicestudio.app（Google 账号、积分制）。开源本地版 [voicestudio.sh](https://voicestudio.sh/) 是另一个东西：无账号、无积分、不需要本插件。

## 它能做什么

- **登录**：打开一个专用的 Chrome/Edge 窗口（独立 profile，不动你日常浏览器），点窗口里的「Sign in with Google」登录；登录完成后窗口自动关闭，Cookie 存进 `~/.config/magpie/plugin-auth.json`（`access` 字段）。
- **每日自动签到**：magpie 每个北京日调用 `POST https://aivoicestudio.app/api/check-in`，结果写进 `plugin-checkin.json` 显示在账号卡片上。
- **积分余额**：`GET https://aivoicestudio.app/api/credits`，卡片显示「N 积分可用」。
- **不注册任何聊天模型**：这个站点是 TTS / 声音克隆 / 转写工具，没有 OpenAI 兼容的 chat 接口，所以在 magpie 里只作为「账号 + 签到 + 余额」供应商出现。

## 安装

```bash
# 从 npm
magpie plugin add magpie-aivoicestudio

# 或从 GitHub
magpie plugin add github:meazeve/magpie-aivoicestudio

# 或在仓库目录本地加载
magpie plugin add ./magpie-aivoicestudio
```

然后在 magpie 的插件页 / 供应商里找到 **AI Voice Studio**，选择「浏览器登录」并完成 Google 登录。

## 登录

```bash
magpie plugin login aivoicestudio
```

选 `1. 浏览器登录（Google 账号，自动签到 + 积分余额）`，在弹出的专用窗口里点「Sign in with Google」并完成登录。窗口会自动关闭并把 Cookie 存进 `plugin-auth.json`。

如果窗口登录不方便，也可以选 `2. 粘贴 Cookie`：在已登录 `aivoicestudio.app` 的浏览器开发者工具（Network 或 Application → Cookies）里复制 Cookie 头（至少包含名字里带 `session` 的那一条，形如 `__Secure-better-auth.session_token=...`），粘贴进去即可。

登录窗口的等待时间默认 5 分钟，可用环境变量 `MAGPIE_AVS_LOGIN_TIMEOUT_MS` 调大（magpie 自身上限约 10 分钟）。想用别的浏览器可设置 `MAGPIE_AVS_BROWSER` 指向浏览器可执行文件（默认 Chrome → Edge → Chromium → Brave）。

## 签到规则（站点 FAQ）

- 连续签到第 1~7 天分别送 2、2、4、2、2、2、6 积分，共 20 积分；断签从第 1 天重算。
- 签到积分 30 天内有效。
- 首次 Google 登录另送 20 积分（365 天有效），与本插件无关。

## 登录信息存在哪

| 内容 | 位置 |
| --- | --- |
| 网页会话 Cookie | `~/.config/magpie/plugin-auth.json`（key 为 `aivoicestudio` 或 `aivoicestudio#xxxx` 的 `access` 字段） |
| 专用浏览器 profile | `~/.config/magpie/aivoicestudio-browser/` |
| 每日签到结果 | `~/.config/magpie/plugin-checkin.json` |

## 已知限制

- 签到只认网页会话 Cookie，站点没有给 API Key 开放签到接口。
- 会话 Cookie 过期或被站点注销后，需要重新登录（magpie 会在接口返回 Unauthorized 时标记「需要重新登录」）。
- 站点改版（接口路径、响应结构变化）可能导致签到失效，需要更新插件。
- 这是非官方插件，站点随时可能调整签到活动或接口；插件不绕过任何验证码。

## 开发与测试

```bash
node --test
```

单元测试覆盖签到/积分响应映射；集成测试起一个本地假站点（`MAGPIE_AVS_BASE`）走通签到、余额、Cookie 鉴权整条链路。

## 发布与被发现

- 仓库地址：`https://github.com/meazeve/magpie-aivoicestudio`（公开），给仓库打上 GitHub topic **`magpie-plugin`**，magpie 的 Plugins 页几分钟内就会自动列出它，不需要向 `magpie-community/plugins` 提 PR（该仓库只收维护者自己的插件）。
- npm：`npm login` 后在本目录 `npm publish --access public`，包名 `magpie-aivoicestudio` 即可用 `magpie plugin add magpie-aivoicestudio` 安装。
- `package.json` 里的 `keywords`（`magpie-plugin`、`magpie-provider`）与 `magpie.name` / `magpie.summary` 决定搜索结果和插件卡片上的名字与说明。

## 许可

MIT
