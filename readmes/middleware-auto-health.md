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

`onUsage` matches `provider`, `providerAccount` and `providerKeyId` to seat keys case-insensitively. The strategy registers the entire candidate list before resolving early usage. An explicit account or key keeps its own history. A plain own-account or single-key seat can adopt one unambiguous unmatched alias of the same kind.

---

## Features / 核心特性

### 1. Zero-Balance & Exhausted Quota Eviction / 无余额与额度耗尽自动降级

- **Scoped strictly to `weight-health` groups / 精准作用域**：仅对选用 `auto-health/weight-health` 策略的路由分组生效，不干扰其他分组。
- **宿主额度**。当 `seat.resting` 为真，或宿主有读数且 `seat.used` 达到 `exhaustedThreshold`（默认 99.5%）时，账号排到队尾。首次复核取宿主预计恢复时间（`soon` 中最晚的有效时间）和 `balanceProbeMin`（默认 15 分钟）中较早者。复核失败后间隔翻倍，最长 120 分钟。没有收到有效结果时沿用原档位。复核成功后给宿主 `probePassGraceMin`（默认 5 分钟）更新读数。宽限期内新的 402 会结束宽限，独立的熔断仍生效。
- **HTTP 402**。账号立即降级，在 `probeCooldownMin`（默认 60 分钟）或次日 00:05（UTC+8）中较早的时刻再次试探。宿主解除暂停或丢失读数时会解除宿主限制，同时保留已记录的 402。只有已用比例低于阈值且比故障时的读数下降，才提前判定额度恢复。缺少基准时先记录首个读数。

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
| `402` | Payment required / 无余额 | `+3.0`（立即降级，独立于熔断阈值） |

- **Exponential decay & fast recovery / 指数衰减 + 快速回血**：惩罚分按半衰期（默认 `3` 分钟）随时间指数衰减；该座位自身的正常 `200` 响应将惩罚分 `× 0.4`，且只影响该座位。

### 3. Temporary Fault Circuit Breaker / 连续故障临时熔断与自恢复

- **连续失败**。默认同一账号连续 2 次断流、上游故障、空响应或限流后熔断。401 和 403 立即熔断。设置 `circuitThreshold: 0` 可关闭熔断。冷却期间的重复上报不会延长熔断时间。
- **半开试探**。额度和熔断都允许时才把账号提到队首。熔断试探失败后冷却时间翻倍（默认 3、6、12 分钟，最长 15 分钟）。试探窗口默认 5 分钟，按请求开始时间匹配，允许提前 2 秒以覆盖网关路由耗时。窗口内首个有效结果决定本次试探，失败后更早发出的迟到成功无法撤销这次失败。空窗口按基础冷却时间重试，下一轮开始前仍接受原窗口的迟到结果。
- **会话亲和**。网关可能把请求交给已缓存的账号。为增加试探命中机会，同一窗口每隔 `probeRepromoteMs`（默认 15 秒）可再次置顶，含首次共 `probeRepromoteMax` 次（默认 3 次）。每次返回的始终是完整候选顺序。
- **Fail-open when everything is cooling / 全员冷却兜底**：若没有健康或等待中的座位，自动提升最早到期的冷却座位兜底，避免全组锁死；被宿主额度阻塞的座位仍排在最后。

### 4. EWMA TTFT & Decode TPS Weighting / 首字延迟与解码吞吐加权

- Tracks per-seat TTFT with EWMA (`α = 0.25`) and applies a speed multiplier `clamp((ttftBaseMs / ttft)^0.75, 0.25, 1.5)`, baseline `4000ms`; responses with `ttft > 3 × ttftBaseMs` also receive a latency-guard penalty.
- Tracks **decode TPS** using `output / ((ms - ttftMs) / 1000)`. Magpie already includes reasoning tokens in `output`. A reasoning-only record can also supply its count in `reasoning`. Samples need a measured TTFT, at least 50 tokens and 300 ms of decoding. Each is capped at 2000 tok/s. In `weighted` mode the EWMA (`α = 0.25`) scales speed by `clamp((ewmaTps / tpsBase)^0.6, 0.35, 1.5)`, with a final speed range of 0.2–2.0 and an extra penalty below `0.4 × tpsBase`. Set `tpsBase: 0` to disable TPS weighting in both weighted and adaptive modes.
  - **Tip for slower heavy/reasoning model pools** (e.g. typical decode rate `25–40 tok/s`): lower `tpsBase` to match the pool's normal throughput (or set `tpsBase: 0` to disable) to avoid brief cold-start traffic skew between unsampled seats and already-sampled ones. / 对于正常解码速率较低的重模型或满血推理模型池（如平均 `25–40 tok/s`），建议将 `tpsBase` 调低至该模型的典型吞吐（或设为 `0` 关闭），避免冷启动阶段新节点相对已采样节点出现短暂流量倾斜。
