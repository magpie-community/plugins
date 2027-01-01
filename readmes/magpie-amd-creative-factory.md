# magpie-amd-creative-factory

[Magpie](https://usemagpie.ai) 插件：把 **AMD Creative Factory**（<https://creative.oneclickamd.ai>）接进 Magpie，
支持**粘贴网页会话 Cookie**、**每日自动签到领积分**，并在供应商卡片上显示**积分余额**。

## 功能

- **粘贴 Cookie（可自动签到）**：用你平时的浏览器正常登录站点，把 Cookie 头粘进 Magpie；Cookie 保存到 Magpie 的 `plugin-auth.json`，之后每日自动签到。
- **自动签到**：实现 Magpie 的 `auth.checkin` 钩子——每个北京时间自然日由 Magpie 调用一次 `POST /api/checkin`，领取每日签到积分（连续 7 天共 +20 积分）。
- **积分余额**：实现 `auth.usage` 钩子——读取 `GET /v1/account/credits`，在账号卡片显示可用积分与冻结积分。
- **个人 API Key（可选，仅查余额）**：签到接口只认网页会话，用 API Key 签到时插件会明确提示改粘 Cookie。

## 安装与登录

```
magpie plugin add github:meazeve/magpie-amd-creative-factory
# 或本地目录：magpie plugin add ./magpie-amd-creative-factory
magpie plugin login amd-creative-factory
```

选 `粘贴 Cookie（可自动签到）或个人 API Key（仅积分余额）`，按下面取 Cookie：

1. 用你平时的 Chrome/Edge 打开 <https://creative.oneclickamd.ai>（确保已登录），按 **F12** 打开开发者工具；
2. 切到 **Network（网络）**，刷新页面，点任意一条发往 `creative.oneclickamd.ai` 的请求；
3. 在 **Headers → Request Headers** 里找到 `Cookie:` 一整行，复制冒号后的全部内容；
4. 粘贴进 Magpie 的登录输入框并确认。含 `h3gw_session` 等站点会话条目即可。

> 签到开关在 Magpie 设置 → 插件签到（`pluginCheckins`）里，需为 `amd-creative-factory` 打开。

## 为什么签到必须用网页会话 Cookie

实测（2027-01-01）：

| 接口 | 个人 API Key（Bearer） | 网页会话 Cookie |
| --- | --- | --- |
| `GET /v1/models`、`GET /v1/account/credits` | ✅ | ✅ |
| `GET /api/auth/me` | ✅ | ✅ |
| `POST /api/checkin` | ❌ 403 `{"message":"需要网页登录"}` | ✅ |

站点本身没有验证码，签到就是一次带会话 Cookie 的 `POST /api/checkin`。

## 工作方式

- 签到：`POST /api/checkin`，按返回映射成 Magpie 的结果：`200` → 已领取（带积分/连续天数），`409` → 今天已签，`403 account_too_new / account_inactive` → 无资格，`401` → 登录过期需重新登录。
- 余额：`GET /v1/account/credits`。
- 登录入口 `/api/oauth/login` → `developer.amd.com.cn` 授权 → 回调写入会话 Cookie；这一步 ADP 的人机验证依赖真实浏览器环境，所以本插件不代劳，直接复用你在真实浏览器里已经通过的会话。

## 为什么不做「自动弹出浏览器登录」

0.2.0 之前曾实现过两种自动搬运：一次性干净 profile 的专用窗口，以及复用日常 profile 的读取。实测都不可用：

1. **行为验证码验的是会话环境，不只是拖动轨迹**。专用窗口必须挂 CDP 调试管道（`--remote-debugging-pipe`）才能读回 Cookie，且 profile 是全新的、没有历史信任分；SDK 在第一层就把这次会话标成自动化/高风险，即使真人手拖滑块，提交验签时仍判「验证失败」。
2. **Chrome 136+ 限制对默认 profile 开远程调试**。在 Chrome 159 上，用日常 profile 启动调试管道直接握手失败，连读 Cookie 这一步都到不了。

与其跟风控硬碰，不如复用你已经在真实浏览器里通过验证的 Cookie。0.3.0 起移除全部浏览器登录选项，只保留手动粘贴；插件不再启动浏览器、不再使用 CDP、不产生任何本地端口监听。

## 已知限制

- 网页会话 Cookie 过期后需要重新执行 `magpie plugin login amd-creative-factory` 并粘贴新 Cookie；插件不会静默刷新 ADP 会话。
- 插件依赖站点当前的接口；站点改版后签到/余额接口可能失效，需要更新插件。
- 该插件不注册任何聊天模型，只提供登录、签到与积分卡片。

## 开发与测试

```
node --test
```

环境要求：Node.js 22+；不再依赖本机安装 Chrome / Edge。

## 许可

MIT

## 安全说明

- 插件不启动浏览器、不读取浏览器 Cookie 存储、不监听任何本地端口；凭据完全由你从自己的浏览器复制并决定何时粘贴。
- Cookie 明文存于 `~/.config/magpie/plugin-auth.json`（Windows：`%USERPROFILE%\.config\magpie\plugin-auth.json`），受 Windows 用户级 ACL 保护，与 `.npmrc` 里的 npm token 同一保护级别。
- 会话 Cookie 等同完整账号权限（站点不提供受限 token）。想作废已存 Cookie：到网站上「退出所有会话」，服务器端失效比删本地文件彻底。请勿把 `plugin-auth.json` 内容或复制的 Cookie 头发给任何人（包括 AI 助手）。
