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

没有桌面环境（服务器、容器）时，用 `magpie plugin login desktop-auth 1 --no-open` 获取链接，再在已登录账号的浏览器里打开并批准。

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
- `free`（DeepSeek）与 `muse-ember`（Muse Ember）均可正常推理，包括无工具的普通聊天
- 动态读取账号并发上限，支持 Muse Ember 回退与 Gemini 超时重试
- Windows 上可导入已登录的桌面端会话

## 模型与额度

模型列表正常情况下由账号实时读取，只展示账号当前实际可用的模型；内置种子表用于登录前或实时列表获取失败时的兜底。读取实时目录时会携带与官方桌面端一致的 Ember fallback 请求头（技术标识见 `protocol.mjs`），因此可用的 `free`（DeepSeek 4.1 Flash）与 `muse-ember`（Muse Ember 1.1）都会显示。模型名称、上下文上限和最大输出优先使用实时列表返回的限制字段；实时接口没有给出限制时，回退到内置的按模型种子值：

| 模型 ID | 上下文上限（种子值） | 最大输出（种子值） |
|---|---|---|
| `free` | 200,000 | 32,768 |
| `muse-ember` | 1,000,000 | 32,768 |
| `gemini-neon` | 1,048,576 | 32,768 |

上下文上限是模型规格，不是保证每次可用满的输入额度。实际可用输入会扣除输出预留和工具调用占用，服务端实时限制与内置种子值冲突时以实时值为准。

如果推理返回 `403 device_verification_required`（提示无法验证这台设备），说明当前令牌没有绑定这台设备。0.7.1 起插件的设备码申请、令牌轮询、刷新令牌与 `get-session` 都会携带机器身份，**纯浏览器登录即可登记新设备，无需安装或登录官方桌面端**（已用全新随机强设备身份实测：浏览器批准后推理直接返回 200；`us-03` 的 Docker 容器也已在不带设备身份包的情况下重登验证通过）。插件在遇到该错误时也会用同一设备身份调用 `get-session` 登记并重试一次。

如果运行环境（如精简 Docker 容器）读不到 `/etc/machine-id` 等硬件标识，0.7.4 起插件会生成一个稳定的随机机器标识并持久化，保证机器身份里的 `os_machine` 始终存在；缺少该组件的旧身份文件会自动重建。

升级到 0.7.4 及以上版本后，旧登录令牌是在登录请求尚未携带机器身份（或身份缺少 `os_machine`）时签发的，必须重新登录一次让新令牌绑定设备身份：

```sh
magpie plugin update github:lunemoe/magpie-desktop-auth
magpie plugin logout desktop-auth
magpie plugin login desktop-auth
magpie provider test desktop-auth
```

如果重新登录后仍返回 `403 device_verification_required`，再使用下面的可选设备身份包兜底方案。

查看额度与切换路由：

```sh
magpie quota desktop-auth
magpie provider set desktop-auth routing=usage
magpie provider set desktop-auth routing=rotate
```

## 可选：复用桌面端设备身份（兼容旧账号或特殊情况）

纯浏览器登录已可完成设备登记，通常不需要本节。仅在重登后仍被拒时，可在已登录官方桌面端的机器上导出设备身份作为兜底：

```sh
npm run export-device -- --install
```

脚本会自动切换到桌面端自带的 Electron 运行时计算设备指纹，生成 `desktop-device.json` 并安装到当前用户插件状态目录。目标主机不需要安装或登录桌面端。把它复制到目标主机（不含登录令牌，仅设备指纹、安装号、平台标签和时区）：

```sh
ssh us-03 "mkdir -p ~/.config/magpie-desktop-auth && chmod 700 ~/.config/magpie-desktop-auth"
scp desktop-device.json us-03:~/.config/magpie-desktop-auth/desktop-device.json
ssh us-03 "chmod 600 ~/.config/magpie-desktop-auth/desktop-device.json"
```

然后在目标主机更新插件、重新登录并测试：

```sh
magpie plugin update github:lunemoe/magpie-desktop-auth
magpie plugin logout desktop-auth
magpie plugin login desktop-auth
magpie provider test desktop-auth
```

如果 Magpie 运行在 Docker 容器里，把身份包放到容器的 `/config/magpie-desktop-auth/desktop-device.json`（属主与容器运行用户一致，权限 `600`），或设置下面的环境变量。`desktop-device.json` 不应提交到仓库。

可用环境变量：

- `MAGPIE_DESKTOP_AUTH_DEVICE_FILE=/path/to/desktop-device.json`：指定设备身份包路径。
- `MAGPIE_DESKTOP_AUTH_STATE_DIR=/path/to/state`：覆盖身份文件与安装号的保存目录。
- `MAGPIE_DESKTOP_AUTH_DEBUG=1`：输出排障信息；只包含布尔状态、状态码与请求 ID，不包含令牌、DPoP 或响应体。
- `MAGPIE_DESKTOP_AUTH_EXE=/path/to/desktop`：导出脚本指定桌面端可执行文件；Linux 未自动找到时使用。

## 开发与验证

测试需要 Node.js 20.3 或更高版本，不需要真实账号，会启动本地模拟的授权与推理服务：

```sh
npm test
```

测试覆盖首次登录时钟偏差、DPoP 与机器标识、多账号刷新与并发隔离、共享续期不被单个调用方取消、排队请求取消、`Request` 输入在重试时保留请求头与请求体、推理进度信封、内层 429 重试、流中断释放槽位和取消等待。模拟服务通过不代表线上协议始终不变；实际使用前请运行 `magpie provider test desktop-auth`。

## 常见问题

**登录提示设备授权未批准？**

按登录页提示先在服务网页完成账号注册或首次设置，再使用同一账号重试。受限账号可能无法完成设备授权。

**模型返回地区限制？**

具体模型是否可用由服务端决定。插件只展示实时目录返回的模型（获取失败时回退种子）；地区限制或上游 5xx 是服务端返回的结果，可稍后重试或切换其他模型。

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

With Node.js 20.3+:

```sh
npm test
```

The tests use local mock servers and do not require a real account.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE). SPDX identifier: `LicenseRef-MITNC-1.0`.

## Disclaimer

本项目为非官方社区插件，与 Magpie 无关联，也未获其认可或支持。使用者自行承担风险，并遵守适用法律及所接入服务的使用条款。

This is an unofficial community plugin, not affiliated with or endorsed by Magpie. Use at your own risk and comply with applicable laws and the terms of any service you connect.
