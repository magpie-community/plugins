# 百轮守护 (`xingchi-turn-guard`)

专为 **星驰 (`api.xingchiapi.com` / `xingchiapi`)** 等存在单会话 **100 轮模型回复限制** 的中转站设计的低侵入 **Magpie 网关中间件插件**（兼容 OpenAI Responses、Chat Completions 与 Anthropic Messages 协议）。

> 离线图文版完整手册请直接用浏览器打开同目录下的 [`manual.html`](./manual.html)。

## 为什么采用 Magpie 网关中间件方案

1. **精确对口限制机制**：星驰按每次 `/v1/responses`（或 `/v1/chat/completions`）请求体中的连续模型回复块计数，满 100 轮即返回 `HTTP 400 当前会话模型已回复 100 轮`。而 Codex 原生自动压缩仅按 Token 阈值触发，工具密集型长任务往往未达 Token 阈值就先撞上 100 轮红线。
2. **零侵入不断任务**：插件在 Magpie 进程内 `moejs` 引擎的 `onProvider` 阶段内存级执行（单次耗时约数十微秒至 1–2 毫秒），不改动 Codex 二进制与本地会话数据库、不中断正在执行的工具循环与 `/goal` 长任务、不弹任何额外审批框、也不强制切换桌面窗口。即使是路由组（如 `group/*`、`auto/*`）分发到星驰的请求也能自动守护，发往其他供应商的请求则 100% 原样直通。
3. **支持双策略与缓存友好**：
   - **锚点摘要压缩续跑 (`checkpoint`，默认推荐)**：当轮数超过 `maxTurns`（默认 `85` 轮）时，保留全部 `system`/`developer` 提示词与初始任务，把前 `55` 轮折叠为结构化交接摘要（完整保留全部用户中途补充指令、最新 `update_plan` / `goal` 状态、已改文件清单、子代理汇报与关键命令结果），并原样保留最近 `30+` 轮完整工具上下文与 `call_id` 配对。采用固定步长分段锚点，后续连续 55 轮前缀完全固定，最大化命中上游 Prompt Cache。
   - **轻量新会话交接 (`handoff`)**：快到上限时自动生成精简会话交接单、轮换 `prompt_cache_key` 会话缓存键，并仅携带最近 `12` 轮活跃工具链，等效无感开启新会话继续任务。
4. **已卡死在 100 轮的旧会话可直接复活**：开启插件后，此前已经报 100 轮错误的会话直接点重试或发送“继续”即可自动折叠并恢复执行。

## 安装方式

### 方式一：从 GitHub 仓库直接安装（跨平台通用：macOS / Windows / Linux）
任何平台（macOS / Windows / Linux）只需执行一行命令即可安装：
```bash
magpie plugin add github:q80480305/xingchi-turn-guard
```
也可以在 Magpie 桌面端 **设置 › 插件** 中填入 `github:q80480305/xingchi-turn-guard` 直接安装；后续执行 `magpie plugin update` 即可同步最新版本。

### 方式二：从离线压缩包 / 本地目录安装
解压后进入 `xingchi-turn-guard` 目录：
```bash
# macOS / Linux 一键安装并热加载启用
./ctl.sh install

# 或使用 Magpie 原生命令（macOS / Windows / Linux 通用）
magpie plugin add ./xingchi-turn-guard
```

## 快速管理（图形界面 & 命令行双支持）

### 1. Magpie 图形界面操作
- **可视化配置面板**：打开 Magpie 主窗口 → 左侧边栏点击 **「百轮守护」**，可直接切换启用/暂停、压缩或交接模式、触发轮数阈值及生效供应商。
- **一键启用 / 关闭 / 卸载**：打开 Magpie → **扩展 › 插件**（或 **设置 › 插件 › 已安装**）→ 在 `xingchi-turn-guard` 行直接拨动开关启停，或点击移除卸载。

### 2. 命令行一键操作
```bash
# 安装并启用
./ctl.sh install

# 查看状态与微秒级耗时统计
./ctl.sh status

# 临时关闭 / 重新启用
./ctl.sh disable
./ctl.sh enable

# 切换为「轻量新会话交接」模式（85 轮触发，保留最近 12 轮）
./ctl.sh mode handoff 85 12

# 切换回「锚点摘要压缩」模式（85 轮触发，保留最近 30 轮）
./ctl.sh mode checkpoint 85 30

# 生成干净的可分享离线分发包（自动排除 .DS_Store / .git 等无关文件）
./ctl.sh pack

# 干净卸载（清除 Magpie 内全部注册项、选项与备份引用，不留任何残留）
./ctl.sh uninstall

# 彻底卸载并连同本插件文件夹自身一并删除
./ctl.sh uninstall --purge
```

## 开源协议

MIT License，不含任何私有密钥、账号凭据或本地绝对路径，可直接公开上传至 GitHub 或打包分享。
