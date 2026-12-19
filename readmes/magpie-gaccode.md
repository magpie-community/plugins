# GACCode (`magpie-gaccode`)

Magpie 原生插件（Provider ID: `gaccode`），通过 **一份 GAC API Key** 统一接入 `gaccode.com`（支持主站与多个 Relay 中继切换）下的 Claude、Codex 与 Gemini 三个协议族，并提供动态模型发现与只读额度查询。

## 安装与使用

```bash
# 从 npm 或 GitHub 安装
magpie plugin add magpie-gaccode
# 或：magpie plugin add 'github:Liar0320/magpie-gaccode#v0.1.9'

# 一步登录（默认直连 gaccode.com），支持以下三种输入方式（顺序不限）：
#   1) 仅 API Key（推荐同事使用）：        sk-xxxxxxxx
#   2) API Key + 网站 JWT（空格分隔）：    sk-xxxxxxxx eyJhbGciOi...
#   3) 仅网站 JWT（只查额度，不可推理）：  eyJhbGciOi...
magpie plugin login gaccode

# 刷新动态模型列表
magpie provider refresh gaccode

# 查看额度
magpie quota gaccode
```

### 切换 Relay 中继线路（可选）

默认接入点为 `https://gaccode.com`。如需切换到中继线路（如 `relay01`、`relay05`、`relay08`、`relay11`），无需重新登录，直接通过 `magpie plugin options` 设置 `host`（或直接编辑 `~/.config/magpie/plugins.json` 中对应插件条目的 `options`）：

```bash
magpie plugin options gaccode '{"host":"https://relay01.gaccode.com"}'
magpie provider refresh gaccode

# 恢复默认主站
magpie plugin options gaccode off
```

如果登录时只填了 API Key，后续想单独补充网站 JWT 查套餐/USD/加油包，也可写入 `options`：

```bash
magpie plugin options gaccode '{"host":"https://gaccode.com","loginToken":"<你的网站JWT>"}'
```

---

## 能力矩阵 (Capability Matrix)

### 1. 协议与推理路由

| 能力维度 | Claude (`@ai-sdk/anthropic`) | Codex (`@ai-sdk/openai`) | Gemini (`@ai-sdk/google`) |
|---|---|---|---|
| **上游端点** | `<host>/claudecode/v1` | `<host>/codex/v1` | `<host>/genai/v1beta` |
| **认证请求头** | `Authorization: Bearer <key>` + `x-api-key: <key>` | `Authorization: Bearer <key>` | `x-goog-api-key: <key>`（遇 `401` 自动回退一次 `Bearer`） |
| **动态模型发现** | `GET /claudecode/v1/models` | `GET /codex/v1/models` | 内置静态列表（上游 `/genai/v1beta/models` 不提供目录） |
| **失败回退策略** | 任一主路（Claude/Codex）失败则整表回退内置默认 + 已有缓存，并标记 `magpie.fellBack` | 同左 | 直接使用内置 `GEMINI_MODELS` |
| **内置模型元数据** | 9 款（200K / 64K，除 Haiku 4.5 外均声明 `reasoning` / `tool_call` / `images`） | 12 款（400K / 128K，均声明 `reasoning` / `tool_call` / `images` 及 `xhigh` 档位） | 3 款（`gemini-4-neon` / `gemini-4-carbon` / `gemini-4-hydrogen`，1M / 65K） |
| **未知动态模型** | 自动收录；`limit` 设为 `{ context: 0, output: 0 }`（表示未知），`toolcall/reasoning` 为 `false` | 同左 | 可在 Magpie 中手动添加 |
| **当前验证状态** | 已通过真实 `magpie provider test` | 已通过真实 `magpie provider test` | 已切换至 `/genai/v1beta`，待实测 `magpie provider test` |

### 2. 插件通用能力

| 能力项 | 支持情况 | 说明 |
|---|---|---|
| **单 Key 多协议复用** | ✅ 已支持 | 一步登录输入 `API Key` 即可；也支持 `API Key + 空格 + JWT` 同时开启完整额度 |
| **只读额度查询（仅 API Key）** | ✅ 已支持 | 请求 `GET /claudecode/v1/cc-status-line`，展示积分余额/上限、恢复速率、非 `1x` 时段倍率、账号邮箱 |
| **只读额度查询（含网站 JWT）** | ✅ 已支持 | 额外并发查询 `/api/credits/balance`、`/api/subscriptions`、`/api/me`、`/api/usd-account`、`/api/credits/booster-packs` |
| **自动申请重置积分（工单）** | ❌ 未启用 | 故意保持完全只读，不自动创建客服工单或变更账号状态 |
| **Relay 中继节点切换** | ✅ 已支持 | 默认 `gaccode.com`；可通过 `magpie plugin options` 切换 `relay01` / `relay05` / `relay08` / `relay11`；网站 JWT 始终仅发往 `gaccode.com` |
| **用户配置覆盖** | ✅ 已支持 | 保留 `config.provider["gaccode"].models` 中的自定义 `limit`、`disabled`、`provider` 等覆盖项 |
| **插件图标** | ✅ 已支持 | 使用 `https://gaccode.com/favicon.png`（与 `magpie-gaccode` 统一） |

---

## 风险与限制评估

1. **Gemini `/genai/v1beta` 无动态目录接口**
   - 上游 `/genai/v1beta/models` 返回 404，因此 Gemini 模型依赖内置静态列表（`gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`）；若后续新增 Gemini 模型，需更新插件或在 Magpie 界面手动添加。
2. **各 Relay 节点对三路协议的兼容度可能不一致**
   - 默认直连 `https://gaccode.com`；通过 `magpie plugin options` 切换 `relay01`、`relay05`、`relay08`、`relay11` 后，建议执行 `magpie provider refresh gac-suite` 验证该中继下各路模型是否可用。
3. **模型能力与上下文上限仅为预设声明**
   - 内置的 `200K`/`400K`/`1M` 上下文与 `tool_call`/`reasoning` 字段是配置声明，不代表上游一定支持。例如参考仓库的实测记录指出 GAC Claude 端点会拒绝强制 `tool_choice`（仅支持 `auto` / `none`）；动态拉取到的未知新模型会以 `0`（未知）和 `toolcall: false` 收录，需按需在配置中显式覆盖。
4. **网站 JWT（`loginToken`）权限面较大**
   - 填写可选的网站 JWT 后，凭证会明文保存在本地 Magpie `plugin-auth.json` 的 `metadata` 中。虽然本插件仅执行只读 `GET` 查询，但该 JWT 本身具备网站登录态权限；若不需要查看套餐/USD/加油包，登录时直接回车跳过即可。
5. **跨协议重名模型会触发整表回退**
   - 若 Claude、Codex、Gemini 三个 `/models` 接口返回了相同 ID 的模型，插件会拒绝猜测归属协议，直接整表回退到已有/默认快照。
6. **外链图标依赖网络可达性**
   - 图标采用 `https://gaccode.com/favicon.png`，在离线或受限内网环境中可能无法加载图标。
