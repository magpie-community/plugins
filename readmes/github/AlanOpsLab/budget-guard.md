# Budget Guard

Magpie 网关中间件：在请求被路由前拦截，帮你给每个模型 / agent 设每日请求上限，并按规则拒绝不该发生的调用。

## 为什么需要它

免费订阅的额度是按天 replenish 的，最怕两件事：

- **失控重试循环**：客户端对挂掉的模型疯狂重试（社区见过 29 次/分钟的极端案例），一天配额几分钟烧完
- **不该发生的调用**：某个 agent 不该碰贵模型、深夜不该有流量、超长上下文的僵尸请求白白消耗额度

magpie 自带故障 hold（请求失败后暂停再问）解决一部分，但「正常的」高频调用它不管——这就是本插件做的事。

## 三种守卫

### 1. `daily` — 每日请求上限（节流器，尽力而为）

```json
{
  "daily": {
    "*": 500,
    "grok/": 200,
    "zcode/GLM-5.2": 100,
    "agent:codex": 100
  }
}
```

- `"*"`：全部模型合计；`"grok/"`（以 `/` 结尾）：模型前缀；不带 `/`：精确模型；`"agent:x"`：按发起请求的 agent 计
- 一个请求会同时计入它命中的**所有**桶（全局 + 前缀 + 精确 + agent），任何一个超限即拒绝
- 超限返回 `429`，带 `budget-guard: daily request cap for ... reached` 说明，agent 能看懂原因
- 计数按本地自然日滚动，magpie 重载中间件时清零

> **诚实声明（两次实测口径，2026-12-29，magpie 0.1.69x）**：中间件跑在 magpie 网关进程内的 moejs 引擎里，官方说明每个请求有独立运行时。实测：模块级计数**大体上**跨请求持久，但运行时是个小池子——新连接/并发下请求会轮转到其它运行时、各自持有独立计数，计数会**静默少记**（fail-open，放行多于配置）。真机复现：cap=1 时第 2 个请求被拒、第 3 个放行、第 5 个又被拒。所以 `daily` 是**节流器**（把实际用量压到约 cap × 运行时数），**不是精确配额**；对失控重试风暴它仍然有效（风暴请求会很快撞上某个运行时的上限），对必须精确限流的场景请勿依赖，magpie 自身的 usage/hold 才是权威。magpie 重载中间件（改文件或 options）时计数清零。

### 2. `deny` — 拒绝规则（无状态，可靠）

```json
{
  "deny": [
    { "agent": "pi", "reason": "Pi has its own key" },
    { "model": "grok/grok-4.7@500k" },
    { "modelPrefix": "grok/", "from": "23:00", "to": "07:00", "reason": "quiet hours" },
    { "agent": "codex", "modelPrefix": "grok/" }
  ]
}
```

- 字段可组合：`agent` ×（`model` 或 `modelPrefix`）×（`from`/`to` 静默时段，本地时间，可跨午夜）
- 全部命中才拒绝；时间写错的规则整条忽略，不会误伤
- 返回 `403` + `reason`（未给则 `denied by rule`）

### 3. `maxMessages` — 消息条数守卫（无状态，可靠）

```json
{ "maxMessages": 400 }
```

单请求 `messages` 超过上限即 `403` 拒绝，拦住失控的超长上下文重放。

## 安装

```
magpie plugin add budget-guard        # 从 GitHub（本仓库已打 magpie-plugin topic）
# 或本地：magpie plugin add ./budget-guard
```

配置：插件页 → Installed → Budget Guard 的 Options 按钮（JSON），或

```
magpie plugin options budget-guard '{"daily": {"*": 500, "grok/": 200}, "deny": [{"modelPrefix": "grok/", "from": "23:00", "to": "07:00"}]}'
```

`off` 清空配置 → 中间件完全放行（不装 options 时它什么都不做）。

每次拒绝都会在 magpie 日志里留一行 `[budget-guard] reject ...`（每桶每天的超限日志只报一次，重试风暴不刷屏）。

## 结构

| 文件 | 作用 |
| --- | --- |
| `budget-guard.middleware.js` | 中间件本体：规则引擎 + 计数器（纯标准 JS，moejs / node 通用，测试直接 import） |
| `test/guard.test.mjs` | 11 个测试：规则匹配（含跨午夜静默时段）、计数桶、超限行为、inert 默认 |

无 `main`、无运行时依赖——纯中间件包，magpie 的插件宿主不会加载它。

## 隐私

中间件只在网关进程内看请求的模型名、agent 名和消息条数，**不外发任何数据、不落盘、不记录消息内容**。账号身份永远不可见（magpie 给中间件的只有匿名化的 `ref`）。
