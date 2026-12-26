# Magpie Live Compact

为 [Magpie](https://github.com/yetone/magpie) 网关提供的 Codex 上下文压缩插件（Layer 2 投影压缩）。基于 [codex-live-compact](https://github.com/MerkyorLynn/codex-live-compact) v0.2.2 核心算法实现，以原生异步请求钩子（Request Hook）运行，无需额外启动本地代理端口或修改 `base_url`。

English summary: Layer 2 context compaction for Codex sessions routed through Magpie. Large tool outputs are replaced with recallable Shadow previews, and completed work is folded into concise summaries via `live_compact_context` — working alongside Codex's official Layer 1 hooks and MCP.

## 功能

- **大工具输出自动归档**：超过阈值且投影后收益足够大的工具输出会自动存入本地 Shadow 库，在发往上游的请求中替换为带行号预览和 `[shadow:ingress:...]` 回读地址的紧凑文本。
- **历史原位摘要折叠（Penro 策略）**：内置 Penro 经济策略评估当前已完成工作、旧摘要的折叠收益，在合适时机通过 `<live_compact_notice>` 引导模型调用 `live_compact_context` 的 `map` / `replace` / `fold` 将早期历史原位替换为摘要。摘要支持通过 `action: "read"` 精确回读原文。
- **Layer 1 + Layer 2 协同**：可与官方 `live-compact` Codex 插件同时启用：
  - 本插件接管会话投影期间，官方 Layer 1 的 `PostToolUse` 自动让位，避免同一内容被重复处理。
  - 官方 Layer 1 的 `PreToolUse` shell 预览、`SessionStart` / `PreCompact` / `PostCompact` 会话恢复桥接继续正常工作。
  - 模型直接调用官方已注册的 `live_compact` MCP 工具即可对本插件的投影做 `map` / `replace` / `fold` / `read`，两者共享同一个 `live-compact` 状态目录，无需重复配置 MCP。
- **安全保护**：默认 `guard: "off"`，始终保护 `system`/`developer` 指令组与当前进行中的用户轮；投影失败或校验异常时自动放行原始请求、不阻断对话，被折叠原文仍存于 Shadow 可用 `read` 回读。关于为何默认 `off` 见下文「为什么默认 guard = off」。

## 安装

在 Magpie 的「插件」→「发现」中搜索 **Magpie Live Compact** 直接安装，或运行命令：

```sh
magpie plugin add github:w1207433681/magpie-live-compact
```

安装后请确保请求经过 Magpie 的自定义模型提供商（API Key / 自定义 `base_url`）：
- ChatGPT OAuth 官方订阅路由不会走本插件投影，官方订阅会话请仅使用原版 Layer 1。
- 会话请求需为无状态全量历史（Responses `input[]` 或 Chat `messages[]`，不包含 `previous_response_id` / `conversation`），这也是原版 Layer 2 的要求。

## 配置项

默认配置开箱即用，**一般不需要手动设置任何选项**：

| 选项 | 默认值 | 说明 |
|---|---|---|
| `agents` | `["codex"]` | 仅对 Codex 会话生效；设为空数组 `[]` 则对所有客户端生效 |
| `guard` | `"off"` | 保护策略：`off`（默认，无签名模型最优、折叠最激进）/ `auto`（只护当前轮签名推理、历史可折）/ `on`（锁定整个请求，最保守） |
| `maxStrikes` | `6` | 模型连续忽略折叠提醒多少次后，本轮内暂停催促。调高更"催"，调低更安静 |
| `codexHome` | `""`（自动识别） | Codex 主目录。留空时依次使用 `CODEX_HOME` 环境变量、`~/.codex` |

如需修改选项：

```sh
magpie plugin options magpie-live-compact '{"agents":["codex"],"guard":"off","maxStrikes":6}'
```

## 配置建议：Magpie 接非 OpenAI / 多模型

上游 `codex-live-compact` 从 v0.2.1 起，为保护 **GPT-6.x+ 的链式 / 签名推理**（`encrypted_content`、`reasoning_signature`、`redacted_thinking` 等 OpenAI Responses 加密推理块），把"最后一条签名推理之前的整段历史"全部锁定为不可折叠。这避免了 GPT 官方路由因改写签名前缀而校验失败，但代价是：只要请求里出现过签名推理项，几乎整段历史都被锁死、无法折叠——正是"更新后跑很久也不自动压缩"的根因。

本插件把 `guard="auto"` 改回**只保护当前这一轮**里的签名推理（等于上游 0.1 的语义），历史组仍可折叠。于是：

- **无签名推理模型**（DeepSeek / GLM / Qwen 等，Magpie 接非 OpenAI 的常态）：`off` 与 `auto` 等价，都只锁 `system`/`developer` 与当前用户轮，折叠最充分。默认 `off` 即可。
- **带签名推理模型**（Claude 扩展思考的 `signature`、或经网关转发的 GPT responses）：`auto` 保住当前轮签名链、又允许折历史；`off` 则完全不保护签名（作者提示可能 invalidate signatures，非 OpenAI 上游一般无此校验）。按路由习惯二选一。

无论 `guard` 取何值：`system`/`developer` 指令组与当前进行中的用户轮永远不可折叠；被折叠原文存 Shadow 可 `read` 回读；大工具输出会**自动**转成 shadow 预览（与模型无关、始终生效）。

**折叠（`replace` / `fold`）需要模型主动调用 `live_compact_context`**，是模型驱动的，不是插件自动生成摘要。插件每轮注入 `<live_compact_notice>` 提醒；模型连续忽略至 `strikes` 达到 `maxStrikes`（默认 6）后，本轮内暂停催促，下个用户轮次重置。模型不配合时，插件仍靠自动 shadow 预览省 token，但不会凭空产出摘要。

## 与上游 codex-live-compact 的差异（维护者参考）

本插件的大部分核心代码（`src/`、`hooks.js`）是从上游 `codex-live-compact` v0.2.2 复制进来的（vendored），并非从零实现。我们只在这份副本的 `src/projection.js` 里改了几处，这几处改动就是**「补丁（patch）」**。核心差异（外加一个可调项）：

| 位置 | 上游 v0.2.2 | 本插件 | 作用 |
|---|---|---|---|
| `groupWire()` 锁定范围 | `lastProtectedIndex = items.findLastIndex(signed)`；`locked = … first<=lastProtectedIndex …`——只要有签名推理，就锁住其后**整段历史前缀** | `protectedTurn = guard==='auto' && items.slice(active).some(signed)`；`locked = … (protectedTurn && i>=active)`——`auto` **只锁当前轮** | 恢复历史可折叠；上游写法在带签名路由上会冻结折叠 |
| `groupWire()` 返回值 | `protectedPrefix: lastProtectedIndex>=0` | `protectedPrefix: protectedTurn` | 同上，避免把整条前缀误判为受保护 |
| `project()` 选项 | 无 `maxStrikes`，硬编码 `s.strikes>=2` | `maxStrikes=6` 可配 | 折叠提醒的催促轮数可调 |

> 这是**有意偏离上游**：上游的整段前缀锁是为 GPT 官方签名推理链完整性设计；本插件面向 Magpie 多模型路由（多为无签名），只需保护当前轮。若走 OpenAI 官方签名路由，请显式 `guard:"on"`（或直接用上游核心）。

**什么时候需要「重打补丁」**

以后你主动把插件核心升级到上游新版时：升级就是把上游新代码**整份覆盖**进 `src/`，这一覆盖会**冲掉**上面的改动、变回上游原样。所以覆盖完，要把那几处改动**重新加一遍**——这就是「重打补丁」，交给脚本自动做，不用手改代码。

```sh
# 1. 用新的上游核心覆盖 src/、hooks.js 等（保留 scripts/ 与 package.json 的 magpie 段）
# 2. 重打本地补丁（幂等、安全）：
node scripts/reapply-core-patch.mjs     # 或 npm run core:patch
```

脚本会认得「上游原版」那段代码，自动替换成「改过的」版本。三种结果：

- `already applied`：现在已经是改过的样子，不重复改、直接退出（没升级核心时通常就是它）。
- `applied N step(s)`：成功把改动写回文件。
- 报错「匹配不上、不写入」：上游自己改了那段代码、原文对不上，脚本不会瞎改，需你手动合并后再跑。

> 只有「主动升级上游核心」时才需要这一步；不升级、一直用当前这份就跟本不用跑。

## 运行日志与诊断

插件会把投影决策写入 `<codexHome>/live-compact/magpie-live-compact.log`（单文件超过 2MB 自动重置），每行一条 JSON：

- `outcome: "projected"`：本次请求已压缩，`bytesBefore` → `bytesAfter` 为实际字节变化。
- `outcome: "unchanged"`：本次请求投影后无变化（例如尚无大工具输出），原样放行。
- `outcome: "skipped"`：本次请求未投影（如缺少会话标识的后台标题生成请求，或包含服务端会话引用 `stateful-request`），均安全放行原请求。

## 停用与卸载

- **重启或退出 Magpie**：插件会自动解除对会话的投影绑定，Layer 1 原生钩子恢复正常接管。
- **在 Magpie 界面临时关闭插件（不重启 Magpie）**：由于插件宿主进程仍在运行，可执行一次解绑脚本立即交还给 Layer 1：
  ```sh
  node /path/to/magpie-live-compact/src/unbind.mjs
  ```
- **完全卸载**：在 Magpie 插件页卸载，或执行 `magpie plugin remove magpie-live-compact`。本地已生成的 Shadow 归档和会话状态保留在 `<codexHome>/live-compact/` 下，不影响 Codex 正常使用。

## 许可与致谢

- 核心压缩算法、Penro 策略与 Shadow 归档源自 [MerkyorLynn/codex-live-compact](https://github.com/MerkyorLynn/codex-live-compact)，遵循其原始许可证（`LICENSE` 与 `LICENSE-PENRO`），详见 `NOTICE`。
- 网关钩子适配代码采用 MIT 许可证。
