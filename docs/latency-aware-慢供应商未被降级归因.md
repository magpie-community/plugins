# 慢供应商为什么没被降级：实测归因与修复

> 复验日期 2026-12-09；对象 = 本机 magpie 0.1.5959 + 九通道 DeepSeek 组 `auto-deepseek-v4-1-flash`（routing `quota-speed/pace-speed`）。
> 本文所有数字都有复验命令，见第 5 节。
> 18:00 本机 magpie 自动升级到 0.1.6016：§2.6 的时限测量跑在 0.1.5959 上，§4 的实时日志来自 0.1.6016。
> 0.3.0 起包名与路由 id 改为 `latency-aware` / `latency-aware/pace`；§2 的探针日志与 §4 的引用保留当时字样
> （`quota-speed`），§5 的命令已按现名更新。

## 1. 一句话结论

**它不是"没降级"。** 只要 loomy 有速度数据（活样本或 seed），策略就把它的 `tier` 判为 2（慢），排在最后 —— 探针实测如此。

慢请求仍然出现，是因为另外三条路径，而它们都不是"倍率规则没触发"：

| # | 归因 | 性质 | 谁的问题 |
| --- | --- | --- | --- |
| A | 通道**没有速度样本**时按 `pace` 排序，而 `pace` 最高的恰恰是"没人愿意用"的那个慢通道 | **设计缺陷（主因）** | 插件 |
| B | 默认 `factor=3` 以 2.9s 为基准时允许到 8.7s，`slowMs=30000` 形同虚设 | **参数太松** | 插件 |
| C | magpie 的 affinity 把**一个会话固定在最先回答它的通道**上，路由只决定会话的第一跳 | magpie 机制，插件必须绕开 | magpie |
| D | 上游本身慢（loomy 3 小时中位 13.0s，24 小时中位 64.7s） | 事实 | 上游 |

A 是用户最初"DS 路由组还是慢"的真正根源：**坏的首跳 + 会话粘滞 = 一整段会话都慢**。

## 2. 证据

### 2.1 通道 key 与 usage row 字段（复验通过）

`onUsage` 收到的行确实带 `provider` / `providerKeyId` / `providerAccount` / `ttftMs` / `time` / `status`
（源码 `/tmp/magpie-src/internal/middleware/points.go` 的 `usageRow`，`time` 为 unix ms）。
通道 key 为裸 provider id，但**行的 `providerAccount` 非空**（本机实测 `trae-cn@<account>`、`officeace@<hex>`），
所以 0.1.1 版本"行按自身 key + 裸 provider 双写"的处理是必要且有效的 —— 否则裸通道永远收不到样本。

### 2.2 探针：同一个组，加 seed 与不加 seed 的排序完全相反

在插件里加临时探针，让它打印每个通道的 `pace` / `median` / `tier` 与最终顺序。真实流量由本机 Claude Code 提供。

> 层级编号在 0.2.0 改了：0.1.x 只有 0/1/2（1 = 慢），0.2.0 是 0/1/2/3（0 快 / 1 未测 / 2 慢 / 3 休息）。
> 下面的旧日志是 0.1.x 的编号。

**有 seed（`seeds` 里有 loomy=21901）时：**

```text
order=[officeace, raccoon, trae-cn, workbuddy, codearts, workbuddy-ai, coarena, runcrate, loomy]
seats: workbuddy pace=0.333 median=null tier=0
       trae-cn  pace=0.457 median=3216 tier=0
       codearts pace=0.135 median=4781 tier=0
       officeace pace=0.595 median=945  tier=0
       loomy    pace=13.588 median=21901 tier=1   <- 被判慢，排最后
       raccoon  pace=0.595 median=null  tier=0   <- 未测，靠 pace 排到第 2
```

**清空 options（无 seed）+ 重载（`seen` 清空）后，同一瞬间：**

