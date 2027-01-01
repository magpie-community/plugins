<div align="center">
  <a href="https://github.com/originalFactor/magpie-advanced-provider">
    <img src="logo.svg" alt="高级供应商 Logo" width="96" height="96">
  </a>
  <h1>Magpie 高级供应商</h1>
  <p>多供应商 · 自动压缩上下文 · 余额查询 · 供应商签到</p>
  <p>
    <a href="https://github.com/originalFactor/magpie-advanced-provider/issues">报告问题</a>
    ·
    <a href="https://github.com/originalFactor/magpie-advanced-provider/pulls">提交改进</a>
    ·
    <a href="LICENSE">MIT License</a>
  </p>
</div>

<div align="center">
  <a href="https://github.com/originalFactor/magpie-advanced-provider/stargazers"><img src="https://img.shields.io/github/stars/originalFactor/magpie-advanced-provider?style=flat-square" alt="GitHub stars"></a>
  <a href="https://github.com/originalFactor/magpie-advanced-provider/issues"><img src="https://img.shields.io/github/issues/originalFactor/magpie-advanced-provider?style=flat-square" alt="GitHub issues"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/originalFactor/magpie-advanced-provider?style=flat-square" alt="License"></a>
</div>

一个 Magpie 插件：把多个供应商统一配置在一个地方，长对话自动压缩。

## ✨ 功能一览

| | 功能 | 一句话说明 |
| :---: | --- | --- |
| 🔌 | 多协议 | 兼容 OpenAI Responses、Chat Completions、Anthropic Messages |
| 🗜️ | 自动压缩 | 消息数超限时自动压缩上下文，长对话不中断 |
| 🧩 | 多供应商 | 模板复用、备用地址、密钥池、接管路由 |
| 🔐 | Codex TLS | 按供应商启用 Codex rustls TLS 指纹，支持 HTTPS 与 WebSocket |
| 💰 | 余额查询 | 在 Magpie 侧栏按账号显示余额 |
| 📅 | 供应商签到 | 内置预设定时签到，也支持自定义代码与 WAF 验证 |
| 🖥️ | 图形化配置 | 可视化配置页，也可直接导入/导出 JSON |

```mermaid
flowchart LR
    M["Magpie"] --> P["高级供应商"]
    P --> R["OpenAI Responses"]
    P --> C["Chat Completions"]
    P --> A["Anthropic Messages"]
```

> 仓库与包名：`magpie-advanced-provider`（原 `magpie-autocompact`）。状态目录仍为 `magpie-autocompact`，已有会话与签到状态保留。

<details>
  <summary>📖 目录</summary>