- Weighted random ordering respects configured seat `weight`; penalty is normalized relative to the healthiest active seat so weight ratios remain intact instead of collapsing to uniform random.

### 5. Account-Order Routing (opt-in) / 账号顺序优先（可选）

- `orderMode: "account"` uses the configured seat order among healthy accounts. Only recovery policy changes when an earlier account takes over again. 账号顺序模式按配置顺序使用健康账号。账号权重、首字延迟和解码速度均不参与排序。
- `accountRecovery` 决定前面的账号恢复后何时切回。`immediate`（立即切回，默认）直接恢复原顺序。`stable`（稳定后切回）先让其他健康账号继续服务，观察期内再次出错会重新计时，只有恢复中的账号可用时立即使用。`sticky`（用完再切回）按分组记住当前健康账号，直至其降级或离开候选列表。临时置顶的试探不会抢占当前账号。
- `weighted` remains the default for missing or unknown modes. 模式名称忽略大小写和首尾空格，旧配置沿用健康加权或账号顺序。

### 6. Adaptive routing (opt-in) / 智能调权（可选）

Set `orderMode` to `adaptive` to compare recent TTFT and decode speed against the healthy candidates in each pool. `adaptiveProfile` selects how strongly speed and failures affect the configured weights.

- 每个指标分别取当前健康候选中有测量值的账号中位数。只有一个账号有数据时使用设置中的基准。无样本的指标保持中性，前 5 个有效样本逐步增加影响。智能调权仅采纳实测首字时间。
- `fast`（极速）更偏向首字快、生成快的账号。`balanced`（均衡，默认）兼顾速度和故障记录。`stable`（稳定）更重视近期故障。三种偏好遵循相同的额度和熔断规则。
- 账号恢复后，权重从正常值的 20% 线性回升到 100%，默认用时 60 秒。恢复期间再次出错会重新计时。该比例作用于抽取权重，实际请求占比还取决于其他候选和会话亲和。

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

- **路由设置** 可选健康加权、账号顺序和智能调权。选择账号顺序后可设置切回方式，选择智能调权后可设置偏好。稳定后切回和智能调权共用恢复时间。高级试探参数和已保存的 JSON 可在下方展开查看。
- **提速对比** 支持选择或拖入本机日志，按分组和模型查看首字延迟与生成速度的变化。
- **保存并生效** 将设置写回插件自己的 `options`，下次路由生效。「填入默认值」只修改当前表单，需要保存才会生效。两个标签共用同一份表单，切换时保留修改。

如需在浏览器预览，可以直接打开 [page/index.html](./page/index.html)。预览模式支持切换策略、调整表单和分析本地日志，保存配置需要在 Magpie 中操作。

The page runs in a sandboxed iframe without network access. It reads and writes only this plugin's own `options` through Magpie's bridge. A usage log you select is analyzed in the page and never uploaded.

The local page service listens only on `127.0.0.1` (default port `34783`). During a plugin-host restart, it retries `EADDRINUSE` every 250 ms for up to 8 seconds so the previous host can release the port. Other errors fail immediately. If the port stays occupied, the error names the port and the `comparisonPort` option; choose a free port in the plugin options rather than stopping an unrelated process.

