# magpie-aivoicestudio

[magpie](https://usemagpie.ai/) 的供应商插件：把云端 **AI Voice Studio**（[aivoicestudio.app](https://aivoicestudio.app/)）接进 magpie —— 粘贴网页会话 Cookie、每日自动签到领积分、积分余额卡片。

> 注意：这里说的是云端站点 aivoicestudio.app（Google 账号、积分制）。开源本地版 [voicestudio.sh](https://voicestudio.sh/) 是另一个东西：无账号、无积分、不需要本插件。

## 它能做什么

- **粘贴 Cookie（可自动签到）**：在已登录 `aivoicestudio.app` 的浏览器里复制 Cookie 头粘进 magpie；Cookie 存进 `~/.config/magpie/plugin-auth.json`（`access` 字段）。
- **每日自动签到**：magpie 每个北京日调用 `POST https://aivoicestudio.app/api/check-in`，结果写进 `plugin-checkin.json` 显示在账号卡片上。
- **积分余额**：`GET https://aivoicestudio.app/api/credits`，卡片显示「N 积分可用」。
- **不注册任何聊天模型**：这个站点是 TTS / 声音克隆 / 转写工具，没有 OpenAI 兼容的 chat 接口，所以在 magpie 里只作为「账号 + 签到 + 余额」供应商出现。

## 安装与登录

```bash
# 从 npm
magpie plugin add magpie-aivoicestudio

# 或从 GitHub
magpie plugin add github:meazeve/magpie-aivoicestudio

# 或在仓库目录本地加载
magpie plugin add ./magpie-aivoicestudio

magpie plugin login aivoicestudio
```

选 `粘贴 Cookie（从已登录的浏览器复制 Cookie 头，可自动签到）`，按下面取 Cookie：

1. 用你平时的浏览器打开 <https://aivoicestudio.app>（确保已用 Google 登录）；
2. 按 **F12** → **Network（网络）** → 刷新页面 → 点任意一条发往 `aivoicestudio.app` 的请求；
3. 在 **Headers → Request Headers** 里复制 `Cookie:` 一整行冒号后的内容；
4. 粘贴进 Magpie 的登录输入框并确认。至少要包含 `__Secure-better-auth.session_token=...`。

也可以在 **Application → Cookies** 里只复制该条目的值，拼成 `__Secure-better-auth.session_token=<值>`。

## 为什么不做「自动弹出浏览器登录」

0.2.0 之前曾实现过专用浏览器窗口和日常 profile 读取两种自动搬运，实测都不可用：

1. **行为验证码验的是会话环境，不只是拖动轨迹**。专用窗口必须挂 CDP 调试管道（`--remote-debugging-pipe`）才能读回 Cookie，且 profile 全新、没有历史信任分；SDK 在第一层就把这次会话标成自动化/高风险，即使真人手拖滑块，提交验签时仍判失败。
2. **Chrome 136+ 限制对默认 profile 开远程调试**。在 Chrome 159 上，用日常 profile 启动调试管道直接握手失败。

本站点没有公开 OAuth 回调或受限 API Key，唯一凭据就是网页会话 Cookie。0.3.0 起移除全部浏览器登录选项，只保留手动粘贴；插件不再启动浏览器、不再使用 CDP、不产生任何本地端口监听。

## 签到规则（站点 FAQ）

- 连续签到第 1~7 天分别送 2、2、4、2、2、2、6 积分，共 20 积分；断签从第 1 天重算。
- 签到积分 30 天内有效。
- 首次 Google 登录另送 20 积分（365 天有效），与本插件无关。

## 登录信息存在哪

| 内容 | 位置 |
| --- | --- |
| 网页会话 Cookie | `~/.config/magpie/plugin-auth.json`（key 为 `aivoicestudio` 或 `aivoicestudio#xxxx` 的 `access` 字段；Windows 为 `%USERPROFILE%\.config\magpie\plugin-auth.json`） |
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

单元测试覆盖签到/积分响应映射；集成测试起一个本地假站点（`MAGPIE_AVS_BASE`）走通签到、余额、Cookie 鉴权整条链路。环境要求：Node.js 22+；不再依赖本机安装 Chrome / Edge。

## 发布与被发现

- 仓库地址：`https://github.com/meazeve/magpie-aivoicestudio`（公开），给仓库打上 GitHub topic **`magpie-plugin`**，magpie 的 Plugins 页几分钟内就会自动列出它，不需要向 `magpie-community/plugins` 提 PR（该仓库只收维护者自己的插件）。
- npm：`npm login` 后在本目录 `npm publish --access public`，包名 `magpie-aivoicestudio` 即可用 `magpie plugin add magpie-aivoicestudio` 安装。
- `package.json` 里的 `keywords`（`magpie-plugin`、`magpie-provider`）与 `magpie.name` / `magpie.summary` 决定搜索结果和插件卡片上的名字与说明。

## 许可

MIT

## 安全说明

- 插件不启动浏览器、不读取浏览器 Cookie 存储、不监听任何本地端口；凭据完全由你从自己的浏览器复制并决定何时粘贴。
- Cookie 明文存于 `~/.config/magpie/plugin-auth.json`（Windows：`%USERPROFILE%\.config\magpie\plugin-auth.json`），受 Windows 用户级 ACL 保护，与 `.npmrc` 里的 npm token 同一保护级别。
- 会话 Cookie 等同完整账号权限（站点不提供受限 token）。想作废已存 Cookie：到网站上「退出所有会话」，服务器端失效比删本地文件彻底。请勿把 `plugin-auth.json` 内容或复制的 Cookie 头发给任何人（包括 AI 助手）。
