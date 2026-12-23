# Codex Relay (`magpie-plugin-codex-relay` · `0.2.2`)

Magpie 本地 Codex 号池中转插件：提供每号单并发调度、常驻光纤实时流向图、自动/手动测降智与续测、音频直通与降智即时拦截，以及基于黑洞代理的 48 小时静置隔离池和 5 小时撤回重登池。

A local Codex account-pool relay plugin for [Magpie](https://usemagpie.ai) with per-account single-concurrency scheduling, always-on optical-fiber live telemetry, automatic/manual downgrade detection, native audio passthrough with downgrade isolation, and a 48-hour blackhole-proxy rest pool.

---

## 核心特性 / Features

- **每号单并发调度**按冷却、额度和会话复用情况分配请求。优先看 `5 hours`，只有 `7 days` 时按周窗口计算。用量达到 80% 不参加固定题评测，达到 85% 或任一窗口用尽时暂停普通分配。
- **常驻光纤实时流量监控**在前台显示一条白色输入干线和最多 8 条账号支线。传输中或完整成功的 2xx 响应结束后 15 秒内，可用支线闪烁并显示白色光团。余晖按账号计时，不受最近 20 条活动截断影响。静置支路断开且无动画。切回前台立即刷新，正常轮询间隔为 2.5 秒，连续断连时逐步延长至 30 秒。
- **自动/手动测降智与续测**依赖 Magpie 指纹插件（`@magpie-community/page-fingerprint`，默认端口 `3488`）。自动检测默认开启，常规间隔 30 分钟，新号优先。每轮最多 3 次，含首次。
- **音频直通与降智即时拦截**保留 `input_audio` 与 `/v1/models` 的 `audio` 模态。仅当 Astra 请求实际包含音频且上游明确报告模型不支持音频时，才先建立「音频报错复核中」阻断，并立即发起真实降智测试。实测确认 Luna 或验证无法完成时进入 48 小时静置区，实测完整 3/3 Astra 时恢复账号。格式、载荷错误以及 `input_audio.url`、`input_audio.data` 属性路径错误不触发降智隔离。
- **黑洞代理 48 小时静置隔离**：进入静置区的账号默认写入 `http://127.0.0.1:9` 黑洞代理隔离（保留用户原有自定义代理并告警），支持到期移出、强制移出、缺失记录 48 小时自动清理及回归自动重测。

---

## 安装 / Installation

### 方式 1：Magpie 客户端安装
在 Magpie 客户端「插件」页的 **Unofficial, on GitHub** 中搜索 **`magpie-plugin-codex-relay`** 并点击安装。

### 方式 2：CLI 从 GitHub 安装
```bash
magpie plugin add github:Linianfan/magpie-plugin-codex-relay
```

### 方式 3：CLI 从 npm 安装
```bash
magpie plugin add magpie-plugin-codex-relay
```

---

## 接入配置 / Configuration

Magpie 加载本插件时，会自动检测并复用或启动以下两个仅监听 `127.0.0.1` 的本地服务：
- **中转端点**：`http://127.0.0.1:3426`（可通过环境变量 `CODEX_RELAY_PORT` 修改）
- **侧边栏看板页面**：`http://127.0.0.1:43726`（可通过插件选项 `pagePort` 修改）

将 Codex / 客户端请求经由本中转路由：
1. 在 Magpie 中添加 OpenAI-compatible 供应商（例如 ID 设为 `codex-relay`），Base URL 设为：
   ```
   http://127.0.0.1:3426/v1
   ```
   - 供应商 API Key 可填写任意非空占位值（如 `magpie`），因为中转要求请求携带 `Authorization` 或 `x-api-key` 请求头，实际转发至本机 Magpie（默认端口 `3425`）。
   - **重要（防循环）**：发往 `http://127.0.0.1:3426/v1` 的请求体 `model` 字段应为 `gpt-6.3-astra` 或 `codex/gpt-6.3-astra`（中转会自动把 `gpt-6.3-astra` 规范化为 `codex/gpt-6.3-astra`）；中转会拒绝以 `codex-relay/` 开头的请求体模型名（避免回环）。客户端或 Magpie 暴露给上层的供应商模型标识（如 `codex-relay/gpt-6.3-astra`）由 Magpie 在调用本中转前剥离前缀。
2. 如需启用「测降智」与自动降智检测，请同时安装并启用社区指纹插件（`@magpie-community/page-fingerprint`，默认端口 `3488`，可通过 `FINGERPRINT_PORT` 调整）。

### 环境变量 / Environment Variables

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CODEX_RELAY_PORT` | `3426` | 本地 Codex 中转监听端口 |
| `MAGPIE_WEB_PORT` | `3430` | 本机 Magpie Web 接口端口 |
| `FINGERPRINT_PORT` | `3488` | 本机指纹插件接口端口 |
| `MAGPIE_RELAY_DATA_DIR` | `~/.config/magpie/codex-relay` | 插件统一运行态数据根目录（`cooldown.json`、`page-token.txt`、`rest.json`、`tests.json`、`continuations.json`、`auto-test.json`、`reports/`） |
| `MAGPIE_RELAY_REST_FILE` | `<DATA_DIR>/rest.json` | 单独覆写静置记录文件路径 |
| `MAGPIE_RELAY_TESTS_FILE` | `<DATA_DIR>/tests.json` | 单独覆写指纹测试记录文件路径 |
| `MAGPIE_RELAY_AUTO_TEST_FILE` | `<DATA_DIR>/auto-test.json` | 单独覆写自动测试开关持久化文件路径 |
| `CODEX_RELAY_AUTO_TEST` | `1`（默认开启；设为 `0` 关闭） | 未存在持久化设置文件时的自动测试初始开关 |
| `CODEX_RELAY_AUTO_TEST_MINUTES` | `30` | 自动测试常规复测间隔（分钟，优先于 `CODEX_RELAY_AUTO_TEST_HOURS`） |
| `CODEX_RELAY_AUTO_TEST_HOURS` | 未设置 | 自动测试常规复测间隔（小时） |
| `CODEX_RELAY_REST_HOURS` | `48` | 静置隔离时长（小时） |
| `CODEX_RELAY_REVOKED_HOURS` | `5` | 撤回重登池冷却时长（小时） |
| `CODEX_RELAY_REST_PROXY` | `http://127.0.0.1:9` | 静置账号隔离使用的黑洞代理地址 |

---

## 上游限流与账号停用

| 响应 | 中转行为 | Magpie 账号状态 |
| --- | --- | --- |
| 429，未识别到账号额度耗尽 | 当前账号按上游重试时间冷却，缺省 30 秒 | 保持原状 |
| 429，识别到账号额度耗尽 | 同样冷却，并请求 Magpie 以 `hours: 0` 停用该号 | 停用成功后需手动重新启用 |
| 529 | 当前账号按上游重试时间冷却，缺省 60 秒 | 保持原状 |

额度耗尽信号包括 `usage_limit_reached`、`insufficient_quota` 和 `out of its allowance`。停用成功后，中转需先观察到账号关闭，再观察到重新启用，才解除本地停用限制。首次请求遇到 529 时，若非流式响应体不超过 1 MiB、无重试时间、没有前序响应依赖、属于普通请求且另有可用同模型账号，中转最多换号重试一次。429 和 529 本身都不会创建静置记录。

---

## 测降智与静置规则

- 手动、自动、新号和续测**共用一个指纹任务名额**，符合条件的续测及新号优先。指纹任务占用的账号不接普通请求，静置账号即使到期也须先解除隔离。中转不会同时启动固定题评测和指纹测试。自动创建任务失败后，该号冷却 30 分钟。排队或运行超过 20 分钟的任务会在本地判为失败并释放名额。
- 发起指纹任务前，中转先把账号预留写入 `tests.json.pending`。正式记录写入失败时，`/stats` 会报告 `persistenceError`，中转会重试写入。重启时若只能恢复预留、无法确认任务 ID，该账号会保持占用至原任务的 20 分钟期限，不会重复发起任务。自定义历史文件路径时，备用文件也随之改名，后缀为 `.pending`。
- 确认 Luna 后若静置记录写入失败，中转会继续阻止该账号接单，并在同步时重试。三轮续测记录会保留至静置写入成功。
- Astra 任务完成且有效样本达到 3 条、有明确预测时，直接采用**首位模型**。首位为 `gpt-5.6-luna` 即进入静置区。
- 样本不足、失败或没有预测时，若自动检测开启且账号仍符合条件，默认等待 5 秒**自动续测**。三次后仍未直接判定时，按有效首位预测投票。Luna 并列第一时按 Luna 处理，其他平票或无有效票时不判定。进度写入 `<DATA_DIR>/continuations.json`，距上次尝试结束超过 45 分钟后失效。
- **静置生命周期**：
  - 账号需在池且静置满 48 小时后手动点击「移出静置区」，未满可「强制移出」并确认；
  - 账号离开号池后会标记缺失，持续缺失满 48 小时自动清理僵尸记录与对应黑洞代理；
  - 若账号回归时已启用且静置已满 48 小时，中转会尝试解除隔离并排队重测。
- **撤回重登生命周期**：撤回信号会立即阻断调度、同步黑洞代理并在账号不是唯一启用号时停用 Magpie 账号。冷却满 5 小时后（或提前强制移出），先在看板点击「移出并去重登」/「强制移出」解除黑洞代理并进入持久化的 `pendingRelogin` 待重登宽限态（移出时不提前强刷额度，连续同步与重启均不会把未重登账号拉回撤回池）；随后去 Magpie 重新登录，待同步读到正常登录与有效额度窗口后自动清除宽限态，并按 `newlyJoinedIds` 规则排队真实降智测试。
- **统计提示**：指纹结果是基于参考库的统计预测，无法证明上游实际使用了哪个模型；静置 48 小时不保证模型表现恢复，移出后可复测确认。

---

## 本地读写范围与隐私说明 / Local Data & Privacy

- 两个本地服务均仅绑定 `127.0.0.1`：
  - **看板页面服务（`service.mjs`，默认 `43726`）**校验 loopback `Host` 和 `Origin`。管理及评测写请求须以 `text/plain` 提交 `<DATA_DIR>/page-token.txt` 中的 36 字符令牌。沙箱看板通过 `view` 参数发送派生的只读令牌读取状态和报告，该令牌不能授权写操作。
  - **本地中转服务（`relay/server.mjs`，默认 `3426`）**：校验 loopback `Host`、`Origin` 与 `sec-fetch-site`（拦截跨站请求）；`/evaluation` 要求同源 `x-confirm-evaluation: run-six`，`/rest/*` 与 `/test/*` 管理写接口要求对应的 `x-confirm-rest` / `x-confirm-release` / `x-confirm-test` 确认头。
- 运行态数据默认保存在 `~/.config/magpie/codex-relay/`，可通过 `MAGPIE_RELAY_DATA_DIR` 调整。插件显式传入 `dataDir` 时优先使用该目录。默认不会写入插件源码目录。
- 启动时若 `rest.json`、`tests.json` 或 `cooldown.json` 加载失败，中转保留出错文件，通过 `/stats` 的 `persistenceError` 报告异常。`auto-test.json` 读取失败时默认关闭自动检测，手动切换可重新保存。静置记录读取失败时，已有黑洞代理仍阻止调度。
- `cooldown.json` 在账号冷却、全局退避或模型错配计数变化时立即写入。普通统计和小时趋势按 1.5 秒合并写入，正常关闭中转时同步刷盘。
- 插件会读取本机 Magpie 配置目录 `~/.config/magpie/` 下的 `providers.json`、`web-page.json`（用于本机 Magpie 管理接口鉴权）与 `fingerprint/jobs/`，并调用本机 Magpie 本地接口同步账号池与黑洞代理。
- 看板会展示邮箱及账号 ID。账号卡片、拖放、测试和静置操作使用完整的 12 位 ID，静置列表仍显示短 ID。旧接口参数可用唯一前缀，前缀冲突返回 `409 ambiguous_account_id`。分享截图前请遮盖账号信息。
- 新的中转评测报告使用完整的 12 位匿名账号 ID 统计账号数。旧报告仍可读取，已保存的 6 位前缀无法区分同前缀账号。
- 手动/自动指纹测试与固定题评测会实际发起模型请求并消耗额度。

---

## 开发与测试 / Testing

```bash
npm test
```

等价于 `node --test test/relay.test.mjs`。回归测试使用临时目录、本机模拟服务和隔离的 VM。插件启动测试在子进程中指定临时用户目录和数据目录。测试无需重启 Magpie，不会改写真实 `~/.config/magpie/` 配置，也不消耗模型额度。

---

## License

MIT（详见 [LICENSE](LICENSE)）。内置第三方组件 Anime.js 的许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
