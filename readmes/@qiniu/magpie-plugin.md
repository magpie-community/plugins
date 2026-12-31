# 七牛云 for Magpie

**简体中文** · [English](README.en.md)

[![Check](https://github.com/qiniu/magpie-plugin/actions/workflows/check.yml/badge.svg)](https://github.com/qiniu/magpie-plugin/actions/workflows/check.yml)
[![Version](https://img.shields.io/github/package-json/v/qiniu/magpie-plugin)](https://github.com/qiniu/magpie-plugin/blob/main/package.json)
[![License](https://img.shields.io/github/license/qiniu/magpie-plugin)](https://github.com/qiniu/magpie-plugin/blob/main/LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-source-3178C6?logo=typescript&logoColor=white)](https://github.com/qiniu/magpie-plugin/blob/main/tsconfig.json)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-plugin-111827)](https://usemagpie.ai/docs/zh/plugins#overview)

在 [Magpie](https://usemagpie.ai/) 中用七牛云 API Key 对话、生成图片和视频，或按密钥查看本月用量与预估费用。插件遵循 OpenCode v1 协议，本文的媒体工具和用量卡片由 Magpie 提供。

## 🚀 七牛云 Token Plan，AI 编程低至 1.2 折

每天都在用 AI 写代码、跑 Agent？通过七牛云 Token Plan，一次订阅即可畅用多款国产旗舰模型，让同样的预算跑更多任务。

- **一个 Key，四大模型厂商**。覆盖 DeepSeek、Kimi、GLM、MiniMax 等 16 款模型，订阅额度共享，自由切换，无需分别购买。
- **订阅价格更划算**。包季低至 4.5 折，包年低至 4 折。企业认证用户每月 ¥1,999 起，可享约 10.7 亿积分。
- **每天 14 小时闲时特惠**。北京时间 18:00 至次日 08:00，指定模型仅消耗正常时段 30% 的积分，叠加包年优惠后低至 **1.2 折，最高节省 88%**。
- **适合高频 Agent 任务**。代码生成、项目重构、批量测试、自动化任务，均可使用订阅内模型，无需额外购买编程套餐。

**[立即查看 Token Plan 套餐 →](https://www.qiniu.com/ai/tokenplan?utm_source=magpie&utm_medium=oss&utm_campaign=maas_202612_02&utm_content=own_github_readme)**　｜　**[探索七牛云模型广场 →](https://www.qiniu.com/ai/models?utm_source=magpie&utm_medium=oss&utm_campaign=maas_202612_02&utm_content=own_github_readme)**

<sub>闲时优惠适用于指定的 DeepSeek V4/V4.1 和 GLM-5.3 模型。实际支持模型、套餐权益及优惠以官网为准。</sub>

[快速开始](#快速开始) · [生成示例](#生成示例) · [模型与输入限制](#模型与输入限制) · [用量与余额](#用量与余额) · [常见问题](#常见问题) · [安全说明](#安全说明) · [本地开发](#本地开发)

## 快速开始

安装 Magpie，确认终端能执行 `magpie version`。在[七牛云控制台](https://portal.qiniu.com/ai-inference/api-key?utm_source=magpie&utm_medium=oss&utm_campaign=maas_202612_02&utm_content=own_github_readme)准备一个能查询预估账单的正式 `sk-` 密钥。临时密钥无法通过这项验证。

### 1. 安装并登录

在 Magpie 中安装 [@qiniu/magpie-plugin](https://www.npmjs.com/package/@qiniu/magpie-plugin)，然后登录七牛云。

```sh
magpie plugin add @qiniu/magpie-plugin
magpie plugin login qiniu
```

也可以用 `magpie plugin add github:qiniu/magpie-plugin` 从 GitHub 安装。两种方式任选其一。

在隐藏输入提示中粘贴密钥，避免把它写进命令历史。Magpie 通过只读账单接口验证密钥，成功后才会保存。OpenCode v1 使用宿主原生的隐藏输入。

### 2. 检查连接

```sh
magpie provider models qiniu
magpie quota qiniu
```

第一条命令列出模型，第二条显示本月用量和预估费用。新密钥可能显示“本月无账单记录”。登录、刷新目录和查询用量都不会提交推理任务。

插件加载时，**供应商名称、错误提示和用量**默认跟随 Magpie 界面语言。中文界面显示中文，其他语言显示英文。选择「跟随系统」、无法读取设置或使用 OpenCode 时，插件按运行环境的语言显示。切换语言后，请重新加载插件。要固定为中文，可运行以下命令。

```sh
magpie plugin options @qiniu/magpie-plugin '{"locale":"zh"}'
```

将 `zh` 改为 `en` 可切换到英文，改为 `auto` 可恢复自动选择。如果从 GitHub、本地路径或指定版本安装，请用 `magpie plugin list` 中的实际安装标识替换命令中的包名。上游服务直接返回的错误和未知计费单位保留原文。

### 3. 选择模型

Magpie 默认可能只展示部分模型。可以在供应商页面勾选，也可以用 `+` 追加示例所需的模型，保留已选项。

```sh
magpie provider models qiniu \
  +deepseek/deepseek-v4.1-flash-1214 \
  +sensenova/sensenova-u1.6-lite
```

选择模型时用原始 ID，例如 `sensenova/sensenova-u1.6-lite`。调用媒体工具时在前面加上供应商前缀 `qiniu/`，写成 `qiniu/sensenova/sensenova-u1.6-lite`。不带 `+` 直接传入一组 ID 会替换已选列表。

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
  --model qiniu/sensenova/sensenova-u1.6-lite \
  --prompt "一只红色纸船漂在平静的湖面上，水彩画" \
  --size 1024x1024 -o boat.png
```

### 参考图编辑

以下示例读取上一步生成的 `boat.png`。也可以改成已有图片的绝对路径。

```sh
magpie tool generate_image \
  --model qiniu/sensenova/sensenova-u1.6-lite \
  --reference_images "$PWD/boat.png" \
  --prompt "保留红色纸船，把背景改成落日下的海面" \
  --size 1024x1024 -o sunset.png
```

### 图生视频

在供应商页面勾选已确认开源、支持首帧输入的国产视频模型。运行 `magpie tools generate_video`，用输出中的完整 ID 替换下方的 `qiniu/<模型ID>`。如果没有支持 5 秒、720p 视频的合适模型，请跳过此例。

```sh
magpie tool generate_video \
  --model 'qiniu/<模型ID>' \
  --image "$PWD/boat.png" --prompt "纸船随微风漂动，镜头缓慢拉远" \
  --seconds 5 --size 1280x720 -o boat.mp4
```

- 若模型支持**文生视频**，可省略 `--image`，改用文字描述完整场景。
- **首帧**用 `--image` 指定视频起始画面。**主体参考**用 `--reference_images` 指定人物或物体，可重复传入。两种输入分开使用。
- 如果工具返回正在生成的任务 ID，运行 `magpie tool generation_result --id <任务ID>`，把 `<任务ID>` 替换为返回值。仍在生成时继续查询同一 ID，重复提交可能再次计费。

## 模型与输入限制

插件从七牛云目录加载已适配的型号，过滤私有、已下线及服务状态明确不可用的模型。目录不包含完整的逐密钥授权信息，实际调用权限由七牛云校验。

| 用途 | 模型示例 | 输入要求 |
| --- | --- | --- |
| 文本对话 | DeepSeek V4.1 Flash 1214 | 用 `magpie provider test` 检查当前密钥是否可用 |
| 文生图 | 商汤 SenseNova U1.6 Lite | 提供提示词，按模型支持的尺寸设置 `--size` |
| 参考图编辑 | 商汤 SenseNova U1.6 Lite | 用 `--reference_images` 传入原图，并说明要保留和修改的内容 |

**视频参数**

- 用 `magpie tools generate_video` 查看当前模型的时长、尺寸和输入类型。Magpie 0.1.7130 的工具接受 1–15 秒，具体可选时长还取决于模型。
- 对支持**首尾帧**的模型，通过 Magpie 的 `POST /v1/videos` 同时传入 `input_reference` 和 `last_frame`。该版本的命令行工具没有尾帧参数。

**仅接受公网链接的型号。** Magpie 标准工具会把图片链接转换成文件。插件不会将本地文件上传到公共图床，因此这类模型在工具中只能使用纯文本输入。

更多参数见 Modelink 的[图片接口](https://docs.modelink.ai/openapi/image)和[视频接口](https://docs.modelink.ai/openapi/video)。

## 用量与余额

`magpie quota qiniu` 按密钥展示本月用量，分别统计文本、图片和视频等计费单位。预估费用按上海时区和人民币标准价统计，未抵扣资源包和折扣，实际应付金额以[七牛云账单](https://developer-doc.qiniu.com/products/aitokenapi/usage-billing-api/1-new-billing-api?utm_source=magpie&utm_medium=oss&utm_campaign=maas_202612_02&utm_content=own_github_readme)为准。

账户余额需要单独的[财务查询授权](https://developer-doc.qiniu.com/account/0-financial-external-api-documentation?utm_source=magpie&utm_medium=oss&utm_campaign=maas_202612_02&utm_content=own_github_readme)。只查看用量和预估费用时可以跳过。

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

`npm run check` 会运行 ESLint、TypeScript 类型检查和单元测试，再构建 npm 包并离线安装到临时目录，验证两个导出入口和类型声明。要测试本地源码，在仓库根目录运行 `magpie plugin add "$PWD"`，然后按上面的步骤登录。修改源码后，Magpie 通过 Bun 直接读取 `index.ts`，无需先构建。

### 构建 npm 包

```sh
npm run build
npm pack ./build
```

仓库根目录保留 TypeScript 入口，供 GitHub 和本地安装使用。`npm run build` 生成独立的 `build/` 目录，包含 JavaScript、类型声明、中英文 README 和许可证。`npm pack ./build` 在当前目录生成可供检查的压缩包。根目录标记为私有，防止误发源码。

### 发布到 npm

在同一个 PR 中更新 `package.json` 和 `package-lock.json` 的版本号，合并到 `main` 后，使用对应的 `vX.Y.Z` 标签直接发布正式 GitHub Release。GitHub Actions 会检查标签与版本号、运行测试，再通过 npm 受信任发布上传构建产物。仅推送标签、保存草稿或标记为预发布时，不会发布到 npm。

## License

[MIT](LICENSE)
