# 七牛云 for Magpie

**简体中文** · [English](README.en.md)

[![Check](https://github.com/qiniu/magpie-plugin/actions/workflows/check.yml/badge.svg)](https://github.com/qiniu/magpie-plugin/actions/workflows/check.yml)
[![Version](https://img.shields.io/github/package-json/v/qiniu/magpie-plugin)](https://github.com/qiniu/magpie-plugin/blob/main/package.json)
[![License](https://img.shields.io/github/license/qiniu/magpie-plugin)](https://github.com/qiniu/magpie-plugin/blob/main/LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-source-3178C6?logo=typescript&logoColor=white)](https://github.com/qiniu/magpie-plugin/blob/main/tsconfig.json)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-plugin-111827)](https://usemagpie.ai/docs/zh/plugins#overview)

在 [Magpie](https://usemagpie.ai/) 中用七牛云 API Key 对话、生成图片和视频，或按密钥查看本月用量与预估费用。插件遵循 OpenCode v1 协议，本文的媒体工具和用量卡片由 Magpie 提供。

[快速开始](#快速开始) · [生成示例](#生成示例) · [模型与输入限制](#模型与输入限制) · [用量与余额](#用量与余额) · [常见问题](#常见问题) · [安全说明](#安全说明) · [本地开发](#本地开发)

## 快速开始

安装 Magpie，确认终端能执行 `magpie version`。在[七牛云控制台](https://portal.qiniu.com/ai-inference/api-key)准备一个能查询预估账单的正式 `sk-` 密钥。临时密钥无法通过这项验证。

### 1. 安装并登录

```sh
magpie plugin add github:qiniu/magpie-plugin
magpie plugin login qiniu
```

在隐藏输入提示中粘贴密钥，避免把它写进命令历史。Magpie 通过只读账单接口验证密钥，成功后才会保存。OpenCode v1 使用宿主原生的隐藏输入。

### 2. 检查连接

```sh
magpie provider models qiniu
magpie quota qiniu
```

第一条命令列出模型，第二条显示本月用量和预估费用。新密钥可能显示“本月无账单记录”。登录、刷新目录和查询用量都不会提交推理任务。

**提示语言**。插件默认按运行环境的语言显示错误和用量，中文环境显示中文，其他环境显示英文。Magpie 窗口的语言可能与运行环境不同。要固定为中文，可运行以下命令，再刷新用量。

```sh
magpie plugin options github:qiniu/magpie-plugin '{"locale":"zh"}'
```

将 `zh` 改为 `en` 可切换到英文，改为 `auto` 可恢复自动选择。如果安装时指定了版本或本地路径，请用 `magpie plugin list` 中的实际安装标识替换命令中的仓库名。上游服务直接返回的错误和未知计费单位保留原文。

### 3. 选择模型

Magpie 默认可能只展示部分模型。可以在供应商页面勾选，也可以用 `+` 追加示例所需的模型，保留已选项。

```sh
magpie provider models qiniu \
  +deepseek/deepseek-v4.1-flash-1214 \
  +openai/gpt-image-2 \
  +google/gemini-3-pro-image \
  +bytedance/doubao-seedance-2-0-fast-260128
```

选择模型时用原始 ID，例如 `openai/gpt-image-2`。调用媒体工具时在前面加上供应商前缀 `qiniu/`，写成 `qiniu/openai/gpt-image-2`。不带 `+` 直接传入一组 ID 会替换已选列表。

## 生成示例

打开 Magpie 桌面应用，或在另一个终端运行 `magpie serve`。先用 `magpie tools generate_image` 和 `magpie tools generate_video` 确认当前可用的模型及参数。要让 Agent 调用这些工具，可在资源库添加 [Magpie Image](https://usemagpie.ai/docs/zh/images#draw)。

**下面的测试和生成命令会产生推理费用。** 可以只运行需要的示例。图片和视频示例会把文件保存到当前目录。

### 文本对话测试

```sh
magpie provider test qiniu deepseek/deepseek-v4.1-flash-1214
```

### 文生图

```sh
magpie tool generate_image \
  --model qiniu/openai/gpt-image-2 \
  --prompt "一只红色纸船漂在平静的湖面上，水彩画" \
  --size 1024x1024 --quality low -o boat.png
```

### 参考图编辑

以下示例读取上一步生成的 `boat.png`。也可以改成已有图片的绝对路径。

```sh
magpie tool generate_image \
  --model qiniu/google/gemini-3-pro-image \
  --reference_images "$PWD/boat.png" \
  --prompt "保留红色纸船，把背景改成落日下的海面" \
  --resolution 2K -o sunset.png
```

### 图生视频

```sh
magpie tool generate_video \
  --model qiniu/bytedance/doubao-seedance-2-0-fast-260128 \
  --image "$PWD/boat.png" --prompt "纸船随微风漂动，镜头缓慢拉远" \
  --seconds 4 --size 1280x720 -o boat.mp4
```

- **文生视频**可省略 `--image`，改用文字描述完整场景。
- **首帧**用 `--image` 指定视频起始画面。**主体参考**用 `--reference_images` 指定人物或物体，可重复传入。两种输入分开使用。
- 如果工具返回正在生成的任务 ID，运行 `magpie tool generation_result --id <任务ID>`，把 `<任务ID>` 替换为返回值。仍在生成时继续查询同一 ID，重复提交可能再次计费。

## 模型与输入限制

插件从七牛云目录加载已适配的型号，过滤私有、已下线及服务状态明确不可用的模型。目录不包含完整的逐密钥授权信息，实际调用权限由七牛云校验。

| 用途 | 模型系列 | 选择提示 |
| --- | --- | --- |
| 文本对话 | 支持 OpenAI Chat Completions 的对话模型 | 用 `magpie provider test` 检查具体型号 |
| 图片 | GPT Image、SenseNova U、MiniMax H3 Image | 使用 OpenAI Images 接口，质量和尺寸参数随型号变化 |
| 图片 | Doubao / Dola Seedream | 可提交参考图，每次生成一张 |
| 图片 | Gemini、Nano Banana、可灵 | 使用异步队列，插件等待结果后返回图片 |
| 视频 | Doubao / Dreamina Seedance 2.0、Fast、Mini、2.5、Flash、2.6 | 支持文字、首帧及参考图，2.0 系列时长为 4–15 秒 |
| 视频 | 可灵、Veo 3.1、Vidu | Vidu Q2 Pro/Turbo、Q3 标准版、Q4 Preview 需要图片 |
| 视频 | MiniMax H3、Wan 3.0、HappyWan、MAGI-2 | 支持的时长、画幅和输入类型取决于具体型号 |

**图片尺寸。** Gemini 和可灵从 Magpie 传来的像素长边识别 1K、2K、4K 档位。`1792x1024` 和 `1024x1792` 分别映射为 `16:9` 和 `9:16`，实际像素数由模型决定。型号不支持所选档位时，可去掉 `--size` 并指定 `--resolution auto`。

**视频参数**

- Magpie 0.1.7130 的 `generate_video` 工具支持的**视频时长**为 1–15 秒。Seedance 2.5 和 2.6 接口支持 4–30 秒，因此通过该工具调用时可选 4–15 秒。
- 对支持**首尾帧**的模型，通过 Magpie 的 `POST /v1/videos` 同时传入 `input_reference` 和 `last_frame`。该版本的命令行工具没有尾帧参数。
- **Veo 3.1** 支持文生视频，也可以用一张图片指定首帧。当前不支持尾帧或主体参考图。
- **可灵 V3 和 V3 Omni** 的 `standard`、`pro` 和 `4k` 档位分别生成 720p、1080p 和 4K 视频。

**仅接受公网链接的型号。** Magpie 标准工具会把图片链接转换成文件。可灵 Image 4.0 在此仅支持文生图，可灵 Video 4.0 / Flash、MiniMax H3 / H3 Max 和 MAGI-2 仅支持文生视频。插件不会将本地文件上传到公共图床。

更多参数见 Modelink 的[图片接口](https://docs.modelink.ai/openapi/image)和[视频接口](https://docs.modelink.ai/openapi/video)。

## 用量与余额

`magpie quota qiniu` 按密钥展示本月用量，分别统计文本、图片和视频等计费单位。预估费用按上海时区和人民币标准价统计，未抵扣资源包和折扣，实际应付金额以[七牛云账单](https://developer-doc.qiniu.com/products/aitokenapi/usage-billing-api/1-new-billing-api)为准。

账户余额需要单独的[财务查询授权](https://developer-doc.qiniu.com/account/0-financial-external-api-documentation)。只查看用量和预估费用时可以跳过。

1. 从用量卡片读取数字 Key ID。没有账单记录时，插件无法取得 ID 或查询余额。
2. 为启动 Magpie 的进程配置同一账户的财务凭证。例如 Key ID 为 `789`，变量名为 `MAGPIE_QINIU_789_AK` 和 `MAGPIE_QINIU_789_SK`。请通过安全的凭证管理方式注入，避免写入仓库。
3. 重启对应的 Magpie 进程，再运行 `magpie quota qiniu`。余额反映财务凭证所属账户，插件无法核实两种凭证是否属于同一账户。

仅授予必要的财务查询权限。Magpie 在同一宿主进程加载插件，只有信任所有已启用插件时才应提供财务凭证。

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 密钥失效或返回 401 | 运行 `magpie plugin login qiniu`，重新输入正式密钥 |
| 返回 403 | 检查账单查询权限、模型权限和 IP 限制 |
| 目录为空或找不到型号 | 运行 `magpie provider refresh qiniu`，再检查已选模型。多账号可用 `magpie provider account-models qiniu` 查看每个账号的设置 |
| 目录刷新超时、限流或服务暂时不可用 | 目录查询超时为 15 秒。插件会提示 Magpie 保留上次的目录，稍后重试即可 |
| 工具无法连接网关 | 启动桌面应用或 `magpie serve`，确认命令行连接到了同一网关 |
| 已生成但下载地址未通过验证 | 保留任务 ID，先核查结果，避免重新生成。反馈时不要附上密钥或完整的签名下载链接 |

## 安全说明

- Magpie 将 API Key 保存在配置目录的 `plugin-auth.json`。公共模型目录请求不带密钥。
- 服务状态、账单及推理请求使用 `https://api.qnaigc.com`，财务签名仅用于 `https://api.qiniu.com` 的余额查询。
- 插件自行构造任务查询路径，下载仅访问允许的 HTTPS 结果域名，且不携带账号认证头。所有上游请求均禁止自动重定向。

## 本地开发

使用 Node.js 22.18 或更高版本，CI 使用 Node.js 24。以下检查使用模拟接口，无需真实密钥。

```sh
git clone https://github.com/qiniu/magpie-plugin.git
cd magpie-plugin
npm ci
npm run check
```

`npm run check` 依次运行 ESLint、TypeScript 严格类型检查和单元测试。Magpie 通过 Bun 直接加载 `index.ts`，无需构建。要测试本地源码，可在仓库根目录运行 `magpie plugin add "$PWD"`，然后按上面的步骤登录。避免同时启用同一供应商的多个副本。

## License

[MIT](LICENSE)
