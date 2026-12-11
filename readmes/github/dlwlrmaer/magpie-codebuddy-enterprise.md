# Magpie CodeBuddy Enterprise Self-Hosted 插件

<img src="./icon.svg" alt="CodeBuddy" width="72">

把 **CodeBuddy Enterprise Self-Hosted（私有化部署）** 添加为 Magpie 供应商。填写企业服务地址和 API Key 后，即可动态获取当前 Key 可用的模型，并通过 Magpie 调用 Chat Completions、流式输出和工具调用。

插件不需要独立代理，不修改 Magpie 配置，也没有运行时 npm 依赖。

## 功能

- 每个账号单独保存企业 endpoint 和 API Key。
- 通过 `GET {endpoint}/v3/config` 动态发现模型，不写死模型清单。
- 只展示 `data.agents[name="cli"].models` 中当前 Key 获授权的模型。
- 从 `data.models` 补充显示名称、上下文、输出上限、图片和推理能力。
- 将聊天请求发送到 `POST {endpoint}/v2/chat/completions`。
- 原样传递 SSE 流式响应、工具调用及上游错误。
- 模型刷新失败时由 Magpie 保留上一次成功的列表。
- 支持企业内网 HTTP、HTTPS、非标准端口和部署子路径。

## 环境要求

- Magpie（插件宿主会自动准备 Bun，无需单独安装）。
- CodeBuddy Enterprise Self-Hosted 服务地址。
- 具有 CLI 模型权限的 CodeBuddy Enterprise API Key。
- 仅开发或运行测试时需要 Node.js 20 或更高版本。

## 安装

### 从本地文件夹安装

在 Magpie 中打开 **插件 → 添加插件**，填写本仓库的文件夹路径；或执行：

```bash
magpie plugin add f:/Projects/maggpie-codebuddy-enterprise
```

如果安装在其他位置，请换成实际路径。文件夹插件会直接加载当前内容，不会复制源码。

### 从 npm 或 Git 安装

发布后可以按 Magpie 的通用方式安装：

```bash
magpie plugin add <npm-包名或-git-地址>
```

## 登录

在 Magpie 插件页面找到 **CodeBuddy Enterprise Self-Hosted**，点击登录；或执行：

```bash
magpie plugin login codebuddy-enterprise
```

按提示填写：

| 字段 | 填写内容 | 示例 |
| --- | --- | --- |
| CodeBuddy Enterprise endpoint | 企业服务根地址 | `https://codebuddy.example.com` |
| CodeBuddy API Key | 企业 API Key | 在企业管理后台获取 |

endpoint 规则：

- 只填写服务根地址，不要在末尾添加 `/v3/config`、`/v3`、`/v2/chat/completions` 或 `/v2`。
- 未填写协议时默认使用 `https://`。
- 内网服务可以显式填写 `http://`，但 HTTP 会明文传输 API Key，建议使用 HTTPS。
- 支持端口和子路径，例如 `https://example.com:8443/codebuddy`。
- 不支持在 URL 中填写账号密码、查询参数或片段，也不会跳过 TLS 证书校验。

API Key 由 Magpie 保存到本机插件凭据存储中，不会写入源码、URL 或插件日志。

## 获取和刷新模型

Magpie 会在打开插件页面时按需获取模型。也可以主动刷新单个供应商：

```bash
magpie provider models codebuddy-enterprise
```

无需为了单个插件执行全量 `magpie sync`。

模型转换关系：

```text
GET {endpoint}/v3/config
  → data.agents[name="cli"].models
  → 按模型 ID 关联 data.models
  → 生成 Magpie 模型列表
```

未出现在 CLI 授权列表中的公共目录模型不会展示。详情缺失的授权模型仍会保留，显示名称回退为模型 ID。

## 测试聊天

测试供应商中的模型：

```bash
magpie provider test codebuddy-enterprise
```

只测试指定模型：

```bash
magpie provider test codebuddy-enterprise auto
```

之后在 Magpie 的 Agent 模型选择器中选择：

```text
codebuddy-enterprise/<模型ID>
```

## 请求适配

| 用途 | 方法与地址 |
| --- | --- |
| 模型配置 | `GET {endpoint}/v3/config` |
| 聊天推理 | `POST {endpoint}/v2/chat/completions` |

插件发送以下 CodeBuddy 协议请求头：

```text
Authorization: Bearer <API Key>
X-API-Key: <API Key>
User-Agent: CLI/unknown CodeBuddy/2.191.0
X-Product: Self-Hosted
```

模型配置请求另外发送 `Accept: application/json`。聊天请求保留 Magpie 传入的 `Content-Type`、`Accept`、请求体和取消信号。

上游仅声明为 **OpenAI Chat Completions**，不声明 Responses 或 Anthropic Messages 接口。Magpie 可以在 Agent 协议和 Chat Completions 之间进行转换。

## 修改本地插件

修改源码后，在 Magpie 插件页面将该插件关闭再开启，以重启桌面应用的插件宿主。终端中的每条 `magpie` 命令都会启动独立宿主，因此会直接加载最新文件。

开发检查：

```bash
npm run check
npm test
```

测试使用 Node.js 内置测试运行器和本地模拟 CodeBuddy 服务，不需要真实企业地址或 API Key。

项目结构：

```text
index.mjs                 Magpie 插件入口和钩子
lib/endpoint.mjs          endpoint 规范化、凭据和 URL 校验
lib/codebuddy.mjs         模型发现、模型映射和聊天转发
icon.svg                  插件及供应商图标
test/                     自动化测试与模拟企业服务
```

## 常见问题

### 登录后暂时没有模型

打开插件页面触发按需刷新，或执行：

```bash
magpie provider models codebuddy-enterprise
```

### 401 或 403

检查 API Key 是否有效、是否具有 CLI 模型权限，以及 endpoint 是否属于对应的 Self-Hosted 部署。认证失效时 Magpie 会标记需要重新登录。

### 无法连接或证书错误

检查企业内网、DNS、代理、端口和 TLS 证书。插件不会关闭证书校验，也不会把认证请求重定向到其他地址。

### 看不到上游新增模型

先重新获取模型。只有出现在当前 Key 的 `agents[name="cli"].models` 中的模型才会显示；不能通过硬编码模型 ID 绕过服务端授权。

### 修改后图标或代码没有更新

在 Magpie 插件页面将插件关闭再开启。如果仍未更新，重启 Magpie。

## 卸载

先删除登录凭据，再移除插件：

```bash
magpie plugin logout codebuddy-enterprise
magpie plugin rm <添加时使用的路径或包名>
```

图标来自本机 CodeBuddy 客户端随附的资源，并已内嵌到插件配置中，显示时不需要联网加载。
