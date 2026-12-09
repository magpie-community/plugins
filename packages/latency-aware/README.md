# @magpie-community/middleware-latency-aware

English ｜ [中文](#中文)

A routing for [magpie](https://usemagpie.ai)'s gateway that orders a pool by quota pace among the
seats measured fast enough, and sends the seats that went slow lately last. magpie's `pace` cannot
see speed and its `fast` cannot see allowance; a pool that mixes subscriptions with pay-per-token keys
needs both, and the built-ins cannot be combined. This routing records the time to first token of
every answer, groups the seats into measured fast, not measured, measured slow and resting, then
spends each group's allowance in order.

Install it from magpie's **Plugins › Discover**, or with
`magpie plugin add @magpie-community/middleware-latency-aware`, then route a group with
`magpie group set <id> routing=latency-aware/pace`.

## The order

- **Measured fast.** By pace, highest first: allowance that would be lost at its reset is spent first.
- **Not measured yet.** In the pool's own listed order.
- **Measured slow.** By pace. A seat is slow when its median time to first token is past `slowMs`, or
  past the cutoff: `minMs` or `factor` times the fastest seat's median, whichever is higher.
- **Resting** after a failure. Last.

`onUsage` keeps the latest 24 samples per seat and ignores samples older than `ttlMs`. A seat with no
sample keeps the pool's order rather than competing on pace, because pace is the number a seat
accumulates by not being used. On the nine-seat group this was written for, the slowest seat had
21.9 s of median time to first token against 0.9–4.8 s for the rest, and 13.6 of pace against
0.33–0.60.

## What it does not decide

magpie's affinity keeps a conversation on the seat that answered it, so the vendor's cache is read
again rather than paid for afresh. The routing decides a conversation's first seat only; the rest of
it stays there until that seat rests, runs out, or its cache goes cold. A conversation already stuck
on a slow seat is moved by an affinity setting, not by this plugin.

## When not to use it

- one seat in the pool;
- seats that answer at about the same speed but differ a lot in allowance: plain `pace` matches the
  intent;
- a fixed split, which is `weight`;
- a speed difference that comes from the models in the group rather than the channels: split the
  group.

## Panel

The package adds a page to magpie's sidebar, under Plugins: **Latency-Aware Pace**. It edits the same
options through magpie's page bridge, with three presets that fill the cutoff fields, a debug switch,
and a seeds box (one `provider=ms` per line). It follows the host language. The JSON editor in the
plugin row still works and edits the same object.

## Options

```json
{ "factor": 2, "minMs": 5000, "slowMs": 15000, "ttlMs": 3600000 }
```

| Option | Default | Meaning |
| --- | --- | --- |
| `factor` | 2 | how many times the fastest seat's median counts as slow |
| `minMs` | 5000 | the cutoff is this or `factor` times the fastest, whichever is higher |
| `slowMs` | 15000 | a median above this is slow on its own |
| `ttlMs` | 3600000 | how long a sample stays valid |
| `seeds` | none | a speed baseline that survives a restart |
| `exportMs` | 900000 | how often to log the seeds line; 0 turns it off |
| `debug` | 0 | log the order with each seat's median and group, at most once a second |

With `factor` 2 and a fastest seat at 2.9 s the cutoff is 5.8 s. The earlier build used 3, which put
it at 8.7 s and let a 7.1 s seat keep the place pace gave it.

Set them under **Plugins › Installed › Options**, or with
`magpie plugin options latency-aware '<json>'`. The whole object is replaced, so keep the keys you
want to keep.

## `seeds`

The samples live in this module's memory; a restart or a reload wipes them. The plugin's options are
the one thing that survives a restart, so `seeds` (a provider to ms map, or `["provider=ms"]`) is the
median a provider falls back to before its first fresh sample. The plugin logs a line to copy:

```sh
magpie plugin options latency-aware '{"seeds":{"trae-cn":3200,"loomy":7700}}'
```

## Notes

- A seat's `key` may be `provider`, `provider#<KeyID>` or `provider@<account>`, and a usage row
  carries the same parts in `provider`, `providerKeyId` and `providerAccount`. The plugin rebuilds the
  key from those fields; matching on `row.provider` alone finds nothing for an account or a
  multi-key provider.
- A strategy that throws, runs past its limit or answers something other than a permutation leaves
  the pool in its listed order. The limit measured 200–240 ms on magpie 0.1.5959, which this was
  built against; upstream `main` is 20 ms, which is what this module is written to. It has no
  imports, timers, `fetch` or Node API, and its answers are checked to be permutations on empty,
  single, all-resting and 512-seat pools.
- magpie already puts a resting seat last (`restLast`); the fourth group above says the same.

## Test

```sh
bun test packages/latency-aware
```

`strategies.json` holds the order cases and runs through the community's `checkStrategies()`;
`latency-aware.test.mjs` covers the samples, seat keys, seeds and boundaries, and `latency-aware.page.test.mjs` runs the panel against a stand-in for the page bridge.

## 中文

[English](#) ｜ 中文

magpie 网关的一条路由：在测过够快的座位之间按额度剩余速度排序，测过偏慢的排最后。magpie 自带的 `pace` 只看额度，`fast` 只看首字时间，两者不能组合；池子里订阅账号和按量 key 混在一起时，这两件事都得看。本路由记下每次回答的首字时间，把座位分成四组（测过够快、还没测过、测过偏慢、休息中），组内按额度花。

装法：在 Plugins › Discover 里装，或 `magpie plugin add @magpie-community/middleware-latency-aware`；然后把组指向它：`magpie group set <id> routing=latency-aware/pace`。

### 排序

每次请求调用 `strategies["pace"](pool, seats, options)`，传入池子的座位（`key`、`account`、`known`、`learns`、`used`、`soon`、`pace`、`weight`、`resting`、`tokens`），返回尝试顺序：

- 测过够快：按 pace 从高到低。到期会作废的额度先花。
- 还没测过：按池子自己的列出顺序。
- 测过偏慢：按 pace。判慢的条件是首字时间中位数超过 `slowMs`，或超过门槛；门槛取 `minMs` 与「`factor` × 最快座位中位数」的较大者。
- 故障后休息中：最后。

`onUsage` 每个成功请求记一个样本，保留最近 24 个，超过 `ttlMs` 的不再算数。

### 没有样本的座位按池序走

pace 是每小时还能花多少，所以没人用得上的座位，额度才会攒下来。本机那个九座位的组里，最慢的座位首字时间中位数 21.9 秒，其余 0.9 到 4.8 秒；pace 13.6，其余 0.33 到 0.60。按 pace 排它排第一，新会话从它开始，之后 magpie 的 affinity 会把整段会话留在那儿，只要厂商的缓存还值得保留。

重启还会把样本清空，样本只在本模块内存里。刚启动的网关给没有样本的座位按 pace 排，等于每次都先选最慢的。改成保持池序，代价是有可能一两次请求落在你故意列进池子的座位上；换来的是不会把请求交给池子里唯一不能用的那个。

### 路由管不到的部分

magpie 的 affinity 会把会话留在回答过它的 key 或账号上，这样厂商的提示缓存能被再次读到。所以路由只决定会话的第一次请求；后面的请求留在原地，直到那个座位休息、额度用尽或缓存冷掉（`internal/gateway/affinity.go`）。会话已经卡在慢座位上时，挪走它要靠 affinity 设置，不是路由能做的事。

### 什么时候不该用

- 池子只有一个座位，没有可排的；
- 各座位速度差不多但额度差很多：用 `pace` 更贴合意图，速度分组只会打乱额度顺序；
- 要固定比例分发：用 `weight`；
- 速度差异来自组里的模型而不是通道：应该拆组。

### 面板

包在 magpie 侧栏的 Plugins 下加了一页：延迟感知额度路由。它通过 magpie 的页面桥接编辑同一份选项，提供三个
预设（宽松/均衡/严格，用来填入门槛数字）、一个 debug 开关，以及一个 seeds 输入框（每行 `provider=ms`）。
界面跟随宿主语言。插件行里的 JSON 编辑器照常可用，改的是同一个对象。

### 选项

```json
{ "factor": 2, "minMs": 5000, "slowMs": 15000, "ttlMs": 3600000 }
```

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `factor` | 2 | 慢于最快座位的多少倍算慢 |
| `minMs` | 5000 | 门槛取此值与「`factor` × 最快」的较大者 |
| `slowMs` | 15000 | 首字时间中位数超过此值直接判慢 |
| `ttlMs` | 3600000 | 样本有效期 |
| `seeds` | 无 | 重启后仍生效的速度基线 |
| `exportMs` | 900000 | 打印 seeds 行的间隔，0 关闭 |
| `debug` | 0 | 打印顺序与每个座位的中位数、分组，每秒最多一行 |

最快座位 2.9 秒、`factor` 为 2 时门槛是 5.8 秒；早先版本用 3，门槛 8.7 秒，7.1 秒的座位会被当成够快。

在 Plugins › Installed › Options 里设，或 `magpie plugin options latency-aware '<json>'`。这个命令是整体替换，要留的键得一起写上。

### seeds

样本只在内存里，重启或重载本文件就没了。插件自己的选项是唯一活下来的东西，所以 `seeds`（供应商到毫秒的映射，或 `["provider=ms"]`）是没有新鲜样本时的兜底中位数。插件会在日志里打一行可直接复制的：

```sh
magpie plugin options latency-aware '{"seeds":{"trae-cn":3200,"loomy":7700}}'
```

不是正数的条目跳过，不报错。

### 说明

- 座位的 `key` 可能是 `provider`、`provider#<KeyID>` 或 `provider@<account>`，usage 行把同样的三部分放在 `provider`、`providerKeyId`、`providerAccount` 里。插件用这几个字段重建 key；只按 `row.provider` 匹配，对账号型和多 key 供应商都找不到。
- 策略抛错、超时或返回非排列时，池子回到列出顺序。本机 0.1.5959 实测时限在 200 到 240 毫秒之间，上游 `main` 是 20 毫秒，本模块按 20 毫秒写。它没有 imports、定时器、`fetch` 或 Node API；空、单座位、全 resting、512 座位的池子都验过答案是完整排列。
- magpie 自己也会把 resting 座位排最后（`restLast`），上面的第四组是同一件事。

### 测试

```sh
bun test packages/latency-aware
```

`strategies.json` 放顺序用例，走社区的 `checkStrategies()`；`latency-aware.test.mjs` 覆盖样本、座位 key、seeds 和边界。