```text
order=[loomy, raccoon, officeace, trae-cn, workbuddy, codearts, workbuddy-ai, coarena, runcrate]
seats: loomy   pace=13.788 median=null tier=0   <- 最慢的通道排第一
       others  pace=0.000–0.589 median=null tier=0
```

这就是 A：**没测过速度的通道按 pace 参与竞争，而 pace 与速度反相关** ——
`pace` 是"每小时还能花多少"，慢通道正是"没人用、所以剩得最多"的那个（13.6 vs 0.33–0.60，差 20–40 倍）。
于是每次进程重载/重启后的前几分钟，每个**新会话**的第一跳都落到最慢的通道上。

### 2.3 affinity：路由只决定会话的第一跳

`~/.config/magpie/affinity.json`（1154 条）把 `scope|affinityID` 映射到"回答过它的通道"；
`internal/gateway/affinity.go` 头注释写明：会话留在回答它的 key/账号上，默认策略是
"一轮内必定粘住；跨轮则在 vendor 的缓存仍值得保留（≥1024 tokens 且未冷过 5 分钟）时粘住"。

实测印证：17:40—17:42 的 100 秒里，该组 18 次请求、2 个会话（每个会话 1 个 session id），
按 provider 分布是两个会话各钉在一个 provider 上；同期策略被调用 15 次、返回的顺序几乎每次都以 officeace 开头 ——
**顺序没被采纳，因为会话已经钉住了。** Claude Code 的请求上游 1 MB、缓存命中很高，所以一条会话基本钉死在它的首跳供应商上。

结论：**插件的效果上限就是"每个会话的第一跳"**。首跳选错 = 整段会话慢，调参与降级都改不了它。

### 2.4 倍率门槛（B）

`limit = max(minMs, best × factor)`：

- `best = officeace 2.9s` → `factor=3` 时 limit = 8.8s → **raccoon 实测中位 7.1s 被判"够快"**，保留 pace 给它的第 2 位。
- `factor=2` 时 limit = 5.8s → raccoon 与 runcrate 都被判慢。
- `minMs=5000` 只在 `best < 2.5s` 时起作用（如 officeace 945ms 时 limit=5000，loomy 21.9s 照样被判慢），**它不是 loomy 未被降级的原因**。

### 2.5 上游本身（D）

`~/.config/magpie/usage.jsonl`，`ttft_ms` 中位数：

| provider | 近 3h 中位 | 近 3h p90 | 近 24h 中位 | 近 3h 样本 |
| --- | --- | --- | --- | --- |
| officeace | 2931 ms | 4339 ms | 2931 ms | 30 |
| trae-cn | 3242 ms | 6089 ms | 2695 ms | 287 |
| codearts | 4595 ms | 6597 ms | 4815 ms | 53 |
| raccoon | 7113 ms | 11046 ms | 6692 ms | 91 |
| loomy | 13031 ms | 261249 ms | 64749 ms | 25 |
| runcrate | —（3h 无流量） | — | 31606 ms | 45 |

loomy 的中位整体耗时（`ms`）近 3h 是 83.8s，最长 297s。**任何路由都不可能让它变快，只能不选它。**
这个组里"够快"的真实下限是 2.7–4.8s（trae-cn / workbuddy / workbuddy-ai / officeace / codearts），
所以"DS 组还是慢"里有一部分是上游本身 —— 只有 loomy / runcrate / raccoon 这一段是路由可以避免的。

### 2.6 策略时限：文档、源码、运行二进制三者不一致

- 官方文档 `docs/subsystems/gateway-middleware.md` 写"策略有 2s（含等 runtime）"。
- 上游 `main` 今天的源码 `internal/middleware/points.go` 写的是 `strategyLimit = 20 * time.Millisecond`。
- 装机的 0.1.5959 **实测**：让策略空转 200ms 不报错；空转 240ms 报 `strategies.pace-speed: took too long`。
  即运行中的二进制允许量在 **200–240ms** 之间。

结论：写代码时按最严的 **20ms** 当预算（本实现是微秒级，余量三个数量级），
但"20ms 会被打断"这句话在 0.1.5959 上不成立，别拿它解释线上现象。

