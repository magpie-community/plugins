# magpie-dumate-hardened

百度搭子（DuMate）**Magpie 供应商插件的加固版**，基于 [R227BOUT/magpie-dumate](https://github.com/R227BOUT/magpie-dumate) v0.3.0（MIT）。
目标只有一个：**让插件不再被上游的「用户级限流」反复打穿**。

- provider id 仍是 `dumate`（模型名、路由、账号配置全部沿用原版）
- 版本 `0.3.0-hardened.1`
- 无新增依赖，只用 `node:fs/os/path/crypto`，Node 与 Bun 1.4.5 均验证通过

## 为什么需要它

2026-12-15 用 4 个真实账号、官方客户端同形状请求实测：

| 场景 | 结果 |
|---|---|
| 某账号第 1 次对话 | 200 |
| 同账号紧接着第 2 次 | **429** `user_rate_limit_exceeded`，`guard-retry-after-ms: 3827045`（≈1.06h） |
| 第 1 次后隔 10s / 30s 再发 | 仍 **429** |
| 第 1 次后隔 **90s** 再发 | **两次都 200** |
| 换模型重试（glm-53-flash / kimi-k31） | **照样 429** —— 窗口按账号，不按模型 |

- 429 **只给自定义头** `guard-retry-after-ms`（实测 3.8×10⁶ ~ 5.0×10⁷ ms，≈1h~14h），**没有标准 `retry-after`**
- 宿主只认标准 `retry-after`，拿不到时长 → 十几秒默认短冷却 → 到点再撞 → 「被限流·排在最后」死循环
- 官方客户端自己 50s 才轮询一次限流状态接口，说明服务端预期本客户端**低频**
- `/api/dumate/user/rate_limit/check` 返回的 `modelThrottleInfo.throttled` 是**模型降级**状态，与 user_rate_limit 无关，别当探测器

**结论**：上游给每个 bceAccountId 一个分钟级「交互窗口」，窗口内只容 1 个 agent 回合；一个回合内的多步工具调用要靠 `X-Dumate-Session-Id` + `Baggage` 归并成一次交互。

## 加固内容

1. **账号级串行闸** —— 同一 bceAccountId 同时只允许 1 个在飞请求
2. **窗口令牌桶** —— 默认 90s 放行 1 个新回合（`DUMATE_RATE_WINDOW_MS` 可调）
3. **回合内豁免** —— 同一 agent 回合的多步工具调用共享 `turnKey`，不重复消耗窗口（关键：把「一回合 N 次请求」压回「一次交互」）
4. **冷却透传** —— 429 的 `guard-retry-after-ms` 换算成秒写回标准 `retry-after`，并附 `x-dumate-cooldown-ms`
5. **账号冻结落盘** —— `~/.cache/magpie/dumate-cooldown.json`（0600 原子写），跨进程、跨重启生效；冷却期内请求**本地短路**，不再打上游
6. **官方指纹头** —— 聊天 UA 用 `Go-http-client/1.1 ai-sdk/provider-utils/3.0.20 runtime/bun/1.3.14 DumateApp/1.0.100.585`，补 `X-Dumate-Account-Id` / `X-Appbuilder-Dumate-Account-Id` / `X-Dumate-Prd-Source` / `X-Dumate-Request-Id` / `Baggage` / `Traceparent`
7. `package.json` 的 `magpie.maxConcurrency` 从 4 改成 **1**

代码位置：`rate-guard.mjs`（新增）+ `index.mjs` 的 `auth.loader().fetch()` 内 3 处注入。

## 安装

### 从 GitHub（推荐）

```sh
magpie plugin add github:striver8/magpie-dumate-hardened
```

或在 magpie 的「插件 → 发现 → GitHub」里搜 `magpie-dumate-hardened`。

### 本地目录

把本仓库拷到目标机器 `%USERPROFILE%\.config\magpie\plugins\node_modules\magpie-dumate-hardened\`，
在 `plugins/package.json` 的 dependencies 加 `"magpie-dumate-hardened": "file:./node_modules/magpie-dumate-hardened"`，
在 `plugins.json` 的 plugins 数组加 `{"spec": "magpie-dumate-hardened"}`，重启 magpie。

> ⚠️ provider id 与原版相同（`dumate`），**不要和 `github:R227BOUT/magpie-dumate` 同时装**，会抢同一个 id。

## 登录

与原版一致：桌面端复用（读 `%APPDATA%\qianfan-desktop-app\auth.json`）或浏览器登录后粘贴 Cookie。
不需要安装 DuMate 客户端也能用浏览器登录方式。

## 宿主侧建议

| 字段 | 建议 | 理由 |
|---|---|---|
| `maxConcurrency` | 1 | 一个账号窗口内只容 1 个回合 |
| `pluginConcurrency` | 1 | 同上 |
| `maxSessions` | 1 | 两个会话同聊一个账号 = 秒撞 |
| `autoSwitch` | true | 撞 429 自动换号 |
| `maxAccounts` | 2~4 | 多账号是唯一能提升吞吐的维度 |

插件侧护栏已能拦住超额请求，但宿主并发=1 会让排队发生在插件内，而不是被上游 429。

## 可调环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DUMATE_RATE_WINDOW_MS` | `90000` | 同账号两次「新回合」的最小间隔（实测 30s 不够、90s 稳定） |
| `DUMATE_COOLDOWN_FILE` | `~/.cache/magpie/dumate-cooldown.json` | 账号冻结落盘位置 |

## 排障

- **一直 429 且提示 `account window cooling`**：账号被冻结。删 `~/.cache/magpie/dumate-cooldown.json` 可解冻（上游可能仍在冷却）。
- **想确认是否真被上游限流**：`GET https://console.bce.baidu.com/api/dumate/user/rate_limit/check?clientType=desktop&enableTimer=true`（带 Cookie 与 `X-Dumate-Device-Id`）。注意返回的 `throttled` 是模型降级，不是限流。
- **设备 ID**：`1|windows.<HMAC-SHA256(MachineGuid,"qianfan") 64hex>`，沿用原版逻辑，不伪造。

## 验证记录

- 单元测试：`rate-guard` 的冷却解析/写回/串行闸/窗口/落盘 8 项全绿
- 真实 200 链路：`dumate#jtgn41` 1371ms 正常返回；`dumate#vumswt` 2321ms 正常返回
- 真实 429 链路：写回 `retry-after: 21600`、`x-dumate-cooldown-ms: 21600000`、`X-Magpie-Sign-In: kept`；冷却期内再请求 55ms 本地短路
- 运行时：Node 26 与 Bun 1.4.5（magpie 插件宿主）均加载正常

## 许可

MIT。原版版权归 [R227BOUT](https://github.com/R227BOUT/magpie-dumate)；加固部分同样以 MIT 发布。


## 1.0.102 兼容修复（2026-12-18）

新版百度搭子桌面端 1.0.102 把模型目录迁到了网关的 GET /gateway/apis/v1/models：
旧模型名（deepseek-v41-flash、glm-53、glm-53-flash、deepseek-v4-*）现在会返回 403 model_access_denied，
新目录只有 21 个聊天模型（含默认的 glm-5、dm-auto-model/*、kimi-k3/k31、qwen*/doubao*/ernie* 等）。

本次修复：
- 启动时用桌面端登录态拉取网关 /models（10 分钟缓存），失败回退 opencode.json → snapshot → 内置目录；
- 过滤内部模型（model-*、tmp*-model-text、embedding/reranker/ocr/llm-mock/dumate-image），保留 glm-5 别名；
- 从 was.models 中剔除新版网关已拒绝的旧模型，避免 403 模型复活；
- 聊天请求头同步新版：UA Go-http-client/1.1 ai-sdk/provider-utils/3.0.20 runtime/bun/1.4.5 DumateApp/1.0.102.652，
  补 X-Dumate-Session-Id、Baggage 的 user.id/dumate.device_id，请求体补 extra_parameters.request_source=qianfan-desk；
- console 请求同步 dumate-version 1.0.102 / X-Dumate-Client-Type / X-Dumate-Channel。

