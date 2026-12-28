# route-tuner（路由调优）

## 安装

```sh
magpie plugin add github:wyf9661/magpie-route-tuner
# 或本地目录
magpie plugin add ./plugins-local/route-tuner
```

配置写在 `<magpie config>/route-tuner/config.json`（不存在时用默认值）。

给 magpie 的自动路由组算权重，交给 magpie 自己的 `routing=weight` 分发。
**不转发请求、不改 magpie 源码**，只通过 `magpie group set` 写组配置。
切换发生在两次请求之间：一轮之内不换（`stays=turn`），下一轮重新按权重挑。

## 打分

| 因子 | 来源 | 说明 |
|---|---|---|
| 质量 | `usage.jsonl` + routing trace，半衰期 24h | 成功率优先；TTFT、首字、成功请求完成耗时、端到端耗时和生成速度分开统计，并按相同负载比较 |
| 余额 | `quotas.json` 的新鲜 USD 值，或插件 provider 的 credits 余额 | USD 按对数相对因子参与，低于 `lowBalanceUsd` 封顶权重；没有 USD 时用 credits 剩余 / `usage.jsonl` 的 `credits` 日均消耗算 runway，低于 `lowBalanceRunwayDays`（默认 2 天）同样封顶；两套账本分开比，不混算；未知保持中性 |
| 价格 | `magpie provider <id>` 里的 `· 0.05x` | 有界微调因子 0.85～1.15，不代表真实美元单价 |
| 闭环 | `usage.jsonl` 里该组最近 150 次的实际落点 | 目标份额 vs 实际份额，跑偏了按比例掰回来（metapi balanced-v2 的思路） |

```
score = 收缩后的成功率^eq × 延迟 × 余额^eb × 价格^ep      （临期额度再乘 boost）
weight = clamp(maxWeight × (score/组内最高分)^gamma, minWeight, maxWeight)

未测试成员使用 `minWeight` 探针；已经失败的成员从 `restingWeight` 起步，随连续成功回升。低余额是权重上限，不会把失败成员提升为正常权重。
```

默认 `minWeight=8, maxRatio=3, gamma=0.6` → 健康成员最高 24，未测试成员 8，已失败成员 4 起步（见下方「健康判定与恢复」）；健康成员之间最多约 1:3。

## 闭环校正

每轮拿该组最近 `feedback.samples`（默认 150）次请求的实际 provider 分布，和目标份额比：

```
correction = clamp((目标份额 / 实际份额)^strength, 0.8, 1.25)   # strength 默认 0.3；只统计健康成员的实际份额
```

健康成员的独立首选样本少于 `minSamples`（默认 40）就不动，避免被几次请求带偏。
这是 metapi 的 balanced-v2：权重不是"设了就算"，而是让长期分布真的收敛到权重上。

## 谁不拿正经权重

- **magpie 标了 `(not served)` 的成员**（额度用尽被 off、模型未暴露）：权重 1。
  临时不可用只信 magpie 自己的标注——按 `magpie provider` 的截断输出判会误伤
  （`… 4 more`）。真正下线的成员由下面的「上游已下线的成员」摘掉。
- **未测试成员**：权重 `minWeight`（默认 8），用自然业务流量积累证据，不额外发送合成提示。
- **已有失败记录且无成功 / 已降级成员**：权重从 `restingWeight`（默认 4）起步，每连续成功一次按 `recoverySuccesses` 线性回升，最多到 `minWeight`；连续成功达到 `recoverySuccesses` 即解除降级、回到正常打分。
- **成功次数不足 `warmupSuccesses`（默认 3）**：最高 `minWeight × warmupMaxRatio`（默认 16），闭环后也守住上限。
- **余额小于 `lowBalanceUsd`（默认 $1）**：只将权重封顶到 `minWeight`，不会提升失败成员。
- **credits 账户 runway 小于 `lowBalanceRunwayDays`（默认 2 天）或剩余不大于 `creditFloor`**：同样只封顶到 `minWeight`，并移出闭环 feedback 池。credits 余额取 `quotas.json` 里 `Total credits` 窗口的 `limit - amount`（不把多个窗口相加），日均消耗取 `usage.jsonl` 该 provider 的 `credits` 在 `windowHours` 内的和；同 provider 多账号取最小剩余。没有消耗记录时 runway 视为无穷，不误伤。
- 保留原健康阈值；余额多不能把故障站变成健康站。

