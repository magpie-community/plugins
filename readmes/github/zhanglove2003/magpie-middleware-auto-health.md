# Auto Health (`middleware-auto-health`)

**Stall-aware, quota-evicting weighted routing middleware for [Magpie AI Gateway](https://github.com/yetone/magpie).**

面向 Magpie AI 网关的 **Auto Health** 路由中间件：自动踢出无余额 / 无积分 / 额度耗尽账号直到恢复积分，融合断流分级健康衰减、成功快速回血与首字延迟（TTFT）加权路由。

---

## Features / 核心特性

### 1. Zero-Balance & Exhausted Quota Eviction / 无余额与额度耗尽自动踢出
- **Scoped strictly to `weight-health` groups / 精准作用域**：仅对选用 `auto-health/weight-health` 策略的路由分组生效，绝不干扰其他分组或直连单个供应商的请求。
- **Dual-channel detection / 双通道判定**：
  - **Live quota channel（实时额度通道）**：当 `seat.known === true` 且 `seat.used >= exhaustedThreshold`（默认 `99.5%`），或 `seat.resting === true` 时，通过 `onAccount` 返回 `{ skip: true }` 直接踢出路由；一旦签到、充值或周期重置刷新出新积分（`used < exhaustedThreshold` 且不再 `resting`），立即自动恢复。
  - **Error detection channel（报错识别通道）**：针对无实时额度的供应商，通过 `onResponse` / `onUsage` 捕获 `HTTP 402` 或错误体中的无余额 / 无积分 / 额度耗尽关键词（如 `insufficient_quota`、`insufficient_balance`、`out of credits`、`arrearage`、`余额不足`、`积分不足`、`额度已耗尽` 等）立即踢出；在冷却期（默认 `60` 分钟）或次日 `00:05 (UTC+8)` 签到重置后放行 **1 次半开试探**，成功 `200` 即恢复，仍失败则继续踢出。
- **Fail Fast on total exhaustion / 全员耗尽快速失败**：若分组内所有候选账号均已耗尽，全部踢出并立即返回错误，避免向空账号反复发请求超时。

### 2. Stall-Aware Health Scoring / 断流与故障分级评分
- **Exact two-level isolation / 精确双层隔离**：严格按 `provider/model` 与 `provider` 精确匹配，杜绝子串误杀（例如 `workbuddy` 故障不会连坐 `workbuddy-ai`）。
- **Graded fault penalties / 分级惩罚**：

| Signal / 响应情况 | Classification / 判定 | Penalty / 惩罚分 |
|---|---|---|
| `400 / 404 / 422` (client error) | Ignored / 忽略（不罚上游） | `0` |
| `499` with `ms < 2500` (user cancel) | Ignored / 忽略（用户主动取消） | `0` |
| `499` with `ms >= 2500`, `out = 0` | Stall / 首字卡死断流 | `+1.6` |
| `499` with `ms >= 2500`, `out > 0` | Stream drop / 中途断流 | `+1.0` |
| `200` with `out = 0 && reasoning = 0` | Empty reply / 假成功空包 | `+0.8` |
| `429` | Rate limit / 限流降权 | `+1.8` |
| `5xx` or `0` | Upstream failure / 服务异常或断连 | `+2.0` |
| `401 / 403` | Auth invalid / 凭证或令牌失效 | `+2.5` |

- **Exponential decay & fast recovery / 指数衰减 + 快速回血**：惩罚分按半衰期（默认 `3` 分钟）随时间指数衰减；正常 `200` 响应立即将惩罚分 `× 0.4`，恢复后秒级回血。

### 3. Temporary Fault Circuit Breaker / 连续故障临时熔断与自恢复
- **Breaks sticky session affinity on bad upstreams / 破除坏节点会话粘连**：当同一上游连续触发 `circuitThreshold`（默认 `2`）次断流（`499`）、`5xx`、假成功空包或鉴权错误时，立即打开临时熔断器并通过 `onAccount` 返回 `{ skip: true }` 踢出当前路由，强制秒切到下一个健康成员。
- **Half-open auto-recovery / 冷却后半开试探自恢复**：初始冷却 `circuitCooldownMin`（默认 `3` 分钟，连续试探失败指数退避至 `6m → 12m`，上限 `15m`），到期后仅放行 **1 次试探请求**，返回正常 `200` 立刻闭合熔断恢复路由；若全组有余额成员均临时熔断，自动放行最早到期的那一个兜底，避免全组锁死。

### 4. EWMA TTFT Weighting & Relative Normalization / 首字速度加权与全员保序
- Tracks per-channel TTFT with EWMA (`α = 0.25`) and applies a gentle speed multiplier (`0.65x ~ 1.25x`, baseline `4000ms`), respecting configured manual weights while favoring faster, steadier routes.
- Subtracts the minimum pool penalty during total outages so weight ratios remain intact instead of collapsing to uniform random.

---

## Installation / 安装方式

### Via GitHub in Magpie (`plugins.json` or Plugin UI)

```bash
magpie plugin add github:zhanglove2003/magpie-middleware-auto-health
```

Or add to `~/.config/magpie/plugins.json`:

```json
{
  "plugins": [
    {
      "spec": "github:zhanglove2003/magpie-middleware-auto-health",
      "options": {
        "exhaustedThreshold": 99.5,
        "probeCooldownMin": 60,
        "halfLifeMin": 3,
        "ttftBaseMs": 4000,
        "circuitThreshold": 2,
        "circuitCooldownMin": 3
      }
    }
  ]
}
```

Then select the routing strategy **`auto-health/weight-health`** (or the registered strategy name shown in Magpie's **Plugins** page) on your routing group.

---

## Options / 可配置参数

| Option | Type | Default | Description |
|---|---|---|---|
| `exhaustedThreshold` | `number` | `99.5` | Quota `used` percentage threshold at or above which an account is evicted / 实时额度已用百分比达到该值即踢出 |
| `probeCooldownMin` | `number` | `60` | Cooldown minutes before a single half-open probe for error-evicted accounts / 报错踢出后的半开试探冷却时间（分钟） |
| `halfLifeMin` | `number` | `3` | Half-life in minutes for exponential fault penalty decay / 健康惩罚分指数衰减半衰期（分钟） |
| `ttftBaseMs` | `number` | `4000` | Baseline TTFT in milliseconds for speed weighting / 首字延迟速度调权基准（毫秒） |
| `circuitThreshold` | `number` | `2` | Consecutive faults before tripping temporary circuit breaker (`0` disables) / 连续几次断流或故障触发临时熔断（`0` 为关闭） |
| `circuitCooldownMin` | `number` | `3` | Initial circuit-breaker cooldown minutes before a single half-open probe (exponentially backs off up to 15m) / 临时熔断初始冷却分钟数（试探仍失败则指数退避，上限 15 分钟） |

---

## Testing / 运行测试

```bash
npm test
```

## Observing Logs / 查看运行日志

```bash
journalctl -u magpie.service -f | grep "auto-health:"
```

## License

[MIT](./LICENSE)
