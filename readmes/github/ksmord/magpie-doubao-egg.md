<!-- SPDX-FileCopyrightText: 2026 magpie-doubao-egg contributors -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# magpie-doubao-egg

<img src="./assets/icon.svg" width="96" align="right" alt="magpie-doubao-egg" />

把 **豆包工作（Doubao Work）** 的原生网关封装成 **Magpie 供应商插件**：内嵌原生网关进程内启动，多账号管理、每日签到、OpenAI 兼容 `/v1` 接口（含 SSE 透传）。

**自包含：无 sidecar、无外部服务、无 npm 运行依赖。** 装进 Magpie 就能用。

> 独立第三方项目，非豆包官方产品，与豆包及其运营方无隶属、代理或合作关系。

## 安装

```sh
magpie plugin add github:ksmord/magpie-doubao-egg
```

然后在 Magpie 里添加 **Doubao Work Egg** 供应商。供应商页只负责挂上这个 provider，**不提供账号添加**，也不需要填 Key：`auth.methods` 是 `keyless`，宿主直接读取面板里的账号。

账号一律在插件面板 **`http://127.0.0.1:43862`** 的「账号」页添加（浏览器登录或粘贴 Cookie）。若用独立网关直接连 `http://127.0.0.1:43861/v1` 绕过 Magpie，才需要在面板「密钥」页签发一把 `sk-de-` 开头的 Key。

### 手机端签到前置（Termux）

「每日签到」是**真实打开豆包活动页、点「每日签到」卡片**领取额度（复现电脑版客户端行为）。因此**安卓手机部署需要系统 chromium**（纯 HTTP 无法复现活动页的 `a_bogus` 签名）：

```sh
pkg install -y chromium
```

插件会自动探测 `$PREFIX/bin/chromium-browser`；也可用环境变量 `DW_CHROME_BIN=/path/to/chromium` 指定。签到在每次触发时临时启一个无头 chromium，用完即关，不常驻。未装 chromium 时签到会返回 `unavailable`，其余功能（模型转发、额度查询）不受影响。

> 原理：活动页 `async/pc_agent-explore_page.js` 中 `DailyCheckIn({scene: campaignGroupCode})`，`campaignGroupCode="pc_incentive_task_mvp_v3"`，成功判据 `data.checked_in === true`。请求必须由页面自身 API 层发出才带签名，因此走浏览器点击而非直连接口。
>
> 幂等：同一自然日只允许一次真实点击。`services.checkin()` 在点击前持久写 `claimedToday=true`（`reserve()`），复查（`queryOnly`）哪怕卡片仍显示「立即签到」也只返回 `pending`，不二次提交。
>
> 复查口径：自动复查**只给一次机会**（`RECHECK_LIMIT=1`，`tick()` 每 25 秒轮询，pending 满 `RECHECK_MS=3` 分钟才复查）。这一次仍是 `pending`，状态即收敛为 `abnormal`，调度器当日不再尝试该账号；此后只有在面板点「手动重试」才会重新真实领取一次，结果仍异常则继续保持 `abnormal`。账号异常不会被自动解除，重启进程也保留。

### 签到状态语义

| status | 含义 | 是否已领取 |
|---|---|---|
| `claimed` | 点击后捕获回执且 `checked_in=true` | 是 |
| `done` | 卡片无按钮 / 详情已确认 | 是 |
| `pending` | 点击后未捕获回执，或复查时卡片仍可签 | 待确认，仅剩一次自动复查 |
| `abnormal` | 自动复查一次后仍未确认，已停自动任务 | 待确认，仅手动重试可再领一次 |
| `inactive` | 无签到卡片 / 无此活动 | 否 |
| `ineligible` | 有任务但未满足条件 | 否 |
| `failed` | 回执明确失败（`checked_in=false` 或业务 code） | 否 |
| `auth` | Cookie 缺 `sessionid` / 已失效 | 否 |
| `unavailable` | 未找到 chromium | 否 |
| `error` | 执行期异常（chromium 启动失败等） | 否 |

## 能力