## 上游已下线的成员（摘除）

站点把某个模型下掉之后，`provider/model` 这种成员名在 magpie 里仍然能解析成 served
（那是留给 agent 临时写没列出的模型用的），所以组里旧成员不会被 magpie 自己清掉，
权重照样会把它选出来、请求到上游报"无可用渠道"。`route-tuner` 每轮用各 provider
当前的模型清单核对自动组（`auto/*`）的成员：

- 清单来源：magpie 页面状态缓存 `~/.cache/magpie/providers-state.json` 里
  `providers[].models`（该站可用模型全表，带 `ready`/`off`/`fetched`）。清单为空、
  站点 off/未就绪、该 provider 的 `fetched` 超过 `staleProviderListMaxHours` 的都不判。
- 保守否决：`config/plugin-providers.json` 的插件清单和 `providers.json` 里用户挑过的
  `models`（picks，magpie 对清单外 pick 照样暴露给 agent）里还有这个模型就不摘；
  模型名按大小写不敏感比对；成员 id 末尾的 `:high`/`:fast` 等固定档位后缀会先剥掉。
- 带 `(not served...)` 标注的成员不在此列：那是临时状态（站点 off / 额度尽 / 模型未
  暴露），继续走权重 1 的探针逻辑。
- **连续两轮**（`state.staleWatch` 带时间戳，两轮相隔超过 30 分钟就作废）都看到同一
  成员不在 provider 的模型清单里才 `magpie group set <id> models-=<member>` 摘掉，
  逐个摘（某个成员靠 pattern 在组里时 magpie 会拒，不连坐其它成员），并从已应用权重
  里删掉它；单轮缺失只记 watch 不动（插件重载/列表刷新到一半的瞬时缺口）。成员全下线
  的组只记日志不删组。
- 配置：`pruneStale`（默认 `true`）、`staleProviderListMaxHours`（默认 24）。

### 反向：新暴露的成员（补入）

自动组一旦被写权重就成 stored 组，magpie 不再从派生表里给它长新成员
（`buildGroupsIn` 跳过同 id 的 `foundGroups`）；供应商后来新暴露了本组模型时，
`route-tuner` 每轮对比 `providers-state.json` 里各 provider 的 `on` 模型
（= 已暴露给 agent 的模型，不是 Available 全表）、按 magpie 的 `sameModel` 归并规则
（小写、去 vendor 前缀、数字间 `.`/`p`→`-`、空白/`_`/`-` 并成 `-`、去快照日期后缀）
匹配组内模型，缺的 provider 连续两轮确认后 `magpie group set <id> models+=<member>`
补进来（只补 `auto/*` 组，跳过 `skipProviders`；要求 provider ready、未 off、
清单新鲜）。新成员第一轮按未测试成员拿 `minWeight` 探针权重。
配置：`addMissing`（默认 `true`）。

## 健康判定与恢复

`degraded` 需要 `calls >= health.minSamples`（默认 5），且满足下面任一条：

- 窗口内衰减成功率 `< health.minSuccessRate`（默认 0.75）；
- 连续失败 `>= health.failureStreak`（默认 3），**且最后一次失败发生在 `health.streakWindowMinutes`（默认 60 分钟）以内**——一次出口抖动/节点故障不会把站点按住整个窗口。

解除降级（任一）：

- 连续成功 `>= health.recoverySuccesses`（默认 3）——证明已经恢复，不用等旧失败滑出窗口；
- 旧失败随时间滑出 `windowHours` 窗口。

