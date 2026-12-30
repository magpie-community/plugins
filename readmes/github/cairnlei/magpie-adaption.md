# magpie-adaption

[Magpie](https://usemagpie.ai/) 的 **AdaPtion** 供应商插件，支持 **API Key 登录、模型列表拉取、OpenAI 兼容聊天与可用积分（余额）显示**。

- Provider ID：`adaption`
- API 地址：`https://api.prod.adaptionlabs.ai/api/v1`（OpenAI 兼容）
- 支持 Key 格式：`pt_live_…`

---

## 功能特性

- **API Key 登录**：支持在 Magpie 界面或命令行粘贴 `pt_live_…` API Key 登录，凭据由 Magpie 保存在本地 `plugin-auth.json`，支持登录多个 Key / 多个账号。
- **实时可用积分（余额）显示**：在供应商卡片与 Quota（配额）面板中以 `1,000.00 credits` 的形式展示余额，不会被误认为美元金额。
- **模型与聊天**：自动拉取 `/models` 模型列表（并合并本地已配置的模型），通过 `loader` 透传 `Authorization: Bearer` 进行标准聊天请求。
- **零第三方依赖**：纯原生 ESM（`fetch`），直接运行在 Magpie 自带的 Bun 插件宿主中，无需额外 Node 依赖或本地代理端口。
- **缓存与限流保护**：成功结果缓存 60 秒、错误缓存 20 秒；并发查询合并为单次请求；单次请求 10 秒超时并支持宿主取消信号（`AbortSignal`）。

## 原理说明

AdaPtion 的常规账单/余额端点（如 `/dashboard/billing/*`、`/user/balance`、`/api/v1/users/me`）对 `pt_live_…` API Key 返回 404 或 403，而 Magpie 自定义供应商原生的 `balance.method=POST` 又无法携带 JSON 请求体，因此内置余额探测无法直接读取 AdaPtion 余额。

本插件使用 AdaPtion 官方文档提供的**只读预估接口** `POST /api/v1/datasets/invent`，传入固定参数 `estimate: true` 获取返回中的 `available_credits` 字段（团队可用积分）：

```http
POST https://api.prod.adaptionlabs.ai/api/v1/datasets/invent
Authorization: Bearer <your-api-key>
Content-Type: application/json

{"domains":["academic_education"],"rows":1,"estimate":true}
```

返回示例（示意数值）：

```json
{
  "estimate": true,
  "id": null,
  "status": null,
  "estimated_credits": 1,
  "available_credits": 1000.0
}
```

因为 `estimate` 为 `true` 且返回的 `id`、`status` 均为 `null`，该请求**只询价，不创建数据集、不启动任务、不消耗积分**。

## 安装

### 从 GitHub 安装（推荐）

在 Magpie 窗口打开 **Plugins（插件）→ Add plugin（添加插件）**，输入：

```text
github:cairnlei/magpie-adaption
```

或使用命令行：

```bash
magpie plugin add github:cairnlei/magpie-adaption
```

### 本地目录安装（开发调试）

```bash
git clone https://github.com/yuanlei1997/magpie-adaption.git
magpie plugin add /path/to/magpie-adaption
```

## 登录与管理 API Key

### 首次登录

命令行执行（提示输入时粘贴 `pt_live_…` 回车）：

```bash
magpie plugin login adaption
```

或在 Magpie 窗口：**Providers（供应商）→ AdaPtion → Sign in（登录）**，粘贴 API Key 保存。

登录后可用以下命令验证余额与聊天：

```bash
magpie quota
magpie provider test adaption
```

### 添加多把 API Key（多账号）

如果有多把 AdaPtion Key（例如属于不同团队/积分池），重复执行：

```bash
magpie plugin login adaption
```

> 注意：重复执行 `plugin login` 是**新增账号**，Magpie 会把它存为 `adaption#xxxxxx` 并保留原有 Key。Quota 面板会分别为每个 Key 显示余额（按尾号 `…xxxx` 区分）。

### 更换或删除已保存的 API Key

如果想**替换**旧 Key（而不是追加新 Key），请先登出再登录，避免旧 Key 残留继续参与调用：

```bash
# 登出 AdaPtion 下所有已保存的插件账号
magpie plugin logout adaption

# 重新登录新 Key（如需多把 Key，可再次执行追加）
magpie plugin login adaption
```

操作后如果界面未及时刷新，在 **Plugins → Installed** 中把 `magpie-adaption` 关闭再开启一次即可。

## 迁移已有的手配自定义 `adaption` 供应商

如果你在安装本插件前，已经在 Magpie 中用 **Custom vendor（自定义供应商）** 手动添加过 id 为 `adaption` 的供应商（配置目录 `providers.json` 里带有 `"chat"` 字段），直接登录插件后，Magpie 会将其视为两个不同来源：

- 原自定义 `adaption`（负责 `adaption/<model>` 模型，但不显示余额）
- 插件提供的 `adaption-plugin`（显示余额卡片）

如果只想保留原来的 `adaption` 卡片和模型名（`adaption/<model>` 不变），并让插件接管它：

1. **备份配置**：先复制 Magpie 配置目录中的 `providers.json` 和 `plugin-auth.json` 备份。
2. **合并供应商来源**：编辑 `providers.json`，找到 `id` 为 `adaption` 的条目，**仅删除其中的 `"chat"` 和 `"baseAPI"` 字段**，保留 `id`、`key`、`models`、`pickedFrom`、`accountConcurrency`、`proxy` 等字段不变。
3. **登录并重启**：确保已通过 `magpie plugin login adaption` 保存了 API Key，然后重启 Magpie（桌面端在 Plugins 页关闭再开启插件，服务部署则重启对应服务）。
4. **验证**：运行 `magpie models` 和 `magpie quota`，确认只看到一个 `adaption` 供应商、模型勾选未变且显示余额。

> 提示：不建议直接用 `magpie plugin rm` 卸载重装来处理同名冲突，因为移除插件时 Magpie 可能会一并清除 `providers.json` 里该 ID 的模型勾选（`models` / `pickedFrom`）记录。如果误删，可从备份的 `providers.json` 中恢复这些字段。

## 本地开发与测试

无需安装第三方依赖，使用 Node.js（18+）或 Bun 即可运行单元测试：

```bash
node --test test/plugin.test.mjs
# 或
bun test
```

## License

MIT
