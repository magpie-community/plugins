# magpie-amd-creative-factory

[Magpie](https://usemagpie.ai) 插件：把 **AMD Creative Factory**（<https://creative.oneclickamd.ai>）接进 Magpie，
支持**浏览器登录**、**每日自动签到领积分**，并在供应商卡片上显示**积分余额**。

## 功能

- **浏览器登录**：打开一个专用 Chrome/Edge 窗口（独立 profile，不碰你日常浏览器），用 AMD AI 开发者账号（ADP）登录并同意授权；登录完成后窗口自动关闭，网页会话 Cookie 保存到 Magpie 的 `plugin-auth.json`。
- **自动签到**：实现 Magpie 的 `auth.checkin` 钩子——每个北京时间自然日由 Magpie 调用一次 `POST /api/checkin`，领取每日签到积分（连续 7 天共 +20 积分）。
- **积分余额**：实现 `auth.usage` 钩子——读取 `GET /v1/account/credits`，在账号卡片显示可用积分与冻结积分。
- **个人 API Key 登录（可选）**：只够查余额；签到接口只认网页会话，用 API Key 签到时插件会明确提示改走浏览器登录。

## 安装

```
magpie plugin add github:meazeve/magpie-amd-creative-factory
```

或本地开发目录：

```
magpie plugin add ./magpie-amd-creative-factory
```

安装后：

```
magpie plugin login amd-creative-factory
```

在提示里选 `1. 浏览器登录`。弹出的窗口里完成 AMD AI 开发者账号登录并同意授权即可，之后 Magpie 会在每个北京时间自然日自动签到。

> 签到开关在 Magpie 设置 → 插件签到（`pluginCheckins`）里，需为 `amd-creative-factory` 打开。

## 为什么签到必须用浏览器登录？

实测（2027-01-01）：

| 接口 | 个人 API Key（Bearer） | 网页会话 Cookie |
| --- | --- | --- |
| `GET /v1/models`、`GET /v1/account/credits` | ✅ | ✅ |
| `GET /api/auth/me` | ✅ | ✅ |
| `POST /api/checkin` | ❌ 403 `{"message":"需要网页登录"}` | ✅ |

站点本身没有验证码，签到就是一次带会话 Cookie 的 `POST /api/checkin`。

## 工作方式

- 登录：`/api/oauth/login` → `developer.amd.com.cn` 同意授权 → 回调写入会话 Cookie。插件用 CDP（`--remote-debugging-port=0`，独立 `--user-data-dir`）读取该 Cookie，并用 `/api/auth/me` 验证登录成功后才保存。
- 签到：`POST /api/checkin`，按返回映射成 Magpie 的结果：`200` → 已领取（带积分/连续天数），`409` → 今天已签，`403 account_too_new / account_inactive` → 无资格，`401` → 登录过期需重新登录。
- 余额：`GET /v1/account/credits`。

专用浏览器 profile 保存在 `<magpie 配置目录>/creative-factory-browser`（Windows 为 `%APPDATA%\magpie\creative-factory-browser`），方便下次登录复用会话；不想保留可删除。

## 已知限制

- 网页会话 Cookie 过期后需要重新执行 `magpie plugin login amd-creative-factory`；插件不会静默刷新 ADP 会话。
- 插件依赖站点当前的接口；站点改版后签到/余额接口可能失效，需要更新插件。
- 该插件不注册任何聊天模型，只提供登录、签到与积分卡片。

## 开发与测试

```
node --test
```

环境要求：Node.js 22+（或 Bun），本机装有 Chrome / Edge / Chromium 之一。

## 许可

MIT
