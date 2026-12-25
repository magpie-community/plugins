<img src="./auto-health.svg" width="96" height="96" alt="Auto Health">

# Auto Health (`middleware-auto-health`)

[![npm version](https://img.shields.io/npm/v/middleware-auto-health?style=flat-square&logo=npm&logoColor=67E8F9&label=npm&labelColor=0F172A&color=0284C7)](https://www.npmjs.com/package/middleware-auto-health)
[![npm downloads](https://img.shields.io/npm/dt/middleware-auto-health?style=flat-square&logo=npm&logoColor=67E8F9&label=downloads&labelColor=0F172A&color=0E7490)](https://www.npmjs.com/package/middleware-auto-health)

**Stall-aware, quota-evicting weighted routing middleware for [Magpie AI Gateway](https://github.com/yetone/magpie).**

面向 Magpie AI 网关的 **Auto Health** 路由中间件：自动降级无余额 / 无积分 / 额度耗尽账号直到恢复积分，融合断流分级健康衰减、成功快速回血与首字延迟（TTFT）加权路由。

---

## Architecture / 运行模型

Magpie isolates middleware JS runtimes: `strategies` and `onUsage` share one dedicated persistent runtime, while request-scoped hooks (`onRequest` / `onAccount` / `onResponse` / `onEvent`) run in per-request pooled runtimes with unshared module state.

- **Only `strategies['weight-health']` and `onUsage` are exported.** All cross-request health state lives in the persistent strategy runtime, so what `onUsage` writes is always visible to the strategy and never depends on request-runtime globals.
- **Enforcement is by seat ordering, not `{ skip }`.** Demoted seats (circuit open, exhausted, waiting for a probe) are returned after healthy seats. Magpie's gateway only calls the strategy when a group has at least two candidates, so a single-candidate group is left untouched.
- **State is per seat, never per provider.** Each seat key keeps its own penalty, EWMA TTFT, exhaustion and circuit state; a healthy seat's success never resets another seat's failure count.
- **State is in-memory per strategy runtime** and resets when the plugin/runtime restarts.

### Seat identification / 座位标识

Official Magpie seat keys are used:

- Subscription own account: `providerID`
- Other account: `providerID@<account>`
- API key: `providerID` (single key) or `providerID#<keyId>` (multiple keys)

`onUsage` rows are matched to observed seats using official `provider`, `providerAccount` and `providerKeyId` fields (exact match first, then case-insensitive suffix match, then plain own-account / single-key seat, else canonical `provider@account` / `provider#keyId`). Usage that arrives before the strategy first sees the seats is adopted onto the plain seat once it is observed.

---

## Features / 核心特性

### 1. Zero-Balance & Exhausted Quota Eviction / 无余额与额度耗尽自动降级

- **Scoped strictly to `weight-health` groups / 精准作用域**：仅对选用 `auto-health/weight-health` 策略的路由分组生效，不干扰其他分组。
- **Host quota channel（宿主实时额度通道）**：当 `seat.known === true` 且 `seat.used >= exhaustedThreshold`（默认 `99.5%`），或 `seat.resting === true` 时，该座位被置于队尾（host-blocked）。下次复核时间 `until = min(seat.soon, now + balanceProbeMin)`（`balanceProbeMin` 默认 15 分钟），不再钉死到可能几天后的 `seat.soon`：到点放行 **1 次真实请求（balance probe）**；**只有这次试探测到结果的 402/429 才退避**（`balanceProbeMin × 2^tries`：15m → 30m → 60m → 120m 封顶），冷却期内其它请求的 402（在途旧请求、会话亲和放行的并发请求）不改变等待时间；窗口内没有行则不退避、按原档重排。宿主上报额度恢复（`used < exhaustedThreshold` 且不再 `resting`）会立即清除；`resting === false && known === false`（宿主既不再 resting 也没有读数）时，quota 来源的 exhausted 记录也会被清除（error 来源保留）。宿主额度仍是权威来源，但它的读数是**轮询**得来的（`provider.Allowances`，不是这次响应的即时结果）：balance probe 收到窗口内的 `200`（`probe 200` / `late-probe-200`）后，该座位在 `probePassGraceMs`（默认 5 分钟）宽限窗内照常参与排序，不会被过期读数立刻再次驱逐；宽限期内出现同因失败（如 `402`）立即结束宽限重新降级，宽限期满宿主仍报额度用尽则重新降级。
- **Error channel（报错识别通道）**：通过 `onUsage` 捕获 `HTTP 402` 立即标记耗尽（官方 `rejected` 网关拒绝行会被忽略）。冷却期默认为 `probeCooldownMin`（默认 `60` 分钟），上限为次日 `00:05 (UTC+8)`。冷却到期后仅放行 **1 次半开试探**，试探窗口默认 `probeInflightMs`（5 分钟）：只要用量行的**请求开始时间**落在 `[probeStartedAt - 2s, 窗口结束]`，它就是这次试探的结果，无论它多久之后才落地；窗口内一行都没有则算「未试探」，按 `probeCooldownMin` 重排而不升级退避；试探失败则重新进入冷却，若此时熔断器也在试探则直接重开熔断。试探超时后迟到的 `200` 行（开始时间仍在窗口内）依旧会恢复座位（`late-probe-200`）。

### 2. Stall-Aware Health Scoring / 断流与故障分级评分

- **Graded fault penalties / 分级惩罚**（使用官方 `usageRow` 字段 `status`、`ms`、`output`、`reasoning`、`ttftMs`）：

| Signal / 响应情况 | Classification / 判定 | Penalty / 惩罚分 |
|---|---|---|
| `400 / 404 / 422` (client error) | Ignored / 忽略（不罚上游） | `0` |
| `499` with `ms < 2500` (user cancel) | Ignored / 忽略（用户主动取消） | `0` |
| `499` with `ms >= 2500`, `output = 0` | Stall / 首字卡死断流 | `+1.6` |
| `499` with `ms >= 2500`, `output > 0` | Stream drop / 中途断流 | `+1.0` |
| `200` with `output <= 0 && reasoning <= 0` | Empty reply / 假成功空包 | `+0.8` |
| `429` | Rate limit / 限流降权 | `+1.8` |
| `5xx` or `0` / non-finite | Upstream failure / 服务异常或断连 | `+2.0` |
| `401 / 403` | Auth invalid / 凭证或令牌失效 | `+2.5`（立即熔断） |
| `402` | Payment required / 无余额 | `+3.0`（立即耗尽并熔断） |

- **Exponential decay & fast recovery / 指数衰减 + 快速回血**：惩罚分按半衰期（默认 `3` 分钟）随时间指数衰减；该座位自身的正常 `200` 响应将惩罚分 `× 0.4`，且只影响该座位。

### 3. Temporary Fault Circuit Breaker / 连续故障临时熔断与自恢复

- **Per-seat breaker / 每座位独立熔断**：同一座位连续触发 `circuitThreshold`（默认 `2`）次断流、`5xx`、假成功空包、限流或鉴权错误时，该座位进入冷却并排到健康座位之后；`401/403/402` 立即触发。同因由在 `1.5s` 内的重复上报会去重，不会重复累加退避次数。
- **Half-open probe / 冷却后半开试探**：冷却时间 `circuitCooldownMin × 2^(trips-1)`（默认 `3m → 6m → 12m`，上限 `15m`）。到期后仅提升该座位为 **1 次试探请求**，窗口默认 `probeInflightMs`（5 分钟）。窗口内只要出现请求开始时间落在 `[probeStartedAt - 2s, 窗口结束]` 的用量行，就由它决定结果：`200` 闭合熔断，失败则重开并按 `trips` 指数退避；窗口内一行都没有（会话亲和把请求留在了会话缓存座位，见 Limitations）则按基础冷却 `circuitCooldownMin` 重排，**不累加 `trips`**。试探超时后迟到的 `200`（开始时间仍在窗口内）同样会闭合熔断（`late-probe-200`）。试探进行中该座位会被**限流置顶**：每隔 `probeRepromoteMs`（默认 15s）最多再放行一次、单窗口最多 `probeRepromoteMax`（默认 3）次，使其在会话亲和之下仍有机会命中，又不会让并发请求一起砸进未恢复座位。
- **Fail-open when everything is cooling / 全员冷却兜底**：若没有健康或等待中的座位，自动提升最早到期的冷却座位兜底，避免全组锁死；被宿主额度阻塞的座位仍排在最后。

### 4. EWMA TTFT & Decode TPS Weighting / 首字延迟与解码吞吐加权

- Tracks per-seat TTFT with EWMA (`α = 0.25`) and applies a speed multiplier `clamp((ttftBaseMs / ttft)^0.75, 0.25, 1.5)`, baseline `4000ms`; responses with `ttft > 3 × ttftBaseMs` also receive a latency-guard penalty.
- Tracks per-seat **decode TPS** (`(output + reasoning) / ((ms - ttftMs) / 1000)`, filtered to `totalOut >= 50` and `decodeMs >= 300ms` with valid `ttftMs`, each sample capped at `2000 tok/s`) via EWMA (`α = 0.25`), multiplying `speedFactor` by `clamp((ewmaTps / tpsBase)^0.6, 0.35, 1.5)` (final `speedFactor` clamped to `[0.2, 2.0]`). Consistently slow decoders below `0.4 × tpsBase` also receive a soft throughput-guard penalty (up to `+1.2`). Set `tpsBase: 0` to disable throughput weighting.
  - **Tip for slower heavy/reasoning model pools** (e.g. typical decode rate `25–40 tok/s`): lower `tpsBase` to match the pool's normal throughput (or set `tpsBase: 0` to disable) to avoid brief cold-start traffic skew between unsampled seats and already-sampled ones. / 对于正常解码速率较低的重模型或满血推理模型池（如平均 `25–40 tok/s`），建议将 `tpsBase` 调低至该模型的典型吞吐（或设为 `0` 关闭），避免冷启动阶段新节点相对已采样节点出现短暂流量倾斜。
- Weighted random ordering respects configured seat `weight`; penalty is normalized relative to the healthiest active seat so weight ratios remain intact instead of collapsing to uniform random.

### 5. Account-Order Routing (opt-in) / 账号顺序优先（可选）

- With `orderMode: 'account'`, the healthy tier is returned in **configured account order** (ascending seat index) instead of a weighted shuffle: the first healthy account takes the traffic and the next one is only used once the earlier one is demoted (`exhausted`, circuit-open, or waiting for a probe). / 开启 `orderMode: 'account'` 后，健康层按账号配置顺序输出：前面的账号健康时独占流量，只有它被降级（额度耗尽、熔断、等待试探）后才会轮到下一个账号。
- Health still governs *membership* of the healthy tier — demotion, probes and recovery behave exactly as in `weighted` mode. Inside the healthy tier `seat.weight`, `ttftBaseMs` and `tpsBase` no longer affect the order; failover is driven strictly by quota exhaustion and `circuitThreshold`. / 健康度只决定座位是否属于健康层，进入健康层后 `weight`、`ttftBaseMs`、`tpsBase` 不再影响排序，切换完全由额度耗尽与 `circuitThreshold` 决定。
- `orderMode: 'weighted'` is the default and keeps the current weighted-random behaviour; any other / empty value falls back to it. / 默认 `weighted`，其它值一律回退为 `weighted`。

---

## Installation / 安装方式

### Via npm / npm 安装

```bash
magpie plugin add middleware-auto-health
```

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
        "tpsBase": 100,
        "circuitThreshold": 2,
        "circuitCooldownMin": 3
      }
    }
  ]
}
```

Recommended low-latency / high-throughput preset (verified against multi-provider DeepSeek flash pools):

```json
{
  "exhaustedThreshold": 95,
  "ttftBaseMs": 1500,
  "tpsBase": 120,
  "circuitThreshold": 2,
  "circuitCooldownMin": 5,
  "halfLifeMin": 3
}
```

Then select the routing strategy **`auto-health/weight-health`** (or the registered strategy name shown in Magpie's **Plugins** page) on your routing group.

### Sidebar settings page / 侧边栏设置页

Once the plugin is enabled, Magpie adds an **Auto Health** tab in the sidebar's **Plugins** group (after the built-in pages). It is the plugin's visual settings entry:

在 Magpie 侧边栏打开 **Auto Health**，使用顶部标签切换视图。也可以用方向键切换标签。

- **路由设置** 支持切换健康度优先和账号顺序优先。按额度管理、熔断与恢复、速度权重分组调整参数。展开「高级试探设置」可调整试探行为，展开「已保存的配置」可查看 JSON。
- **提速对比** 支持选择或拖入本机日志，按分组和模型查看首字延迟与生成速度的变化。
- **保存并生效** 将设置写回插件自己的 `options`，下次路由生效。「填入默认值」只修改当前表单，需要保存才会生效。两个标签共用同一份表单，切换时保留修改。

如需在浏览器预览，可以直接打开 [page/index.html](./page/index.html)。预览模式支持切换策略、调整表单和分析本地日志，保存配置需要在 Magpie 中操作。

The page runs in a sandboxed iframe without network access. It reads and writes only this plugin's own `options` through Magpie's bridge. A usage log you select is analyzed in the page and never uploaded.

### Speed comparison / 提速对比

在 **Auto Health → 提速对比** 查看路由分组启用策略前后的响应表现。整个过程不改变路由，也不会额外调用模型。

1. 填写分组实际切换到 `auto-health/weight-health` 的本地时间。想记住这个时间，可以点击页面底部的「保存并生效」，它会随其他表单设置一起保存。仅查看对比无需保存。
2. 选择前后各 1、7 或 30 天，选取网关主机的 `~/.config/magpie/usage.jsonl`（使用自定义配置目录时，在相应目录中查找）。请使用同时包含切换前后请求的日志。
3. 从「请求名 → 模型」中选择实际启用策略的分组。系统优先展示前后两段都有较多样本的分组。括号内依次为前后首字样本数。重新选择文件即可更新结果，「清除数据」会释放本次选择和统计结果。

按请求开始时间划分，恰好在切换时刻的请求计入启用后。按请求名 `req` 和模型 `served`（缺失时用 `model`）分组。缺少请求名时单独显示，这部分记录无法区分路由分组。仅计入 HTTP 200、有输出且首字时间有效的记录，跳过网关拒绝和已转交重试的记录。

| 指标 | 计算方法 |
|---|---|
| 首字等待中位数、P90 | 以 `ttft_ms` 统计。P90 对应从小到大排序后第 ⌈0.9 × 样本数⌉ 条。缩短比例为（启用前 − 启用后）÷ 启用前 |
| 生成速度中位数 | 先按请求计算输出 token 数 ÷ 解码秒数，再取中位数。提高比例为（启用后 − 启用前）÷ 启用前 |

速度估算使用日志中的 `out`（已含推理 token），从首字或更早的推理开始时间算起。未记录推理开始时间的推理回复，只统计首段文字之后的可见输出，缺失相应时间则跳过。输出少于 50 tokens、解码不足 300 ms 或速率超过 2000 tok/s 的请求不计入速度样本。

**每项指标前后各至少 20 条有效样本才展示变化幅度。** 页面不会补齐缺失时段或推测策略启用时间。这是日志中的前后差异，无法证明变化全部由插件带来。请求长度、缓存、上游负载等都会影响结果。日志和统计结果不写入配置。

---

## Options / 可配置参数

| Option | Type | Default | Description |
|---|---|---|---|
| `comparisonSince` | `number` | unset | Optional switch time (Unix ms) for the comparison page only / 可选的策略切换时间，仅供页面比较使用，不影响路由 |
| `exhaustedThreshold` | `number` | `99.5` | Quota `used` percentage threshold at or above which a seat is host-blocked / 实时额度已用百分比达到该值即降级 |
| `probeCooldownMin` | `number` | `60` | Cooldown minutes before a single half-open probe for error-exhausted seats / 报错耗尽后的半开试探冷却时间（分钟） |
| `halfLifeMin` | `number` | `3` | Half-life in minutes for exponential fault penalty decay / 健康惩罚分指数衰减半衰期（分钟） |
| `ttftBaseMs` | `number` | `4000` | Baseline TTFT in milliseconds for speed weighting / 首字延迟速度调权基准（毫秒） |
| `tpsBase` | `number` | `100` | Baseline decode throughput in tokens/sec for EWMA TPS weighting and slow-decoder guard (`0` disables) / 纯解码吞吐加权基准（token/s，`0` 为关闭） |
| `orderMode` | `'weighted' \| 'account'` | `'weighted'` | Healthy-tier ordering: `weighted` shuffles by `seat.weight × speedFactor × healthFactor`; `account` keeps the configured account order so the first healthy account takes the traffic and later accounts are only used once it is demoted. In `account` mode `seat.weight`, `ttftBaseMs` and `tpsBase` do not affect ordering / 健康层排序模式：`account` 下按账号配置顺序固定输出，前面的账号健康时独占流量；该模式下 `weight`、`ttftBaseMs`、`tpsBase` 不影响排序 |
| `circuitThreshold` | `number` | `2` | Consecutive faults before tripping the per-seat circuit breaker (`0` disables) / 连续几次故障触发临时熔断（`0` 为关闭） |
| `circuitCooldownMin` | `number` | `3` | Initial circuit-breaker cooldown minutes before a single half-open probe (exponentially backs off up to 15m) / 临时熔断初始冷却分钟数（试探仍失败则指数退避，上限 15 分钟） |
| `balanceProbeMin` | `number` | `15` | Minutes between balance probes for a host-quota-evicted seat (doubles on a failed probe up to 120 min) / 宿主额度降级座位的复核试探间隔（分钟），试探仍失败则翻倍，上限 120 分钟 |
| `balanceProbeMs` | `number` | `900000` | Same as `balanceProbeMin` in milliseconds (takes precedence) / 同上，毫秒单位（优先生效） |
| `probePassGraceMin` | `number` | `5` | Minutes a host-quota seat keeps serving after its balance probe answered 200, while the host's polled quota reading catches up / balance probe 成功后被宿主过期读数再次驱逐的宽限分钟数 |
| `probePassGraceMs` | `number` | `300000` | Same as `probePassGraceMin` in milliseconds (takes precedence) / 同上，毫秒单位（优先生效） |
| `probeInflightMs` | `number` | `300000` | How long a half-open probe stays in flight (the window its usage row may start in) / 半开试探窗口时长（毫秒） |
| `probeRepromoteMs` | `number` | `15000` | Minimum interval between re-promotions of a probing seat / 试探期间再次置顶的最小间隔（毫秒） |
| `probeRepromoteMax` | `number` | `3` | Maximum promotions of a probing seat per window (the probe decision counts as the first) / 单个试探窗口内最多置顶次数（含首次） |

---

## Limitations / 已知限制

- **No request-body or SSE-stream inspection.** Because request hooks run in isolated per-request runtimes and cannot share state with the strategy runtime, classification relies solely on official `usageRow` fields delivered to `onUsage`.
- **`onUsage` delivery is asynchronous** through Magpie's bounded queue; under extreme bursts rows may be dropped, so health updates are best-effort and eventually consistent.
- **Single-candidate groups** are not routed through the strategy by Magpie, so demotion ordering cannot affect them.
- **Account-order mode and session affinity / 账号顺序模式与会话亲和**：`orderMode: 'account'` only shapes the order this strategy returns; Magpie's session affinity still runs afterwards, so a warm conversation keeps the seat that answered last. Fixed account order therefore takes effect on new sessions and cache-miss requests. / 会话亲和会让热会话继续粘住上一轮座位，固定账号顺序主要作用于新会话与未命中缓存的请求。
- **In-memory state** is lost on plugin/runtime restart.
- **Magpie's session affinity runs after the strategy.** For a warm conversation Magpie keeps the seat that answered last ahead of the order this strategy returns (`internal/gateway/affinity.go`, `session`/`turn`/`cache`), so a demoted seat is not always the one a probe request reaches. The probe therefore matches any usage row that *started* inside its window, is re-promoted on a throttle (see above), and an empty window does not escalate the backoff.

---

## Testing / 运行测试

```bash
npm test
```

The suite imports a fresh module instance per test (simulating Magpie's isolated runtimes) and uses official seat and usage-row shapes.

## Releasing / 发布

```bash
npm version minor -m "chore(release): v%s"   # or patch / major
git push origin main --follow-tags
```

Pushing the `v*` tag runs [`.github/workflows/release.yml`](.github/workflows/release.yml): it verifies the tag against `package.json`, runs the test suite, publishes to npm with provenance via npm Trusted Publishing (no token secret needed) and creates the GitHub Release with generated notes. Pull requests and pushes to `main` are tested by [`.github/workflows/ci.yml`](.github/workflows/ci.yml) on Node.js 20 and 22. / 推送 `v*` 标签即自动跑测试、发布 npm 并生成 GitHub Release；PR 与 `main` 推送由 CI 在 Node 20/22 上测试。

## Observing Logs / 查看运行日志

```bash
journalctl -u magpie.service -f | grep "auto-health:"
```

## License

[MIT](./LICENSE)
