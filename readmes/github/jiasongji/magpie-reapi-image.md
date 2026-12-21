# magpie-reapi-image

[![CI](https://github.com/jiasongji/magpie-reapi-image/actions/workflows/ci.yml/badge.svg)](https://github.com/jiasongji/magpie-reapi-image/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Install in Magpie](https://img.shields.io/badge/Magpie-一键安装-F59E0B)](https://usemagpie.ai/p/github/jiasongji/magpie-reapi-image)

**[English Documentation → README.en.md](./README.en.md)** · **[安全策略 (SECURITY.md)](./SECURITY.md)** · **[Magpie 插件开发规范](https://usemagpie.ai/docs/zh/plugins)**

面向 [Magpie](https://usemagpie.ai)（[GitHub](https://github.com/yetone/magpie)）与 OpenCode 的 **reAPI 全系生图模型开源供应商插件**：通过统一入口接入 **11 家主流厂商、61 个 reAPI 生图模型**（GPT Image 2.6 Sunburst / Flare、Nano Banana 3 / 2.1、Gemini Image、Seedream 5.5、FLUX 3 / 2、Qwen Image 3.0、Wan 2.7、Imagen 4.0、Grok Imagine 2.0、Midjourney V8 / V7、Kling Image 4.0、MiniMax H3 Image、MAI-Image 2.7、Muse Image 2、Z-Image 等）。

插件默认开启 **「仅官方与原生直连通道（`official_only`）」开关**：每个模型仅注册一次、绝无重复条目，同时默认隐藏并拦截低价逆向 `Standard` / `*-adobe` / `*-beta` 变体；需要时一键取消勾选即可解锁全部 61 个通道。完全开源、存储无关，无任何第三方图床硬编码。

> [!NOTE]
> 本插件是本地运行的第三方开源 Magpie Provider 插件，仅使用你在 [reapi.ai](https://reapi.ai) 申请的 API Key，直接请求 `https://api.reapi.ai/v1`，不经过任何中间服务器。登录凭据由 Magpie 按 OpenCode 规范以 `0600` 权限保存在本机 `~/.config/magpie/plugin-auth.json`。

---

## 界面预览

### 1. 插件已安装与 MCP 工具挂载

安装后在 Magpie **扩展 → 插件 → 已安装** 中可看到 `reAPI (Image Generation)` 供应商与自动挂载的 3 个 MCP 工具（`reapi_image`、`reapi_image_task`、`reapi_image_models`）：

![Magpie 已安装插件与 MCP 工具](./docs/images/magpie-plugins-installed.png)

### 2. 供应商实时余额与无重复官方模型列表

在 **我的模型 → 供应商 → reAPI (Image Generation)** 中可实时查看美元与 Credits 余额（`GET /v1/balance`），模型按厂商分组且无重复条目：

![reAPI 供应商余额与模型列表](./docs/images/magpie-provider-balance.png)

### 3. 图像模型矩阵与 `official_only` 官方通道开关

向下滚动即可查看全部已启用的 **44 个图像模型**，以及内置的 5 项插件选项（默认开启「仅官方与原生直连通道」与「防重试重复提交去重」）：

![图像模型与插件选项开关](./docs/images/magpie-plugin-options.png)

---

## 核心特性

- **一处开关，自由切换官方与全通道（`official_only`）**
  - **默认开启（`true`）**：暴露 **44 个** 无重复模型 —— 全部 **11 个** 官方按 Token 计费 `*-official` 通道 + **33 个** 原生单通道直连模型。请求裸名（如 `gpt-image-2.6-sunburst`、`nano-banana-3`）自动路由到 `*-official`，并在校验层与传输层双重拦截 `*-adobe` / `*-beta`。
  - **取消勾选（`false`）**：解锁全部 **61 个** 模型（含 `Standard` / `Adobe` / `Beta` 通道），采用明确 wire ID 与标签区分，互不覆盖。
- **高级参数与 15 个模型家族自动适配**
  - **GPT Image 2.6 Sunburst / Flare**：精准像素尺寸（最长边 `<= 3840`、栅格总像素 `655,360..8,294,400`，支持 `3840x2160` 4K）、`complexity`（`low` / `medium` / `high`，零额外费用）、`quality`（含 `xhigh` / `max`）、原生矢量 `svg`（正确保留 `image/svg+xml`）与多帧动态 `gif`、透明背景、`mask_url` / `markup_url`。
  - **多家族线缆翻译**：统一传 `image_urls` / `size` / `aspect_ratio` / `resolution`，自动翻译为 Seedream 的 `image`、MiniMax 的 `images` + `area`、Kling 4.0 的 `contents` + `settings`、Z-Image 的 `width`/`height`、Nano Banana 的 `thinking_level`/`google_search`/`svg_layering`、Midjourney 的 `cref`/`sref`/`dref`/`version`/`speed` 等。
- **实时余额与标准化 Token 计费**：支持 `magpie quota` 及 UI 余额卡片；完成响应附带清洗后的 `billing` 与 OpenAI 兼容 `usage`。
- **防重复扣费机制**：基于 `SHA-256(apiKey + payload)` 同步合并在途与重试请求；提交阶段遇 `408`/`409`/`5xx`/超时进入 5 分钟冷却期；提交后异常保留 `task_id` 与无条件 `x-should-retry: false`；配套零费用查单工具 `reapi_image_task`。
- **存储无关的 URL 图生图**：不绑定任何对象存储，传入任意公网可访问的 `HTTP(S)` 图片 URL 即可编辑，内置本地 SSRF 与 DNS 预检防护。

---

## 安装与登录指导

> **前置要求**：已安装 [Magpie](https://usemagpie.ai/#get)（`>= 0.1.5000`；桌面版、`magpie web` 或 CLI 均可）并拥有 [reAPI](https://reapi.ai) 账号。首次添加插件时 Magpie 会自动准备内置 Bun 运行时，无需手动 `npm install` 或编译。

### 方式一：一键安装链接 / Magpie 图形界面（推荐）

1. **一键唤起 Magpie 安装**：在浏览器点击 👉 **[在 Magpie 中打开 magpie-reapi-image](https://usemagpie.ai/p/github/jiasongji/magpie-reapi-image)**，Magpie 会自动弹出插件详情页，确认后点击 **「安装」** 即可（链接本身不会静默安装）。
2. **或在 Magpie 应用内手动添加**：
   - 打开左侧 **扩展 → 插件 → 发现**，搜索 `magpie-reapi-image`（本仓库已打 `magpie-plugin` 标签，位于「非官方插件 · GitHub」）；
   - 或在 **发现** 页底部「已有想装的？」输入框中填入：
     ```text
     github:jiasongji/magpie-reapi-image
     ```
     点击 **「安装」**。
3. **粘贴 API Key 登录**：
   - 前往 [reapi.ai/settings/apikeys](https://reapi.ai/settings/apikeys) 创建并复制 API Key；
   - 打开 **我的模型 → 供应商 → reAPI (Image Generation)**，粘贴 API Key 保存，即可看到实时余额与 44 个图像模型。

### 方式二：Magpie 命令行（CLI）

```bash
# 1. 从 GitHub 安装插件
magpie plugin add github:jiasongji/magpie-reapi-image

# 2. 登录 reAPI API Key（交互式输入，凭据按 0600 权限存于 ~/.config/magpie/plugin-auth.json）
magpie plugin login reapi

# 3. 确认插件、余额与图像模型已生效
magpie plugin ls
magpie quota --json
curl -s "http://127.0.0.1:3425/v1/models?kind=image"
```

### 方式三：本地克隆 / ZIP 目录加载（离线或二次开发）

```bash
git clone https://github.com/jiasongji/magpie-reapi-image.git
magpie plugin add ./magpie-reapi-image
magpie plugin login reapi
```

> [!IMPORTANT]
> 按 Magpie 规范，本地安装请传入**解压后的项目文件夹路径**，不要直接传 `.tgz` 压缩包；文件夹路径会原地加载，请保持目录位置固定（`magpie plugin update` 不会修改本地目录型插件）。

### 在 Agent 中启用默认生图模型或 MCP 工具

- **作为 Magpie 默认生图模型**：打开 **设置 → 模型 → 图像**，从已勾选的模型中选择（例如 `reapi/gpt-image-2.6-sunburst` 或 `reapi/nano-banana-3`）。
- **作为 MCP 工具接入任意 Agent**：在 **插件 → 已安装** 卡片上点击复制按钮获取 Streamable HTTP 地址 `http://127.0.0.1:3425/mcp/magpie/tools`（或直接启用 Magpie 内置工具路由 `magpie plugin builtin on tools`），Agent 即可调用 `reapi_image`、`reapi_image_task`、`reapi_image_models`。

---

## 插件选项配置

可在 Magpie UI **供应商 → reAPI (Image Generation) → 插件选项** 中切换，或使用 CLI：

```bash
# 关闭「仅官方与原生直连通道」，解锁全部 61 个通道（含 Standard / Adobe / Beta）
magpie plugin options reapi '{"official_only":false}'

# 恢复默认（仅官方 11 个 + 原生直连 33 个 = 44 个模型）
magpie plugin options reapi '{"official_only":true}'
```

| 选项 Key | 默认值 | 说明 |
| --- | --- | --- |
| `official_only` | `true` | 仅暴露 `*-official` 官方按 Token 通道（11 个）与原生单通道直连模型（33 个），隐藏并拦截 `Standard` / `Adobe` / `Beta`。 |
| `return_url` | `false` | 返回 reAPI 临时 CDN URL 而非下载转为 `b64_json`。保持关闭以兼容 OpenAI SDK / Codex 并正确保留 SVG 的 `image/svg+xml`。 |
| `moderation_low` | `false` | 调用方未指定 `moderation` 时，为 GPT Image 系列默认附加 `moderation: "low"`。 |
| `long_poll_timeout` | `false` | 将 HTTP 轮询超时上限从 3 分钟延长至 9 分钟（适合 4K/8K/`max` 任务；超过 5 分钟时请同步调大 Magpie 设置中的「图像生成超时」）。 |
| `dedupe_identical` | `true` | 相同请求在途或超时重试时复用原 `task_id`，避免客户端自动重试造成双倍扣费。 |

---

## 支持的模型一览

> 也可随时调用零费用的 MCP 工具 `reapi_image_models`（支持 `vendor` 筛选及 `include_all: true` 查看全部 61 个通道）。

### A. 官方多通道模型（11 个，默认路由到 `*-official`）

| 厂商 | 默认模型 ID（`official_only: true`） | 实际发包 Wire ID | 关键特性 |
| --- | --- | --- | --- |
| OpenAI | `gpt-image-2.6-sunburst` | `gpt-image-2.6-sunburst-official` | 最高质量、精准 4K、`complexity`、SVG/GIF、16 图参考、mask/markup |
| OpenAI | `gpt-image-2.6-flare` | `gpt-image-2.6-flare-official` | 高速档、精准 4K、`complexity`、SVG/GIF、16 图参考、mask/markup |
| OpenAI | `gpt-image-2.5-sunburst` / `gpt-image-2.5-flare` / `gpt-image-2` | `*-official` | 经典 GPT Image 系列，16 图参考、mask |
| Google | `nano-banana-3` | `nano-banana-3-official` | 最高 8K、`thinking_level`、`google_search`、`svg_layering`、14 图参考 |
| Google | `nano-banana-2.1` | `nano-banana-2.1-official` | 最高 4K、`google_search`、14 图参考 |
| Google | `gemini-3.1-flash-image-preview` / `gemini-3-pro-image-preview` / `gemini-2.5-flash-image-preview` | `*-official` | Gemini 原生生图、14 图参考、最多 4 张 |
| xAI | `grok-imagine-image-2.0` | `grok-imagine-image-2.0-official` | 最高 4K、10 图参考、最多 12 张 |

> 关闭 `official_only` 后额外解锁以上模型的 **11 个 `Standard`**、**5 个 `*-adobe`** 与 **1 个 `gpt-image-2-beta`** 通道（全部以明确 wire ID 区分）。

### B. 原生单通道直连模型（33 个，默认全部可用）

| 厂商 | 模型 ID | 关键特性 |
| --- | --- | --- |
| ByteDance | `doubao-seedream-5-5`, `doubao-seedream-5-0-pro`, `doubao-seedream-5-0-flash`, `doubao-seedream-5-0-lite` | 10 图参考（自动映射为 `image`）、最高 4K、`layer_decomposition`（5.5） |
| Black Forest Labs | `flux-3-image`, `flux-2-pro`, `flux-2-max`, `flux-2-flex`, `flux-2`, `flux-kontext-max`, `flux-kontext-pro` | 4–10 图参考、最高 4K、`grounding`（FLUX 3）、`safety_tolerance` |
| Alibaba | `qwen-image-3.0-pro`, `qwen-image-3.0`, `qwen-image-2.1`, `qwen-image-2`, `wan2.7-image-pro`, `wan2.7-image`, `z-image-pro`, `z-image` | Qwen/Wan 支持参考图、`negative_prompt`、`prompt_extend`；Z-Image 支持 `256..2560` 自定义宽高 |
| Google | `nano-banana-2-lite`, `imagen-4-0` | Nano Banana 2 Lite（14 图参考）；Imagen 4.0（纯文生图） |
| xAI | `grok-imagine` | 最多 10 张 |
| Meta | `muse-image-2`, `muse-image` | 10 图参考、`content_filter` |
| Microsoft AI | `mai-image-2.7`, `mai-image-2.7-flash`, `mai-image-2.6` | 5 图参考、`width`/`height`、背景模式 |
| MiniMax | `minimax-h3-image`, `minimax-h3-image-highspeed` | 16 图参考（自动映射为 `images`）、`area`（1K/2K/4K）、最多 10 张 |
| Kuaishou | `kling-image-4-0`, `kling-image-4-0-long-image` | 10 图参考（自动映射为 `contents` + `settings`）、最多 9 张 |
| Midjourney | `midjourney` (V8), `mj-v7` (V7) | `version`/`speed`/`style`/`niji`/`stylize`/`chaos`/`weird`/`tile`/`raw`/`cref`/`sref`/`dref` |

---

## 使用示例

### 1. 标准 OpenAI 兼容接口（文生图 / 原生 SVG）

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{
    "model": "reapi/gpt-image-2.6-sunburst",
    "prompt": "Minimalist geometric brand emblem of a sunrise over alpine peaks, clean vector strokes",
    "size": "1024x1024",
    "quality": "high",
    "complexity": "medium",
    "output_format": "svg"
  }'
```

### 2. 图生图（Image-to-Image）说明与注意事项

reAPI 服务端**仅接受公网可访问的 `HTTP(S)` 图片 URL**，不接受 `data:` Base64 URI 或二进制 multipart 文件上传：

1. **存储完全自由**：将原图放到任意你习惯的公网对象存储或图床（Cloudflare R2、AWS S3、阿里云 OSS、腾讯云 COS、GitHub Release/Raw、自建 HTTPS 静态服务、临时预签名 URL 等），本插件不绑定任何存储商。
2. **推荐使用 `reapi_image` MCP 工具传 `image_urls`**：
   - 标准 OpenAI SDK 调用 `/v1/images/edits` 会将图片转为二进制 multipart 上传，插件会明确拦截并提示改用 `reapi_image` + 公网 URL。
   - 也可直接向 `POST /v1/images/generations` 或 `POST /v1/images/edits` 发送 JSON body（携带 `image_urls: ["https://..."]`）。
3. **安全与隐私提示**：
   - 发包前自动阻断 `localhost`、内网 IP（RFC1918/ULA/Link-local）、云元数据 IP 及含凭据 URL（`user:pass@host`）。
   - 请勿将个人隐私、机密或未授权素材上传至无过期机制的公共图床，优先使用短期预签名 URL；reAPI 返回的临时 CDN 结果链接也会过期，需长期保存请及时下载。

---

## 更新、卸载与本地开发测试

### 更新与卸载

```bash
# 手动更新到最新提交
magpie plugin update github:jiasongji/magpie-reapi-image

# 可选：开启自动更新
magpie plugin autoupdate github:jiasongji/magpie-reapi-image on

# 退出登录或卸载插件
magpie plugin logout reapi
magpie plugin rm github:jiasongji/magpie-reapi-image
```

### 本地开发与隔离沙箱测试

```bash
# 运行全部 49 项单元与对抗测试（Node >= 20.3 或 Bun）
npm run test:unit

# 在完全隔离的临时 Magpie 沙箱中运行端到端测试（不触碰本机配置，不消耗任何额度）
npm run test:sandbox
```

开发调试时可通过环境变量 `MAGPIE_REAPI_BASE_URL` 指向本地 mock 服务（仅允许 `https://api.reapi.ai/v1` 或 `http://127.0.0.1` / `localhost` / `[::1]`，拒绝任意其他公网域名以防止 API Key 泄漏）。

---

## 开源许可

[MIT License](./LICENSE)