- [功能一览](#-功能一览)
- [安装](#-安装)
- [快速上手](#-快速上手)
- [功能说明](#-功能说明)
  - [多地址与密钥池](#-多地址与密钥池)
  - [Codex TLS 指纹](#-codex-tls-指纹)
  - [接管路由](#-接管路由)
  - [余额查询](#-余额查询)
  - [自动压缩](#-自动压缩)
- [文档](#-文档)
- [贡献](#-贡献)
- [许可证](#-许可证)
- [致谢](#-致谢)

</details>

## 🚀 安装

需要已安装 Magpie，且 `magpie` 命令可用。

```powershell
magpie plugin add magpie-advanced-provider
```

也可以在 Magpie 的插件页面安装。

<details>
  <summary>🔄 从旧版本升级</summary>

1. 备份旧配置：复制旧配置页“JSON 源码”的完整 JSON，或运行 `magpie plugin options <旧插件名>`。
2. 更新插件，打开配置页，在“导入/导出”页粘贴备份 JSON 或选择文件，点击“载入草稿”后保存。
3. 将 Magpie 插件 options 清理为 `{}`，重新加载插件、刷新模型。
4. 删除不再使用的旧 Magpie 账号及导出文件。

旧版插件名可能是 `magpie-autocompact`，可用 `magpie plugin list` 核对。详见[配置迁移与导入导出](docs/development.md#配置迁移与导入导出)。

</details>

## 🧭 快速上手

1. **打开配置页**：点击插件配置页，或访问 `http://127.0.0.1:37461/`。
2. **添加供应商**：用表单填写，或编辑 [`examples/options.jsonc`](examples/options.jsonc) 后，在“导入/导出”页粘贴/选择 JSON，点击“载入草稿”并保存。自用配置见 [`examples/selfuse.jsonc`](examples/selfuse.jsonc)。
3. **选择模型**：刷新模型后选择，例如 `responses-main/coder`。

| 🏠 不启动 Magpie？ | 🔐 保护凭据 | ⚠️ 安全提醒 |
| --- | --- | --- |
| 安装 Bun 后运行 `npm install && npm run service`，再访问同一地址 | 在“导入/导出”页设置备份密码，生成加密 JSON（AES-256-GCM） | 配置页是可信管理入口，无独立密码；能访问即可看到密钥 |

## 🧩 功能说明

### 🌐 多地址与密钥池

`baseURL` 填数组、`key` 用账号池时，同一请求内自动轮换。

WebSocket 和 Responses 原生压缩（`compaction_trigger`、`/responses/compact`）仅通过实际请求判断能力。遇到明确拒绝、WebSocket 新连接首事件前断开或原生压缩完成却缺少有效压缩内容时，记录“不支持”60 秒。期间 WebSocket 请求直接走 HTTP，原生压缩跳到下一种方式。标记按供应商、地址和凭据隔离，原生压缩还按模型隔离。可在「供应商 → 基本 → 暂不支持的能力」查看到期时间或提前移除。到期或移除后，下一次实际请求正常尝试。成功请求不写标记，刷新列表和标记到期均不发送探测请求。

| 特性 | 行为 |
| --- | --- |
| 🔁 轮换顺序 | 先试完当前 key 的全部地址，再切换下一个 key |
| ♻️ 失败处理 | 失败项移到队尾，成功后不再轮换 |
| 🧾 重试 | 可选 `retry`，默认关闭 |
| ⚠️ 注意 | 地址与密钥须属于同一服务，切换可能重复计费 |

```json
{
  "baseURL": ["https://primary.example/v1", "https://backup.example/v1"],
  "key": { "id": "pool", "keys": ["key-1", "key-2"] },
  "models": ["your-model-id"]
}
```

### 🔐 Codex TLS 指纹

在供应商的「连接 → 传输与安全」中开启「使用 Codex TLS 指纹」，或设置 `useCodexTls: true`。默认关闭，支持默认模板、命名模板与供应商覆盖。

```json
{
  "baseURL": "https://example.com/v1",
  "key": "your-api-key",
  "useCodexTls": true
}
```

开启后通过 `codexrequest-node` 使用 Codex 的 rustls/AWS-LC TLS 配置，覆盖推理、压缩、模型发现、图片、原生搜索、余额及签到的 `ctx.fetch`，WSS 握手也使用相应 TLS 配置。摘要遵循目标供应商的开关。HTTP 自动协商 HTTP/2 或 HTTP/1.1，`http1Only: true` 强制 HTTP/1.1，`rejectUnauthorized` 继续控制证书校验。`useCodexHeaders` 独立控制请求头和客户端身份。

HTTP 与 WSS 均遵循供应商的代理设置。运行环境为 Node.js 22.15+ 或 Bun 1.4.5+。依赖包内置平台原生模块；缺少匹配二进制时，安装脚本使用 Rust/Cargo 和 C/C++ 工具链从源码构建。

### 🌐 供应商代理

在供应商的「连接 → 代理」中选择连接方式。默认模板和命名模板也可配置，供应商自身设置优先。

| 方式 | 行为 |
| --- | --- |
| 直连 | 直接连接上游，绕过环境变量和系统的应用代理 |
| 系统代理（默认） | 优先读取服务进程的 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY`，遵循 `NO_PROXY`；未设置代理环境变量时读取 Windows、macOS 的手动系统代理及绕过列表。Linux 使用环境变量 |
| Magpie 代理 | 读取 `$XDG_CONFIG_HOME/magpie/settings.json` 的 `proxy` 设置；空值沿用系统代理 |
| 自定义 HTTP 代理 | 使用指定 HTTP(S) 代理，支持用户名密码认证，始终经过此代理 |

```json
{
  "baseURL": "https://example.com/v1",
  "key": "your-api-key",
  "proxy": { "mode": "custom", "url": "http://127.0.0.1:7890" }
}
```

`proxy.mode` 可选 `direct`、`system`、`magpie`、`custom`，`custom` 必须提供 `proxy.url`。带认证的地址写成 `http://用户名:密码@主机:端口`，特殊字符使用 URL 编码。代理作用于推理、原生压缩、图片、搜索、模型列表、余额、签到及相关 WAF 验证请求，也覆盖 HTTP、WebSocket 与 Codex TLS 路径。Telegram 签到遵循所属供应商的代理；独立的 Telegram 扫码登录沿用服务环境代理。跨供应商摘要与接管路由使用实际目标供应商的代理。系统模式支持手动 HTTP(S) 代理；PAC 自动配置脚本请改为自定义 HTTP 代理。

### 🛣️ 接管路由

开启后只向 Magpie 注册一个供应商，按优先级在多个上游之间自动调度。

| 能力 | 说明 |
| --- | --- |
| 🎯 统一入口 | 一个公开供应商 ID，默认 `advanced-provider`，可自定义 |
| 🔀 自动切换 | 失败时按顺序尝试下一个候选 |
| 🧬 跨协议转换 | 不同协议间自动转换文本、图像与函数工具调用 |
| 🧷 会话粘性 | 同一会话优先使用上次成功的 key |
| 🗂️ 别名映射 | 支持 `main/coder`、`chat` 等目标，首个可用目标提供默认元数据 |

在「路由管理 → 对外声明」中配置公开 ID、名称与别名映射。详见[接管路由](docs/development.md#接管路由)。

### 💰 余额查询

余额、上游模型列表和 Pi 公共目录按需查询，成功结果保存在本地 SQLite 中。重启后可直接读取。普通查询命中过期快照时先返回旧值，后台刷新成功后再替换。首次查询没有快照时等待上游响应。

余额缓存默认 30 分钟（`balanceCacheMinutes`），模型列表和 Pi 目录默认 24 小时（`modelCacheHours`、`catalogCacheHours`）。连续失败从 1 分钟开始指数退避，最长 30 分钟。概览页可见时每 30 秒刷新余额，概览主动刷新和手动刷新都绕过缓存有效期与退避，等待本次查询结果。

“请求记录”页记录成功与失败请求，支持按全部 / 成功 / 失败、供应商、账号和关键字组合筛选，并展示脱敏后的入站请求、出站请求、上游响应和网关响应。默认保留最近 1 小时，可在“全局设置”调整“请求记录保留时长（小时）”，对应配置文件顶层的 `requestHistoryHours`（整数 1–8760）。超出滚动时间范围的详情自动清理，后台每分钟清理一次，读写记录时同步清理。

在 Magpie 侧栏按账号显示余额，签到预设与自定义脚本也可通过 `ctx.queryBalance()` 查询当前账号余额。

| 预设 | 说明 |
| --- | --- |
| `openai` | OpenAI 兼容 billing 接口 |
| `deepseek` | DeepSeek `GET /user/balance` |
| `sub2api` | `GET usage` 的 `remaining` |
| `newapi` | `balance_key` 查 `/api/user/self` |
| `anyrouter` | 动态 Cookie 查 `/api/user/self` |
| `none` | 不查询 |

也支持自定义查询（函数体、上传 JS 模块或本地模块）。NewAPI / AnyRouter 需填写 `balance_key`；12ZX 使用 NewAPI 余额预设。详见[余额查询](docs/development.md#余额查询)。

### 🗜️ 自动压缩

在「压缩策略」中设置两种上限。「消息超限后」支持多选，按原生压缩、模型摘要、本地打包的顺序尝试已选方式。清空选择可关闭消息超限压缩。原生压缩和模型摘要共用「压缩超时」，默认每次尝试 25 秒。

| 触发条件 | 可选策略 |
| --- | --- |
| 📨 消息数超限 | Responses 原生压缩、模型压缩、本地打包 |
| 🔢 调用次数超限 | 仅轮换会话 ID、压缩并重建短对话、总结后开启新会话 |
| ⚡ 同时超限 | 优先会话重建，失败时按消息超限策略继续 |

```json
{
  "compactionMode": ["model", "pack"],
  "compactionTimeoutMs": 25000,
  "summary": { "useCurrentModel": true },
  "maxMessages": 80,
  "compactionTargetRatio": 0.5,
  "maxRetainedRatio": 0.8,
  "maxRequests": 40,
  "sessionRotationFormat": "dialogue",
  "compactionNotice": true,
  "sessionRotationNotice": true
}
```

详见[压缩与响应行为](docs/development.md#压缩与响应行为)。

## 📚 文档

| 文档 | 内容 |
| --- | --- |
| [自定义签到](docs/checkin.md) | 自定义签到代码、Telegram 账号与预设；12ZX 支持通过 `checkin.targetBalance` 维持目标余额，并自动续期公益余额 24 小时 |
| [开发文档](docs/development.md) | 本地开发、服务启动、完整配置参考与路由细节 |
| [配置示例](examples/options.jsonc) | 带注释的完整配置示例 |

## 🤝 贡献

欢迎通过 [Issues](https://github.com/originalFactor/magpie-advanced-provider/issues) 报告问题，或提交 Pull Request。

1. Fork 本仓库并创建分支。
2. 修改代码，补充测试，同步示例与文档。
3. 运行 `npm test`；涉及宿主注册或传输时再运行集成测试。
4. 提交 Pull Request，说明变更与验证结果。

报告问题时请提供 Magpie 版本、复现步骤和已脱敏的配置。**不要**附带真实密钥、签到令牌或对话正文。

## 📄 许可证

MIT License，详见 [`LICENSE`](LICENSE)。

## 🙏 致谢

- 感谢 Magpie 项目与所有反馈、贡献者。
- README 结构参考 [Best-README-Template](https://github.com/othneildrew/Best-README-Template)。
