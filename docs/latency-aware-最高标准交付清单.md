# latency-aware 最高标准交付清单

> 判定原则：每条都有**可执行的判定方法**（命令或源码位置），不写"尽量""注意"这类无法验收的话。
> 状态图例：✅ 已达标 ｜ 🟡 已做但有缺口 ｜ 🔴 未做。
> 审计时间 2026-12-09，对象 `packages/latency-aware/`。
> 收口：同日晚，全部条目达标；最后以 `bun test packages/latency-aware`（51 条用例 / 118 断言全绿）为准。

## A. 包结构与清单

| # | 指标 | 判定方法 | 状态 |
| --- | --- | --- | --- |
| A1 | 目录为 `packages/latency-aware/`，与社区仓库一致 | 社区 README 的包表与仓库树：路由包是 `packages/reserve/`，`middleware-` 只出现在 npm 名 `@magpie-community/middleware-reserve` | ✅ |
| A2 | 包名 `@magpie-community/middleware-latency-aware`，`type: module`，**无 `main`**，`magpie.gateway` 指向单文件，`magpie.options` 为编辑器示例 | `cat packages/quota-speed/package.json`；对照 `packages/reserve/package.json` | ✅ |
| A3 | 路由 id 由 magpie 推导 = `latency-aware/pace`，与目录名/包名一致 | `internal/plugin/store.go:1027 ShortName()` 剥 `middleware-` 前缀；`magpie plugin list --json` 实测 `strategies: ["latency-aware/pace"]` | ✅ |
| A4 | 条目能进 Discover：`registry.json` 条目过社区自己的校验器 | `bun` 调 `scripts/registry.mjs` 的 `registryProblems()` 跑合并后的 registry.json（已在 186 条全量上验证） | ✅ |
| A5 | npm 打包只含运行时所需 | `files: ["latency-aware.gateway.js", "README.md"]`，与 `reserve` 同构 | ✅ |
| A6 | 发版路径写明 | registry 条目 + 社区 `publish.yml`（bump 推 main → `dist` 分支 tarball + npm；首版需 org owner 设 Trusted Publisher） | ✅ |
| A7 | 图标齐备：`icon.svg`（64×64 仪表盘）在包目录；`package.json` 的 `magpie.icon` 为 data URI（npm 安装不依赖网络）；registry 条目的 `icon` 指向 main 上的 `packages/latency-aware/icon.svg` | 社区两种写法都有先例（`inkstone` 用 data URI，`privacy-gate`/`page-*` 用 raw URL）；无头 Chromium 在浅色/深色、24/32/64 px 下截图确认可辨 | ✅ |
| A8 | 可视化配置：`magpie.page` 面板（`page/index.html`、`app.js`、`i18n.js`、`style.css`），经 `_magpie/bridge.js` 读写同一份选项；无内联脚本、无外联、跟随 `--magpie-*` 主题与宿主语言 | `latency-aware.page.test.mjs`：字段回填、保存保留未知键、预设只填不存、坏 seeds 清空、读写失败提示、语言切换、HTML/CSS 约束 | ✅ |


## B. 运行时约束（moejs 子集）

| # | 指标 | 判定方法 | 状态 |
| --- | --- | --- | --- |
| B1 | 单文件、无 imports、无依赖 | 源码静态扫描（测试内读自身源码断言） | ✅ |
| B2 | 不用 timers / `fetch` / Node API，只用 `console` | 同上；文档 `docs/subsystems/gateway-middleware.md`「A middleware imports only relative files」 | ✅ |
| B3 | 单次策略远低于时限（按最严的 20ms 写） | 9 通道实测微秒级；测试用 512 通道证明无爆炸 | ✅ |
| B4 | 任何输入都返回**完整排列**，否则 magpie 回退列序 | 随机输入 + 极端输入（空、单、全 resting、NaN pace）断言 harness 的 `failed` 为 undefined | ✅ |
| B5 | 抛错/超时/非排列 → fail-open 回退池子列序 | 属 magpie runner（`internal/routes/routes.go:205 Apply`、`internal/middleware/points.go`），插件无法自测；README「已知限制」写明，并给出本机实测时限（200–240ms） | ✅ |

