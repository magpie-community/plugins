# magpie-context-window

[English](README.md) · [简体中文](README.zh-CN.md)

**面向 Magpie (`yetone/magpie`) 的实时上下文窗口监控插件**——以**零网关中间件、纯只读**架构结合 **Magpie 网关实时账单尾部增量扫描（`usage.jsonl`）** 与 **Antigravity 本地会话 30 步曲线监控（`transcript*.jsonl`）**，并提供**可选 Windows 桌面置顶悬浮胶囊 HUD**。

---

## 核心特性

- **零中间件、纯只读双源监控**
  - **Magpie 网关实时账单（`lib/gateway-usage.mjs`）**：直接增量尾读 `~/.config/magpie/usage.jsonl` 最后 `512 KB`，不使用 `magpie.middleware` 或网关 Hook，绝不修改请求体、不破坏前缀缓存。
  - **Antigravity 本地会话（`lib/antigravity.mjs`）**：对大 `transcript_full.jsonl` / `transcript.jsonl` 执行「首部 `16 KB` 提标题 + 尾部 `512 KB` 提步数」分块扫描，识别 `PLANNER_RESPONSE` 与 `CHECKPOINT` 压缩节点，并兼容 Hook `active_state.json`。
  - **逐行独立模型上限**：网关请求表每一行按自身模型（`128K` / `200K` / `256K` / `400K` / `1M`）独立计算 `limitTokens` 与 `usageRatio`，不混用最新行的上限。

- **5 语言适配与 Magpie 沙箱兼容页面（`page/` + `web/`）**
  - 完整支持 **`en`、`zh`、`zh-TW`、`ja`、`de`** 5 种界面语言，自动通过 Magpie `_magpie/bridge.js` `postMessage` 协议同步宿主 `lang`、暗/亮色 `theme`、设计令牌 `tokens` 与视图 `visibility` 暂停/恢复。
  - 全链路采用**相对路径**（`style.css`、`i18n.js`、`app.js`、`api/overview`、`api/hud`），同时兼容本地独立窗口（`127.0.0.1:<port>`）与远程 `magpie web` 代理子路径（`/_magpie/plugin/<token>/_magpie/service/`）。
  - **舒适线预警与 `/compact` 三级剪贴板兜底**：超出 `comfort_tokens`（默认 `300,000`）时高亮提醒，并提供三级沙箱剪贴板复制方案（`navigator.clipboard.writeText` → `execCommand("copy")` → 可选输入框手动复制提示）。
  - **高韧性前端状态机**：支持慢轮询合并防饿死、切换会话/上限立即中止旧请求、切到无日志/无账单新会话彻底清空全部旧指标/曲线/告警、HUD 切换请求期间锁定禁用态不被轮询提前覆盖、明确区分 HUD 查询失败与已确认退出，并在非 Windows 平台自动隐藏 HUD 开关。

- **严格本地安全边界（`lib/server.mjs`）**
  - 仅监听 `127.0.0.1`，严格校验 `Host` 与 `Origin`（允许缺失、沙箱 iframe `"null"` Origin 及回环代理端口，拒绝外部域名、反斜杠、userinfo 与子路径）。
  - 每次启动生成随机 `X-CW-Token`（`timingSafeEqual` 校验）并通过 `<meta name="cw-token">` 注入页面，HTML 响应不返回 `Access-Control-Allow-Origin`。
  - 严格 CSP：`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'`。
  - 全面校验并拦截 Windows Junction / 符号链接跨目录与跨会话路径穿越。

- **可选 Windows 桌面置顶悬浮胶囊 HUD（`hud/context_hud.pyw`）**
  - 纯 Python 标准库 + Tkinter + 64 位 Win32 API（`ctypes`），零第三方依赖；由后端 `lib/hud.mjs` 以 `-B` 与 `PYTHONDONTWRITEBYTECODE=1` 按需启停（基于 `~/.config/magpie/context-window/hud.pid` + `process.kill(pid, 0)`）。
  - 严格区分**短暂文件共享读锁冲突**（保留当前展示、不缓存错误签名并在下次轮询自动重试）与**已确认空快照**（重置胶囊状态）；跳过非数字/异常 Token 记录继续扫描；完善防除零与多显示器负坐标工作区钳位（`hud_pos.json`）。

---

## 与社区同类插件的定位差异

