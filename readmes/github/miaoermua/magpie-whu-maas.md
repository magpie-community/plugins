# 武汉大学 MAAS for Magpie

武汉大学大模型服务平台（MAAS，`maas.whu.edu.cn`）的 Magpie/OpenCode 插件。模型调用必须使用 API Key；插件通过 `session_id` 自动导入 API Key 并读取实时额度。

## 使用前申请（必需）

请先登录"智慧珞珈"，进入 **智慧珞珈 - AI 智能体 - 大模型API申请（试用）** 提交申请，并等待审批通过、获得 API Key 后再配置本插件。未申请或未获批的 Key 无法通过平台鉴权。

申请获批后，在 MAAS 平台创建/获取 API Key；之后再按下方步骤添加插件并登录。申请入口名称以学校平台当前页面显示为准。

## 安装和登录

1. 打开 Magpie，进入 **扩展 → 插件 → 发现**。
2. 滚动到发现页最底部的 **"已有想装的？"**，填入 `https://github.com/miaoermua/magpie-whu-maas` 并安装。
3. **首次登录：**进入 **扩展 → 插件 → 已安装**，找到「武汉大学 MAAS」，点击「登录」并选择登录方式。
4. 也可以使用原有入口：进入 **模型 → 供应商 → 添加供应商**，选择 **武汉大学 MAAS**，然后选择登录方式。

注意：`session_id` 只会作为 MAAS Dash 回调的登录状态提交；插件不会读取浏览器数据，也不会自动执行本地命令。

### 方式一：用 session_id 登录（推荐，自动导入 API Key）

1. 在浏览器中登录 MAAS 后台，按 **F12** 打开开发者工具。
2. 打开 **Network（网络）**，选择 **All（全部）**，再进入 MAAS **虚拟密钥**页面，等待密钥列表加载。
3. 在请求列表中选择 `/_dash-update-component?endId=...` 的 **POST** 请求。若列表很长，可筛选 `_dash-update-component`。
4. 在右侧打开 **Payload（载荷）/ Request（请求）**，找到 `state` → `login-store` → `data` → `session_id` 并复制值。注意它在**请求体**里，不在响应结果里。
5. 回到 Magpie 的「武汉大学 MAAS」登录窗口，把值粘贴到 **sessionId** 栏。插件会用它调用同一密钥列表回调、自动导入 API Key，再通过 `/models` 验证。

若无法查看请求体，可右键选择 **Copy → Copy as cURL**（macOS/Linux）或 **Copy as PowerShell**（Windows），只在本机文本编辑器中检查请求体并提取上述路径。无需执行复制的命令；它包含可访问 MAAS 账户的会话凭据。不要分享、公开粘贴或提交到代码库。只想使用 API Key 时可选择方式二。

### 方式二：直接填写 API Key

从 MAAS「虚拟密钥」页面复制 API Key，在 Magpie 选择「直接填写 API Key」登录。插件不对 Key 的长度或前缀作假设，以 `/models` 验证结果为准。

- 默认 Provider：`whu-maas`
- 默认 API 地址：`https://maas.whu.edu.cn/v1`（OpenAI 兼容 Chat Completions）

若需修改 API 地址，可在插件选项里设置 `baseURL`。

---

## Token 用量与积分

插件在保持响应流式透传的同时，统计 OpenAI 格式 JSON/SSE 返回中的 `usage` 字段（输入、输出、总 token、缓存输入 token），按账户记录在 Magpie 配置目录下的 `whu-maas-usage.json`。账本只保存哈希账户标识和用量统计，不保存 API Key 或 session_id。

使用 session_id 登录时，插件会自动调用平台仪表盘回调读取实时数据：

- 积分进度按「本月消费 ÷ 每月预算」计算，同时显示今日消费和历史总消费。本月消费通过平台「消费明细」回调查询当前自然月（按 Asia/Shanghai 日历）；查询失败时只显示未读取，不拿历史总消费冒充本月消费。
- Token 总量上限（如 250.4M）与已用 → 显示平台 Token 进度。
- 同时保留插件本地的 token 累计窗口（不影响调度）。

直接填写 API Key 登录时没有 session_id，无法读取门户实时额度，只显示"初始总积分 300（参考）"，不代表当前剩余积分；`totalPoints` 选项可修改这个参考值。

## 验证状态说明

仪表盘字段、消费明细回调和虚拟密钥回调请求格式已从 HAR/curl 信息确认；消费明细回调（`spend-start-date` / `spend-end-date` → `spend-total`）用于读取本自然月消费，密钥列表返回 `keys-grid.rowData`，Key 位于每一行的 `key` 字段。插件会动态读取页面 `_dash-config` 的 Dash `end_id`，并将输入和状态按 MAAS 回调要求提交。实际账户登录由用户在 Magpie 中完成；`session_id` 是敏感会话凭据，切勿分享或提交到代码库。

## 开发和测试

```sh
npm test
```

测试使用模拟 fetch 响应，不发起真实 MAAS 登录，覆盖模型列表映射、API Key 验证、从 Dash 请求体提取 session_id、虚拟密钥回调导入、仪表盘额度解析、token 用量解析和凭据不落盘。

英文版见 [README_en.md](README_en.md)。

## 免责声明

本插件仅用于测试、学习、研究，请勿用于非法用途。请遵循武汉大学 MAAS 使用规定，作者不对产生的后果负责。
