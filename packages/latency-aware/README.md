# @magpie-community/middleware-latency-aware

English ｜ [中文](#中文)

A routing for [magpie](https://usemagpie.ai)'s gateway that orders a pool by quota pace among the
seats (a pool's accounts and keys) measured fast enough, and sends the seats that went slow lately last. magpie's `pace` cannot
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
- a time when speed does not matter: switch speed off on the page (`prefer: "pace"`), and the
  allowance alone decides, as routing the group by `pace` would;
- seats that answer at about the same speed but differ a lot in allowance: plain `pace` matches the
  intent;
- a fixed split, which is `weight`;
- a speed difference that comes from the models in the group rather than the channels: split the
  group.

## Panel

The package adds a page to magpie's sidebar, under Plugins: **Latency-Aware Pace**. It edits the same
options through magpie's page bridge. The page asks two things: whether speed counts at all (a switch; off, the allowance alone decides),
and what counts as slow (a multiple of the fastest, or an absolute number of seconds), and links to a
read-only record of what the routing decided, served by the plugin's host part. Everything else — the
sample memory, the starting values (`seeds`) and `debug` — is a JSON option, not something the page
asks. The page reads the cutoff back as a sentence and follows the host language; the JSON editor in
the plugin row edits the same object.

## Seeing what it decided

The page links to a record of what this routing did, served by the plugin's host part on
`http://127.0.0.1:3488/` (through magpie web, at the address magpie proxies the service on). It
answers the question the settings cannot: **which sessions this routing touched, which seat each
request went to, and how often a conversation changed seats.**

It reads two of magpie's own records over HTTP — nothing is parsed out of a log, nothing is stored:

- `GET /v1/magpie/trace` says which groups route with `latency-aware/pace`, and the order it weighed
  the seats in. It holds only the last 60 requests.
- `GET /v1/magpie/usage/requests` is the day's ledger: every request, the seat that answered it, the
  time to the first token, and the session. It holds the whole day, so it is what counts the
  sessions and their switches; the trace supplies the order for the requests it still has.

A switch is a request answered by a different provider than the one before it in the same session.
That is what a routing change costs a conversation: the vendor's prompt cache is read again rather
than hit. On the group this was written for, one session of 1,300 calls switched 35 times in a day.

The page says so in both languages, refreshes itself every 30 s, and is read-only. Its frame has
`connect-src 'none'` and may read only `usage:summary`, `usage:day` and `providers:list`, none of
which carries a routing decision — which is why the record is a page of its own, rendered by the
plugin's host part, and the settings page links to it.

The log line is still written every `exportMs` (15 minutes) once a seat has been measured, and on
every request with `debug`, for `grep`:

```text
latency-aware order: officeace=0.9s > trae-cn=3.2s > workbuddy=untried > loomy=21.9s*
```

`=` separates a seat's key from how it was weighed, so an account name with a space reads back whole;
a trailing `*` marks a seat measured slow.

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

## `seeds`, for the first requests after a restart

The samples live in this module's memory; a restart or a reload wipes them. The plugin's options are
the one thing that survives a restart, so `seeds` (a provider to ms map, or `["provider=ms"]`) is the
median a provider falls back to before its first fresh sample. It is not a value you enter when
setting the plugin up: it is last run's measured medians, copied by hand, to cover the few requests
after a restart. Left empty, the pool's order decides until a seat has been measured. The plugin logs
a line to copy:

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

magpie 网关的一条路由：在最近回得够快的通道里，优先用额度快到期作废的那个；最近明显变慢的通道排到最后。magpie 自带的 `pace` 只看额度，`fast` 只看速度，两者不能同时用；一个组里订阅账号和按量 key 混在一起时，这两件事都得管。插件会记住每次回答有多快（从发出请求到收到第一个字的时间，简称首字时间），把通道分成四组（测过够快、还没测过、测过偏慢、休息中），组内按额度花。

装法：在 Plugins › Discover 里装，或 `magpie plugin add @magpie-community/middleware-latency-aware`；然后把组指向它：`magpie group set <id> routing=latency-aware/pace`。

### 排序

每次请求调用 `strategies["pace"](pool, seats, options)`，传入组里的通道（`key`、`account`、`known`、`learns`、`used`、`soon`、`pace`、`weight`、`resting`、`tokens`），返回尝试顺序：

- 测过够快：按额度排，剩得多、快到期作废的先花。
- 还没测过：按组里原来的顺序。
- 测过偏慢：按额度排。算慢的条件：首字时间的中间值超过 `slowMs`，或者超过一条判定线；判定线取 `minMs` 与「`factor` × 最快通道的中间值」里较大的那个。
- 故障后休息中：最后。

`onUsage` 每个成功请求记一条首字时间，保留最近 24 条，超过 `ttlMs` 的不再算数。

### 没测过的通道为什么按原顺序

额度是按小时算的：没人用得上的通道，额度自然攒着。本机那个九通道的组里，最慢的通道首字时间中间值 21.9 秒，其余 0.9 到 4.8 秒；它的额度余量是 13.6，其余只有 0.33 到 0.60。按额度排它排第一，新会话就从它开始；之后 magpie 会把整段会话留在这个通道上（会话粘滞，affinity），只要厂商的缓存还值得保留。

重启还会把记录清空（只存在内存里）。刚启动时按额度排，等于每次都先选最慢的。改成按原顺序走，代价是有可能一两次请求落在你故意列进组里的通道上；换来的是不会把请求交给组里唯一不能用的那个。

### 路由管不到的部分

magpie 的会话粘滞会把一段会话留在回答过它的账号或 key 上，这样厂商的缓存能被再次读到。所以路由只决定一段会话的第一次请求；后面的请求留在原地，直到那个通道休息、额度用尽或缓存冷掉（`internal/gateway/affinity.go`）。会话已经卡在慢通道上时，要挪走它得改 magpie 的 affinity 设置，路由做不到。

### 什么时候不该用

- 组里只有一个通道，没有可排的；
- 这段时间不在意快慢：在页面上把「速度优先」关掉（`prefer: "pace"`），就只按额度排，和把组的路由设成 `pace` 一样；
- 各通道速度差不多但额度差很多：用 `pace` 更合适，分层只会打乱额度顺序；
- 要按固定比例分发：用 `weight`；
- 速度差异来自组里的模型而不是通道：该拆组。

### 面板

包在 magpie 侧栏的 Plugins 下加了一页：延迟感知额度路由。它和插件行里的 JSON 编辑器改的是同一份选项。页面只问两件事：要不要按速度排（关掉就只按额度），什么算慢（最快那个的几倍，或一个绝对的秒数），并链接到一个只读的「它做了什么决定」记录（由插件的宿主部分提供）。其余 —— 记住多久、初始值（`seeds`）、日志开关（`debug`）—— 都是 JSON 选项，页面不问。界面跟随 magpie 的语言。

### 看它做了什么决定

页面上的链接会打开这份记录：插件的宿主部分在 `http://127.0.0.1:3488/` 上渲染（走 magpie web 时是 magpie 转发这个服务的地址）。它回答设置页回答不了的问题：**这个路由碰过哪些会话、每个请求发到了哪个通道、一段会话换了多少次通道。**

它从 HTTP 读 magpie 自己的两份记录，不解析日志、不落盘：

- `GET /v1/magpie/trace`：哪些组在用 `latency-aware/pace` 路由，以及它给每个请求排的通道顺序。只保留最近 60 个请求。
- `GET /v1/magpie/usage/requests`：当天的请求账本 —— 每个请求、应答它的通道、首字耗时、所属会话。账本保留一整天，所以会话数和切换次数由它来数；trace 只补上它还留着的那些请求的排序。

「切换」指同一会话里，一个请求由和上一个不同的通道应答 —— 这就是一次路由变动让会话付出的代价：厂商的提示缓存要重新读，而不是命中。写这个插件时用的那个组，有一段会话一天 1300 次调用里切换了 35 次。

记录页中英双语、每 30 秒自动刷新、只读。设置页的框架 `connect-src 'none'`，只能读 `usage:summary`、`usage:day`、`providers:list`，这三样都不带路由决定 —— 所以记录做成单独一页，由插件的宿主部分渲染，设置页链接过去。

日志行仍然每 `exportMs`（15 分钟）写一条（测过之后），打开 `debug` 则每次请求一条，方便 `grep`：

```text
latency-aware order: officeace=0.9s > trae-cn=3.2s > workbuddy=untried > loomy=21.9s*
```

`=` 前面是通道的 key、后面是它被怎么算的，所以带空格的账号名也能整段读回；末尾的 `*` 表示测过偏慢。

### 选项

```json
{ "factor": 2, "minMs": 5000, "slowMs": 15000, "ttlMs": 3600000 }
```

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `prefer` | `fast` | `fast` 按实测快慢排；`pace` 关掉速度优先，只按额度排 |
| `factor` | 2 | 慢到最快通道的几倍算慢 |
| `minMs` | 5000 | 最快通道再快，低于这个毫秒数也不算慢 |
| `slowMs` | 15000 | 首字时间超过这个毫秒数一定算慢 |
| `ttlMs` | 3600000 | 一条记录保留多久 |
| `seeds` | 无 | 手动填的初始参考值，重启后仍生效 |
| `exportMs` | 900000 | 每隔多久在日志里打一行可复制的初始值，0 关闭 |
| `debug` | 0 | 把排序和每个通道的快慢打到日志，每秒最多一行 |

最快通道 2.9 秒、`factor` 为 2 时，判定线是 5.8 秒；早先版本用 3，线在 8.7 秒，7.1 秒的通道会被当成够快。

在 Plugins › Installed › Options 里设，或 `magpie plugin options latency-aware '<json>'`。这个命令是整体替换，要留的键得一起写上。

### 重启后的参考值（seeds）

记录只在内存里，重启或重载本文件就没了。插件自己的选项是唯一留得下来的东西，所以 `seeds`（供应商到毫秒的对照，或 `["provider=毫秒"]`）是**上一轮实测的中位数**：不是第一次配置要填的值，而是把上次的结果抄一份存着，magpie 重启后、新样本回来前的头几跳先用它。不填也行，就按组里列出的顺序走。插件会在日志里打一行可直接复制的：

```sh
magpie plugin options latency-aware '{"seeds":{"trae-cn":3200,"loomy":7700}}'
```

不是正数的条目跳过，不报错。

### 说明

- 通道的 `key` 可能是 `provider`、`provider#<KeyID>` 或 `provider@<account>`，每条用量记录把同样的三部分放在 `provider`、`providerKeyId`、`providerAccount` 里。插件用这几个字段还原 key；只看 `row.provider`，账号型和多 key 供应商都对不上。
- 出错、超时（本机 0.1.5959 实测 200 到 240 毫秒，上游 `main` 是 20 毫秒，本模块按 20 毫秒写）或返回的顺序不完整时，按组里原来的顺序走。它没有 imports、定时器、`fetch` 或 Node API；空、单通道、全部休息、512 个通道都验过能给出完整顺序（每个通道恰好出现一次）。
- magpie 自己也会把休息中的通道排到最后（`restLast`），上面的第四组是同一件事。

### 测试

```sh
bun test packages/latency-aware
```

`strategies.json` 放顺序用例，走社区的 `checkStrategies()`；`latency-aware.test.mjs` 覆盖记录、通道 key、初始值和边界。
