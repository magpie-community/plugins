# Codex Relay (`magpie-plugin-codex-relay`)

Magpie 本地 Codex 号池中转插件：提供每号单并发调度、常驻光纤实时流向图、自动/手动测降智与续测、音频直通与降智即时拦截，以及基于黑洞代理的 48 小时静置隔离池。

A local Codex account-pool relay plugin for [Magpie](https://usemagpie.ai) with per-account single-concurrency scheduling, always-on optical-fiber live telemetry, automatic/manual downgrade detection, native audio passthrough with downgrade isolation, and a 48-hour blackhole-proxy rest pool.

---

## 核心特性 / Features

- **每号单并发调度**：基于本机 Magpie 号池动态同步可用 Codex 账号，按冷却、5 小时额度阈值（≥ 85% 暂停）与会话复用策略分配请求。
- **常驻光纤实时流量监控**：左侧单条白色输入干线，发射对应目标支线颜色的光团；右侧彩色支线相邻不同色，在传输或刚完成 2xx 响应的 15 秒余晖内闪烁并飞纯白色光团；静置隔离支路断开且零动画。
- **自动/手动测降智与续测**：配合 Magpie 指纹插件（`@magpie-community/page-fingerprint`，默认端口 `3488`）发起检测；支持自动轮询（默认开启，常规间隔 30 分钟）、新号加入优先测、样本不足或失败时最多 3 次自动续测。
- **音频直通与降智即时拦截**：对 `gpt-6.3-astra` 原生透传 `input_audio` 与 `/v1/models` 的 `audio` 模态；一旦上游返回「模型不支持音频」类错误（畸形/损坏/时长或大小异常载荷除外），立即停用分配、写入静置区（`job: audio-unsupported`）、同步黑洞代理并在 Magpie 停用该号。
- **黑洞代理 48 小时静置隔离**：进入静置区的账号默认写入 `http://127.0.0.1:9` 黑洞代理隔离（保留用户原有自定义代理并告警），支持到期移出、强制移出、缺失记录 48 小时自动清理及回归自动重测。

---

## 安装 / Installation

### 方式 1：Magpie 客户端安装
在 Magpie 客户端「插件」页的 **Unofficial, on GitHub** 中搜索 **`magpie-plugin-codex-relay`** 并点击安装。

### 方式 2：CLI 从 GitHub 安装
```bash
magpie plugin add github:Linianfan/magpie-plugin-codex-relay
```

### 方式 3：CLI 从 npm 安装（发布后）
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
| `CODEX_RELAY_REST_PROXY` | `http://127.0.0.1:9` | 静置账号隔离使用的黑洞代理地址 |

---

## 上游限流与账号停用

| 响应 | 中转行为 | Magpie 账号状态 |
| --- | --- | --- |
| 429，未识别到账号额度耗尽 | 当前账号按上游重试时间冷却，缺省 30 秒 | 保持原状 |
| 429，识别到账号额度耗尽 | 同样冷却，并请求 Magpie 以 `hours: 0` 停用该号 | 停用成功后需手动重新启用 |
| 529 | 当前账号按上游重试时间冷却，缺省 60 秒 | 保持原状 |

额度耗尽信号包括 `usage_limit_reached`、`insufficient_quota` 和 `out of its allowance`。首次请求遇到 529 时，若响应为非流式、无重试时间、没有前序响应依赖、属于普通请求且另有可用同模型账号，中转最多换号重试一次。429 和 529 本身都不会创建静置记录。

---

## 测降智与静置规则

- **单槽位共享**：手动、自动、新号和续测共用一个任务名额，符合条件的续测及新加入账号优先。自动创建任务失败后，该号冷却 30 分钟；持续排队或运行超过 20 分钟的任务会在本地判为失败并释放名额。
- **首位模型判定（非与门）**：任务完成且有效样本达到 3 条时，直接采用该次预测的首位模型；首位为 `gpt-5.6-luna` 即进入静置区。
- **自动续测**：一轮最多 3 次（含首次），样本不足或失败且账号仍符合条件时默认等待 5 秒自动续测。进度写入 `<DATA_DIR>/continuations.json`，距上次尝试结束超过 45 分钟后失效。
- **静置生命周期**：
  - 账号需在池且静置满 48 小时后手动点击「移出静置区」，未满可「强制移出」并确认；
  - 账号离开号池后会标记缺失，持续缺失满 48 小时自动清理僵尸记录与对应黑洞代理；
  - 若账号回归时已启用且静置已满 48 小时，中转会尝试解除隔离并排队重测。
- **统计提示**：指纹结果是基于参考库的统计预测，无法证明上游实际使用了哪个模型；静置 48 小时不保证模型表现恢复，移出后可复测确认。

---

## 本地读写范围与隐私说明 / Local Data & Privacy

- 两个本地服务均仅绑定 `127.0.0.1`：
  - **看板页面服务（`service.mjs`，默认 `43726`）**：校验 loopback `Host`、`Origin`，并对全部 `POST` 写操作及 `origin: null` 视图请求校验持久化在 `<DATA_DIR>/page-token.txt` 的 36 字符随机令牌（`content-type: text/plain`）。
  - **本地中转服务（`relay/server.mjs`，默认 `3426`）**：校验 loopback `Host`、`Origin` 与 `sec-fetch-site`（拦截跨站请求）；`/evaluation` 要求同源 `x-confirm-evaluation: run-six`，`/rest/*` 与 `/test/*` 管理写接口要求对应的 `x-confirm-rest` / `x-confirm-release` / `x-confirm-test` 确认头。
- 插件运行态数据统一保存在 `MAGPIE_RELAY_DATA_DIR`（默认 `~/.config/magpie/codex-relay/`，含 `cooldown.json`、`page-token.txt`、`rest.json`、`tests.json`、`continuations.json`、`auto-test.json` 及 `reports/`），**不会写入插件源码目录**，升级插件不会丢失状态。
- 插件会读取本机 Magpie 配置目录 `~/.config/magpie/` 下的 `providers.json`、`web-page.json`（用于本机 Magpie 管理接口鉴权）与 `fingerprint/jobs/`，并调用本机 Magpie 本地接口同步账号池与黑洞代理。
- 看板 UI 会展示账号短 ID 与邮箱，分享截图前请注意遮盖账号信息。
- 手动/自动指纹测试与固定题评测会实际发起模型请求并消耗额度。

---

## 开发与测试 / Testing

```bash
npm test
```

等价于 `node --test test/relay.test.mjs`。测试全程使用临时目录与本地 mock 服务，不会改动真实 `~/.config/magpie/` 配置。

---

## License

MIT（详见 [LICENSE](LICENSE)）。内置第三方组件 Anime.js 的许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
