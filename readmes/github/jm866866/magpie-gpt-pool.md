# GPT 生图号池 (`magpie-gpt-pool`)

> 清爽极简的 Magpie 多账号号池管理、文本对话与生图额度调度插件。
> 支持**网页 OAuth 一键登录**与**TXT 批量导入**、优先号池置顶、实时额度统计、后台定时巡检与多账号智能故障转移。

## 界面与效果预览

### 1. 总览驾驶舱（实时额度监控、健康度与一键同步到 Magpie 供应商）

![GPT 生图号池驾驶舱预览](./docs/dashboard-preview.jpg)

### 2. Magpie 对话直接调用默认生图模型出图示例

![Magpie 默认生图模型出图示例](./docs/image-generation-demo.jpg)

## 核心特性

- **桌面端驾驶舱界面**：左侧固定导航栏 + 右侧全宽工作区，内置 SVG 可用率环形图、剩余总额度统计、健康度分布条、调用成功率监控与终端风格调度日志。
- **双模主题**：默认清爽浅色模式，左下角支持一键切换暗黑模式（纯内存态，不写浏览器存储）。
- **双通道入池与续期**：
  - **网页一键登录（单号推荐）**：标准 OpenAI OAuth PKCE 流程，支持跳转浏览器自动回传（`127.0.0.1:1455`）或复制链接到无痕/异机浏览器粘贴回调，自动保存 `refresh_token` 并支持过期自动续期。
  - **TXT 批量导入**：支持拖拽或直接粘贴编辑、格式预览、跳过错误行、单批最多 100 条（累计最多 1000 个账号），以及独立的命令行批量导入工具。
- **文本 + 生图完整调度**：
  - **文本模型**：自动适配 Codex `/responses` 与 ChatGPT Web 文本模型（如 `gpt-6-luna`、`gpt-5.6-luna`、`gpt-5.6-terra`、`auto` 等），支持首选号池、均匀轮转与 401/429 自动故障转移。
  - **生图与修图模型**：支持 `gpt-image-2`、`gpt-image-2.6`、`gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`，支持文生图、多图参考编辑、PNG 透明蒙版合成以及 2.6 系列 GIF 动图生成。
- **大号池高效管理**：支持脱敏邮箱 / 槽位 / 套餐实时搜索、状态快筛、优先号池置顶、后台定时巡检（仅查 `/conversation/init`，不消耗生图次数）。
- **独立隔离**：
  - 插件显示名：`GPT 生图号池`
  - 独立内部 Provider ID：`gpt-pool-pro`（独立隔离，不与其他插件冲突）
  - 独立本地服务端口：`37988`（仅绑定 `127.0.0.1`）
  - 独立本地存储目录：`~/.magpie-gpt-pool`（可通过 `MAGPIE_GPT_POOL_HOME` 自定义）

## 环境要求

- **Node.js**：`>= 20`（Magpie 插件宿主内置运行，零第三方 npm 运行依赖）
- **Python 3**（使用后台 HTTP 登录、ChatGPT Web 文本或生图/额度查询时需要）：
  - 首次调用 Python Worker 时，插件会自动在 `~/.magpie-gpt-pool/python-venv` 创建独立虚拟环境并安装 `curl_cffi>=0.11,<1`，不会修改系统全局 Python 环境。
  - **Debian / Ubuntu 用户**请提前确保已安装虚拟环境组件：`sudo apt install python3-venv`。
  - 如需指定 Python 解释器路径，可设置环境变量 `MAGPIE_GPT_POOL_PYTHON`。

## 在 Magpie 中安装

打开 Magpie → **「插件」** → **「发现」** → 在最底部输入框填入仓库地址并点击 **「安装」**：

```text
https://github.com/jm866866/magpie-gpt-pool
```

（或简写 `github:jm866866/magpie-gpt-pool`），安装完成后重启 Magpie 即可在左侧菜单打开 **GPT 生图号池**。

## TXT 批量导入格式与命令行用法

支持 `----` 或 `---` 分隔，忽略空行与 `#` / `//` 注释行，单文件不超过 1 MiB、单批不超过 100 个账号：

```text
# 1. 标准三字段（邮箱 + 密码 + Base32 TOTP 密钥）
user1@example.com----password----BASE32TOTPSECRET

# 2. 附带邮箱链接（仅作元信息识别，不会自动访问）
user2@example.com----password----BASE32TOTPSECRET----https://mail.example.com/inbox

# 3. 附带 JWT access_token（未过期且通过上游校验时直接复用）
user3@example.com----password----BASE32TOTPSECRET----eyJhbGci...

# 4. 五字段（附带 JWT 与 RefreshToken 或邮箱链接）
user4@example.com----password----BASE32TOTPSECRET----eyJhbGci...----rt_refresh_token

# 5. 无 2FA 账号（两字段，或第三列留空）
user5@example.com----password
```

也可直接通过命令行工具检查格式或导入（注意：**不支持多个 CLI 进程同时并发写入同一个号池目录**）：

```bash
# 仅校验 TXT 格式，不触发登录
node bin/import.mjs --dry-run accounts.txt

# 批量导入并指定 HTTP(S) 代理
node bin/import.mjs --file accounts.txt --proxy http://127.0.0.1:7890 --i-own-these-accounts
```

## 环境变量说明

| 环境变量 | 说明 |
| :--- | :--- |
| `MAGPIE_GPT_POOL_HOME` | 自定义本地加密号池、配置、统计与 Python 虚拟环境目录（默认 `~/.magpie-gpt-pool`） |
| `MAGPIE_GPT_POOL_PYTHON` | 指定用于初始化隔离虚拟环境的 Python 3 可执行文件路径 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 统一指定 Node 与 Python 侧访问上游时使用的 HTTP(S) 代理 |
| `MAGPIE_GPT_POOL_AUTO_PROXY` | 设为 `1` 时允许 Python Worker 在未显式配置代理时自动探测本机常见 HTTP 代理端口（`7890` / `7897` / `10809`，默认关闭） |

## 安全模型与已知边界

- **本地加密存储**：账号凭证使用 AES-256-GCM 加密保存在 `~/.magpie-gpt-pool/pool.enc.json`（权限 `0600`），密钥位于同目录 `master.key`（权限 `0600`）。**注意**：这是基于本机文件权限的隔离加密，并非硬件级 OS Keychain；同一操作系统用户下的其他进程理论上可以读取这两个文件。
- **敏感信息隔离**：Magpie 的插件授权存储、统计文件（`pool-stats.json`）、调度日志（`pool-events.jsonl`）与前端页面均只保存/展示脱敏邮箱与槽位哈希（`s<10位十六进制>`），不写入明文邮箱、密码、2FA 密钥或 Token。
- **仅限回环访问**：本地 GUI 服务严格绑定 `127.0.0.1`，要求页面随机 Capability Token 与 `Origin: null`，禁止局域网访问。
- **传输安全**：所有登录与上游 HTTPS 请求均强制开启 TLS 证书校验（`verify=True`）。

## 本地开发与验证

```bash
npm run check
npm test
npm run test:python
```

## 免责声明

本项目仅供个人管理自有账号及学习研究使用，**不提供、不出售、不分享任何第三方账号**。使用本项目时请自行遵守 OpenAI 及相关平台的服务条款与所在地法律法规，因违规使用导致的账号封禁或其他风险由使用者自行承担。

## 开源协议

本项目采用 **MIT License** 开源，完整版权与许可声明见 [LICENSE](./LICENSE)。
