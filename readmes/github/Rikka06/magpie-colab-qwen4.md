# magpie-colab-qwen4

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Provider%20Plugin%20(%3E%3D0.1.5910)-blue)](https://usemagpie.ai/docs/zh/plugins)
[![Zero Dependencies](https://img.shields.io/badge/npm%20deps-0%20(Bun%20native)-brightgreen)](#快速安装)

[Magpie](https://github.com/yetone/magpie) 的 OpenCode v1 Provider 插件：将 **Google Colab G4（RTX PRO 6000 Blackwell 96GB VRAM / 176GB RAM）** 封装为按需启停、多账号隔离、空闲自动释放的 **Qwen4-35B-A3B** OpenAI 兼容推理服务（默认 **Infernix** + DFlash2 投机解码 + INT8 KV Cache + Prefix Cache + Vision，编译/启动失败时自动回退 **SGLang**）。

> **零外部 npm 依赖**：纯 Bun 1.4+ 原生 TypeScript 实现，通过 `magpie plugin add` 安装后开箱即用，无需 `npm install` 或构建步骤。

---

## 架构总览

```mermaid
flowchart LR
    A["AI Agent / Client\n(Claude Code / Codex / OpenAI API)"] --> B["Magpie Gateway\n(:3425 / Web UI)"]
    B --> C["magpie-colab-qwen4\n(Bun Plugin Host)"]
    C -->|"OAuth PKCE / ccu-info / colab CLI\n(经由 Magpie Provider Proxy 或直连)"| D["Google OAuth & Colab API\n(可配置 HTTP 代理)"]
    C -->|"OpenSSH -L 127.0.0.1:<port>:127.0.0.1:18080\nProxyCommand: colab --auth adc ssh --proxy-mode"| E["Google Colab G4 VM\n(RTX PRO 6000 96GB)"]
    E --> F["boot_qwen4.py\nCUDA >= 13.4 + Drive 缓存\nInfernix (主力) / SGLang (回退)"]
    F --> G["infernix-serve / sglang\n127.0.0.1:18080\n/v1/chat/completions + /health"]
    C -.->|"Loopback 直连转发\n流式 SSE + activeStreams 计数"| G
```

---

## 核心特性

- **无头 OOB PKCE OAuth + 自动续期 (`auth.refresh`)**：
  - 原生实现 RFC 7636 `S256` PKCE + `state` 远程复制粘贴登录流程，适配无桌面 Linux 服务器与 Magpie Web UI。
  - 凭证动态从已安装的 `google-colab-cli`（或 `~/.colab-cli-oauth-config.json` / 插件选项）读取，源码中**零硬编码密钥**。
  - `auth.refresh` 与 `auth.usage` 全程使用原生 `fetch`（零 Python 子进程开销），并支持 Magpie 后台 `keepAlive` 自动保活与 `invalid_grant` 过期标记。
- **严格多账号隔离**：
  - 按账号稳定身份（`uid`/`email` 哈希）分配独立目录 `~/.config/magpie/colab-qwen4/accounts/<xdgSlug>/`，完全隔离 `HOME`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`0600` `adc.json`（`GOOGLE_APPLICATION_CREDENTIALS`）、`sessions.json`（`--auth adc --config`）、持久化本地转发端口（`ports.json`，从 `18081` 递增）和独立 Colab 会话名（`qwen4-<hash8>`）。
  - 完美绕过无头 Linux 上 `google-colab-cli --auth oauth2` 因缺少 OS Keyring 报错的问题。
- **按需单例冷启动与 2C2G 低内存保护**：
  - 单账号单例 `bootPromise` 锁 + `slotLock` 串行化 `maxActiveG4` 配额控制（支持达到上限时自动释放空闲实例 `auto_evict_idle`），高并发请求不会重复拉起 G4。
  - 短时控制指令（`colabControlSemaphore(2)`）与长时远端引导（`colabBootExecSemaphore(2)`）双信号量分离，防止 2C2G 宿主机 OOM，同时确保“立即释放 G4”永不被阻塞。
  - 自动探测已有活跃 G4 会话并复用；SSH 隧道遇 HTTP 429 自动 `--force` 重试且不传 `--rm`（断线重连不误杀远端 VM）。
- **高性能推理引导脚本 (`boot_qwen4.py`)**：
  - 自动检测/安装 **CUDA >= 13.4**（Blackwell `sm_120a` 硬要求）并缓存 `libcudart.so.13*` 共享库。
  - 自动拉取 `Wallawalla47/Infernix` `main` 编译 `infernix-serve`（含 GCC 13.3 Issue #100 防御性检查），验证 `--help` 参数后以最优 96GB VRAM 配置启动：`--ngram-residency ram`、`--kv-dtype int8`、`--spec dflash2 --draft-tokens auto --lm-head-draft`、`--vision`、`--any-model-name`、默认开启 Prefix Cache、零 CPU offload。
  - 支持将 41.44 GiB 权重（`yanauto/Qwen4-35B-A3B-Heretic-NVFP4-Dense8-Infernix`）及编译产物原子缓存至 Google Drive，二次冷启秒级热恢复；若 Infernix 构建/启动失败，在 `engine="auto"` 下自动回退至 **SGLang**（`dealignai/Qwen4-35B-A3B-UNCENSORED-NVFP4` + DFlash2）。
- **流式感知空闲自动关机**：
  - 包装上游 `ReadableStream` 精确跟踪 `activeStreams`（在正常 EOF、流错误、客户端中断 `cancel()` 和 `AbortSignal` 四种路径下幂等减一）。
  - 仅在 `activeStreams === 0 && !warmingUp && !bootPromise` 时启动 `idleTimeoutSec`（默认 300 秒）倒计时，配合 30 秒后台 Watchdog 与 `runtime-state.json` 持久化，即便 Bun Host 重启回收也能自动清理孤儿 G4 会话，绝不空烧 Compute Units。
- **Magpie 原生用量卡片与快捷按钮 (`auth.usage` + `auth.action`)**：
  - 实时展示剩余 Colab CU、当前消耗速率（`CU/h`）、活跃分配数及 G4 运行/冷启/缓存预热进度。
  - 提供两枚一键卡片按钮（支持中/英文与二次确认）：
    - **立即释放 G4 (`release-g4`)**：同步中止隧道/任务并执行 `colab stop`。
    - **一键初始化 Drive 缓存 (`init-drive-cache`)**：立即返回并转入后台异步预热（规避 Magpie `auth.action` 2 分钟硬超时），完成后若无活跃请求则自动释放 G4。

---

## 前置条件

1. **Magpie** `>= 0.1.5910`（支持 `cardActions` / 单数 `auth.action` / `auth.options` / `auth.refresh`）。
2. **Linux / macOS 宿主机**，配备 **Python >= 3.12**（`python3.12-venv`）、**OpenSSH (`ssh`, `ssh-keygen`)**、**Git**。
3. **`google-colab-cli`**（需从 GitHub `main` 安装以包含 PR #325/#334/#345 修复）。
4. **无密码 Ed25519 SSH 密钥**（Google Colab 后端拒绝 `ssh-rsa`）。
5. **具备付费 Compute Units (CU) 的 Google Colab 账号**（如 Colab Pro / Pro+ / Pay-As-You-Go）：
   > **重要提示**：仅领取 **Google One AI Pro 免费试用期** 或普通 Free 档位的账号，Google Colab 后端目前返回 `currentBalance: 0` 且将 `G4` 列入 `ineligibleGpus`，无法分配 G4 实例。使用前请确保对应账号拥有有效 CU 余额，且 `eligibleGpus` 包含 `G4`；首次使用的新账号还需先在浏览器访问一次 [colab.research.google.com](https://colab.research.google.com/) 同意服务条款（TOS）。
6. **网络代理（如在中国大陆服务器部署）**：若服务器无法直连 `accounts.google.com` / `oauth2.googleapis.com` / `colab.research.google.com`，请在 Magpie 中为 `colab-qwen4` 配置 HTTP 代理（或在插件选项中设置 `proxyUrl`）。
7. **Google Drive 空间（若启用 Drive 缓存）**：完整 Qwen4 权重 + `.ngram` + Infernix 产物约需 **45–50 GB** 可用空间（Google One 100GB/2TB 套餐充足）；空间不足或未授权 Drive 时会自动降级为 `--no-drive-cache` 直连 HuggingFace 下载。

---

## 快速安装

### 第一步：安装 `google-colab-cli` 并生成 Ed25519 密钥

```bash
# 1. 创建隔离 venv 并从 main 分支安装 google-colab-cli（需 Python >= 3.12）
# （如服务器需要代理访问 GitHub/PyPI，请在命令前加 HTTP_PROXY=... HTTPS_PROXY=...）
python3 -m venv ~/.local/share/colab-cli-venv
~/.local/share/colab-cli-venv/bin/pip install --upgrade pip
~/.local/share/colab-cli-venv/bin/pip install "git+https://github.com/googlecolab/google-colab-cli.git"

# 软链到 ~/.local/bin/colab（插件默认自动查找 PATH 与 ~/.local/bin/colab）
mkdir -p ~/.local/bin
ln -sf ~/.local/share/colab-cli-venv/bin/colab ~/.local/bin/colab
~/.local/bin/colab --help

# 2. 生成无密码 Ed25519 SSH 密钥（如尚未存在）
mkdir -p ~/.ssh && chmod 700 ~/.ssh
if [ ! -f ~/.ssh/id_ed25519 ]; then
  ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "magpie-colab-qwen4"
fi
chmod 600 ~/.ssh/id_ed25519 && chmod 644 ~/.ssh/id_ed25519.pub
```

> 建议在 2C2G 内存较紧的 VPS 上配置 2 GiB Swap（`vm.swappiness=10`），以提升多账号并发控制的稳定性。

### 第二步：安装插件到 Magpie

**方式 A：直接通过 GitHub URL 安装（推荐）**

```bash
magpie plugin add https://github.com/Rikka06/magpie-colab-qwen4.git
```

**方式 B：本地克隆开发模式安装**

```bash
git clone https://github.com/Rikka06/magpie-colab-qwen4.git ~/magpie-plugins/colab-qwen4
magpie plugin add ~/magpie-plugins/colab-qwen4
```

### 第三步：（可选）配置代理并重载 Magpie

若宿主机需经由本地代理（例如 Mihomo `http://127.0.0.1:7890`）访问 Google / Colab：

- 在 Magpie Web UI -> **Providers** -> **Colab G4 Qwen4** 中将 **Proxy** 设为 `http://127.0.0.1:7890`（插件默认 `proxyUrl: ""`，会自动继承 Magpie Provider/Account 代理，且 `127.0.0.1` 推理转发始终走直连不经过代理）；
- 或直接通过 CLI 设置插件级 `proxyUrl`：

```bash
magpie plugin options magpie-colab-qwen4 '{"proxyUrl":"http://127.0.0.1:7890"}'
```

---

## OAuth 登录与多账号配置

### 1. 使用 PKCE OOB 登录第一个账号

由于 Google 对 `https://sdk.cloud.google.com/applicationdefaultauthcode.html` 强制要求 **单次会话 PKCE（`code_challenge` + `code_verifier`）**，请务必在同一个登录会话中打开链接并粘贴授权码：

- **Magpie Web UI**：打开 **Providers -> Colab G4 Qwen4 -> 使用 Google 账号登录 (Colab OOB)** -> 点击弹窗内生成的授权链接 -> 在浏览器中同意权限 -> 复制页面显示的授权码（或完整重定向 URL）粘贴回同一弹窗。
- **Magpie CLI**：
  ```bash
  magpie plugin login colab-qwen4 --no-open
  # 在任意浏览器打开终端输出的链接，授权后将 Code 粘贴回终端即可
  ```

### 2. 添加多个 Google 账号

重复执行登录流程即可添加第 2、第 3 个 Google 账号。Magpie 会自动负载均衡与故障切换，插件会为每个账号自动分配：
- 独立目录：`~/.config/magpie/colab-qwen4/accounts/<xdgSlug>/`
- 独立本地端口：`18081`, `18082`, `18083`, ...（持久化于 `ports.json`）
- 独立会话名：`qwen4-<hash8>`

### 3. 调用模型

登录成功后，任何接入 Magpie Gateway（`http://127.0.0.1:3425`）的 Agent / 客户端均可直接调用：

- `colab-qwen4/qwen4-35b-a3b`
- `colab-qwen4/qwen4-35b-a3b-heretic`

支持：
- **OpenAI Chat Completions / Anthropic Messages / OpenAI Responses / Gemini**（由 Magpie Gateway 自动协议互译）
- **Thinking / Reasoning Effort**：`none`（或 `:off`）、`low`、`medium`、`high`（自动防冲突清洗 `reasoning_effort` 与 `enable_thinking`）
- **Vision 多模态图像输入**：自动透传 OpenAI `image_url`（`data:image/...;base64,...`）

---

## 配置参考

Magpie 将插件配置分为两类（执行 `magpie plugin options` 时 Magpie 会自动分流）：

### 1. Provider 界面布尔开关（`auth.options`，热生效无需重启）

| Key | 默认值 | 说明 |
| --- | --- | --- |
| `drive_cache` | `true` | 启用 Google Drive 缓存（挂载 `/content/drive/MyDrive` 复用编译好的 Infernix 与 41.4 GiB 权重） |
| `auto_evict_idle` | `true` | 达到 `maxActiveG4` 上限时，自动释放当前无活跃流的空闲账号 G4 实例（LRU） |

示例：
```bash
magpie plugin options colab-qwen4 '{"drive_cache": true, "auto_evict_idle": true}'
```

### 2. 插件 JSON 参数（`magpie.options` / `plugins.json`，修改后自动重载 Host）

| Key | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `idleTimeoutSec` | `number` | `300` | 活跃流归零后的空闲自动释放秒数（范围 `30..86400`） |
| `maxActiveG4` | `number` | `2` | 同时允许运行的 G4 实例总数上限（范围 `1..32`） |
| `basePort` | `number` | `18081` | 多账号本地 SSH 转发端口分配起始值 |
| `bootTimeoutSec` | `number` | `1200` | 单次冷启动 `boot_qwen4.py --mode serve` 超时时间（秒） |
| `driveCacheDir` | `string` | `/content/drive/MyDrive/magpie-qwen4-cache` | Google Drive 内缓存目录路径 |
| `modelRepo` | `string` | `yanauto/Qwen4-35B-A3B-Heretic-NVFP4-Dense8-Infernix` | 主力 Infernix 权重 HuggingFace 仓库 |
| `infernixFile` | `string` | `Qwen4-35B-A3B-Heretic-NVFP4-Dense8-Infernix.infernix` | `.infernix` 主权重文件名（22.37 GiB） |
| `ngramFile` | `string` | `Qwen4-35B-A3B-NVFP4-Infernix.ngram` | `.ngram` PLE 表文件名（19.07 GiB） |
| `fallbackRepo` | `string` | `dealignai/Qwen4-35B-A3B-UNCENSORED-NVFP4` | SGLang 自动回退权重仓库 |
| `engine` | `string` | `"auto"` | 推理引擎策略：`auto`（Infernix 优先，失败自动回退 SGLang）/ `infernix` / `sglang` |
| `maxInfernixConcurrency` | `number` | `2` | `infernix-serve --max-concurrency` 并发序列数（范围 `1..8`） |
| `sshKeyPath` | `string` | `~/.ssh/id_ed25519` | Ed25519 私钥路径（支持 `~` 展开） |
| `colabBin` | `string` | `colab` | `google-colab-cli` 可执行路径（默认查 `PATH` 及 `~/.local/bin/colab`） |
| `proxyUrl` | `string` | `""` | 显式 HTTP 代理 URL；留空则自动继承 Magpie Provider 代理；设 `"direct"` 强制直连 |
| `oauthClientId` | `string` | `""` | （可选）覆盖自动探测的 OAuth `client_id`（也可通过 `COLAB_OAUTH_CLIENT_ID` 传入） |
| `oauthClientSecret` | `string` | `""` | （可选）覆盖自动探测的 OAuth `client_secret`（也可通过 `COLAB_OAUTH_CLIENT_SECRET` 传入） |

示例：
```bash
magpie plugin options magpie-colab-qwen4 '{"idleTimeoutSec":600,"maxActiveG4":2,"engine":"auto"}'
```

---

## 用量卡片与快捷操作

在 Magpie 的 **Usage** 页面、菜单栏面板、TUI 或 CLI（`magpie quota` / `magpie quota action`）中，每个已登录账号会展示：

- **Compute Units**：剩余 CU 余额、实时烧卡速率（`CU/h`）和当前活跃分配数。
- **G4 Runtime**（信息行 `aside: true`，不影响路由）：实时显示 `G4 Idle (stopped · 0 CU/h)`、`Booting G4 · <stage>`、`G4 Running (infernix, Drive OK) · N active streams`、`idle auto-stop in XXs` 或后台缓存预热进度。
- **卡片按钮**：
  - **立即释放 G4 (`release-g4`)**：`magpie quota action colab-qwen4/<email> release-g4`
  - **一键初始化 Drive 缓存 (`init-drive-cache`)**：`magpie quota action colab-qwen4/<email> init-drive-cache`

---

## 常见问题排查

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| Google 登录页报 `Error 400: redirect_uri_mismatch` | 未使用同一会话生成的 PKCE 链接，或使用了自定义不匹配的 `client_id` | 始终点击 Magpie 登录弹窗当前生成的链接并粘贴回同一弹窗；勿复用过期链接 |
| 用量卡片显示 `0 CU`，分配 G4 报 `Backend rejected accelerator 'G4'` | 该账号为 Free 档位或仅处于 Google One AI Pro 免费试用期，无付费 CU 及 G4 权限 | 访问 [colab.research.google.com/signup](https://colab.research.google.com/signup) 确认付费 Colab Pro/Pay-As-You-Go 权益，或更换有 CU 余额的账号 |
| `colab new --gpu G4` 约 30s 后报 `HTTP 503` | 新开通 Colab 付费权益的账号尚未接受过服务条款（`google-colab-cli#273`） | 用该账号在浏览器打开一次 [colab.research.google.com](https://colab.research.google.com/) 并点击同意 TOS 后重试 |
| 首次 `drivemount` 提示需要授权或未挂载 | Google Drive 首次无头挂载需该账号在浏览器完成一次性 OAuth 授权 | 打开用量卡片中显示的授权 URL，用**同一 Google 账号**完成一次批准；此后所有冷启动均可全自动无头挂载 |
| 报错 `google-colab-cli OAuth config not found` | 宿主机未安装 `google-colab-cli` 或未软链至 `PATH`/`~/.local/bin/colab` | 按[快速安装](#第一步安装-google-colab-cli-并生成-ed25519-密钥)步骤安装并检查 `colabBin` 配置 |
| 报错 `HTTP 400` 且含 `high-mem` | 使用了不兼容的外部参数或旧版 CLI 传参 | 插件严格不向 G4 传递 `--high-mem`，请确保从 GitHub `main` 安装最新版 `google-colab-cli` |
| SSH 隧道间歇性报 `HTTP 429 already-active-session` | 远端残留旧 `sshd` 会话 | 插件已内置自动 `--force` 重试与 `ControlMaster=no`；如持续出现请点击卡片“立即释放 G4”后重试 |

---

## 进阶开发与交接文档

面向后续维护者与自动化验收测试的完整底层协议、Magpie 宿主机制、`boot_qwen4.py` 合约及 Step 5 实机验收基准清单，请查阅 **[docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md)**。
