# magpie-doubao-egg

<img src="./assets/icon.svg" width="96" align="right" alt="magpie-doubao-egg" />

把 **豆包工作（Doubao Work）** 的原生网关封装成 **Magpie 供应商插件**：内嵌原生网关进程内启动，多账号管理、每日签到、OpenAI 兼容 `/v1` 接口（含 SSE 透传）。

**自包含：无 sidecar、无外部服务、无 npm 运行依赖。** 装进 Magpie 就能用。

> 独立第三方项目，非豆包官方产品。由 `doubao-work-gateway` v0.4.0 改造而来。

## 安装

```sh
magpie plugin add github:ksmord/magpie-doubao-egg
```

然后在 Magpie 里添加 **Doubao Work Egg** 供应商。登录方式是 API Key：在插件面板「密钥」页签发一把 `sk-de-` 开头的 Key 填入即可。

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

## 插件钩子

| 钩子 | 实现 |
|---|---|
| `config(cfg)` | mutate `cfg.provider.doubaoegg`，注入 provider + models |
| `provider.models()` | 返回模型清单（启动后以网关 `/v1/models` 实时覆盖） |
| `auth.methods` | 数组，`[{type:'api', label:'字符串', placeholder, prompts:[{type,key,message:'字符串'}]}]` |
| `auth.loader()` | 起内嵌网关，返回 `{baseURL, apiKey, fetch}`；`apiKey` 取网关内置默认 Key |
| `auth.unload()` | 收掉内嵌网关；另补 `process.once('exit'/'SIGTERM'/'SIGINT')` 兜底防泄漏 |
| `magpie.page` | `page/index.html`：沙箱入口卡（零网络请求 + `_magpie/bridge.js` 握手），显示面板地址 |

## 命名变更（相对上游 doubao-work-gateway）

| 项 | 旧 | 新 |
|---|---|---|
| 包名 | `doubao-work-gateway` | `magpie-doubao-egg` |
| provider id | `doubaowork` | `doubaoegg` |
| Key 前缀 | `sk-dw-` | `sk-de-` |
| 反代请求头 | `x-doubao-proxy-token` | `x-doubao-egg-token` |

**数据兼容**：`native/store.mjs` 的加密库格式常量 `doubao-work-vault/v1` **保持不变**（它是 AES-GCM 的 AAD 绑定值，改动会导致旧密文无法解密）；`native/migration.mjs` 读旧 OpenCode 库时仍按 `provider='doubaowork'` 匹配历史数据。旧 `sk-dw-` Key 用 `scripts/migrate-keys.mjs` 转换。

## 开发

```sh
node --check index.mjs
node --test --test-isolation=none test/*.test.mjs
node test/smoke-plugin.test.mjs   # 端到端冒烟：真起网关真发请求
```

## 许可

MIT