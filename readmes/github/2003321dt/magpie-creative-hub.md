# Magpie Creative Hub

> 在 Magpie 侧边栏集中发现**免费/低门槛视频与生图通道**，并将所有已接入的生图/视频模型、共享额度与到期时间统一收敛到同一个本机管理页。
>
> A Magpie sidebar hub that recommends free/low-cost video & image platforms and aggregates all connected image/video models, shared quotas, and expiry dates behind one local UI.

---

## 核心特性 / Features

- **统一媒体模型网关总览**：自动读取本机 Magpie 网关的 `/v1/models?kind=image,video`、`/v1/magpie/accounts?models=1` 与 `/v1/magpie/quotas?kept=1`，按供应商汇总展示，一键复制完整 `provider/model` ID。
- **共享额度与免费初筛**：按账号展开共享额度窗口、重置与到期提醒，支持「仅免费」与「24 小时内到期」筛选、卡片置顶/拖拽排序和演示预览模式。
- **原生模型勾选同步**：在 Hub 内直接勾选/取消媒体模型，差量调用 Magpie 原生配置并回读校验。
- **开箱即用视频通道**：
  - **Hugging Face ZeroGPU（`free-video-hf`）**：内置 5 个公开视频模型（`wan2-2-fast`、`ltx-2-5`、`ltx-2-3`、`ltx-2-3-flf`、`hunyuan-video-1-5`），支持 Public OAuth + PKCE 浏览器登录或 Token 备用，内置 ZeroGPU 额度预检、单并发锁、任务落盘恢复与 `inconclusive` 防重发保护。
  - **Grok Video Plus（`grok-video-plus`）**：复用用户已有的 Grok 登录状态，提供 `grok-imagine-video-1.5` 定时关键帧增强视频接口。
- **安全与隐私底线**：
  - 仅监听本机回环 `127.0.0.1:17388`，强制校验 `Host`、`Origin` 与随机 `X-UI-Token`，页面零内联脚本（`script-src 'self'` CSP）。
  - 凭证统一交由 Magpie 托管，插件不收集或上传任何账号信息；默认单并发、严格免费门禁（查不到余额或存在付费风险时拒绝提交）。

---

## 推荐的免费 / 低门槛视频与生图通道

下表为本插件内置引导或聚合兼容的常用通道。**各平台免费政策、排队时长与计费口径可能随时变动，请以各平台官方页面及账号实时返回为准。**

| 平台 | 类型 | 接入方式 | 额度 / 计费特点 | 官方入口 |
| :--- | :--- | :--- | :--- | :--- |
| **Hugging Face ZeroGPU** | 视频 | 本插件内置（OAuth / Token） | 免费账号每 24h 约 300 GPU 秒，多个公开 Space 共享；需安装 Python `gradio_client` | [Tokens](https://huggingface.co/settings/tokens) |
| **魔搭 ModelScope（国内站）** | 生图 | 配合社区插件 `magpie-modelscope-hub` | 每日发放魔粒（以实际返回报价与到期批次为准） | [访问令牌](https://modelscope.cn/my/myaccesstoken) |
| **堆友 D.DESIGN** | 生图 / 视频 | 配合社区插件 `magpie-ddesign` | 堆豆余额与试用次数分开计算，实际生成可能扣堆豆 | [堆友官网](https://d.design/) |
| **即梦 AI** | 视频 | 可选官方 `dreamina-canvas` CLI（默认禁用生成） | 浏览器授权已通；赠送积分是否适用于 CLI 需自行核实，插件默认拦截提交防误扣 | [Canvas CLI](https://jimeng.jianying.com/tutorials/canvas-cli) |
| **Google Flow** | 生图 / 视频 | 可选本机 `gflow-cli`（默认停用） | 实验性非官方工具；视频使用已有订阅积分，本插件硬锁每日最多 50 积分、不充值 | [Flow 说明](https://support.google.com/flow/answer/16526234?hl=en) |
| **Grok / MiniMax Code / WorkBuddy** | 生图 / 视频 | 复用对应 Magpie 供应商插件 | 按各自订阅或混合积分规则计费，Hub 仅负责聚合展示与原生勾选同步 | Magpie 供应商页 |

> 说明：本插件不附带任何第三方 CLI 二进制、浏览器 Cookie 或账号凭据，也不绕过任何平台的鉴权、计费或配额限制。

---

## 安装 / Installation

### 环境要求

- **Node.js** `>= 22`
- **Magpie**（本机网关默认 `http://127.0.0.1:3425`）
- 可选：**Python** + `gradio_client`（仅使用 Hugging Face ZeroGPU 视频生成时需要）

### 从 GitHub 安装

```bash
magpie plugin add github:2003321dt/magpie-creative-hub
```

### 从本地目录安装

```bash
magpie plugin add /path/to/magpie-creative-hub
```

安装后在 Magpie 侧边栏打开 **Magpie Creative Hub** 即可使用总览与筛选；如需使用 Hugging Face 免费视频通道：

```bash
magpie plugin login free-video-hf
```

---

## 可选外部扩展（未配置时自动降级，不影响主功能）

| 环境变量 | 用途 | 默认探测位置 |
| :--- | :--- | :--- |
| `FREE_VIDEO_PORT` | Hub 本机页面服务端口 | `17388` |
| `JIMENG_CLI_PATH` | 可选：即梦官方 `dreamina-canvas` 可执行文件路径 | `./runtime/jimeng/dreamina-canvas(.exe)` |
| `GFLOW_HOME` | 可选：本机 `gflow` 目录（含 `.venv` 与 `local`） | `../gflow` |
| `INFINITE_CANVAS_DIR` | 可选：本机 Infinite Canvas 目录（用于可选的画布模型同步） | `../infinite-canvas` |

- 未安装或未配置以上可选组件时，插件仍可正常加载并提供媒体网关总览、额度筛选与 Hugging Face / Grok 通道。
- `canvas/modelscope.json` 与 `canvas/ddesign.json` 仅针对精确校验 SHA-256 的上游版本（`magpie-modelscope-hub 0.3.1`、`magpie-ddesign 1.3.3`），源码不一致时会安全拒绝改写。

---

## 目录结构

- `index.mjs`：Magpie 插件入口（导出 4 个供应商工厂）
- `server.mjs`：本机页面与控制接口服务（默认 `127.0.0.1:17388`）
- `core/`：目录定义、脱敏状态存储、网关聚合读取、原生配置同步与本机只读探测
- `platforms/`：Hugging Face ZeroGPU、Grok Video Plus、即梦 CLI 底座、Google Flow 适配器
- `workers/`：Hugging Face ZeroGPU Python worker 与可选 Flow 服务托管脚本
- `canvas/`：可选的 Infinite Canvas 模型同步与调用脚本
- `page/`、`ui/`：Magpie 侧边栏加载页与可视化管理界面（无内联脚本）
- `tests/`：Node 内置测试套件

## 开发与测试

```bash
npm test
```

## 许可协议 / License

[MIT](./LICENSE) © 2026 2003321dt