本地页面服务仅监听 `127.0.0.1`，默认端口为 `34783`。插件宿主重启时，如遇 `EADDRINUSE`，每 250 ms 重试，最多等待 8 秒；其他错误立即返回。持续占用时，报错会注明端口及 `comparisonPort` 配置项，可在插件选项中指定空闲端口，不要停止无关进程。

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
| `comparisonPort` | `number` | `34783` | Loopback page-service port (1–65535) / 本地页面服务端口，持续冲突时可改为空闲端口 |
| `comparisonSince` | `number` | unset | Optional switch time (Unix ms) for the comparison page only / 可选的策略切换时间，仅供页面比较使用，不影响路由 |
| `exhaustedThreshold` | `number` | `99.5` | Quota `used` percentage threshold at or above which a seat is host-blocked / 实时额度已用百分比达到该值即降级 |
| `probeCooldownMin` | `number` | `60` | Cooldown minutes before a single half-open probe for error-exhausted seats / 报错耗尽后的半开试探冷却时间（分钟） |
| `halfLifeMin` | `number` | `3` | Half-life in minutes for exponential fault penalty decay / 健康惩罚分指数衰减半衰期（分钟） |
| `ttftBaseMs` | `number` | `4000` | Baseline TTFT in milliseconds for speed weighting / 首字延迟速度调权基准（毫秒） |
| `tpsBase` | `number` | `100` | Baseline decode throughput in tokens/sec for EWMA TPS weighting and slow-decoder guard (`0` disables) / 纯解码吞吐加权基准（token/s，`0` 为关闭） |
| `orderMode` | `weighted` / `account` / `adaptive` | `weighted` | Healthy-seat ordering / 健康加权、账号顺序或智能调权 |
| `adaptiveProfile` | `fast` / `balanced` / `stable` | `balanced` | Adaptive preference / 智能调权的极速、均衡、稳定偏好 |
| `accountRecovery` | `immediate` / `stable` / `sticky` | `immediate` | Account failback / 立即切回、稳定后切回、用完再切回 |
| `recoverySec` | `number` | `60` | Recovery interval, 1–3600 seconds / 智能调权渐进恢复或稳定后切回的观察秒数 |
| `circuitThreshold` | `number` | `2` | Consecutive faults before tripping the per-seat circuit breaker (`0` disables) / 连续几次故障触发临时熔断（`0` 为关闭） |
| `circuitCooldownMin` | `number` | `3` | Initial circuit-breaker cooldown minutes before a single half-open probe (exponentially backs off up to 15m) / 临时熔断初始冷却分钟数（试探仍失败则指数退避，上限 15 分钟） |
| `balanceProbeMin` | `number` | `15` | Minutes between balance probes for a host-quota-evicted seat (doubles on a failed probe up to 120 min) / 宿主额度降级座位的复核试探间隔（分钟），试探仍失败则翻倍，上限 120 分钟 |
| `balanceProbeMs` | `number` | `900000` | Same as `balanceProbeMin` in milliseconds (takes precedence) / 同上，毫秒单位（优先生效） |
| `probePassGraceMin` | `number` | `5` | Minutes a host-quota seat keeps serving after its balance probe answered 200, while the host's polled quota reading catches up / balance probe 成功后被宿主过期读数再次驱逐的宽限分钟数 |
| `probePassGraceMs` | `number` | `300000` | Same as `probePassGraceMin` in milliseconds (takes precedence) / 同上，毫秒单位（优先生效） |
| `probeInflightMs` | `number` | `300000` | How long a half-open probe stays in flight (the window its usage row may start in) / 半开试探窗口时长（毫秒） |
| `probeRepromoteMs` | `number` | `15000` | Minimum interval between re-promotions of a probing seat / 试探期间再次置顶的最小间隔（毫秒） |
| `probeRepromoteMax` | `number` | `3` | Maximum promotions of a probing seat per window (the probe decision counts as the first) / 单个试探窗口内最多置顶次数（含首次） |

旧配置的 `probeCooldownMs`、`halfLifeMs`、`circuitCooldownMs`、`balanceProbeMs` 和 `probePassGraceMs` 优先于对应的分钟参数。设置页将有效值换算成分钟显示，修改并保存时同步更新已有的毫秒参数。

---

## Limitations / 已知限制

