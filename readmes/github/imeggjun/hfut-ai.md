# HFUT AI

在 [Magpie](https://usemagpie.ai/) 或任意 OpenAI 兼容客户端中使用合肥工业大学 AI4S 平台模型。社区维护，非学校官方客户端。

- **安全隔离**：仅监听本机 `127.0.0.1`，使用独立 Chrome profile 完成学校统一认证，不读取日常浏览器 Cookie 或系统钥匙串。
- **双模式共用**：支持 Magpie 插件模式与 macOS / Windows / Linux 独立运行，共用同一套本地代理、配置与登录态。
- **开箱即用**：内置工具调用完整性校验、临时故障退避重试与用量额度查询。
- **长期运行加固（v0.4.2）**：登录失败冷却与 401 日志合并、暂停弹窗后的低频自动恢复、浏览器多余标签收敛、管理接口 403 负缓存降级与统一版本来源。
- **小预算空回答自愈（v0.4.3）**：请求显式设置了不超过 512 的输出上限、且上游因推理耗尽预算只返回空正文（`finish_reason=length`）时，自动提至 1024 重试一次；带工具定义或工具调用截断的回答仍严格拒绝，不放宽完整性校验。

> **使用前准备**：Google Chrome、Node.js 22+、校园网环境，以及 AI4S API Key（前往[学校信息门户](https://one.hfut.edu.cn/) → 业务系统 → 教学科研 → AI4S 科研一体化平台 → API 与模型接入 → 创建密钥）。

---

## 方式一：接入 Magpie（推荐）

### 1. 安装插件

```bash
magpie plugin add github:imeggjun/hfut-ai
```

> 也可以在 Magpie「插件 → 发现」中搜索 `hfut-ai` 安装，或克隆到本地目录后执行 `magpie plugin add "$PWD"`。

### 2. 登录与使用

1. 在 Magpie 的 **插件 → HFUT AI → 填写 AI4S API Key** 中粘贴密钥本身（**不要加 `Bearer` 前缀**）。
2. 自动弹出专用 Chrome 窗口后，正常完成学校统一认证；登录成功后窗口自动关闭并转入后台无窗口运行。
3. 在 Magpie 中选择 `hfut-ai/` 开头的模型即可使用，账号卡片会同步显示每日额度与用量。

常见可用模型：`DeepSeek-V4.1-Flash`、`GLM-5.3`、`GLM-5.3-Flash`、`Qwen3.8-Flash`（以平台账号页面为准，[查看四款模型小样本评测](bench/REPORT.md)）。

---

## 方式二：独立运行（任意 OpenAI 兼容客户端）

### 1. 启动本地代理

```bash
git clone https://github.com/imeggjun/hfut-ai.git
cd hfut-ai
npm ci
node bin/hfut-ai.mjs start --daemon   # 后台启动代理
node bin/hfut-ai.mjs login            # 打开专用 Chrome 完成学校统一认证
```

### 2. 客户端配置

| 配置项 | 填写内容 |
| --- | --- |
| **Base URL** | `http://127.0.0.1:8787/v1` |
| **API Key** | AI4S 平台签发的密钥（不加 `Bearer`） |
| **Model** | 原始模型 ID，例如 `GLM-5.3`（**不加** `hfut-ai/` 前缀） |

也可以在浏览器访问 `http://127.0.0.1:8787/login` 打开本地控制台。

### 3. 常用命令

```bash
node bin/hfut-ai.mjs status --json                # 查看代理、登录与并发状态
node bin/hfut-ai.mjs models --api-key <AI4S_KEY>  # 查看可用模型与 Token 上限
node bin/hfut-ai.mjs usage [--json]               # 查看每日额度与分模型用量
node bin/hfut-ai.mjs logs --lines 50              # 查看后台日志（已脱敏）
node bin/hfut-ai.mjs doctor --network             # 一键环境与连通性诊断
node bin/hfut-ai.mjs stop                         # 关闭代理和专用 Chrome（保留登录态）
node bin/hfut-ai.mjs logout                       # 清除专用 Chrome 的学校登录态
```

---

## 进阶说明（按需展开）

<details>
<summary><strong>配置项与数据目录</strong></summary>

配置优先级：**命令行参数 > 环境变量 > `<数据目录>/config.json` > 默认值**。使用 `node bin/hfut-ai.mjs config show|get|set|unset|path` 管理，Magpie 与独立模式共用同一份配置。

```bash
node bin/hfut-ai.mjs config set maxConcurrency 2
node bin/hfut-ai.mjs config set loginHoldMs 180000   # 登录过期时挂起等待，登录后自动续传
node bin/hfut-ai.mjs config set webRecovery true
```

| 配置项 | 说明 | 默认值 |
| --- | --- | --- |
| `port` / `target` / `gateway` | 本地端口、内网目标、WebVPN 网关 | `8787` / `http://172.31.243.207` / `https://webvpn.hfut.edu.cn` |
| `chromePath` / `nodePath` | 手动指定 Chrome / Node.js 22+ 路径 | 自动探测 |
| `bufferChat` | 缓冲校验完整响应，保证工具调用不截断 | `true` |
| `webRecovery` | 网页工具触发 400 审核拒绝时降级重试 | `false` |
| `maxConcurrency` | 代理最大并发数（1–16） | `4` |
| `loginHoldMs` | 登录过期挂起等待毫秒数（`0` 为立即 401） | `0` |
| `watchdogMs` | 浏览器断连自动恢复检查间隔（`0` 关闭） | `30000` |
| `logRequests` | 请求日志开关 | `true` |
| `apiKey` | 可选：本地保存 AI4S 密钥（`0600`） | 空 |

**长期运行推荐配置**（减少登录过期瞬间的 401 洪流与并发压力）：

```bash
node bin/hfut-ai.mjs config set loginHoldMs 180000
node bin/hfut-ai.mjs config set maxConcurrency 2
node bin/hfut-ai.mjs config set watchdogMs 60000
```

若当前 AI4S API Key 无管理接口权限，`/v2/billing/me` 会返回 403；v0.4.2 会按账号缓存该结果 15 分钟并给出明确提示，不再每分钟重复轮询，也不会影响 `/v1/chat/completions` 正常使用。

数据目录：`HFUT_AI_DATA_DIR` > `~/.local/share/hfut-ai`（macOS 新安装为 `~/Library/Application Support/hfut-ai`），存放独立 Chrome profile、`config.json`、`daemon.json` 与 `daemon.log`。

</details>

<details>
<summary><strong>长对话缓冲、故障重试与网页审核恢复</strong></summary>

- **工具调用缓冲（`bufferChat`）**：默认对上述四款模型的 `POST /v1/chat/completions` 先收取完整 JSON（上限 32 MiB），校验工具参数完整后再按客户端要求输出 JSON 或标准 SSE（等待期间每 15 秒发送保活注释）。如需原始透传，设置 `config set bufferChat false` 或 `HFUT_AI_BUFFER_CHAT=0`。
- **临时故障重试**：遇到断流、残缺 JSON、408、临时 429 或常见 5xx 时，在交付正文前最多重试 2 次（默认间隔 3s / 8s，遵守 `Retry-After`）。登录失效、权限不足、额度不足或长度截断不重试。
- **网页工具 400 恢复（`webRecovery`）**：默认关闭。开启后，若上游明确因输入审核返回 `data_inspection_failed` 且能对应到完整的 `web_fetch` / `web_search` 工具批次，仅在请求副本中标记该批网页资料缺失并重试一次，普通回答开头附带缺失提示。
- **Token 上限回退**：优先使用平台返回值；平台未声明时，DeepSeek 回退 `1,048,576 / 393,216`，其余三款回退 `1,000,000 / 131,072`。

</details>

<details>
<summary><strong>常见问题排查</strong></summary>

| 现象 | 处理方法 |
| --- | --- |
| 学校已登录，仍提示缺少/无效 API Key | 在 Magpie 插件或客户端重新填写 AI4S 密钥（不加 `Bearer`） |
| 学校会话过期，或误关登录窗口 | 在 Magpie 卡片点击「切换登录窗口」或运行 `hfut-ai login`，无需更换密钥 |
| 代理版本或目标不匹配 | 执行 `node bin/hfut-ai.mjs stop` 停掉旧代理后重试 |
| 找不到 Chrome 或 Node.js | 运行 `node bin/hfut-ai.mjs doctor` 定位，并通过 `config set chromePath` / `nodePath` 指定 |
| 登录过期导致长任务中断 | 设置 `config set loginHoldMs 180000`，重新登录后等待中的请求会自动继续 |
| 高并发下请求失败 | 调低 `maxConcurrency`（建议 `1`–`2`） |

</details>

<details>
<summary><strong>开发、测试与许可</strong></summary>

- **单元测试**：`npm test`（40 项，覆盖代理、并发、配置、状态、缓冲兼容与 Magpie 插件规范）。
- **端到端测试**：`npm run test:e2e`（15 阶段，使用真实 Chrome + 本地模拟网关，无需真实学校账号）。
- **隐私与安全**：代理仅监听 `127.0.0.1` 并校验 `Host` / `Origin`，日志查看默认脱敏；请勿提交任何 API Key、Cookie 或含凭据的截图。
- **开源许可**：代码采用 [MIT 许可](LICENSE)。[校徽](assets/hfut-logo.png)来自[合肥工业大学官网](https://www.hfut.edu.cn/images/favicon.ico)，版权归学校所有。

</details>
