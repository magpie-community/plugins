# AI Rage Monitor · Magpie 插件

在 Magpie 侧栏看「破防档案」，在对话里用 `rage_*` 工具查摘要、搜案发、解释分数；可选 hooks 实时把 Magpie 网关的每一轮对话送进本机分析核心。

> 这是 [ai-rage-monitor](https://github.com/sabercomo/ai-rage-monitor) 中 `magpie-plugin/` 的发布副本，供 Magpie 直接按 `github:owner/repo` 安装；开发与问题反馈在主仓库。

## 安装

插件本身不含分析核心，先准备核心（任选一种）：

1. **桌面版（推荐）**：从 [Releases](https://github.com/sabercomo/ai-rage-monitor/releases) 下载 macOS / Windows 安装包，安装并保持运行。插件会通过本机 `runtime.json` 连接正在运行的核心。
2. **从源码安装**：

```bash
git clone https://github.com/sabercomo/ai-rage-monitor.git
cd ai-rage-monitor
python3 -m pip install -e .
rage scan
```

再把插件装进 Magpie：

```bash
magpie plugin add github:sabercomo/magpie-rage-monitor
```

发布到 npm 后也可以用 `magpie plugin add npm:magpie-rage-monitor`。本地开发可以用目录安装：`magpie plugin add "/path/to/ai-rage-monitor/magpie-plugin"`。

插件第一次加载时会找 `rage-mcp`/`rage` 或 `~/.local/bin/rage`，没有就试着用 `python3 -m rage serve` 拉起本地 daemon；也可以用环境变量 `RAGE_BIN`、`RAGE_HOME`、`RAGE_DB` 指定。

## Docker / 容器里的 Magpie

Magpie 常装在 Docker 里，插件和 hooks 也会在容器内运行。默认的 `runtime.json` + `127.0.0.1` 只在同机/同容器成立；跨容器时设置：

```text
RAGE_API_URL=http://rage:8787
RAGE_API_TOKEN=<与 rage serve 的 RAGE_TOKEN 相同>
```

设置后插件跳过 `runtime.json` 和本地 daemon 拉起，直接请求该 origin。`RAGE_API_URL` 只写到 origin；完整 compose、sidecar 和宿主 daemon 方案见 [deploy/docker/README.md](../deploy/docker/README.md)。

## 侧栏

侧栏复用本地报告的整活版和简洁版，通过报告内「设置」切换。两种视图只读 `page/data.js`（默认每 15 秒更新），使用最近 90 天的统计和脱敏案发片段，不联网。词库编辑和完整对话上下文仍在独立本地报告中。

修改 `src/rage/web/report*` 后，从仓库根执行 `node magpie-plugin/build-page.mjs` 重新生成侧栏资产，再部署插件。在 Magpie 中按 ⌘R 可重新加载已打开的插件页面。

`page/data.js` 是运行时私密快照，已加入 `.gitignore`，不入库。全新安装后由插件后台生成。

## 工具

| 工具 | 作用 |
|---|---|
| `rage_status` | 本周摘要、模型榜、最近案发 |
| `rage_search` | 关键词/本地相似搜索；`semantic=true` 按意思找 |
| `rage_case` | 按 id 取上下文，默认脱敏 |
| `rage_compare` | 模型/来源对比，带 n 和 95% 区间 |
| `rage_scan` | 显式增量扫描 |

在 Magpie 对话里可以直接说：「帮我找一下因为导出按钮骂人的那次」「这周谁最气人」「Claude 道歉后我炸了几次」。

## 实时 hooks

`package.json` 的 `magpie.hooks` 指向 `hooks.mjs`。Magpie 的 **async gateway hooks** 在 Bun 里运行、可以 `fetch`，所以每一轮完成后把「最后一条用户消息 + 最终回复」POST 到本机 `/api/ingest`；同步的 gateway middleware（moejs）没有 `fetch`，因此没有走那条路。

Magpie 要求 hooks 必须导出 `onRequest`，所以文件里保留一个直通实现，真正写入在 `onResponse`。只处理「请求最后一条就是人类 user 文本」的轮次；tool_result、`<severity>`、`<tools-used-before-summary>`、`<thinking>`、文件更新回执等都会被跳过。

这意味着工具续轮不会入库：Claude Code / Codex 的多轮工具调用会被跳过，它们由本地日志扫描覆盖。hooks 负责的是走 Magpie 的普通对话轮次。

隐私：

- 只保留 `ctx.origin` 为 `local` 或 `magpie-key` 的请求；远程/网关密钥流量默认跳过。
- 子代理请求默认跳过；需要时在插件 Options 里设 `{"includeSubagents": true}`。
- 默认只向本机 `127.0.0.1` 发送；Docker 用显式 `RAGE_API_URL` 时只访问该容器网络地址，不写 Magpie 日志，不上传。
- 5 分钟内相同轮次去重。
- 核心按轮追加，保留完整会话；日志重扫（包括 `reset: true`）不清除已入库的 Magpie 历史。

## 本地语义搜索

没有 embedding 时，`rage_search semantic=true` 按中文相邻字对和英文单词的覆盖率排序。`events_only=true` 先筛破防事件，再排序取前 N 条。要使用向量检索，把本机 OpenAI 兼容 embedding 端点接上：

```bash
# Ollama 示例
export RAGE_EMBED_URL="http://127.0.0.1:11434/v1/embeddings"
export RAGE_EMBED_MODEL="nomic-embed-text"
rage index
```

也可以指向 Magpie 本机的 `/v1/embeddings`（需使用本地模型）。只允许 `127.0.0.1`、`[::1]` 或 `localhost`。Daemon、MCP 和插件共用搜索逻辑：筛选范围内的消息均有当前模型的向量时走向量检索，否则回退到本地字词匹配，避免漏掉新消息。

## 选项

在 Magpie 插件 Options 里可设：

```json
{ "refreshSeconds": 15, "includeSubagents": false }
```

环境变量：

- `RAGE_DB`：SQLite 路径（默认 macOS `~/Library/Application Support/AIRageMonitor/rage.sqlite`，Windows `%LOCALAPPDATA%\AIRageMonitor\rage.sqlite`）。
- `RAGE_BIN`：`rage` 可执行文件。
- `RAGE_HOME`：核心源码目录（没有安装 `rage` 时用 `python -m rage`）。
- `RAGE_API_URL`：显式 daemon origin，例如 `http://rage:8787`；用于 Docker sidecar / 宿主 daemon，只写到 origin。
- `RAGE_API_TOKEN`：与 `RAGE_API_URL` 配对，值必须等于 `rage serve` 的 `RAGE_TOKEN`。
- `RAGE_EMBED_URL` / `RAGE_EMBED_MODEL` / `RAGE_EMBED_KEY`：本地 embedding。

## 开发

```bash
cd magpie-plugin
npm test
```

测试覆盖四种请求/回复形状的消息提取、侧栏快照字段和远程 daemon 配置；不访问网络。

## 许可

MIT。
