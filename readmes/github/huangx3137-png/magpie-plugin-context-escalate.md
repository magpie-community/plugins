# magpie-plugin-context-escalate

Magpie 网关中间件（`*.middleware.js`）：**小上下文路由组溢出时，在请求发往上游前按 token 预算改写到更大的组。**

> Magpie gateway middleware: when a small-context routing group (e.g. `group/agent-fast`, `context: 131072`) is handed a prompt that cannot fit its context window, rewrite `body.model` to a flagship group with a larger context (default `group/agent-claude`, `context: 1000000`).

## 它解决什么 / 不解决什么

**解决**

- Magpie 的组 `context` 只是对外公布的上限，原生网关**不按体积拦截、也不按体积升组**；它只在错误发生后顺延（failover）。
  实测：向 `group/agent-fast`（`context: 131072`）发 151,893 prompt tokens 的请求，原生网关照样 `HTTP 200` 直送上游，然后由上游报上下文错误。
- 本中间件在 `onRequest` 用请求体估算 token（输入估算 + 最大输出预算），超过小槽上限就把 `body.model` 改成 `to` 指定的组，让请求从一开始就走大上下文组。
- 阈值、目标组全部在插件 `options.rules` 里，不写死；可以给多个组各配一条规则。

**不解决**

- 不修改 Magpie 源码或二进制，不做上游失败后的重试改写（`onResponse` 只能观察、拿不到重试入口；这类需求归 Magpie 原生 failover 或 LiteLLM 式 `context_window_fallbacks`）。
- 不做精确 tokenizer：按字符估算（ASCII `charsPerToken` 字符/token，非 ASCII `nonAsciiTokens` token/字符），方向偏保守（中文 1 字 ≈ 1 token）。
- 不改上游模型的上下文上限，不负责选择组内落到哪家提供商（那是 Magpie 组内顺延逻辑）。

## 类似开源实现取舍（先找轮子）

| 实现 | 做法 | 触发时机 | 优缺点 | 本站取舍 |
|---|---|---|---|---|
| LiteLLM Router `context_window_fallbacks`（`litellm/router.py` L91/L152） | 路由配置一组「超上下文时切到哪些模型」的 fallback 列表 | **上游报 `ContextWindowExceededError` 之后** | 精确（真实报错）；但每个失败请求都先白打一次上游，且要求代理层能捕获错误重放（LiteLLM 自己的 Router 才有） | Magpie 网关中间件拿不到「失败重放」，只能在入口预判 → 取「先估算再改写」 |
| 客户端侧路由（如 claude-code-router 一类 Router 思路） | 客户端配置里按阈值/场景把请求指向 `longContext` 类模型 | 客户端选模型时 | 可行但不透明；每个客户端/每个 bot 的配置都要改，客户端会话中途上下文涨过阈值不自动切 | 不改任何客户端：中间件对所有走网关的请求生效 |
| 网关级 provider fallback（OpenRouter / Cloudflare AI Gateway / Portkey 一类） | 按错误码把请求在有序 provider/model 列表上重试 | 失败驱动 | 对「超上下文」这种可预判的失败也是先失败再切 | 与 Magpie 原生 failover 同构，不按体积，故不用 |
| **本插件** | `onRequest` 估算 token + 输出预算 → 超过小槽上限就改 `body.model` 到旗舰组 | **请求发出前** | 零上游浪费、零客户端改动；估算保守、非精确 tokenizer；规则外的组不动 | 采用 |

## 安装

自建仓库 + GitHub topic `magpie-plugin` 是 Magpie 的官方插件发布方式（社区仓 `magpie-community/plugins` 只收维护者自有插件，外部新插件 PR 会被关闭）。

```bash
git clone https://github.com/huangx3137-png/magpie-plugin-context-escalate
cd magpie-plugin-context-escalate

# 本机文件方式（插件名 = 文件名 context-escalate.middleware.js）
magpie plugin add ./context-escalate.middleware.js
magpie plugin options context-escalate.middleware.js '{
  "rules": {
    "group/agent-fast": { "to": "group/agent-claude", "contextTokens": 131072, "reserveOutput": 16384 }
  },
  "charsPerToken": 4,
  "nonAsciiTokens": 1,
  "log": true
}'
magpie plugin on context-escalate.middleware.js
magpie plugin list          # 应显示 ... on（gateway middleware onRequest, onResponse）
```

也可以把本地文件抄到你自己的插件目录；`package.json` 的 `magpie` 段给了 `middleware` / `options` 默认值与 `icon`。

## Options

| 键 | 默认 | 说明 |
|---|---|---|
| `rules` | `{}` | `{ "<源组名>": { "to": "<目标组名>", "contextTokens": 131072, "reserveOutput": 16384 } }`；字符串简写 `"<源组>": "<目标组>"` 只给目标，阈值用全局默认（`DEFAULTS`：contextTokens 131072 / reserveOutput 16384）。没写 `to` 的规则不生效。 |
| `charsPerToken` | `4` | ASCII 字符估算为 1 token 的字符数 |
| `nonAsciiTokens` | `1` | 每个非 ASCII 字符估算的 token 数（中文字 1 字 ≈ 1 token） |
| `log` | `true` | 在 `ctx.state` 记 `escalatedHeader`；`onResponse` 若宿主暴露 `ctx.res.setHeader` 则写 `X-Magpie-Context-Escalated` 响应头。`false` 时仍升组，只是不打这个标记。 |

## 行为细节

- `onRequest(body, ctx)`：仅当 `typeof body.model === "string"` 且该 model 命中了 `rules` 且 `to !== body.model`。
- token 估算：把请求体（去掉 `model / max_tokens / max_completion_tokens / max_output_tokens / stream / temperature / top_p` 这些与输入体积无关的字段）用 `JSON.stringify` 序列化后，按 ASCII / 非 ASCII 字符分别计数。
- 输出预算 `ask = max(body 里请求的输出上限, reserveOutput)`，三种字段名都认（`max_tokens` / `max_completion_tokens` / `max_output_tokens`）。
- `est + ask > contextTokens` → `body.model = to`，`ctx.state.escalated = { from, to, est, ask, contextTokens }`；否则不改。
- `onResponse(body, ctx)` 不修改响应体；只尝试补响应头，失败静默。
- 任何畸形输入（`null` 体、无 `model`、`rules: null`）都直接不生效，不抛错。

## 测试

```bash
bun test                      # 或 ~/.cache/magpie/bun/1.5.0/magpie-bun test context-escalate.test.mjs
```

- `cases.json`：12 条请求/响应用例，经社区 `scripts/middleware.mjs` harness 同构副本运行（MIT，源自 `magpie-community/plugins`）。
- `context-escalate.test.mjs`：cases 之外补默认阈值（131072/16384 边界：4K token 留小槽，~117K token 升组）、字符串简写规则、`log:false`、自指规则、畸形输入、`onResponse` 异常容忍。

## 许可

MIT（见 `LICENSE`）。测试 harness 思路/结构来自 MIT 的 `magpie-community/plugins`。
