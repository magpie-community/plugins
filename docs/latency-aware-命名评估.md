# 命名与定位评估（已定案 2026-12-09）

> 写于首次发布之前。此时改名 = 改 2 条命令；发布之后改名 = 大版本 + 每个用户的组配置。
> 所有约束都已核到源码/实测，不凭印象。

## 0. 结论（已定案）

选定 **C**：包 `@magpie-community/middleware-latency-aware`，命名空间 `latency-aware`，路由 `latency-aware/pace`。
命名空间说「插件新在哪里」（延迟感知），路由名说「排序主键」（pace）；与内置 `pace` 同词是刻意的，README 里有一句说明关系。

落地项（全部已随迁）：包目录与文件名、`package.json`（name/description/files/repository.directory/magpie.gateway）、
`strategies.json` 的 `strategy` 与用例名、日志前缀（`latency-aware seeds:` / debug 行）、README 中英、
registry 条目、根 README / CONTRIBUTING / CHANGELOG、三份 docs 文件名、本机仓库目录（`quota-speed` → `latency-aware`）、
本机 2 个组的 `magpie group set`。
版本按 SemVer 记 **0.3.0**（0.x 的破坏性改动走 minor）。

回退：`magpie group set <id> routing=quota-speed/pace-speed` 并装回旧包；`providers.json` 里的旧串从未被清掉。

## 1. 硬约束（已核实）

| 事实 | 依据 |
| --- | --- |
| 路由的命名空间来自**包短名**：`@magpie-community/middleware-<name>` → `ShortName` 剥掉 `middleware-`（同时剥 `-auth`）→ `<name>` | `internal/plugin/store.go:1027 ShortName` |
| 路由 id = `<短名>/<路由名>`，字符集 `A-Za-z0-9._-`，斜杠分隔 | `internal/middleware/points.go routing()`、`routes.FromPlugin` |
| 组里保存的路由串**不会因为插件不在服而丢失**：它存在 `providers.json` 里；但**没有插件服务它时，该池按列出顺序**走 | `docs/subsystems/gateway-middleware.md`「Routings and usage rows」；`routingOf` |
| 换 id 的失效形态 = **静默回退到列出顺序**，不报错、不丢配置 | 同上 |
| 内置路由词（不要撞车/混淆）：`smart` `order` `rotate` `usage` `pace` `weight` `free` `fast` `cheap` `drain` `pace-drain` `expiring` `fit` `small-first` `cheapest` | `internal/routes/strategies.go Builtin`、`internal/provider/routing.go` |
| 本机受影响的组：**2 个**，都用 `quota-speed/pace-speed` | `providers.json`：`auto-deepseek-v4-1-flash`、`quota-speed-test` |
| 发布状态：**尚未发布**（npm 无版本、registry 无条目、未提 PR） | 本仓库现状 |

所以迁移命令只有两种形态，各 2 条：

```sh
magpie group set auto-deepseek-v4-1-flash routing=<新id>
magpie group set quota-speed-test routing=<新id>
```

## 2. 三个候选

现状 id `quota-speed/pace-speed` 的问题不是"不准确"，是**冗余**：命名空间和路由名各自把
「额度 / 速度」这对轴报了一遍（`quota-speed` + `pace-speed`），读起来像脚本文件名而不像策略名。
社区同类（`reserve/ceiling`、`reserve/accounts-first`）的做法是：**命名空间是插件身份，路由名是策略**。