| 对比维度 | `magpie-context-window`（本插件） | `magpie-context`（`zrtzrt/magpie-context`） | `@magpie-community/page-harnessweight` |
|---|---|---|---|
| **核心定位** | **实时上下文水位仪**、缓存命中率监控与 Antigravity 30 步压缩曲线 | 离线/后台同步的跨客户端**消息内容与 7 层上下文构成**深度剖析器 | 跨客户端**网关框架（Harness）开销与工具定义体积**对比仪 |
| **采集机制** | **零中间件、零 Hook**；只读尾扫 `usage.jsonl` + 分块读取 Antigravity `transcript*.jsonl` | 独立 CLI `watch`/`sync` 后台生成器，解压解析 DSH (`.v4.jsonl.zstd`)、Antigravity 与 Codex 日志 | 安装只读**网关 Hook**（`harnessweight.hooks.mjs`）结合 `usage.jsonl` 统计并发与请求载荷 |
| **监控粒度** | 网关逐条请求（每行独立模型上限）+ Antigravity 会话最近 30 步曲线 | 逐轮完整消息树、7 类堆叠面积图（System/Tools/History/Results）、>15K 膨胀标记 | 按 Agent 客户端聚合对比系统提示/工具定义估算体积（`bytes / 3.5`） |
| **压缩辅助** | 舒适线阈值提醒、`CHECKPOINT` 标记与沙箱兼容 `/compact` 复制助手 | 事后深度诊断单轮 Prompt 膨胀来源 | 横向评估不同 Coding Agent 框架本身的上下文轻重 |
| **桌面悬浮窗** | **内置可选 Windows 桌面置顶悬浮胶囊 HUD**（`hud/context_hud.pyw`） | 无 | 无 |

简言之：
- 想深挖 DSH / Antigravity / Codex **具体哪条消息或工具结果占满了上下文**，选 **`magpie-context`**；
- 想横向对比不同 Agent 客户端**框架自身与工具定义的序列化开销**，选 **`@magpie-community/page-harnessweight`**；
- 想获得**零 Hook 即装即用的实时上下文水位、Antigravity 30 步趋势与 `/compact` 提醒，以及 Windows 桌面悬浮条**，选 **`magpie-context-window`**。

---

## 安装

### 通过 Magpie CLI 安装

```bash
# 从 GitHub 仓库安装
magpie plugin add github:tianshan233/magpie-context-window

# 或从本地目录安装（开发/测试）
magpie plugin add ./magpie-context-window
```

### 插件清单说明（`package.json`）

- OpenCode v1 服务端入口：`main: "index.mjs"`（导出 `{ id, server }`）
- Magpie Page 引导页：`page/index.html`（通过 `_magpie/bridge.js` 与宿主通信）
- 默认本地服务端口：`3489`（可通过 `magpie.options.port` 修改）
- 网关权限声明：`permissions: []`（不挂载网关中间件或改写宿主配置）

---

## 配置

### Magpie 插件选项（`config.json` / `magpie plugin options`）

```bash
# 查看当前插件选项
magpie plugin options magpie-context-window

# 修改本地服务端口、预警比例或舒适线阈值
magpie plugin options magpie-context-window '{"port": 3489, "warn_ratio": 0.75, "comfort_tokens": 300000}'
```

默认 `config.json`：

```json
{
  "warn_ratio": 0.75,
  "comfort_tokens": 300000,
  "model_limits": {
    "claude-sonnet-4-5-1m": 1000000,
    "claude-opus-4-1m": 1000000,
    "claude": 200000,
    "gpt-5": 400000,
    "gpt-4.1": 1000000,
    "gpt-4o": 128000,
    "o3": 200000,
    "o4": 200000,
    "codex": 400000,
    "gemini": 1000000,
    "deepseek": 128000,
    "glm-4": 128000,
    "glm-5": 200000,
    "glm": 200000,
    "kimi": 256000,
    "qwen": 256000,
    "default": 200000
  }
}
```

### 环境变量覆盖

| 变量名 | 默认值 | 用途 |
|---|---|---|
| `MAGPIE_CONFIG_DIR` | `~/.config/magpie` | Magpie `usage.jsonl` 所在目录 |
| `MAGPIE_CONTEXT_STATE_DIR` | `<MAGPIE_CONFIG_DIR>/context-window` | 插件状态目录（存放 `hud.pid` 与 `hud_pos.json`） |
| `ANTIGRAVITY_APP_DATA_DIR` | `~/.gemini/antigravity` | Antigravity 数据根目录 |
| `ANTIGRAVITY_BRAIN_DIR` | `<ANTIGRAVITY_APP_DATA_DIR>/brain` | Antigravity 会话 `brain` 目录 |
| `ANTIGRAVITY_ACTIVE_STATE` | `<ANTIGRAVITY_APP_DATA_DIR>/plugin_data/context-window/active_state.json` | 可选 Hook 活跃状态 JSON 路径 |
| `PORT` | `3489` | `--standalone` 独立启动时的监听端口 |

---

## 开发与测试

```bash
# 运行全部单元测试与 E2E 测试（禁止生成 __pycache__）
PYTHONDONTWRITEBYTECODE=1 bun test

# 独立启动本地仪表盘服务（默认 http://127.0.0.1:3489）
bun run start

# 运行 Windows 桌面 HUD 无头数据与路径自检
python -B hud/context_hud.pyw --self-test
```

Windows PowerShell 示例：

```powershell
$env:PYTHONDONTWRITEBYTECODE = "1"
bun test
python -B hud/context_hud.pyw --self-test
```

---

## License

[MIT](LICENSE) © 2026 Tianshan
