# magpie-starss

Magpie / OpenCode 的 **Starss API** 与 **New API / One API** 供应商插件。默认接入 [Starss API](https://api.starss.cc)，也可以接入任意原版 New API / One API 站点；自动发现当前 API 密钥可用的**文本、图像生成、视频生成**模型。

## 特性

- **默认 Starss API**：安装后在 Providers 中添加 Starss API 账号，粘贴 API 密钥即可；Base URL 留空默认使用 `https://api.starss.cc`。
- **兼容原版 New API / One API**：登录时可在「New API 站点地址」填写任意自建/第三方原版站点（自动去除末尾 `/`、`/v1`、`/v1beta`，支持子路径和 http/https）。
- **文本 / 图像 / 视频统一接入**
  - 文本：按模型能力自动选择 OpenAI 兼容（`/v1/chat/completions`）、Responses（`/v1/responses`）、Anthropic（`/v1/messages`）或 Gemini（`/v1beta`）协议；只要模型支持 `openai` 端点就优先走兼容性最好的 OpenAI 兼容协议。
  - 图像：识别 `image-generation` 端点/图像标签，生成与编辑请求透明转发到 `/v1/images/generations` 和 `/v1/images/edits`。
  - 视频：识别 `openai-video` 端点/视频标签，转发 `/v1/videos`、`/v1/videos/{id}` 与 `/v1/videos/{id}/content`。
- **模型目录自动发现**：通过 `/v1/models` 读取当前密钥/分组可用模型，并结合公开 `/api/pricing` 的 `supported_endpoint_types`、`tags`、`description` 判断模型类型、上下文长度、多模态与推理能力；原版 New API 没有 `/api/pricing` 或字段缺失时自动退化为模型名启发式，不影响使用。
- **令牌额度与经营入口**：读取 `/api/usage/token/` 显示令牌余额（原版没有该接口时回退 `/v1/dashboard/billing/*`），并支持美元/人民币等站点展示币种。账号卡片提供快捷按钮：注册、获取 API 密钥、余额充值、接入文档。
- **推广面**：品牌图标与中英文简介、Providers 卡片上的官网/获取密钥入口、登录提示、`starss_help` 工具（给 agent 提供接入地址、注册/密钥/充值/文档/价格链接、当前模型目录和快速配置步骤）。
- **零外部依赖**：只使用 Node 内置模块，无需安装依赖，Node >= 20 / Bun 1.5 均可运行。

## 安装

**一键在 Magpie 中打开安装（推荐）**：

- 网页唤起（未安装 Magpie 时可引导下载）：[https://usemagpie.ai/p/github/jixishi/magpie-starss](https://usemagpie.ai/p/github/jixishi/magpie-starss)
- 协议直连：`magpie://plugin?name=github%3Ajixishi%2Fmagpie-starss`

从 GitHub 仓库命令行安装：

```bash
magpie plugin add github:jixishi/magpie-starss --yes
```

本地路径安装（开发中）：

```bash
magpie plugin add /path/to/magpie-starss --yes
```

发布到 npm 后：

```bash
magpie plugin add npm:magpie-starss --yes
```

安装后重启/重新加载 Magpie，在 **Settings → Providers → Starss API** 中添加账号。

## 登录与使用

1. 注册 / 登录站点：[https://api.starss.cc/register](https://api.starss.cc/register)
2. 创建 API 密钥：[https://api.starss.cc/keys](https://api.starss.cc/keys)
3. 在 Magpie 的 Starss API 账号里粘贴 `sk-...` 密钥：
   - **Base URL 直接留空**：使用默认 `https://api.starss.cc`。
   - **使用其他原版 New API / One API 站点**：填写该站点地址，例如 `https://api.example.com`。
4. 保存后插件会自动拉取可用模型；文本、图像、视频模型会分别出现在 Magpie 的模型/图像/视频选择中（视频走 OpenAI 风格 `/v1/videos`，图像走 `/v1/images/generations` 与 `/v1/images/edits`）。

### 多 Key 分组与图像 / 视频模型提示

- **多 Key 独立分组**：若在 Starss API 下添加多个不同分组的密钥（例如对话分组 Key + 生图分组 Key），请确保包含生图分组的账号在 Magpie 中保持开启状态。
- **切换至 `auto` 分组**：若令牌开启了自定义 `auto` 分组，请确认勾选了生图分组（如 `gpt-image`、`gemini-image`），或留空自定义分组以继承站点全部自动分组。
- **控制台修改分组后立即生效**：修改令牌分组不会改变 `sk-...` 密钥本身，请在 Magpie 中对 **Starss API** 点击一次 **Fetch models / Refresh** 刷新模型列表。

## 兼容性说明

| 接口 | 用途 | 缺失时行为 |
| --- | --- | --- |
| `GET /v1/models` | 读取当前密钥可用模型 | 必需；401/403 会提示更新密钥 |
| `GET /api/pricing` | 读取模型类型、标签、上下文等元数据 | 自动回退模型名启发式 |
| `GET /api/status` | 读取站点币种/文档等展示信息 | 使用默认 USD 显示，不影响使用 |
| `GET /api/usage/token/` | 令牌余额 | 回退 `/v1/dashboard/billing/subscription` 与 `/usage` |
| `/v1/images/*`、`/v1/videos*` | 图像/视频能力 | 仅当密钥模型目录包含对应模型时提供 |

认证头按请求路径自动选择：OpenAI 兼容/图像/视频使用 `Authorization: Bearer`，Anthropic 的 `/v1/messages` 使用 `x-api-key`，Gemini 的 `/v1beta` 使用 `x-goog-api-key`（并移除查询串中可能串号的 `key`）。只允许转发到 `/v1*`、`/v1beta*` 接口，避免把密钥带到其他路径。

## 插件选项

可在 Magpie 的 Plugin options 中覆盖默认站点：

```json
{ "baseUrl": "https://api.starss.cc" }
```

## 开发与测试

```bash
npm run check   # 语法检查
npm test        # Node 内置测试，覆盖地址规范化、模型分类、协议头、原版兼容降级、额度与工具
```

## 仓库与反馈

- GitHub：[https://github.com/jixishi/magpie-starss](https://github.com/jixishi/magpie-starss)
- 问题反馈：[https://github.com/jixishi/magpie-starss/issues](https://github.com/jixishi/magpie-starss/issues)

## 许可

MIT