降级期间的探针权重不是固定的：从 `restingWeight` 起步，按 `连续成功次数 / recoverySuccesses` 线性回升到 `minWeight`（默认 4 → 5 → 7 → 8），避免“权重低 → 样本少 → 一直证明不了自己恢复”的死循环。

## 目录不完整保护

插件宿主重启后，插件提供的 provider 可能短暂缺席，`magpie groups` 读到的成员会变少，而 `group set` 会把这份短名单落盘。因此：

- 宿主加载后首轮等 45s 再跑（不抢在 provider 就绪前算权重）；
- 某组突然少了上次应用过权重的成员时，本轮先不写（记在 `state.json` 的 `shrinkWatch`），下一轮还在才当真删除。

## 和 newapi-checkin 的分工

- `newapi-checkin`：签到、余额、key 同步、grants 采集、provider 能不能用（`off`）
- `route-tuner`：所有组的分布决策（含临期加权/置顶）

checkin 不再改任何组的 routing/顺序，route-tuner 也不再躲着它的组。

## 到期保障

- 额度有两个来源，合并去重：① `newapi-checkin/state.json` 的 `tempQuota`（非 nativeProvider 站）；② 网关 `quotas.json` 的「临时额度」窗口（igrok 这类 nativeProvider 站——newapi-checkin 的轮询跳过它们，但网关轮询 per-site usage 把额度写进了 quotas.json）。也可在 `expiring.manual` 手写。
- 24h 内到期 → 只做有限权重加成（最多 1.2 倍）。
- 只有显式开启 `hardPriority` 时，2h 内到期才切 `routing=order` 置顶。默认关闭，防止单站集中消耗。
- **额度不够一次调用就暂停路由（供应商保持启用）**：per-provider 阈值 = 该站近期单次调用成本（`(in + out + cache_read×0.1 + cache_write×1.25) × 倍率 / 500000`，下限 $0.02），临时额度 `available` 低于它时对 `quotas.json` 的 nativeProvider 站执行 `magpie provider models <pid> none`（magpie 原生的 Select none；供应商列表上显示「仅看用量」）。**不关供应商**：卡片照常启用、余额与用量照常刷新，但它的所有模型不算 served —— 不列出、不进任何路由组/回退、也不被 `provider/model` 直连命中，所以不再发请求、不扣永久额度。暂停记录含暂停前的模型选择与 `edited`，记在 `state.tempQuotaPaused`，命令成功后立即落盘。
  - 恢复时按暂停前记下的模型选择还原（`all` / `best` / `free` / 原来的命名列表）；条件是读到新鲜的「临时额度」读数 `>= 暂停前算出的阈值`。provider 一直启用，usage 卡照常刷新（约每分钟），不需要定时唤醒。
  - 只接管本插件自己按成「仅看用量」的 provider：人工把模型选回来（`noModels` 不再是 true）或被人工 off → 放弃接管并清账（不看 `edited`，别的操作顺手保存 provider 不会让站永远停在仅看用量）；人工 off、人工 Select none 的站不接管；provider 自带 `match` 图案的站不接管（magpie 存盘时会清掉 NoModels，Select none 对它不生效，只记一次跳过原因）；`providers.json` 读不到时整轮跳过、不清记录；newapi-checkin 自己管的 tempQuota 站不碰。`stopRouting: false`（或 `stopUsd: 0`）关闭暂停路由并还原本插件暂停的站。还原保存的模型列表时，含 `+/-` 开头或 `none/best/free/all` 关键字的走 `provider set models=a,b`，避开 `provider models` 的增删/关键字语义。旧版 `state.tempQuotaOff` 仅当 `edited` 一致时 `provider on`，否则放弃接管。
  - 暂停记录要在 provider 记录的变动里活下来：插件卸载/改名时 magpie 会把只有 picks 的记录收进 `providers.json.pluginLeft`（重装时按包名认领，包名变了就认不回），`providers.json` 里会连续几轮看不到它，但 provider 还在组里被路由。此时不清暂停记录（magpie 没记过晚于暂停时间的删除，且 `pluginLeft` 里有它、或它仍在 `magpie groups` 的成员里、或还没连续缺失 12 轮），保留并留一次日志；magpie 记了更晚的删除（用户删了它）→ 立即清；连续 12 轮找不到且不在 `pluginLeft`/组里 → 也清；清时一定打日志。**记录消失过又回来、模型是全暴露**（插件重装重建了 provider 记录，不是人工把模型选回来）→ 若没有新鲜读数证明临时额度已回到阈值以上，就重新 `provider models <id> none` 按回仅看用量，别让它带着全模型被调；这一步失败或 `noModels` 没置上时保留「曾离开」记号，下一轮继续重按，不会退化成「人工已恢复」而清账（重按成功时刷新记录里的 `at`）。组里有、`providers.json` 里没记录（插件 provider 没选过模型）的站也能按上。
  - 日志窗口不可用（坏行、超出预算或读取期间被改写）时：本轮跳过打分、权重写入和临期置顶；不因日志无效新暂停任何临时额度站。已有的 `costUnknown` 暂停记录继续保留（不会被配置的兜底阈值放行），直到有效日志回来重新算出真实单次成本阈值，再按新阈值判断是否恢复；有效的空日志/首轮没有历史不算失败，仍按 `STOP_FLOOR` 处理，不盲停。
  - 组权重被人工在 magpie 里改过时：本轮只记录 `weight-conflict` 并保留人工权重（不写入），同时把 live 的 routing/stays/weights 采纳进 `applied` 作为新基线，下一轮正常重新打分评估，不会每轮重复冲突。
  - `scoreGroup` 的 `depletedTemp` 仍把该站权重压到 minWeight 作第二道闸。
