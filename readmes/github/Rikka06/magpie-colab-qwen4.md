# magpie-colab-qwen4

[中文](README.md) | [English](README.en.md)

> [!WARNING]
> **半成品 / Work-In-Progress (WIP)**
>
> 本仓库目前为**半成品（WIP）**，**仅实机验证了 Google OAuth PKCE 账号登录（以及 Colab CU 余额查询）**；其余全部功能（包括但不限于 **Colab G4 实例分配、`boot_qwen4.py` CUDA 13.4 / Infernix 编译与推理、Google Drive 缓存、SSH `--proxy-mode` 隧道、流式感知空闲自动释放、多账号并发调度、SGLang 自动回退** 等）均**尚未经过任何实机运行测试**。仅供开发参考与继续完善，请勿直接用于生产环境。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Provider%20Plugin%20(%3E%3D0.1.5910)-blue)](https://usemagpie.ai/docs/zh/plugins)
[![Zero Dependencies](https://img.shields.io/badge/npm%20deps-0%20(Bun%20native)-brightgreen)](#快速安装)

[Magpie](https://github.com/yetone/magpie) 的 OpenCode v1 Provider 插件：设计目标是将 **Google Colab G4（RTX PRO 6000 Blackwell 96GB VRAM / 176GB RAM）** 封装为按需启停、多账号隔离、空闲自动释放的 **Qwen4-35B-A3B** OpenAI 兼容推理服务（默认 **Infernix** + DFlash2 投机解码 + INT8 KV Cache + Prefix Cache + Vision，编译/启动失败时自动回退 **SGLang**）。

> **零外部 npm 依赖**：纯 Bun 1.4+ 原生 TypeScript 实现，通过 `magpie plugin add` 安装后无需 `npm install` 或构建步骤。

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

## 已实现设计特性（除 OAuth 登录与 CU 查询外均未实机测试）

- **无头 OOB PKCE OAuth + 自动续期 (`auth.refresh`)**（*OAuth PKCE 登录与 CU 查询已实机测通*）：
  - 原生实现 RFC 7636 `S256` PKCE + `state` 远程复制粘贴登录流程，适配无桌面 Linux 服务器与 Magpie Web UI。
  - 凭证动态从已安装的 `google-colab-cli`（或 `~/.colab-cli-oauth-config.json` / 插件选项）读取，源码中**零硬编码密钥**。
  - `auth.refresh` 与 `auth.usage` 全程使用原生 `fetch`（零 Python 子进程开销），并支持 Magpie 后台 `keepAlive` 自动保活与 `invalid_grant` 过期标记。
- **严格多账号隔离**：
  - 按账号稳定身份（`uid`/`email` 哈希）分配独立目录 `~/.config/magpie/colab-qwen4/accounts/<xdgSlug>/`，完全隔离 `HOME`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`0600` `adc.json`（`GOOGLE_APPLICATION_CREDENTIALS`）、`sessions.json`（`--auth adc --config`）、持久化本地转发端口（`ports.json`，从 `18081` 递增）和独立 Colab 会话名（`qwen4-<hash8>`）。
- **按需单例冷启动与 2C2G 低内存保护**（*未实机测试*）：
  - 单账号单例 `bootPromise` 锁 + `slotLock` 串行化 `maxActiveG4` 配额控制（支持达到上限时自动释放空闲实例 `auto_evict_idle`）。
  - 短时控制指令（`colabControlSemaphore(2)`）与长时远端引导（`colabBootExecSemaphore(2)`）双信号量分离，防止 2C2G 宿主机 OOM，同时确保“立即释放 G4”不被阻塞。
  - 自动探测已有活跃 G4 会话并复用；SSH 隧道遇 HTTP 429 自动 `--force` 重试且不传 `--rm`。
- **高性能推理引导脚本 (`boot_qwen4.py`)**（*未实机测试*）：
  - 自动检测/安装 **CUDA >= 13.4**（Blackwell `sm_120a` 硬要求）并缓存 `libcudart.so.13*` 共享库。
  - 自动拉取 `Wallawalla47/Infernix` `main` 编译 `infernix-serve`（含 GCC 13.3 Issue #100 防御性检查），验证 `--help` 参数后以 96GB VRAM 配置启动：`--ngram-residency ram`、`--kv-dtype int8`、`--spec dflash2 --draft-tokens auto --lm-head-draft`、`--vision`、`--any-model-name`、默认开启 Prefix Cache、零 CPU offload。
  - 支持将 41.44 GiB 权重（`yanauto/Qwen4-35B-A3B-Heretic-NVFP4-Dense8-Infernix`）及编译产物原子缓存至 Google Drive；若 Infernix 失败，在 `engine="auto"` 下自动回退至 **SGLang**（`dealignai/Qwen4-35B-A3B-UNCENSORED-NVFP4` + DFlash2）。
- **流式感知空闲自动关机**（*未实机测试*）：
  - 包装上游 `ReadableStream` 精确跟踪 `activeStreams`（在正常 EOF、流错误、客户端中断 `cancel()` 和 `AbortSignal` 四种路径下幂等减一）。
  - 仅在 `activeStreams === 0 && !warmingUp && !bootPromise` 时启动 `idleTimeoutSec`（默认 300 秒）倒计时，配合 30 秒后台 Watchdog 与 `runtime-state.json` 持久化。
- **Magpie 原生用量卡片与快捷按钮 (`auth.usage` + `auth.action`)**（*CU 查询已实机测通，卡片按钮未实机测试*）：
  - 实时展示剩余 Colab CU、当前消耗速率（`CU/h`）、活跃分配数及 G4 运行/冷启/缓存预热进度。
  - 提供两枚一键卡片按钮：`release-g4`（立即释放 G4）与 `init-drive-cache`（一键初始化 Drive 缓存）。

---

## 前置条件

1. **Magpie** `>= 0.1.5910`（支持 `cardActions` / 单数 `auth.action` / `auth.options` / `auth.refresh`）。
2. **Linux / macOS 宿主机**，配备 **Python >= 3.12**（`python3.12-venv`）、**OpenSSH (`ssh`, `ssh-keygen`)**、**Git**。
3. **`google-colab-cli`**（需从 GitHub `main` 安装以包含 PR #325/#334/#345 修复）。
4. **无密码 Ed25519 SSH 密钥**（Google Colab 后端拒绝 `ssh-rsa`）。
5. **具备付费 Compute Units (CU) 的 Google Colab 账号**（如 Colab Pro / Pro+ / Pay-As-You-Go）：
   > **重要提示**：仅领取 **Google One AI Pro 免费试用期** 或普通 Free 档位的账号，Google Colab 后端目前返回 `currentBalance: 0` 且将 `G4` 列入 `ineligibleGpus`，无法分配 G4 实例。使用前请确保对应账号拥有有效 CU 余额，且 `eligibleGpus` 包含 `G4`；首次使用的新账号还需先在浏览器访问一次 [colab.research.google.com](https://colab.research.google.com/) 同意服务条款（TOS）。
6. **网络代理（如在中国大陆服务器部署）**：若服务器无法直连 `accounts.google.com` / `oauth2.googleapis.com` / `colab.research.google.com`，请在 Magpie 中为 `colab-qwen4` 配置 HTTP 代理（或在插件选项中设置 `proxyUrl`）。
7. **Google Drive 空间（若启用 Drive 缓存）**：完整 Qwen4 权重 + `.ngram` + Infernix 产物约需 **45–50 GB** 可用空间。

---

## 快速安装

### 第一步：安装 `google-colab-cli` 并生成 Ed25519 密钥

```bash
# 1. 创建隔离 venv 并从 main 分支安装 google-colab-cli（需 Python >= 3.12）
python3 -m venv ~/.local/share/colab-cli-venv
~/.local/share/colab-cli-venv/bin/pip install --upgrade pip
~/.local/share/colab-cli-venv/bin/pip install "git+https://github.com/googlecolab/google-colab-cli.git"

# 软链到 ~/.local/bin/colab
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

### 第二步：安装插件到 Magpie

```bash
# 方式 A：直接通过 GitHub URL 安装
magpie plugin add https://github.com/Rikka06/magpie-colab-qwen4.git

# 方式 B：本地克隆开发模式安装
git clone https://github.com/Rikka06/magpie-colab-qwen4.git ~/magpie-plugins/colab-qwen4
magpie plugin add ~/magpie-plugins/colab-qwen4
```

### 第三步：（可选）配置代理

若宿主机需经由本地代理（例如 `http://127.0.0.1:7890`）访问 Google / Colab，可在 Magpie Web UI -> **Providers** -> **Colab G4 Qwen4** 设置 **Proxy**，或运行：

```bash
magpie plugin options magpie-colab-qwen4 '{"proxyUrl":"http://127.0.0.1:7890"}'
```

---

## OAuth 登录与配置说明

由于 Google 对 `https://sdk.cloud.google.com/applicationdefaultauthcode.html` 强制要求 **单次会话 PKCE（`code_challenge` + `code_verifier`）**，请在同一个登录会话中打开链接并粘贴授权码：

- **Magpie Web UI**：**Providers -> Colab G4 Qwen4 -> 使用 Google 账号登录 (Colab OOB)** -> 打开弹窗内生成的链接 -> 批准权限 -> 粘贴授权码或重定向 URL 回同一弹窗。
- **Magpie CLI**：`magpie plugin login colab-qwen4 --no-open`

### 配置参考

- **Provider 布尔开关（`auth.options`）**：`drive_cache`（默认 `true`）、`auto_evict_idle`（默认 `true`）。
- **插件 JSON 参数（`magpie.options`）**：`idleTimeoutSec` (`300`)、`maxActiveG4` (`2`)、`basePort` (`18081`)、`bootTimeoutSec` (`1200`)、`driveCacheDir` (`/content/drive/MyDrive/magpie-qwen4-cache`)、`modelRepo`、`infernixFile`、`ngramFile`、`fallbackRepo`、`engine` (`"auto"`)、`maxInfernixConcurrency` (`2`)、`sshKeyPath` (`"~/.ssh/id_ed25519"`)、`colabBin` (`"colab"`)、`proxyUrl` (`""`)、`oauthClientId` (`""`)、`oauthClientSecret` (`""`)。

---

## 进阶开发与交接文档

面向后续开发者与实机验收测试的完整底层协议、Magpie 宿主机制、`boot_qwen4.py` 合约及 Step 5 实机验收基准清单：

- **[中文开发与交接文档 (docs/DEVELOPMENT.md)](./docs/DEVELOPMENT.md)**
- **[English Developer & Handoff Guide (docs/DEVELOPMENT.en.md)](./docs/DEVELOPMENT.en.md)**
