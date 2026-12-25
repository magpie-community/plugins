# magpie-freecode-auth

[![GitHub Stars](https://img.shields.io/github/stars/ATRI-1-I/magpie-freecode-auth?style=flat-square)](https://github.com/ATRI-1-I/magpie-freecode-auth/stargazers)
[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-blue.svg)](./LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Plugin-purple.svg)](https://usemagpie.ai)

为 [Magpie](https://usemagpie.ai) 和 [OpenCode](https://opencode.ai) 接入 freecode 的免费模型。无需安装或运行 freecode 桌面端，通过浏览器登录即可使用账户中的免费额度。

## 功能与优势

- 浏览器登录，跨平台使用；Windows 也可导入已有桌面端登录
- 自动同步账户可用模型，并查看今日额度
- 登录自动续期；并发受限时自动排队和重试
- 同时支持 Magpie 与 OpenCode，无需单独启动桌面端
- 支持自定义 API 和登录服务地址

## 安装

从 Magpie 插件商城或 GitHub 安装：

```sh
magpie plugin add magpie-freecode-auth
magpie plugin login freecode
magpie provider test freecode
```

GitHub 直接安装：

```sh
magpie plugin add github:ATRI-1-I/magpie-freecode-auth
```

本地目录安装：

```sh
magpie plugin add ./magpie-freecode-auth
```

## 模型

插件从账户实时读取可用模型，常见模型包括 `freecode/free`（DeepSeek 4.1 Flash）、`freecode/muse-ember`（Muse Ember）和 `freecode/gemini-neon`（Gemini Helium）。模型可用性可能受地区限制。

## 查看额度

```sh
magpie quota freecode
```

## 自定义服务地址

```sh
magpie plugin options magpie-freecode-auth '{"api":"https://api.example","auth":"https://auth.example"}'
```

## English

An unofficial freecode provider for [Magpie](https://usemagpie.ai) and [OpenCode](https://opencode.ai). Sign in with your browser and use the free models available to your account—no freecode desktop app required.

### Features

- Cross-platform browser sign-in; Windows users can also import an existing desktop login
- Automatically discovers account models and reports daily usage
- Refreshes expired sessions automatically
- Queues requests and retries when account concurrency is limited
- Works with Magpie and OpenCode without a separate desktop app
- Supports custom API and authentication endpoints

### Install from the Magpie marketplace or GitHub

```sh
magpie plugin add github:ATRI-1-I/magpie-freecode-auth
magpie plugin login freecode
magpie provider test freecode
```

To install from a local directory:

```sh
magpie plugin add ./magpie-freecode-auth
```

### Models and quota

Available models are read from your account. Common models include `freecode/free` (DeepSeek 4.1 Flash), `freecode/muse-ember` (Muse Ember), and `freecode/gemini-neon` (Gemini Helium). Availability may vary by region.

```sh
magpie quota freecode
```

### Custom endpoints

```sh
magpie plugin options magpie-freecode-auth '{"api":"https://api.example","auth":"https://auth.example"}'
```

## 协议 / License

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE). SPDX identifier: `LicenseRef-MITNC-1.0`.

## 免责声明 / Disclaimer

本项目为非官方插件，与 freecode、Magpie 或 OpenCode 无关联，也不代表其认可或支持。使用者应自行承担使用风险，并遵守适用的服务条款及法律法规。

This is an unofficial community plugin and is not affiliated with or endorsed by freecode, Magpie, or OpenCode. Use it at your own risk and comply with applicable terms of service and laws.
