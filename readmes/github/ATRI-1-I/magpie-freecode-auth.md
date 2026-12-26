# magpie-freecode-auth

[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-blue.svg)](./LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Plugin-purple.svg)](https://usemagpie.ai)

把 **freecode（`freecode.sh`）的免费模型**接进 [magpie](https://usemagpie.ai) 和 [OpenCode](https://opencode.ai)：浏览器点一下登录，之后就不用管了。

**不需要装 freecode 桌面端，也不需要它在后台跑。**

<sub>Unofficial provider plugin for freecode.sh — browser sign-in, no desktop app required.</sub>

## 能做什么

- **免费模型直接用**：登录后 freecode 给你的免费额度，在 magpie / OpenCode 里当成普通 provider 用。
- **不用装桌面端**：请求形态跟官方客户端一致（DPoP 绑定 token + 机器指纹），所以不依赖它那个客户端。
- **登录一次，自动续期**：access token 到期前自动续，refresh token 轮换后自动写回，断了会自己恢复。
- **多账号并存**：每个账号独立登录、独立额度、独立并发；一个账号 401 或额度用完，不影响其他账号。
- **自动排队**：同一个账号的并发请求在本地排队 + 失败退避重试，不会去撞 freecode 的并发上限。
- **模型跟着额度走**：账号能免费用哪些模型（`/api/workspace/funded-models`）就上哪些，区服不可用的会在模型上标出来。

## 模型

2026-12 国内网络下可用：

| 模型 | 说明 | 上下文 / 输出 |
|---|---|---|
| `freecode/free` | DeepSeek 4.1 Flash 12-14 | 200K / 32K |
| `freecode/muse-ember` | Muse Ember 1.1 · 需海外网络 | 200K / 32K |
| `freecode/gemini-neon` | Gemini Helium · 需海外网络 | 200K / 32K |

`muse-ember`、`gemini-neon` freecode 也给免费额度，但在部分区服调用会返回 `403`。模型照常列出并标注「需海外网络」，不代表你没额度。

## 安装

```sh
magpie plugin add github:<你的GitHub用户名>/magpie-freecode-auth
magpie plugin login freecode
magpie provider test freecode
```

还没发 npm，所以用 `github:` 装；也可以直接给文件夹：`magpie plugin add ./magpie-freecode-auth`。

也可以从 **Plugins → Discover → Unofficial** 里找到（仓库带 `magpie-plugin` topic）。

自建反代 / 测试环境想换服务地址：

```sh
magpie plugin options magpie-freecode-auth '{"api":"https://api.example","auth":"https://auth.example"}'
```

## 登录

两个方式，任选其一：

**① 浏览器登录（推荐，跨平台）**

```sh
magpie plugin login freecode
```

浏览器会打开 freecode 的授权页，点批准，插件在后台自己完成，不用回来粘贴任何东西。

**② 导入桌面端的登录（仅 Windows）**

桌面端登录过一次的话，可以直接复用它的会话，不用再走一遍网页授权。注意：这会让桌面端那个会话失效，桌面端得重新登录一次。

多账号请一律用方式 ①，一个账号登录一次。

## 多账号

每个账号走一次浏览器登录，magpie 会存成独立账号。切换账号前先在浏览器里退出当前 freecode 登录，避免网页沿用旧会话。

```sh
magpie plugin login freecode   # 再登一个账号
```

默认按额度优先路由。想让消息分摊到各账号：

```sh
magpie provider set freecode routing=usage   # 额度优先
magpie provider set freecode routing=rotate  # 每条消息轮换
```

## 查用量

```sh
magpie quota freecode
# freecode · 今日免费额度 0% ↻22h  restart tomorrow 20:56
```

读的就是桌面端 Usage 页那条「今日免费额度」。多账号会分别显示各自的额度，某个账号过期只刷新它自己。

## 常见问题

**网页提示「您未被授权批准此设备授权」**
通常是当前 freecode 账号还没完成注册 / 首次设置，或者账号受限。先用同一账号打开 `freecode.sh/app` 走完注册，再回来登录。

**模型报 `403 This model isn't available in your region`**
是 freecode 按地区拒绝，不是插件问题。换海外网络再调用，或者只用 `freecode/free`。

**两个账号的剩余额度一模一样**
那是 freecode 按设备 / 出口 IP 共用每日免费额度池，不是插件串号。每个账号的 token、密钥和并发槽位仍是各自独立的。

## 协议

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE). SPDX identifier: `LicenseRef-MITNC-1.0`.

## 免责声明 / Disclaimer

本项目为**非官方**社区插件，与 freecode、Magpie、OpenCode 均无关联，也未获其认可或支持。插件不提供账号、不绕过任何额度或地区限制，仅按公开可见的客户端行为复用你自己的账号会话。使用者应自行承担使用风险，并遵守 freecode 的服务条款及所在地法律法规。

This is an unofficial community plugin, not affiliated with or endorsed by freecode, Magpie, or OpenCode. It does not provide accounts and does not bypass quotas or regional restrictions. Use at your own risk, and comply with freecode's terms of service and applicable laws.
