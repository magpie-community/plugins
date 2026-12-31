# magpie-colab-qwen4-llama

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Zero npm deps](https://img.shields.io/badge/npm%20deps-0%20(Bun%20native)-brightgreen)](#install)

[Magpie](https://usemagpie.ai) 的 OpenCode v1 Provider 插件：通过官方 `google-colab-cli` 与 `llama.cpp` CUDA 预编译包，**完全免浏览器**按需拉起 Google Colab GPU（自动按 `G4 → A100 → L4` 申请），运行 Unsloth Dynamic v3.5 **`Qwen4-35B-A3B`**（支持 256K 上下文、思维链与多模态视觉），通过 SSH 本地端口转发直连 Magpie，并具备 **CU 计算单元余额卡片** 与 **流式感知空闲自动释放**。

A lean, zero-dependency [Magpie](https://usemagpie.ai) OpenCode v1 provider plugin that provisions Google Colab GPUs (`G4 → A100 → L4`) completely headlessly via `google-colab-cli`, runs Unsloth Dynamic v3.5 **`Qwen4-35B-A3B`** using official prebuilt `llama.cpp` CUDA binaries (no remote compilation), forwards traffic over SSH to Magpie, displays live Compute Unit balance, and auto-releases idle GPUs to prevent wasted credits.

---

## 核心特性 / Highlights

- **100% 免浏览器全自动启停**：发消息即自动申请 GPU、拉起服务并建立本地隧道；连续空闲超时（默认 20 分钟，且无活跃流式输出）自动 `colab stop` 停止扣费；支持卡片「预启动 GPU」与「立即释放 GPU」。
- **零编译极速冷启动**：直接下载 `ggml-org/llama.cpp` 官方 Ubuntu CUDA 12 预编译包 + `hf_transfer` 高速拉取 Unsloth GGUF 双分片（主干权重进显存 + 11.5–20 GB Engram 表 `mmap` 卸载到系统内存）。
- **按显存自动选档（绝不爆显存）**：
  - **G4 (96 GB) / A100 (40–80 GB)**：默认 `UD-Q6_K` + `262,144`（256K 上下文）+ `mmproj-BF16` 视觉 + MTP 投机解码（G4 实测可达 250–320+ tok/s）。
  - **L4 (24 GB)**：自动切换为 `UD-Q3_K_XL` + `32,768`（32K 上下文）+ `mmproj-BF16` 视觉。
- **支持新版 Colab Public API**：登录时自动发现用户活跃的个人 GCP 项目用于配额归属（`colaboratory.googleapis.com`），绕开旧版 `/tun/m/assign` 30 秒 503 超时问题；未启用时优雅回退 Tunnel API。
- **安全隔离与零手工 SSH 配置**：零硬编码密钥；OAuth 凭证、隔离 `sessions.json` 与插件自动生成的专用 Ed25519 SSH 密钥全部以 `0600` 权限存放在 `~/.config/magpie/colab-qwen4-llama/` 下，不触碰你的个人 `~/.ssh` 目录。

---

## 前置准备 / Prerequisites

仅支持 **macOS / Linux**（`google-colab-cli` 官方限制），本机需有 `ssh` / `ssh-keygen` 与 `uv`（或 Python 3.12+）。

### 1. 安装 `google-colab-cli`（推荐 Public API 分支）

为避免旧版 `/tun/m/assign` 对 G4/A100/L4 频繁返回 30s HTTP 503，推荐安装官方协作者的 Public API 分支（PR `#260`）：

```bash
uv tool install --python 3.12 "git+https://github.com/sethtroisi/google-colab-cli@public_api_impl"
colab version
```

*(也可直接安装 PyPI 正式版 `uv tool install --python 3.12 google-colab-cli`，待官方合入 1.0 后直接升级即可。)*

### 2. 为你的 Google 账号启用 Colab Public API（一次性、免费）

1. 先用你的 Colab 付费账号（Pro / Pro+ / Google AI Ultra）在浏览器打开一次 [colab.research.google.com](https://colab.research.google.com/) 确认已同意服务条款。
2. 在你的个人 GCP 项目（例如 AI Studio 自动创建的 `Default Gemini Project`）中启用 **Colab API**：  
   打开 `https://console.developers.google.com/apis/api/colaboratory.googleapis.com/overview`，选中你的项目并点击 **「启用（ENABLE）」**（免费启用，GPU 算力仍扣除你的 Colab 计算单元）。

---

## 安装与登录 / Install & Sign In

### 1. 安装插件到 Magpie

- 在 Magpie 客户端：**插件 → 发现 → 非官方插件 · GitHub**，搜索 **`Colab Qwen4 (llama.cpp)`** 点击安装；
- 或通过命令行安装：

```bash
magpie plugin add github:jingyi0605/magpie-colab-qwen4-llama
```

### 2. 登录 Google 账号

在 Magpie **供应商 → Colab Qwen4 (llama.cpp)** 点击 **「使用 Google 账号登录 (Colab OOB)」**（或运行 `magpie plugin login colab-qwen4-llama`）：
1. 在浏览器打开弹窗里的 Google 授权链接并同意权限；
2. 将页面显示的授权码（或完整回调 URL）粘贴回弹窗完成登录。

登录成功后即可在 Magpie 供应商卡片看到实时 **Compute Units（计算单元）余额**、当前运行状态，并在任意 Agent（Pi / Claude Code / Codex / OpenAI 客户端等）中选择模型 **`colab-qwen4-llama/Qwen4-35B-A3B`**。

---

## 配置项 / Options

### 图形开关（Magpie 供应商编辑页直接切换）

- **G4 不可用时自动降级 L4** (`fallback_l4`, 默认开启)：按 `G4 → A100 → L4` 顺序自动申请。
- **开启多模态视觉 (mmproj)** (`enable_vision`, 默认开启)：加载 `mmproj-BF16.gguf`，支持图片输入。
- **开启深度思考模式** (`enable_thinking`, 默认开启)：启用 Qwen4 原生 `reasoning_content`。

### 进阶 JSON 选项（`magpie plugin options`）

```bash
magpie plugin options github:jingyi0605/magpie-colab-qwen4-llama '{
  "gpu": "G4",
  "idleTimeoutSec": 1200,
  "g4Quant": "UD-Q6_K",
  "g4CtxSize": 262144,
  "l4Quant": "UD-Q3_K_XL",
  "l4CtxSize": 32768,
  "quotaProjectId": "",
  "usePublicApi": true,
  "proxyUrl": ""
}'
```

| 选项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `gpu` | `"G4"` | 首选 GPU（`G4` / `A100` / `L4` / `H100`） |
| `idleTimeoutSec` | `1200` | 空闲自动释放秒数（默认 20 分钟） |
| `g4Quant` / `g4CtxSize` | `"UD-Q6_K"` / `262144` | 大显存 GPU（≥38 GB）使用的量化档位与上下文 |
| `l4Quant` / `l4CtxSize` | `"UD-Q3_K_XL"` / `32768` | 24 GB GPU（L4）使用的量化档位与上下文 |
| `modelRepo` / `modelAlias` | `"unsloth/Qwen4-35B-A3B-GGUF"` / `"Qwen4-35B-A3B"` | Hugging Face GGUF 仓库与暴露模型名 |
| `quotaProjectId` | `""` | 可选手动指定 GCP 配额项目 ID；留空时自动探测 |
| `usePublicApi` | `true` | 是否优先使用 `colaboratory.googleapis.com` Public API |
| `proxyUrl` | `""` | 可选 HTTP(S) 代理（留空跟随 Magpie 代理设置） |

---

## 隐私与本地存储说明 / Privacy & Local Storage

- **登录对象**：你的 Google 账号（使用 `google-colab-cli` 内置 OAuth 客户端，源码无硬编码密钥）。
- **数据流向**：推理请求通过本机 `127.0.0.1` SSH 隧道直达你自己名下的 Google Colab 虚拟机，不经过任何第三方中转服务器。
- **本地存储路径**：`~/.config/magpie/colab-qwen4-llama/`（权限 `0700`/`0600`），保存隔离的 `adc.json`、`sessions.json`、`runtime-state.json`、`quota-project.json` 及自动生成的专用 `colab_ed25519` 密钥。

---

## 致谢与协议 / Acknowledgments & License

- OAuth PKCE 登录流程、Colab CU 余额查询与多账号隔离脚手架参考并致谢 [Rikka06/magpie-colab-qwen4](https://github.com/Rikka06/magpie-colab-qwen4)（MIT License）。
- Licensed under the [MIT License](./LICENSE).