- `newapi-checkin` 采集签到/grants 并管理自己 tempQuota 站的 `off`；nativeProvider 站的临时额度暂停路由与恢复由 route-tuner 负责；组配置始终由 `route-tuner` 写。

## 配置 `config.json`

```json
{
  "enabled": true,
  "dryRun": false,          // true 只打印计划，不写盘
  "intervalMinutes": 5,
  "windowHours": 72,
  "minWeight": 8,           // 健康成员的最低权重，也是不曾测试成员的探针权重
  "maxRatio": 3,            // 健康成员最高 = minWeight × maxRatio
  "restingWeight": 4,       // 已有失败记录成员的探针权重
  "priorSamples": 4,        // 成功率组内先验的伪样本量
  "balanceScale": 0.35,     // 余额对数因子的斜率
  "balanceMinFactor": 0.6,
  "balanceMaxFactor": 1.4,
  "lowBalanceUsd": 1,       // 低于此值只封顶权重
  "lowBalanceRunwayDays": 2, // credits 账户 runway 低于此值只封顶权重
  "creditFloor": 0,         // credits 剩余不高于此值直接算低余额
  "warmupSuccesses": 3,     // 成功证据不足时限制最高权重
  "warmupMaxRatio": 2,
  "health": { "minSamples": 5, "minSuccessRate": 0.75, "failureStreak": 3, "streakWindowMinutes": 60, "recoverySuccesses": 3 },
  "gamma": 0.6,             // 分数压缩指数，越小越平
  "hysteresis": 2,          // 权重抖动小于它就重写
  "stays": "turn",          // turn 一轮一换 / session 整段会话不换 / off 每次重选 / auto 缓存优先
  "exponents": { "quality": 1, "balance": 1, "price": 1 },
  "balanceRefUsd": 20,
  "expiring": { "hardHours": 2, "boostHours": 24, "boost": 2, "minUsd": 0.3, "stopUsd": 0.3, "hardPriority": false, "stopRouting": true, "manual": [] },
  "skipProviders": [],
  "onlyGroups": [],
  "pruneStale": true,               // 摘除上游已下线的自动组成员（见上）
  "addMissing": true,               // 补入供应商新暴露的自动组成员（见上）
  "addRetryCooldownMinutes": 30,    // models+= 失败后的冷却，避免每轮重试
  "staleProviderListMaxHours": 24,  // provider 模型清单 fetched 超过这么久的不用来判下线
  "rates": { "example": 0.05 },   // 覆盖自动读到的倍率（插件 provider 没有 · Nx 标签，可用这里手工指定）
  "balances": { "example": 12.5 },      // 覆盖自动读到的 USD 余额
  "creditBalances": { "example": 391 }, // 手工覆盖 credits 剩余（quotas.json 没给时用）
  "creditBurnRates": { "example": 430 }, // 手工覆盖 credits 日均消耗
  "scheduler": {
    "groupsTimeoutMs": 180000,      // `magpie groups` 全量清单的超时；慢宿主单独放宽
    "groupTimeoutMs": 60000,        // 单组读取/写入/读回的超时
    "auxTimeoutMs": 60000,          // 额度 pause/resume 等辅助 CLI 超时
    "budgetMs": 180000,             // 每轮 CLI 工作总预算；0 = 不启用
    "maxGroupsPerTick": 6,          // 每轮最多实时检查的组数；0 = 不设上限
    "groupReadEstimateMs": 20000,   // 单组预估耗时（实测会动态校正）；预算预留写入/读回
    "groupWriteReserveCount": 3,    // rate/context/额度命令给组读-写-读回留的命令数
    "budgetMarginMs": 3000,         // 预算安全余量
    "activityMinutes": 30,          // 近期有真实请求的组优先
    "failureMinutes": 30,           // 近期有失败尝试的组最优先
    "prioritizeExpiring": true,     // 到期额度组优先调度，不改变 hardPriority 的写入语义
    "maxRateReadsPerTick": 4,       // 每轮最多刷新几个过期倍率；0 = 不设上限
    "rateReadEstimateMs": 10000,    // provider 倍率查询预算预估
    "maxContextWritesPerTick": 4,   // 每轮最多回写几个上下文限制；0 = 不设上限
    "contextWriteEstimateMs": 10000 // contexts CLI 写入预算预估
  }
}
```