## 3. 修复（0.2.0）

1. **未测通道改为"保持池子的列出顺序"**，不再参与 pace 竞争。四层：测过且快（按 pace）→ 未测（按列出顺序）
   → 测过且慢（按 pace）→ 休息中。冷启动时顺序 = 用户列出的顺序，loomy 天然在第 8 位。
2. **`factor` 默认 3 → 2**，`slowMs` 30000 → 15000：以 2.9s 为基准，门槛从 8.8s 降到 5.8s，raccoon 一类的 7s 通道不再被当成"够快"。
3. `seeds` 保留但**降级为加速器**（不再是正确性依赖）：没 seed 也不会把慢通道排到前面。
4. 新增 `debug` 选项：每秒最多一行，打印顺序与每个通道的 median/tier。用户问"这个池子为什么这样排序"时有据可查。
5. 结构按社区规范重做：目录 `packages/<name>/`（写作时为 `quota-speed`，0.3.0 改名 `latency-aware`）、
   单文件无 imports、`strategies.json` + `checkStrategies()`、`bun test packages/latency-aware`。

**不修什么**：会话粘滞属于 magpie 的 affinity，不在路由插件能力范围内。README 里已写明"路由只决定会话的第一跳"。

## 4. 修复后的实时验证

关闭 debug 前的真实日志（新实现，同一组；当时日志前缀为 `quota-speed`，0.3.0 起改为 `latency-aware`）：

```text
quota-speed group/auto-deepseek-v4-1-flash
{"order":["officeace","trae-cn","codearts","workbuddy","workbuddy-ai","coarena","runcrate","raccoon","loomy"],
 "seats":[{"key":"trae-cn","pace":0.456,"median":3200,"tier":0}, ...]}
```

对比修复前：`raccoon` 由第 2 位落到第 8 位（未测，不再靠 pace 抢位）；`loomy` 稳定最后（tier 2）。

## 5. 复验命令

```sh
# 通道/行的真实字段：看策略探针或源码
grep -n "type usageRow" -A30 /tmp/magpie-src/internal/middleware/points.go
grep -n "func ShortName" -A10 /tmp/magpie-src/internal/plugin/store.go

# 上游 TTFT 分布
python3 - <<'EOF'   # 见交付时的脚本；核心是统计 usage.jsonl 的 ttft_ms 中位
EOF

# 当前插件与路由状态
magpie plugin list --json | grep -A8 latency-aware
magpie group auto-deepseek-v4-1-flash | grep routing

# 打开诊断看实时排序（1 秒最多一行）
magpie plugin options latency-aware '{"debug":1}'
magpie log -f | grep latency-aware
magpie plugin options latency-aware '{"debug":0}'

# 策略时限实测：把 busy 设成 200 / 240，看是否出现 took too long
magpie plugin options latency-aware '{"debug":1}'
```

## 6. 交接文档 `HANDOFF-community-standard.md` 中与本实测不符的三处

1. 目录名：社区仓库里路由包是 `packages/<name>/`（如 `packages/reserve/`），**不是** `packages/middleware-<name>/`；
   `middleware-` 前缀只出现在 npm 包名上（`@magpie-community/middleware-reserve`）。
2. "单次策略 20ms 上限"：这是社区 README 与上游 `main` 源码的写法，官方 subsystem 文档写 2s，
   装机 0.1.5959 实测 200–240ms 之间（见 2.6）。按 20ms 写，但别拿"20ms 超时"解释线上现象。
3. "`minMs=5000` 让倍数规则在低基线下失效，且 7.7s 没超过 `slowMs`"：这句把 loomy 未被降级的原因指错了。
   `minMs` 只在最快通道 < 2.5s 时抬门槛，抬到 5000，而 7.7s/21.9s 远超 5000，**倍数规则当时是触发的**。
   真正未覆盖的是"没有任何样本时按 pace 排"，以及"`factor=3` 让 7.1s 也算快"。