- **No request-body or SSE-stream inspection.** Because request hooks run in isolated per-request runtimes and cannot share state with the strategy runtime, classification relies solely on official `usageRow` fields delivered to `onUsage`.
- **`onUsage` delivery is asynchronous** through Magpie's bounded queue; under extreme bursts rows may be dropped, so health updates are best-effort and eventually consistent.
- **Single-candidate groups** are not routed through the strategy by Magpie, so demotion ordering cannot affect them.
- **Account-order mode and session affinity / 账号顺序模式与会话亲和**：`orderMode: 'account'` only shapes the order this strategy returns; Magpie's session affinity still runs afterwards, so a warm conversation keeps the seat that answered last. Fixed account order therefore takes effect on new sessions and cache-miss requests. / 会话亲和会让热会话继续粘住上一轮座位，固定账号顺序主要作用于新会话与未命中缓存的请求。
- **In-memory state** is lost on plugin/runtime restart. After 30 minutes of inactivity, stale measurements and idle pool choices expire. Outstanding cooldowns are retained.
- **Magpie's session affinity runs after the strategy.** For a warm conversation Magpie keeps the seat that answered last ahead of the order this strategy returns (`internal/gateway/affinity.go`, `session`/`turn`/`cache`), so a demoted seat is not always the one a probe request reaches. The probe therefore matches any usage row that *started* inside its window, is re-promoted on a throttle (see above), and an empty window does not escalate the backoff.

---

## Testing / 运行测试

```bash
npm test
```

The suite imports a fresh module instance per test (simulating Magpie's isolated runtimes) and uses official seat and usage-row shapes.

## Development workflow / 开发流程

Keep only two long-lived branches: `dev` for development and `main` for reviewed, tested changes. Develop on `dev`, then open a PR from `dev` into `main`; do not commit directly to `main`. Keep the sidebar `VERSION` in `page/app.js` synchronized with `package.json`; a regression test checks this.

仅保留 `main` 和 `dev`：在 `dev` 开发，通过 PR 合入 `main`，不直接向 `main` 提交代码。功能或修复合入前必须同步更新 `package.json` 的版本号：兼容性修复升 patch，兼容性功能升 minor，不兼容变更升 major。版本号应包含在同一 PR 中；仅改版本号不代表已发布。

Prepare the version on `dev` without creating a release tag:

```bash
npm version patch --no-git-tag-version
```

Use `minor` or `major` instead of `patch` as appropriate. Include the version change with the implementation, push `dev`, and create the PR into `main`. After CI and required review, merge the PR and fast-forward `dev` to the resulting `main` commit. Run builds and tests in the authorized remote environment, not on the local editing workstation.

根据变更选择 `patch`、`minor` 或 `major`，不要对已更新的版本重复执行。版本改动与实现一起提交到 `dev`，创建 `dev → main` PR；CI 和必要复审完成后合并，再将 `dev` 快进同步到 `main`。编译和测试在授权远端环境执行。本次端口重试修复对应版本为 `1.4.1`。

## Releasing / 发布

Only after explicit release approval, create the tag on the merged `main` commit whose `package.json` already contains the intended version. Do not bump the version or create a tag directly on an unmerged development commit.

只有获得明确发布授权后，才在已合并且 CI 通过的 `main` 提交上创建版本标签；标签版本必须与 `package.json` 一致。不得通过在 `main` 直接改版本或给未合并的开发提交打标签绕过 PR。

```bash
git switch main
git pull --ff-only origin main
version="$(node -p "require('./package.json').version")"
git tag -a "v${version}" -m "Release v${version}"
git push origin "v${version}"
```

Pushing the `v*` tag runs [`.github/workflows/release.yml`](.github/workflows/release.yml): it verifies the tag against `package.json`, runs the test suite, publishes to npm with provenance via npm Trusted Publishing (no token secret needed) and creates the GitHub Release with generated notes. Pull requests and pushes to `main` or `dev` are tested by [`.github/workflows/ci.yml`](.github/workflows/ci.yml) on Node.js 20 and 22, with real Bun port-binding checks on Windows and Linux. / 推送 `v*` 标签即自动跑测试、发布 npm 并生成 GitHub Release；PR、`main` 和 `dev` 推送均执行 CI。

## Observing Logs / 查看运行日志

```bash
journalctl -u magpie.service -f | grep "auto-health:"
```

## License

[MIT](./LICENSE)