### 慢宿主调度预算

单核 proot/容器宿主上一条 `magpie groups` 可能要几十秒，逐组 `magpie group <id>` 同样昂贵。`scheduler` 启用后（`budgetMs > 0` 或 `maxGroupsPerTick > 0`）：

- 全量清单、单组读取、写入和读回各有独立超时；`groupsTimeoutMs` 默认 180s，不再沿用 30s 默认。
- 每轮按**持续失败/待确认变更/临期额度** → **近期活跃组** → **冷门组**排序；上限大于 1 时冷门组在 urgent 之后轮转，上限为 1 且无 urgent 时活跃与冷门轮换。持续 urgent 组可先占满预算，其他组保持 deferred；用 `lastReport.deferred` 与 `groupSchedule.checkedAt` 观测实际覆盖进度。
- 预算按实测 CLI 耗时动态估计，并在组预读/写入/读回、余额 pause/resume、倍率刷新、上下文回写和 `manage` reconcile 前检查；倍率失败会指数退避（5–60 分钟），避免慢宿主每轮重复扫同一站。预算不足时 deferred、下一轮继续，不会把组记成 unchanged/skipped；失败回读不触发写入。
- 因预算/数量上限未检查的候选组记 `lastReport.deferred`，不会误记成 `unchanged` 或 `skipped`；结构性跳过仍走 `skipped`。`state.groupSchedule.checkedAt` 记录最近检查，进程重启后继续轮转。

## 组/别名管理（`manage`）

把想长期持有的组和别名声明在 `config.manage` 里，`route-tuner` 每轮 reconcile：读 magpie 现状（`magpie group <id>` / `magpie model name`），diff 后**只在变了时**才 `group add/set` / `model name`，没变不动（不每 5 分钟空写）。

