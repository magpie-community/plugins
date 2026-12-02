<h1 align="center">magpie-imagefree</h1>

<p align="center">把 ImageFree.net 的免费文生图接成 Magpie 的图像模型，无需账号，也没有 API Key。</p>

<p align="center">
  <a href="./README.en.md">English</a> | <a href="./README.md">简体中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-22C55E?style=flat-square" alt="License: MIT"></a>
  <a href="https://github.com/napstablook666/magpie-imagefree/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/napstablook666/magpie-imagefree/release.yml?branch=main&amp;style=flat-square&amp;label=release" alt="Release workflow"></a>
  <a href="https://github.com/napstablook666/magpie-imagefree/releases"><img src="https://img.shields.io/github/v/release/napstablook666/magpie-imagefree?style=flat-square&amp;color=F59E0B" alt="Latest release"></a>
</p>

## 核心亮点

| 亮点 | 对使用者的价值 |
|---|---|
| 免费文生图，无需账号 | 不用申请 API Key，装好就能生成 |
| 原生接入 Magpie | 模型 id 是 `imagefree/imagefree`，可在生图模型里选择 |
| 五种常用比例 | `1:1`、`3:4`、`4:3`、`9:16`、`16:9` |
| 自动处理任务 | 插件负责提交任务、轮询状态和下载图片 |
| MIT 许可证 | 可使用、修改和分发 |

## 快速安装

先安装 Magpie，再从 [Releases](https://github.com/napstablook666/magpie-imagefree/releases) 下载最新压缩包。解压后进入 `magpie-imagefree` 文件夹，双击 `install.cmd`，或在 PowerShell 中运行：

```powershell
.\install.cmd
```

脚本会把当前文件夹加入 Magpie，并启用 `imagefree`。登录时如果要求输入 Key，随便填一个值即可，ImageFree 不需要 Key。

也可以手动安装：

```powershell
magpie plugin add "解压后的 magpie-imagefree 文件夹路径"
magpie plugin login imagefree
```

## 快速开始

生成一张默认比例的图片：

```powershell
magpie tool generate_image --model imagefree/imagefree "一只在雪地里的柴犬，写实摄影"
```

指定 16:9：

```powershell
magpie tool generate_image --model imagefree/imagefree --size 16:9 "海边日落，电影感"
```

也可以在 Magpie 的「设置 > 模型 > 图像 > 生图模型」里选择 `ImageFree 免费生图`，之后让 agent 调用 `generate_image`。

`imagefree/imagefree` 只能用于生图，不要把它选成 T3 Code 或聊天客户端的对话模型。

## 命令

| 命令 | 用途 |
|---|---|
| `magpie plugin add "<文件夹路径>"` | 安装本地插件 |
| `magpie plugin login imagefree` | 启用 `imagefree`，Key 随便填 |
| `magpie tool generate_image --model imagefree/imagefree "<提示词>"` | 生成图片 |
| `magpie plugin rm imagefree` | 卸载插件 |

## 限制

- 只支持文生图，不支持参考图、改图、蒙版。
- 比例只有 `1:1`、`3:4`、`4:3`、`9:16`、`16:9`。
- 每次生成一张，`n > 1` 会直接报错。
- 同一出口 IP 同时最多 3 个任务，超出时返回 `FREE_TASK_IP_ACTIVE`。
- 单次生成最多等待约 13 分钟。
- 上游接口没有正式文档，随时可能变化；Turnstile 当前关闭，开启后需要另做处理。

## 说明

这是一个本地插件，不是 Magpie 官方插件。

## 许可证

本项目基于 [MIT License](./LICENSE) 发布。