| | A 保持 | B 只换路由名 | C 换命名空间（推荐） |
| --- | --- | --- | --- |
| 包名 | `@magpie-community/middleware-quota-speed` | 同 A | `@magpie-community/middleware-latency-aware` |
| 命名空间 | `quota-speed` | `quota-speed` | `latency-aware` |
| 路由 id | `quota-speed/pace-speed` | `quota-speed/pace`（或 `quota-speed/guarded-pace`） | `latency-aware/pace` |
| 迁移 | 0 条命令 | 2 条命令 | 2 条命令 |
| 表达 | 两轴都点名，但 `x/x` 堆叠 | 命名空间仍报轴；路由名只剩一个轴，丢了"按实测速度分层"这层 | 命名空间说**插件新在哪里**（延迟感知），路由名说**排序主键**（pace）；两句合起来正是它的论点 |
| 风险 | 定位只能靠描述文字，名字本身仍像工具 | 命名空间仍带旧包袱；`guarded-pace` 略生造 | 名字里不再出现 quota（由路由名 `pace` 补回）；与内置 `pace` 同词，需 README 一句说明 |

## 3. 推荐：C（`latency-aware/pace`）

1. **现在是最便宜的时机**：2 条命令；发布后同样的改动是一个破坏性变更，要每个用户改自己的组。
2. **`x/x` 堆叠正是"小脚本感"的来源**，只改描述治不了名字。
3. **`latency-aware` 是相对内置 `pace` 的唯一差异**：内置 `pace` 速度盲、内置 `fast` 额度盲，二者不能组合；这个插件把"实测延迟"带进了"额度顺序"。
4. **路由名叫 `pace` 而不是新造词**：它在 picker 里紧跟内置 `pace` 出现，选它的人一眼就知道"这是那个 pace，但知道快慢"。README 里说明与内置 `pace` 的关系即可（G5 已列为要求）。
5. 若更看重品牌词 "quota"（额度是另一半），等效变体是 **B'**：命名空间留 `quota-speed`，路由名改 `guarded-pace` → id `quota-speed/guarded-pace`；同样 2 条命令，但名字仍长。

## 4. 定位文案（三处措辞一致，待命名定后落地）

**README 首句 / description**
> A latency-aware routing for magpie's gateway: the allowance that would be lost at a reset is spent on the seats measured fast, and the seats that went slow lately are kept out of the request's way.

**registry summary.en**
> Combines magpie's built-in `pace` and `fast`: orders a pool by quota pace among the seats measured fast enough, keeps seats not measured yet in the pool's order, and sends seats that went slow last.

**registry summary.zh**
> 把 magpie 内置的 `pace` 与 `fast` 合成一条：实测够快的通道按额度剩余速度排序，还没测过的通道保持池子原有顺序，最近劣化的通道排最后。

**中文一句定位**
> 延迟感知的额度路由：到期会作废的额度优先花在实测够快的通道上，最近劣化的通道让开。

### 三问（README 正文要各有一段）

1. **解决什么真实问题**：一个组里混着订阅与按量 key。只按额度排（内置 `pace`），请求会先落到"额度剩得最多"的通道 —— 而额度剩得多往往正是因为它慢：没人愿意用，额度就攒着。用户体感是"卡"；更糟的是 magpie 的 affinity 会把整段会话钉在回答它第一跳的那个通道上，于是卡一整段。
2. **比内置多什么**：内置 `pace` 看不见速度；内置 `fast` 看不见额度，而且对没有 TTFT 的通道没有信息；两者不能组合。这条路由把实测 TTFT 分四层，层内按额度花，并明确区分"没测过"（按池序，不拿 pace 赌）与"测过且慢"（排最后）。
3. **什么时候不该用**：①池子里只有一个通道（没有选择）②各通道速度相近但额度差异很大（纯 `pace` 更贴近意图，速度分层只会打乱额度顺序）③你要按权重分发（用 `weight`）④你期望"会话中途立刻换到更快的通道"——那属于 magpie 的 affinity 设置，本路由只决定会话首跳 ⑤速度差异其实来自模型不同（应拆成不同的组）。

## 5. 回退

改名后若要回退：`magpie group set <id> routing=quota-speed/pace-speed` 再装回旧包名即可；
`providers.json` 里写的路由串不会被清掉，回退只是把"服务它的插件"换回来。