```json
{
  "manage": {
    "groups": {
      "my-fallback": {
        "models": ["caic-metapi/deepseek-v4.1-flash", "azurekiln/deepseek-v4.1-flash"],
        "routing": "weight",
        "stays": "turn",
        "note": "备用组"
      }
    },
    "aliases": {
      "caic-metapi/deepseek-v4.1-flash": "ds-flash"
    },
    "patterns": {
      "auto/deepseek-v4.1-flash": [
        "re:.*/(deepseek-flash|deepseek-v4[.]1-flash(-1017|-1214)?)$"
      ]
    }
  }
}
```

- **组**：几个模型路由成一个——agent 请求 `group/<id>`，magpie 按 routing 在成员里分发。成员顺序即 `order` 的优先序。
- **别名**：A 模型按 B 的名字路由——`magpie model name <target> <alias>` 全局生效（magpie、网关、模型列表都认）。
- **模型规则（`patterns`）**：按模型 id 的 glob 或 `re:` 正则声明合并规则，写在组的 `match` 里，不绑定任何站点；magpie 每次读组都从当前服务目录算出成员，后续新增站点暴露了同名/变体模型会自动并入，上游下线自动离开；tuner 对带 pattern 的组只调权重，不摘不补。reconcile 用 `models+=` / `models-=` 单独增删规则，不动命名成员。
- diff 只看：组成员（顺序+内容）、`routing`、`stays`；spec 没写 routing/stays 就只盯成员。

## 上下文极限是本地状态

`onProvider`（moejs middleware）压顶用的每站每模型上下文极限存在 `tuner-limits.mjs`——**本地状态，gitignore，不进仓库**。`plugin update` 会把它删掉（仓库里没有），但：
- middleware 用**动态 import**，文件不在也能编译（不再 "didn't load"），首轮 onProvider 拿不到就空着不压顶；
- Bun 侧 hooks 每轮（和加载时）把学到的极限写回这个文件，值变了就 bump `tuner.gateway.js` 的 mtime → middleware stamp 变 → 下次请求重编译拿到新极限。

## 验证与观测

`state.json` 的 `lastReport.deferred` 是预算/数量上限推迟到下一轮的组数；`state.json` 的 `decisions` 保存每组最新计算的健康、余额因子、质量分、独立首选计数和候选权重；`applied` 才是最近成功应用的权重，两者可因抖动带而相差少量。此处不是余额历史，不能用来推算还剩几天。

USD 余额仅接受一小时内有明确 USD 单位的读数；credits 余额也要求新鲜快照（同样一小时），取 `Total credits` 窗口的 `limit - amount`，同一 provider 多账号取最小剩余（不贸然求和）。未知余额保持中性，不假装为零。余额比较基准只包含当前可用比较池，并按 provider 去重；credits 与 USD 不在同一个对数均值里比较。`decisions` 里新增 `creditRemaining` / `creditBurnPerDay` / `creditRunwayDays` 便于核对。

权重比不是请求/token/金额份额硬上限：实际还受成员数、故障回退、turn 黏性影响。没有可靠美元消耗序列，因此不推算续航天数。

本地纯函数回归：`node --test scoring.test.mjs`（不联网、不修改路由）。

## 代价：缓存

`stays=turn` 下一轮换 provider 就是一次全量 prompt cache miss；它让每轮仍有机会重新分配。`stays=session` 会把整段会话钉在一个站，可能加剧余额消耗集中，只适合明确优先缓存的组。

## 停用

```bash
docker exec magpie magpie plugin off /root/.config/magpie/plugins-local/route-tuner
# 或者把 config.json 里 enabled 改 false，只停调度不停插件
```

想恢复成 magpie 默认：`docker exec magpie magpie group restore <组id>`，
或把 `routing` 改回 `smart`。