## C. 算法与证据

| # | 指标 | 判定方法 | 状态 |
| --- | --- | --- | --- |
| C1 | 四层分类：测过且快（按 pace）→ 未测（池序）→ 测过且慢（按 pace）→ resting | `strategies.json` 逐条可验 | ✅ |
| C2 | 「未测通道按池序」有实测依据（冷启动复现） | 探针日志：有 seed 时 loomy 最后，清空 options 后 loomy 第一；见归因文档 §2.2 | ✅ |
| C3 | `factor=2 / minMs=5000 / slowMs=15000` 的取值有数据依据 | 归因文档 §2.4（2.9s 基准下 `factor=3` 允许 8.7s）与 §2.5（上游中位表） | ✅ |
| C4 | 通道 key 三形态（`provider` / `#KeyID` / `@account`）由 usage row 三字段重建，裸通道聚合账号与 key | 源码 `internal/gateway/fallback.go` + 行结构 `internal/middleware/points.go usageRow`；测试逐形态断言 | ✅ |
| C5 | `seeds` 可选、活样本优先、坏值跳过、支持对象与 `"p=ms"` 两种写法 | 测试 + `strategies.json` | ✅ |
| C6 | `debug` 每秒最多一行，关闭时不产生任何日志 | 测试（stub console.log） | ✅ |
| C7 | 每个常量/分支的**为什么**写在注释里，命名自解释 | 代码走查 | ✅ |

## D. 测试

| # | 指标 | 判定方法 | 状态 |
| --- | --- | --- | --- |
| D1 | `strategies.json` 走社区 `checkStrategies()`，不另造轮子 | `scripts/middleware.mjs`（vendored，与社区逐字一致） | ✅ |
| D2 | `strategies.json` 覆盖：冷池、按 pace、慢者靠后、未测在快之后、未测在慢之前、`factor`、旧 `factor=3` 反例、`minMs`、`slowMs`、resting、坏 seeds、字符串 seeds、单通道 | 15 条用例 | ✅ |
| D3 | `.test.mjs` 覆盖 harness 表达不了的：模块形状、随机排列、TTFT 分层、TTL 过期、失败不计样本、三种通道 key、seeds、debug | 20 条用例，33 断言 | ✅ |
| D4 | 边界：空通道、单通道、全 resting、坏 options（null/字符串/负数/数组）、大池（512） | 新增 | ✅ |
| D5 | 非排列防护：任何输入都不让 harness 判 `failed` | 新增（随机 + 极端） | ✅ |
| D6 | 源码约束测试：无 imports / timers / fetch / Node API | 新增（读自身源码） | ✅ |
| D7 | `bun test packages/latency-aware` 全绿 | 命令输出 | ✅ |

## E. 文档

| # | 指标 | 判定方法 | 状态 |
| --- | --- | --- | --- |
| E1 | README 中英双版，中文为独立整章（与英文同构：排序、没样本按池序、affinity、什么时候别用、选项、seeds、说明、测试），可脱离英文单独阅读；顶部与章头互跳 | 中文 8 个小节与英文对齐；篇幅 179 行，高于社区平均 35–94 行，是双版的必然成本，长文证据留在 `docs/` 不重复 | ✅ |
| E2 | 算法讲清：为什么这样排、为什么未测通道不按 pace | README「The order」+「Why an unmeasured seat keeps the pool's order」 | ✅ |
| E3 | 选项表：名称/默认/含义/示例 + `plugin options` 整体替换的坑 | README「Options」 | ✅ |
| E4 | 已知限制诚实写明：会话粘滞（affinity）、冷启动、样本只在内存、20ms/fail-open、picker 灰字提示 | README「已知限制」段 | ✅ |
| E5 | CHANGELOG 语义化、按版本分节、改动归到 Fix/Add/Change | `CHANGELOG.md`（0.2.0 起含归因链接） | ✅ |
| E6 | CONTRIBUTING / SECURITY / LICENSE 齐备且与新结构一致 | 三份文件；CONTRIBUTING 已改为 `bun test packages/latency-aware` | ✅ |
| E7 | 每条结论附复验命令 | `docs/latency-aware-慢供应商未被降级归因.md` §5 | ✅ |

