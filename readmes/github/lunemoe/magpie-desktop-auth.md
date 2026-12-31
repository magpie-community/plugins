# magpie-desktop-auth

[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-blue.svg)](./LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Plugin-purple.svg)](https://usemagpie.ai)

Magpie 的桌面会话授权桥接插件，开箱即用，不需要额外配置文件或私有仓库。提供浏览器设备码登录、DPoP 绑定令牌、自动续期、多账号并发隔离、额度窗口和按账号路由。

## 安装与登录

```sh
magpie plugin add github:lunemoe/magpie-desktop-auth
magpie plugin login desktop-auth
magpie provider test desktop-auth
```

首次加载时 Magpie 会自动准备其 Bun 插件运行时。安装后可用下面的命令检查插件是否已加载，提供方 ID 为 `desktop-auth`：

```sh
magpie plugin list --json
```

本地源码安装：

```sh
magpie plugin add /absolute/path/to/magpie-desktop-auth
magpie plugin login desktop-auth
```

## 功能

- 浏览器设备码登录，令牌到期自动续期
- 多账号独立登录、额度、并发与刷新锁
- 按剩余额度或轮换方式选择账号（由 Magpie 路由管理）
- 账号忙时排队重试，一个账号失败不影响其他账号
- 自动读取可用模型与每日额度，并展示推广额度窗口
- DPoP 证明、Nonce 挑战与服务器时钟校准
- 推理进度信封拆包、流中断释放账号槽位、可取消的退避等待
- 适配桌面端 rc.2049 推理门禁：自动补全服务端要求的系统身份句与引擎占位工具
- Windows 上可导入已登录的桌面端会话

## 模型与额度

模型列表由账号实时读取，只展示账号当前实际可用的模型；内置种子表仅用于登录前或实时列表获取失败时的兜底。模型名称、上下文上限和最大输出优先使用实时列表返回的限制字段；实时接口没有给出限制时，回退到内置的按模型种子值：

| 模型 ID | 上下文上限（种子值） | 最大输出（种子值） |
|---|---|---|
| `free` | 200,000 | 32,768 |
| `muse-ember` | 1,000,000 | 32,768 |
| `gemini-neon` | 1,048,576 | 32,768 |

上下文上限是模型规格，不是保证每次可用满的输入额度。实际可用输入会扣除输出预留和工具调用占用，服务端实时限制与内置种子值冲突时以实时值为准。

如果推理返回 `403 device_verification_required`（提示无法验证这台设备），插件会用同一设备身份调用 `get-session` 登记后重试一次；仍失败时请稍后重试，或先在官方桌面端用同一账号在该机器上完成一次设备校验。

查看额度与切换路由：

```sh
magpie quota desktop-auth
magpie provider set desktop-auth routing=usage
magpie provider set desktop-auth routing=rotate
```

## 复用桌面端已校验设备（如远程 Linux 主机）

在已安装并登录官方桌面端的机器上导出设备身份：

```sh
npm run export-device -- --install
```

脚本会自动切换到桌面端自带的 Electron 运行时计算设备指纹，生成 `desktop-device.json` 并安装到当前用户插件状态目录。把它复制到目标主机（不含登录令牌，仅设备指纹、安装号、平台标签和时区）：

```sh
mkdir -p ~/.config/magpie-desktop-auth
scp desktop-device.json us-03:~/.config/magpie-desktop-auth/desktop-device.json
```

然后在目标主机更新插件并测试：

```sh
magpie plugin update github:lunemoe/magpie-desktop-auth
magpie provider test desktop-auth
```

也可以用环境变量 `MAGPIE_DESKTOP_AUTH_DEVICE_FILE=/path/to/desktop-device.json` 指定身份包路径。`desktop-device.json` 不应提交到仓库。

## 开发与验证

测试需要 Node.js 20 或更高版本，不需要真实账号，会启动本地模拟的授权与推理服务：

```sh
npm test
```

测试覆盖首次登录时钟偏差、DPoP 与机器标识、多账号刷新与并发隔离、推理进度信封、内层 429 重试、流中断释放槽位和取消等待。模拟服务通过不代表线上协议始终不变；实际使用前请运行 `magpie provider test desktop-auth`。

## 常见问题

**登录提示设备授权未批准？**

按登录页提示先在服务网页完成账号注册或首次设置，再使用同一账号重试。受限账号可能无法完成设备授权。

**模型返回地区限制？**

具体模型是否可用由服务端决定。列表中的种子模型可以保留地区备注；这不代表账号没有额度，可尝试其他模型。

**不同账号显示的额度相同？**

服务端可能按设备或出口 IP 共用额度池；插件仍分别保存每个账号的登录状态和并发槽位。

**登录提示 DPoP 或时钟错误？**

插件会优先使用服务器时间校准，并重试正负双方的时钟偏移。若系统时间偏差过大，请开启自动校时后重试。

## English

A Magpie desktop-session authorization bridge that works out of the box: browser device-code sign-in, DPoP-bound tokens, renewal, isolated multi-account concurrency, quota windows and quota-aware routing.

### Install

```sh
magpie plugin add github:lunemoe/magpie-desktop-auth
magpie plugin login desktop-auth
magpie provider test desktop-auth
```

### Development

With Node.js 20+:

```sh
npm test
```

The tests use local mock servers and do not require a real account.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE). SPDX identifier: `LicenseRef-MITNC-1.0`.

## Disclaimer

本项目为非官方社区插件，与 Magpie 无关联，也未获其认可或支持。使用者自行承担风险，并遵守适用法律及所接入服务的使用条款。

This is an unofficial community plugin, not affiliated with or endorsed by Magpie. Use at your own risk and comply with applicable laws and the terms of any service you connect.
