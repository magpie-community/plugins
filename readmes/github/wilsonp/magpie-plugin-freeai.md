# magpie-plugin-freeai

适用于 [Magpie](https://usemagpie.ai) 与 [OpenCode](https://opencode.ai) 的 **FreeAI** 插件，通过 API Key 接入 FreeAI 的 OpenAI 兼容接口（`https://www.freeai.com/api/v1`）。

## 功能特性

- **API Key 认证**：支持在 Magpie 界面或 CLI 中直接输入 FreeAI API Token 完成配置。
- **零外部依赖**：基于标准 ES Module（`index.mjs`）与运行时内置 `fetch` 实现，无需安装额外 npm 依赖。
- **预设自动路由模型**：内置 FreeAI 常用免费路由模型：
  - `auto/coding:free`（默认，适合代码编写、测试与调试，128k 上下文）
  - `auto/chat:free`（适合快速问答，128k 上下文）
  - `auto/reasoning:free`（适合复杂推理任务，128k 上下文）
- **动态模型同步**：登录后自动调用 `GET /api/v1/models` 拉取账号下实时可用的模型列表；若网络异常则优雅降级为预设模型。

## 获取 FreeAI API Key

1. 登录 [FreeAI](https://www.freeai.com)。
2. 进入 **Settings → API** 页面创建并复制你的 API Token。

## 安装与使用

### 本地开发路径安装

```bash
magpie plugin add /path/to/magpie-plugin-freeai
magpie plugin login freeai
```

查看插件与账号状态：

```bash
magpie plugin --json
```

退出登录 / 清除凭证：

```bash
magpie plugin logout freeai
```

### 发布到社区（Magpie Discover）

1. 将本仓库推送到 GitHub。
2. 在 GitHub 仓库的 **Topics** 中添加 `magpie-plugin` 标签，Magpie 插件市场即可自动索引展示。

## 本地测试

需要 Node.js 18 及以上版本：

```bash
npm test
```
