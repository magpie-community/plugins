# 价格 (Magpie Models Price)

一个 **页面插件**（`magpie.page`）的 Magpie 模型价格与用量面板：读取 [models.dev](https://models.dev) 公价与 Magpie 本地账单/用量（`usage.jsonl`），按模型聚合展示所有渠道价格、上下文用量与真实 API 花费。页面不注册任何供应商（provider），但自带一个宿主部分（`index.js`），由它把页面保存的价格自动写进 Magpie。

![价格界面](docs/images/screenshot.png)

## 页面 + 宿主，而不是纯页面

Magpie 的页面跑在沙盒里（`connect-src 'none'`）：页面只能 `magpie.read` 读用量、`magpie.options` 保存自己的选项，**写不了** `settings.json`。所以本插件由两部分组成：

| 部分 | 文件 | 做什么 |
| --- | --- | --- |
| 页面 | `page/index.html` + `page/app.js` | 展示与编辑；保存写入插件 options（`plugins.json`） |
| 宿主 | `index.js` | 轮询插件 options，把页面保存的价格写进 `settings.json`；重建页面模型清单；写状态文件 |

宿主是**可选**的：`internal/plugin/page.go` 里 `Service` 与 `hosted` 都只看 `main` / `exports` 是否存在，`internal/gui/pluginpage.go` 在你**打开这个页面时**才拉起宿主（`pageHost` → `plugin.Warm`）。所以打开页面、改价、保存，几秒内就会落盘，不需要记任何命令。

插件仍然**不是供应商**：宿主导出的 `config()` 是空实现，Magpie 不会为它列出供应商、模型或中间件；插件列表里只有「页面」徽章。

## 安装与使用

```bash
magpie plugin add magpie-models-price
```

装完直接打开顶栏「价格」页即可：

1. 首次打开时宿主在后台生成模型清单（`page/models-data.js`），页面会重试加载并在生成后自动重绘；
2. 改价保存后，宿主在 2 秒内把改动写进 `settings.json`，并把「真实回读结果」写进 `page/price-status.js`；
3. 页面读回该状态，告诉你价格是否真的生效——不是「已保存」这种一厢情愿的提示。

## 调用次数口径（和 Magpie 用量页对得上）

「历史调用总数」和每张卡片的调用次数现在是**同一个和**。以前不是，原因有两个，都已修：

1. **本插件自己剔过请求。** `matcher.getUsageData` 曾用「探针/测试请求」规则丢掉非 200、0 Token、curl/magpie 探针，而 Magpie 的账本（`internal/usage/usage.go` 的 `Totals.count`）**每个请求算一次**：失败的算（另计入 `Errors`）、agent 取消的算（另计入 `Canceled`），只有失败后被转交重试的那一次（`HandedOn`）不算。两套规则下同一个词是两个数字。现在本插件按 Magpie 的规则计数。
2. **页面曾按 `usage:day` 求和。** 那个 read 为了画卡片，每个 agent 只列前 12 个模型（`DayModels = 12`），超出的只进 agent 合计、不进明细。于是卡片求和永远小于它旁边的总数。现在宿主把整份调用日志聚合成 `page/usage-data.js`，页面读它；`usage:day` 只在拿不到该文件时兜底。

**没有可用模型名的调用**（`model` 为空、`auto`、路由组、工具名）仍然计入总数，落在 `__unattributed__` 桶里，统计卡副标题会写明「其中 N 次未标模型名」。这类调用本来就没有卡片可归，丢掉它们才是错的 —— 那正是两个数字对不上的另一半原因。

`page/usage-data.js` 与 `page/models-data.js` 一样是**本机运行时产物**：gitignore、不进 npm 包、CI 会拦。

## 宿主不拖慢 Magpie

Magpie 把**所有插件跑在一个共享线程上**，而且会在加载时 `await` 每个插件的函数。所以「宿主做了多少事」直接等于「其他插件被卡多久」，而在插件函数里做构建等于把这段等待压到每一次加载上。

### 构建不在这个线程上

`index.js` 只做三件便宜事：应用页面保存、写状态文件、往 worker 投一次构建请求。catalog scan（本机 ~0.4 s）与日志折叠都跑在 `page-worker.js` 里 —— 一个 `worker_threads` 线程，`workerData` 带包目录与页面目录，回一条 `{ models, usage }` 就结束。

`matcher.scanAll()` 自己也不再读调用日志：它接受一个可选的累加器，不传就不带任何用量字段。页面需要每个渠道的调用数时读 `usage-data.js`（宿主写的快照，含 `channelUsage`）。

模型清单里那些「只在调用日志里出现过、供应商没声明」的模型，也不再多读一遍日志：折叠时顺手收集成 `observedModels`（provider/model → 模型名），重建直接消费这份 map。worker 现在先折叠 usage 再建清单，所以一次重建既不会重复解析 72 MB 日志，也不会把 RSS 顶到半 GB。

实测（本机）：插件函数 **0–1 ms 返回**（评审在旧版本上测到 1376–1950 ms），输入刚变过时的一轮 **4–5 ms**（旧版本 819–1186 ms）。

### 不再按时间重建

`models-data.js` 只要比它依赖的输入（`providers-state.json` / `providers.json` / `settings.json` / catalog 缓存 / `page-data.js` / `matcher.js` / `package.json`）新，就是最新的。这里曾经还有一条「超过 5 分钟就重建」，于是文件明明正确，也每五分钟无条件做一次 0.9 s 的 catalog scan。规则已删。

### 只读新增的字节

`matcher.readUsageTail` 记住上次读到的字节偏移，只折叠之后追加的行；日志被轮转或替换（inode 变了或文件变小）才从头再来。半行会留到下次补齐。首次折叠整份日志（本机 68 MB / 15 万行约 0.4–0.5 s）只发生一次，而且在 worker 线程上。

### CI 守卫

第 20、21 组测试盯着这些事，全部做过反向验证：

- 插件函数必须 < 100 ms 返回；
- 构建在宿主进程里发生的次数必须为 **0**（在父进程里包住 `page-data` 的两个写函数计数 —— worker 里是另一份模块实例，计数不会串）；
- 输入刚变过时的一轮必须 < 100 ms；
- 清单比输入新时，即使已经放了半小时也不能重建，`mtime` 必须原样；
- 重建时模型名必须来自 `observedModels` 折叠结果：把日志删掉后，只在日志里出现过的模型仍须在清单里（旧实现会丢），反之若无折叠结果则必然找不到。

最后两条不是摆设：把 5 分钟规则加回去，测试变红；把构建改回宿主线程，测试报「实际 2 次」。

## 只写你改过的价格

页面保存带一个 `applyToken` 和一份 `priceChanges`。宿主只应用 `priceChanges` 里列出的键；**没有 `priceChanges` 的保存，视为没有价格改动**。

这一点曾经不对：旧代码在 `priceChanges` 缺失时回退到插件自己存的 `customPrices`（整张价格表），于是 1.4.x 页面留下的一个未应用 token，会把整表重新写回去 —— 评审复现 `gpt-5` 从 0.5/4 变回 1.25/10。回退已删除，`index.js` 的 verify 也一并改掉，并有断言守着。

## 功能特性

- **按模型聚合展示**：同一原生模型（如 `gemini-3.8-flash`）自动归并为一张卡片，展示所有供应商渠道与重叠图标。
- **真实用量与 Token 统计**：通过 `usage:day`（全量历史）与 `usage:summary`（today/7d/30d）读取，打开、聚焦与每 30 秒自动刷新。
- **已启用筛选**：一键过滤当前已启用的活跃模型与渠道。
- **渠道类型筛选**：按 `billingKind=payg` 与 `key.set` 区分「付费 API」和「账号登录」。
- **多维度排序**：智能排序（在用优先，同档按 Token 降序）、调用次数、Token 消耗、价格高低、渠道数、名称。
- **模型后缀智能归类**：`-max` / `-auto` / `-official` / `-highspeed` / 日期快照 / `-antidowngrade` 等变体归为一族；`qwen4` 与 `qwen4-max` 这种同名不同价不会被误并。
- **分时峰谷计价（模型级设置）**：官方价目里真正分时的是 DeepSeek 系模型，默认工作日 09:00-12:00 / 14:00-18:00（Ollama Cloud 为 20:00-24:00 与 00:00-02:00）×2；其他模型全天同价，可在弹窗单独开启并自定义时段与倍率。保存时写入 Magpie `providers.json` 的 `rateWindows`，**每条窗口都带 `models` 作用域**（只列该渠道里参与峰谷的模型）：Magpie 设置页因此显示具体模型而不是「全部模型」，同渠道其他模型保持平价；关掉某族后其模型会从窗口移除，全部关掉则删除该渠道的 `rateWindows`。
- **口径提醒**：编辑弹窗顶部常驻横幅与「闲时价 / 高峰价」角标，填高峰价时明确展示 ÷倍率换算；写进 `settings.json` 的始终是闲时价，高峰由 Magpie 的 rateWindows 计费。
- **账单统计口径切换**：只记录真实 API 花费（订阅/免费渠道 $0）或显示所有渠道等值公价；历史用量按当前 `modelPrices` 重算。
- **公价自动匹配**：自动比对未定价模型，支持一键填入全部公价。
- **自定义定价**：支持单渠道定价（`antigravity/claude-sonnet-4-6`）与全网通配（`*/claude-sonnet-4-6`）。
- **原子写入**：写 `settings.json` 时用临时文件 + rename，只合并 `modelPrices`，不覆盖其他设置。
- **只写你改过的键**：页面保存只应用本次改动的价格，不动你在 Magpie 自己编辑器里设的价格，也不给你没有的 provider 添加价格。

## 配置目录

| 用途 | 位置 |
| --- | --- |
| 价格、插件 options | `$XDG_CONFIG_HOME/magpie/`，未设置时 `~/.config/magpie/` |
| models.dev 缓存 | `$XDG_CACHE_HOME/magpie/`，未设置时 `~/.cache/magpie/` |
| 主目录 | `HOME`；Windows 上为 `USERPROFILE` |

`XDG_*` 只有写成绝对路径才生效（与宿主 `internal/appdir` 的判断一致），相对值会被忽略并回落到主目录。首次运行时 `~/.config/magpie` 尚不存在也会自动创建。

宿主不监听任何端口（没有 `page.service`），只读写文件；只有 CLI 的 `ui` 子命令会起一个独立控制台，它先探测端口、只绑空闲端口（见下）。

**读权限**：manifest 只声明 `usage:summary` / `usage:day`，不申请 `providers:list`；供应商名称与启用状态由宿主生成进 `page/models-data.js`。

## 命令行工具（可选）

宿主已经替你做了这些事，CLI 只是给脚本、CI 或无界面场景兜底：

```bash
magpie-models-price sync [--force]   # 生成页面数据（模型变化后手动刷新）
magpie-models-price apply            # 应用页面保存的价格与峰谷（幂等）
magpie-models-price watch            # 常驻：自动 apply + 刷新页面数据
magpie-models-price doctor           # 显示实际路径和状态
magpie-models-price list             # 列出未定价模型与建议公价
magpie-models-price mode api-only    # 切换统计口径（仅 API 花费）
magpie-models-price mode all         # 切换统计口径（全部等值公价）
magpie-models-price match-public     # 把 models.dev 公价应用到全部未定价模型
magpie-models-price set <model> <in,out,cache_read,cache_write>
magpie-models-price reset <model>
magpie-models-price ui [--port=N]    # 可选独立 Web 控制台（首选 127.0.0.1:3456，被占用自动顺延）
```

### 端口：先探测，只绑空闲端口

`ui` 起的控制台**不会复用**任何已经有人在听的端口。首选端口（`--port=N`，否则 `PORT` 环境变量，默认 `3456`）被占用时，它按 `3456`、`3457`…… 逐个直接 `listen`，落到第一个真正绑上的端口，并把它打印出来：

```
[magpie-models-price] listening on 127.0.0.1:3459 (preferred 3456)
✓ 独立控制台已就绪：http://127.0.0.1:3459（首选 3456 被占用，已顺延到 3459）
```

候选用完（默认 10 个）仍然没有空端口时，直接报错退出，不会静默失败。实际端口也可以问 `GET /__whoami`（等价于 `/health`）：

```json
{"ok":true,"app":"magpie-models-price","port":3459,"preferred":3456}
```

`app` 字段是给探测方核对身份用的：端口上答话的是不是本插件，一问便知，不必猜。

## 开发与测试

```bash
node check.js      # 22 组自测：目录解析、保存只写改动、清单与宿主、用量口径、宿主不阻塞、折叠复用、CLI、服务边界（含端口顺延）、页面 CSP
```

CI 在 ubuntu / macOS / Windows 三平台 × Node 20/22/24 跑同一套测试，并检查打包产物不含任何本地配置。

## 升级说明

### v2.1.5 → v2.1.6

`ui` 控制台不再「复用」已占用的端口：以前首选端口被别的进程占着时，它只打印一句 `reusing the existing instance` 就当启动成功，用户点开的其实是别人的服务。现在改成先探测、只绑空闲端口，并把实际端口打印出来（`/__whoami` 可查）。插件本体与页面行为不变，宿主依旧不监听端口。

### v2 → v2.1

v2.1.0 把 `index.js` 加回来了，但**不是** v1 的供应商入口：它只答一个空 `config()`，不注册 provider、不监听端口，只做「应用页面保存的价格」和「生成模型清单」。因此：

1. 升级后**不需要**再跑 `npx magpie-models-price sync` 或 `apply`，打开页面即可；
2. 插件列表仍只显示「页面」徽章，不会多出供应商；
3. 关掉插件时宿主一起停，不会有残留进程。

### v1 → v2

v2.0.0 移除了旧的 provider 服务端入口与 `providers:list` 权限，插件行不再显示「供应商」徽章。

## 许可证
MIT License © zrtzrt
