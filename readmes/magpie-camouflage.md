# 伪装 (Magpie Camouflage)

[![GitHub](https://img.shields.io/badge/GitHub-zrtzrt%2Fmagpie--camouflage-blue?logo=github)](https://github.com/zrtzrt/magpie-camouflage)
[![npm](https://img.shields.io/npm/v/magpie-camouflage?color=red&logo=npm)](https://www.npmjs.com/package/magpie-camouflage)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)

专为 [Magpie](https://github.com/yetone/magpie) 设计的全解耦**提示词伪装与特征过滤中间件及控制面板 (Page & Gateway Middleware)**。

发往指定供应商的请求自动加上伪装提示词；由指定客户端发出的请求自动屏蔽其专有特征词。

<p align="center">
  <img src="docs/images/screenshot.png" alt="Magpie Camouflage 控制面板预览" width="720" />
</p>

---

## ⚠️ 重要声明与风险警示 (Risk Warning & Disclaimer)

> [!CAUTION]
> **本插件仅在应用层（Application Layer）对请求体中的提示词（System Prompt、Messages）进行文本附加与特征词剔除。**
>
> **请务必知悉：大模型供应商依然可以通过诸多底层网络协议指纹和行为特征识别非官方客户端，包括但不限于：**
> 1. **TLS / 网络传输层指纹（JA3 / JA4 / ClientHello）**：官方客户端（基于特定版本的 Electron、Chromium、Node 或 Go BoringSSL 编译构建）拥有不可篡改的加密套件序列（Cipher Suites）、扩展序列（Extensions）、ALPN 顺序与握手特征，这些传输层指纹无法单纯通过代理或修改请求头伪造。
> 2. **HTTP/2 协议栈特征**：SETTINGS 帧的协商顺序、初始窗口大小（WINDOW_UPDATE）、HPACK 标头压缩字典等由底层网络库直接决定的指纹。
> 3. **HTTP Header 矛盾与顺序**：客户端专属标头排序、大小写形态、缺失必要私有鉴权头，或 Header 声称的客户端版本与 TLS 握手底层特征存在直接矛盾。
> 4. **行为交互指纹**：Token 流式消费时序、心跳包时延、自动化工具调用的固定模板与上下文长度突变。
>
> **使用本插件并不代表能规避供应商风控与封号检测。由此产生的一切账号受限、封禁或服务终止等后果由使用者自行承担，风险自担。本项目仅供技术探索与个人学习交流使用，严禁用于任何违反各模型服务商服务协议（Terms of Service）的用途。**

---

## 🌟 核心功能

* **全解耦伪装机制**：
  * **供应商附加规则**：所有发往指定供应商（渠道）的请求，自动在系统最前端附加上目标供应商要求的身份、格式及工作流指令。
  * **客户端屏蔽规则**：所有由本机指定客户端（如 DeepSeek Harness、Antigravity 等）发出的请求，自动清洗抹除自带的系统提示词特征（留空即自动剔除，亦可替换）。
* **对标 Magpie 官方体验**：
  * 深色/浅色主题自适应（支持 Magpie 设计系统 Token 与 PostMessage 协议联动）；
  * 多语言国际化（i18n）适配（支持中文、繁体、英文、日文）；
  * 本地真实 Agent 自动检测，拒绝展示无关或未安装的冗余项。
* **从真实会话一键划选提取**：
  * 提取本机真实运行的 Agent 上下文；
  * 支持鼠标框选任意特征词段，一键转为屏蔽规则。
* **实时拦截与替换历史对比**：
  * 提供完整的替换前后（Before / After）文本对比；
  * 准确显示发往的真实供应商渠道及命中的脱敏特征数。

---

## 📦 安装方式

### 方式 1：Magpie 插件市场直接安装（推荐）
在 Magpie 桌面端的 **「插件」->「发现」** 页面搜索 `伪装` 或 `camouflage`，点击一键安装。

### 方式 2：通过 GitHub 安装
打开终端执行：
```bash
magpie plugin add github:zrtzrt/magpie-camouflage
```

### 方式 3：通过 npm 安装
打开终端执行：
```bash
magpie plugin add magpie-camouflage
```

---

## 🔐 本机数据与隐私

页面里的供应商/账号/会话数据全部来自**本机生成**，不会随 npm 包发布：

- npm 包里的 `page/real-*.js` 是空占位，真实账号在写入前已脱敏（邮箱 `ab***@example.com`、手机 `138****8000`、昵称 `张***`）。
- 安装包内置参考会话模板（`page/builtin-sessions.js`，不含个人敏感信息）；真实会话由本机 `REAL_SESSIONS` 覆盖（优先），内置模板用于无本机会话时兜底。安装包另带 `page/builtin-sessions.js` 内置参考会话模板：当本机 `REAL_SESSIONS` 为空时，「客户端/供应商 → 提取内容」下拉仍可用；真实会话数据始终优先于内置模板。
- 打开伪装页面时，Magpie 页面宿主（`main: host.cjs`）会自动拉起并守护 `daemon.mjs`；daemon 启动时会先加载包外持久化历史，再扫描所有候选日志（含 `*.log`）把已有的 `[CAMOUFLAGE_RECORD]` **自动回填**到历史（无正文日志时自动用 `usage.jsonl` 兜底），随后每 1.5 秒增量同步——无需手动运行任何命令。`node scripts/sync-once.mjs` 仅作为可选的诊断/手动补跑入口（`npm i` / `bun add` 时也会由 `postinstall` 执行；`magpie plugin add` 带 `--ignore-scripts` 时同样无需手动补跑）。如需禁用 daemon 可设 `MAGPIE_CAMOUFLAGE_DAEMON_DISABLE=1`。
- **包外持久化路径**：历史记录真相保存在包外的 `<dataDir>/history.json`（优先读取 `MAGPIE_CAMOUFLAGE_DATA_DIR`，否则为 `<configDir>/camouflage`，默认 `~/.config/magpie/camouflage/history.json`），`page/history-data.js` 仅作为页面渲染缓存。更新或重装插件不会丢失历史；如需彻底清空，执行 `rm -rf ~/.config/magpie/camouflage`（或对应的 `MAGPIE_CAMOUFLAGE_DATA_DIR` 目录）即可。
- 中间件（`index.js`）运行在 magpie 的沙箱里，没有 `fs`/`process`，也不允许导入 `node:` 内置模块，所以生成数据不放在中间件里做。
- 发布前 CI 会扫描仓库与 tarball，发现邮箱/手机号/密钥直接失败。

### 📍 Magpie 路径自动探测（含容器环境）

历史记录优先来自 Magpie 日志候选（`app.log` 及同目录 `*.log`）中的 `[CAMOUFLAGE_RECORD]`；当本轮无新正文日志时，自动使用 `usage.jsonl` 增量兜底（标注为“无正文记录（来自用量日志）”）。`daemon.mjs` 与 `scripts/sync-once.mjs` 会按以下顺序自动探测真实路径：

1. **环境变量覆盖（最高优先级）**：`MAGPIE_CAMOUFLAGE_DATA_DIR`（包外持久化目录）、`MAGPIE_LOG_PATH`（`app.log` 完整路径）、`MAGPIE_CONFIG_DIR`、`MAGPIE_CACHE_DIR`；`MAGPIE_BIN` 可指定 magpie 可执行文件。
2. **调用 Magpie CLI**：`magpie log --path` 获取日志路径；`magpie data` 的 `files:` / `cache:` 两行获取配置与缓存目录。
3. **按 Magpie appdir 规则兜底**：配置目录为 `$XDG_CONFIG_HOME/magpie`（仅绝对路径）否则 `~/.config/magpie`；缓存目录为 `$XDG_CACHE_HOME/magpie`（仅绝对路径）否则 `~/.cache/magpie`。日志目录会自动扫描 `<configDir>/logs/*.log`、`$XDG_STATE_HOME/magpie/*.log`、`~/Library/Logs/magpie/*.log`、`~/.local/state/magpie/*.log` 与 Windows `%LOCALAPPDATA%\magpie\logs`。

容器/非 macOS 环境常见问题：镜像里没有 `$HOME/Library/Logs/magpie`，或手动创建的 `app.log` 是空文件。此时插件会自动扫描全部候选日志与 `*.log`，并在无正文日志时回退到 `usage.jsonl`；如需指定真实日志路径，也可在容器内执行 `magpie log --path`，设置 `MAGPIE_BIN=/path/to/magpie` 或 `MAGPIE_LOG_PATH=/path/to/app.log`。可选诊断：运行 `node scripts/sync-once.mjs` 会打印解析结果并手动补跑一次，例如：

```text
[magpie-camouflage] data: /root/.config/magpie/camouflage (history.json entries=12)
[magpie-camouflage] log: /data/magpie/app.log (exists=yes, records=12)
[magpie-camouflage] usage fallback: 0 entries
```

---

## 🛠️ 本地开发与调试

```bash
# 克隆仓库
git clone https://github.com/zrtzrt/magpie-camouflage.git
cd magpie-camouflage

# 以本地源码形式挂载至 Magpie
magpie plugin add .

# 启动实时历史与 Agent 同步守护进程
node daemon.mjs
```

---

## 📄 开源许可证

本项目基于 [MIT 许可证](LICENSE) 开源。
