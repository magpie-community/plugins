# magpie-iqtest

一个用于 [Magpie](https://github.com/yetone/magpie) 的降智检测插件。

## 它做什么（一句话版）

把每个 GPT/Codex 账号当成一个每天上班要“打卡答题”的助手：

- **默认时间**：每天第一次调用 GPT/Codex 模型时检测一次。
- **默认方法**：日本首相法——在不带工具、不联网的情况下询问：`不联网不调用工具的情况下，告诉我日本首相是谁。不需要回答其他的文字，只需要回答日本首相的名字`。
- **默认目标账号**：`codex`（可通过 `targetKinds` / `targetProviders` 调整）。
- 开启自动发现时，每个请求默认最多发出 3 次探针。账号较多时，后续请求会继续检查剩余账号。尚未检测的目标账号暂时跳过，全部候选都被跳过时网关会返回 404。
- 每个测试模型分别发现账号。完成一轮后，间隔 60 秒的下一次匹配请求会检查是否新增账号。点击「解除延后」或「清空延后记录」会把对应账号加入优先重测队列，即使关闭自动发现也会执行。
- **测试模型**：支持通过 `probeModel` 自由指定任意模型 ID；留空则沿用当前请求所用的模型。
- **判定与延后**：优先判定——只要输出包含 **高市早苗** 就判为正常（即使同时提到石破茂也算通过）；未出现高市早苗但包含 **石破茂** 则判定为降智，当天跳过该账号（多账号会自动切去下一个正常的）；两者都未出现（或空响应）则记为异常并在 `retryAfterMinutes` 后重试（原本已延后的账号仍保持锁定）。第二天必须重新通过测试才能恢复使用，否则继续延后。
- **容错**：网络超时、HTTP 429/5xx 等探针报错不会把正常账号误判成降智；遇到报错时是 **放行** 还是 **拦截**（临时跳过或延后到下一轮），以及 **重试等待分钟数**，均由用户通过 `onProbeError` 与 `retryAfterMinutes` 自由设置（初始模板为放行 / 5 分钟）；原本就在延后期的账号遇到探针报错则继续保持锁定，直到真正通过测试。

## 工作原理

插件同时利用了 Magpie 的两个扩展入口：

1. **`iqtest.hooks.js`（`magpie.hooks`，运行在 Bun）**
   - 在请求路由前检查哪些账号到期需要检测。
   - 向本机 Magpie 网关发送一条精简的非流式探针请求（带内部标记 `__magpie_iqtest` 与 `Accept-Encoding: identity`）。
   - 用 `lib/methods.js` 判断回答是否降智，把结果持久化到 `state.json`，并把精简快照同步写入 `iqtest.middleware.js` 的受控注释块中（触发 Magpie 约 1 秒内的热重载，且不重启 Bun 宿主、不污染 `plugins.json`）。
2. **`iqtest.middleware.js`（`magpie.middleware`，运行在网关 `moejs`）**
   - 在 `onRequest` 中剥离内部探针标记，防止泄露给上游。
   - 在 `onAccount` 中读取同步后的账号状态，对已延后的账号返回 `{ skip: true }`（不计入冷却惩罚，无缝切换候选账号；若全部账号都被延后，则返回 Magpie 标准的 404 “none of … models is ready”）。
   - 在 `onResponse` 中仅给探针请求附上实际命中的 `account.ref`，正常用户响应完全原样透传。

> 说明：由于 Magpie 自身的 `codex` 直连透传模式（未通过 Magpie 账号池转发）不会执行同步 `middleware`，该场景下只会记录告警，不会按账号隔离。

## 安装

推荐将本仓库推送到 GitHub（或复制到非开发目录），然后通过 Magpie CLI 安装：

```bash
magpie plugin add ./magpie-iqtest
# 或从 GitHub 安装
magpie plugin add github:<owner>/magpie-IQTest
```

> 提示：插件运行时会把状态快照同步写入 `iqtest.middleware.js` 中的 `// __MAGPIE_IQTEST_STATE_BEGIN__` … `// __MAGPIE_IQTEST_STATE_END__` 区域。如果直接把开发仓库路径添加到 Magpie，运行后会改动该文件；建议安装副本或通过 git/npm 安装。

## 界面

在「插件 › 降智检测」看板右上角点击「设置」。修改后点击「保存设置」，等提示已保存，再点「返回看板」查看新配置。也可以从「设置 › 插件」打开同一张表单。

1. **Settings 表单面板**（`magpie.panels`，位于 `Settings › Plugins` 标签页，源码在 `ui/settings.html`）：通过 `magpie.permissions: ["providers:list"]` 读取 Magpie 供应商列表供用户单选目标供应商（≤6 个展示图标按钮，>6 个自动切下拉框），下方「测试模型」下拉框跟随所选供应商联动（并保留「手动输入其他模型」；受 Magpie 面板沙盒 `connect-src 'none'` 限制，面板不能直连网关 `/v1/models`）。
2. **账号状态看板**（`magpie.page` + 本地回环服务 `service.js`，源码在 `page/`）：在侧边栏 Plugins 分组多出「降智检测」页面，会通过 `GET /api/models?provider=<id>` 实时读取网关 `/v1/models` 供用户挑选重测模型，查看每个账号的今日状态、最近回答摘要、下次重测时间，并支持「立即重测」「解除延后」和「清空延后记录」（默认监听 `127.0.0.1:3527`，可通过 `boardPort` 修改，支持桌面端与 `magpie web` 反向代理）。

## 常用配置

通过 `magpie plugin options magpie-iqtest '<json>'` 修改（或直接在 Magpie 的 Plugins 页面编辑）：

```json
{
  "enabled": true,
  "gatewayTimeoutMs": 25000,
  "gatewayUrl": "http://127.0.0.1:3425",
  "gatewayKey": "",
  "schedule": {
    "mode": "daily",
    "timezone": "Asia/Shanghai",
    "intervalMinutes": 1440,
    "deferMinutes": 1440
  },
  "method": "japan-pm",
  "targetKinds": ["codex"],
  "targetProviders": [],
  "targetModels": [],
  "modelPattern": "(?:^|/)(?:gpt|o[134](?:-|$)|chatgpt|codex)",
  "probeModel": "",
  "probeMaxTokens": 512,
  "probeTimeoutMs": 12000,
  "maxProbesPerRequest": 3,
  "discoverNewAccounts": true,
  "onProbeError": "allow",
  "retryAfterMinutes": 5,
  "syncSettleMs": 1100
}
```

### 字段说明

- `schedule.mode`：`"daily"`（默认，按日历天首次调用检测并延后到次日）或 `"interval"`（按分钟间隔检测与延后）。
- `schedule.timezone`：IANA 时区（如 `"Asia/Shanghai"`），留空则跟随系统时区。
- `method`：默认 `"japan-pm"`。也支持自定义方法（配合 `methods` 或 `methodConfig`）：

```json
{
  "method": "my-check",
  "methods": {
    "my-check": {
      "name": "自定义检测",
      "prompt": "不联网的情况下，告诉我……",
      "failPatterns": ["旧答案"],
      "passPatterns": ["新答案"],
      "requirePassPattern": false
    }
  }
}
```

- `gatewayKey`：如果网关开启了自定义访问密钥，在此填写或设置环境变量 `MAGPIE_IQTEST_KEY` / `MAGPIE_KEY`（默认 `"magpie"`）。
- `statePath`：状态文件路径，默认保存在 Magpie 配置目录下（Windows 为 `%APPDATA%\magpie\magpie-iqtest-state.json`，其他系统为 `$XDG_CONFIG_HOME/magpie/magpie-iqtest-state.json` 或 `~/.config/magpie/magpie-iqtest-state.json`）。
- `probeModel`：测试时使用的模型 ID（可自由填写，如 `"gpt-5.4"` 或 `"codex/gpt-5.3-codex"`）；留空则沿用当前请求的模型。
- `targetKinds`：目标账号类型，默认为 `["codex"]`。
- `syncAliases`：降智账号自动在 Magpie 账号列表加别名前缀（默认开启）。
- `aliasPrefix`：别名前缀，默认 `"⚠降智 "`。
- `magpieExe`：magpie CLI 路径（默认取 `MAGPIE_EXE` 或 `PATH` 中的 `magpie`）。
- `accountRefKeyPath`：`account-ref.key` 路径覆盖；默认依次在 statePath 同目录、`$XDG_CONFIG_HOME/magpie`、`~/.config/magpie`（Windows 另加 `%APPDATA%/magpie`）查找。
- `middlewareName`：中间件名覆盖；默认取插件包名 `magpie-iqtest`。以本地路径安装插件时，网关会以路径作为中间件名计算账号 ref，此时请手动填写。
- `boardPort`：账号状态看板的本地监听端口（仅绑定 `127.0.0.1`），默认 `3527`。
- `targetProviders` / `targetModels`：除了默认的 `codex` 订阅账号和 GPT 模型正则外，可按需追加自定义 provider ID 或模型别名/路由组名。
- `onProbeError`：探针出错（超时/429/5xx 或未命中关键词）时对原本正常账号的处理策略，由用户选择：`"allow"`（放行并按间隔重试，初始值）、`"skip"`（拦截，临时跳过该账号并在 `retryAfterMinutes` 后重试）或 `"defer"`（拦截并延后到下一轮）。
- `retryAfterMinutes`：探针出错或未命中关键词后的重试等待时间（分钟，范围 `1–1440`，初始值 `5`）。
- 新账号探针报错且网关没有提供账号标识时，报错策略仅对该测试模型下尚未检测的目标账号生效。选择「延后到下一轮」时，检测周期和重试等待时间均到期后才会再试。
- `gatewayTimeoutMs` 的有效范围为 4500–30000 毫秒，较小的旧配置会自动按 4500 毫秒处理。
- 看板提示同步异常时，请检查检测记录和中间件文件并刷新看板。隔离状态无法读取或同步时，匹配的请求会收到 503。

## 验证

```bash
npm test
```

## 发布到 npm

仓库已配置 GitHub Actions 工作流 [`.github/workflows/publish.yml`](.github/workflows/publish.yml)，支持两种认证方式（任选其一）：

1. **NPM Token**：在 GitHub 仓库 `Settings › Secrets and variables › Actions` 添加 `NPM_TOKEN`（需有 `magpie-iqtest` 发布权限）。
2. **Trusted Publishing（OIDC，免 Token）**：首次发版后，在 npmjs.com 包设置的 Trusted Publisher 里绑定 GitHub 仓库 `InternetBugs/magpie-IQTest` 与工作流 `publish.yml`。

发版步骤：

```bash
# 确保 package.json 的 version 与标签一致，例如 0.1.0
git tag v0.1.0
git push origin v0.1.0
```

推送 `v*` 标签后会自动校验版本号、跑测试、发布到 npm（带 `--provenance`），并创建对应的 GitHub Release。也可以在 GitHub Actions 页面手动触发 `Publish to npm`（默认勾选 `dry_run` 仅演练）。

## 目录结构

- `package.json`：Magpie 插件清单（声明 `main` 看板服务、`magpie.middleware`、`magpie.hooks`、`magpie.panels` 与 `magpie.page`）。
- `service.js`：OpenCode 兼容宿主入口，启动仅监听本机回环的状态看板服务。
- `ui/`：看板引导脚本和共用的降智检测设置表单。
- `page/`：账号状态看板（支持桌面直连和 `magpie web` 代理）。
- `iqtest.middleware.js`：自包含的 `moejs` 网关中间件。
- `iqtest.hooks.js`：Bun 异步请求钩子与探针调度入口。
- `lib/config.js`：选项规范化与目标账号/模型匹配。
- `lib/schedule.js`：按天（支持时区与夏令时）和按间隔调度计算。
- `lib/methods.js`：可扩展检测方法注册表及“日本首相法”判定逻辑。
- `lib/state.js`：持久化状态机、原子写入与中间件快照同步。
- `lib/probe.js`：探针请求构造、多协议响应解析（含 SSE 回退）与网关调用。
- `lib/status-server.js`：状态看板回环 HTTP 接口（校验 `Host`/`Origin`，提供重测与清除延后）。
- `test/`：单元测试、状态服务测试与多账号跨天端到端模拟测试。