| 能力 | 说明 |
|---|---|
| 内嵌网关 | `native/gateway.mjs` 在宿主进程内 `createServer`，默认 `modelPort=43861` / `panelPort=43862`，端口冲突自动 +1 探测 |
| 多账号 | 多豆包工作账号并存，账号级冷却与故障切换 |
| 每日签到 | 按 `Asia/Shanghai` 时区排程，真实点击豆包活动页签到卡片领取额度（手机端用无头 Chromium） |
| OpenAI 兼容 | `GET /v1/models`、`POST /v1/chat/completions`，SSE 流式透传 |
| 管理面板 | `public/` 完整面板由内嵌 `panelServer` 在独立端口（默认 43862）提供；`page/` 是 magpie 沙箱入口卡，只显示面板地址供手动打开 |
| 云端部署 | 面板默认只监听 `127.0.0.1`。远程访问需反代终止 TLS 并注入 `Host` / `Origin` / `X-Doubao-Egg-Token`，详见 [`docs/cloud-deploy.md`](docs/cloud-deploy.md) |
| 零依赖 | 纯 Node ≥22 标准库，无 npm 运行依赖（**签到额外需要系统 chromium，见下**） |

## 免客户端部署（无图形界面也可）

不需要装豆包客户端，也不需要桌面环境：

1. 装插件：`magpie plugin add github:ksmord/magpie-doubao-egg`，在 Magpie 添加 **Doubao Work Egg** 供应商（供应商页不填 Key、不加账号）。
2. 开面板：浏览器打开 **`http://127.0.0.1:43862`**，账号全部在这里加。
3. 补账号：有浏览器时在「账号」页登录；无图形界面时在别的机器导出 `doubao-accounts-*.json`，再 `POST /api/backup/preview` 取 `token` → `POST /api/backup/import` 提交。
4. 直连网关（可选）：绕开 Magpie 直接调 `http://127.0.0.1:43861/v1` 时，才在「密钥」页签 `sk-de-` Key 放进 `Authorization`。
5. 只转发模型：到此为止，Node ≥22 足够。
6. 要自动签到：加装系统 chromium（`pkg install -y chromium` 或 `DW_CHROME_BIN`），并保持网关进程常驻（调度器 25 秒 tick，默认 `09:30` Asia/Shanghai）。

完整运行手册见 [`agent.md`](agent.md)。

## 插件钩子

| 钩子 | 实现 |
|---|---|
| `config(cfg)` | mutate `cfg.provider.doubaoegg`，注入 provider + models |
| `provider.models()` | 返回模型清单（启动后以网关 `/v1/models` 实时覆盖） |
| `auth.methods` | 数组，`[{type:'api', label:'字符串', placeholder, prompts:[{type,key,message:'字符串'}]}]` |
| `auth.loader()` | 起内嵌网关，返回 `{baseURL, apiKey, fetch}`；`apiKey` 取网关内置默认 Key |
| `auth.unload()` | 收掉内嵌网关；另补 `process.once('exit'/'SIGTERM'/'SIGINT')` 兜底防泄漏 |
| `magpie.page` | `page/index.html`：沙箱入口卡（零网络请求 + `_magpie/bridge.js` 握手），显示面板地址 |

## 开发

```sh
node --check index.mjs
node --test --test-isolation=none test/*.test.mjs
node test/smoke-plugin.test.mjs   # 端到端冒烟：真起网关真发请求
```

## 许可

本仓库以 **AGPL-3.0-only**（GNU Affero General Public License v3.0，仅此版本）发布，SPDX 标识 `AGPL-3.0-only`。

- 正文：`LICENSE`，同版副本 `LICENSES/AGPL-3.0-only.txt`，sha256 `0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0`。
<!-- REUSE-IgnoreStart -->
- 每个源文件带 `SPDX-FileCopyrightText` / `SPDX-License-Identifier: AGPL-3.0-only` 头；不可注释文件用同名 `.license` 伴生（REUSE 3.3 布局）。
<!-- REUSE-IgnoreEnd -->
- **§13 远程网络交互**：若你把修改版作为网络服务对外提供，须向所有远程使用者显著提供获取该版本 Corresponding Source 的途径。本仓库面板内置入口读环境变量 `DW_SOURCE_URL`，未设时回落到 `package.json.repository`。
- 想要 `or-later` 语义请自行 fork 并把标识改为 `AGPL-3.0-or-later`；本仓库不授权后续版本。