## F. 可提交性

| # | 指标 | 判定方法 | 状态 |
| --- | --- | --- | --- |
| F1 | maintainer 视角的「能装、能跑、能测」：`magpie plugin add <path>` 装上即注册策略，`failures: 0` | 本机实测（0.1.5959），实时顺序已在 app.log 留证 | ✅ |
| F2 | PR 内容最小且自洽：只加 `packages/latency-aware/` 与 registry 一行 | `registry-entry.json` 可直接粘进 `plugins` 数组 | ✅ |
| F3 | 不把本机私有信息带进包（seeds、路径、账户名、密钥） | 包内 grep：无 `<account>`、无本机绝对路径、无 seeds 默认值 | ✅ |

## G. 定位与命名（第二轮补充）

| # | 指标 | 判定方法 | 状态 |
| --- | --- | --- | --- |
| G1 | 一句话定位，三处措辞一致：README 首句、`package.json` 的 `description`、`registry.json` 条目的 `summary.en/zh` | 并排比对三处；三处都以「latency-aware + 把 pace 与 fast 合成」为同一句论点 | ✅ |
| G2 | 回答三问：①解决什么真实问题 ②比 magpie 内置多什么 ③**什么时候不该用它** | README「Why this exists」三段 +「When not to use it」五条 | ✅ |
| G3 | 命名空间不重复堆叠两个轴名（0.2.0 的 `quota-speed` + `pace-speed` 即 `x/x` 式反例），路由名表达**策略** | 已定案 `latency-aware/pace`，理由见命名评估 §3 | ✅ |
| G4 | 迁移成本已量化：受影响组数、换 id 后的失效形态、迁移命令 | `providers.json` 统计 + `routingOf` 回退行为（见命名评估文档） | ✅ 已量化：2 个组，回退为列出顺序，2 条命令 |
| G5 | 不与 magpie 内置路由词撞车或混淆 | 内置名清单来自 `internal/routes/strategies.go` 的 `Builtin` 与 `internal/provider/routing.go` 常量：`order`/`rotate`/`usage`/`pace`/`weight`/`free`/`fast`/`cheap`/`drain`/`pace-drain`/`expiring`/`fit` /`small-first` /`smart` | ✅ 命名空间天然隔离；若路由名叫 `pace`，需在 README 说明它与内置 `pace` 的关系 |
| G6 | 改名时机有策略：首次发布前改名=工作版本改动；发布后=大版本 + CHANGELOG 契约说明 | `CHANGELOG.md` 已声明"路由 id 属契约" | ✅ |
| G7 | 命名决定与理由留档（定了什么、为什么、代价、怎么回退） | `docs/latency-aware-命名评估.md` §0 已记定案 | ✅ |

---

## 与用户给定要求的一处出入（已核实的纠正）

要求第 4 条写的是「社区仓库 `packages/middleware-<name>/`」。实际社区仓库里：

- 目录：`packages/reserve/`、`packages/param-override/`、`packages/codex-history/` —— **无 `middleware-` 前缀**；
- npm 包名：`@magpie-community/middleware-reserve` —— **`middleware-` 只在前缀包里**。

判定依据：社区 README 的包表全部指向 `packages/<name>`，且 GitHub 仓库树列表没有任何 `packages/middleware-*` 目录。
因此本包按 `packages/latency-aware/` 落地（2026-12-09 起；此前为 `packages/quota-speed/`）；若改成 `packages/middleware-latency-aware/`，本地路径安装的短名会变成
`middleware-latency-aware`，路由 id 随之变成 `middleware-latency-aware/pace`，与已保存的组路由不一致 —— 这是可验证的副作用。