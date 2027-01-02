# @magpie-community/opencode-astudio-auth

把 **AStudio（科大讯飞 Astron Studio）** 的账号额度接入 [magpie](https://usemagpie.ai/) 与 [OpenCode](https://opencode.ai/)：浏览器登录或复用桌面端登录态，直连云端模型网关（OpenAI Responses 协议），agent 以 `astudio/<model>` 使用它的模型；支持每日登录积分自动签到、积分余额与到期时间显示，每个账号各占账号池一格。

> **封号风险提示 / Ban risk:** 已有用户反馈通过第三方客户端/代理使用 AStudio 后账号被封禁（网关返回 `401`：`你的账号因违反平台使用规范已被封禁` / `Your account has been disabled for violating our user policies`）。本插件已在 `package.json`（`magpie.providers.astudio.risk`）声明封号风险，magpie 会在添加与首次登录前提示；请仅使用可承受封禁风险的账号。

## 与 Providers Hub 的 `hub-astudio` 的区别

AStudio 在 registry 里有两个入口，都保留（[#614](https://github.com/magpie-community/plugins/issues/614)）：

| | 本包（`astudio`） | [magpie-providers-hub](https://www.npmjs.com/package/magpie-providers-hub)（`hub-astudio`） |
| --- | --- | --- |
| 登录 | 浏览器登录（推荐，可多账号）、读取本机 AStudio 桌面端的登录态，或粘贴 `modelBearerToken` | 本机打开一个登录页：手机验证码、账号密码或微信扫码（含极验验证），不依赖桌面端 |
| 适合 | 装了桌面端就复用登录态；没装也可以用浏览器登录（可多账号）；两者都不方便时粘贴凭据 | 任何平台，没装桌面端也行 |
| 模型端点 | `…/model-gateway/v1/responses`（OpenAI Responses，与桌面端一致） | `…/model-gateway/v1/chat/completions` |
| 每日积分 | 先读当日获得流水（与网页后台「获得明细」同源）：有当日 GRANT 行即零写；没有才 `POST client-popups/complete` 领取 `DAILY_REWARD_DIALOG` 那一条，再以流水认定 | 调用 `client-popups` 领取每日奖励和新人礼包弹窗 |

两者用同一个 AStudio 账号时，读的是同一个 `points/balance`，模型调用也扣同一份积分：**每日登录积分是一个池子，装两个不会多一份。** 同一账号两边都登录只会重复显示同一笔余额。

English: two entries serve AStudio. This one signs in through a browser
(each account gets its own pool slot), reuses the AStudio desktop's sign-in,
or takes a pasted `modelBearerToken`, and calls the Responses endpoint;
Providers Hub's `hub-astudio` signs in on a local page (SMS code, password
or WeChat QR) and calls chat/completions. On one account both draw on the
same daily points balance.

## 登录什么

三种方式（登录时选一种）：

1. **浏览器登录（推荐，可多账号）**——弹出的浏览器里登录讯飞账号（手机验证码或扫码），插件收割网页会话 Cookie（`ssoSessionId` + `account_id` 必需，`token` 有则一并带上），再调桌面端启动时的同款 `POST auth/bearer-token` 换发模型凭据（JWT，实测 3 年有效；换发后旧 token 仍可用）。不装桌面端也能用。默认在本机为每次登录创建临时浏览器配置目录，登录结束后删除。需要使用外部 Chromium 时，参见下方的 CDP 配置。网页会话 Cookie 过期后积分/签到会提示重新登录（重新走一次浏览器登录即可；模型凭据是 3 年 JWT，聊天不受影响）。Windows 会优先使用系统默认浏览器的注册路径，也会识别 Chrome++ portable 并自动加 `--portable`；也可用 `ASTUDIO_CHROME_PATH` 指到可执行文件。profile 根目录是 `<配置目录>/magpie/astudio-browser-profiles`——Windows 为 `%APPDATA%`、macOS/Linux 为 `~/.config`（`XDG_CONFIG_HOME` 可改），`ASTUDIO_BROWSER_PROFILE` 可整体覆盖；登录收尾即删。
2. **读取 AStudio 桌面端登录态**——本机装有 AStudio 桌面版并登录过即可，插件自动从它的数据目录读出模型凭据与网页会话（积分/签到用），不用填任何东西。没装/没登录时这一步会给出 [AStudio 官网](https://agent.xfyun.cn/) 链接并自动等待：装好登录后自动完成，不用回来点按钮。本机已有数据但读不出来（会话不是有效 JSON、没有凭据、账号被封禁）会直接说明原因，登录/修好后同样自动完成。数据目录按以下顺序查找：
   - `ASTUDIO_HOME`（或 `SYNARA_HOME`）环境变量指定的目录；
   - Windows 注册表 `HKCU\Software\AStudioStorage` 的 `Production/Canary/DevelopmentDataRoot`；
   - 兜底 `~/.acode/acode/`。
   - 目标文件：`<数据根>/userdata/astron-session.json`（其次 `<数据根>/runtime/acode-home/config.toml`，该方式无网页会话，积分/签到不可用）。
3. **粘贴 modelBearerToken**——从 `astron-session.json` 的 `modelBearerToken`（或 `config.toml` 的 `experimental_bearer_token`）复制粘贴；可选填账号面 `accountId` 与网页会话 `token`（两者齐才能用积分/签到，另有 `ssoSessionId`/uid 可选）。可选的「账号 uid」填了什么，账号在 magpie 里就显示成什么；留空则显示账号自己的 uid。

每个 AStudio 账号登录一次即得 magpie 账号池里的一格：签到、用量、模型调用都按账号各算各的，网关在账号间故障切换。同一账号用浏览器登录和桌面端登录会归到同一格（`accountId` 都是 uid）。magpie 将凭据保存在 `plugin-auth.json`（权限 600）中。

**新计费迁移**：桌面端 3.6.0 起，每次换发或刷新模型凭据后都会 `POST …/billing-migration/api/migration/start`（`Authorization: Bearer <模型凭据>`、`Idempotency-Key`、`{"user_id": uid}`），把账号迁到新计费。插件此前照 3.5.5 实现，缺这一步；#990 与 12-10 的报告都是积分页有余额、模型网关却答 429「Astron points exhausted」，与此吻合（未用真实账号证实）。插件在每个凭据第一次用于模型请求前做同一步（每进程一次，uid 取自凭据 JWT），5 秒内尽力而为，失败不挡请求。

### 外部 Chromium 登录与恢复（可选）

仅连接受信任的专用 Chromium。能访问调试端口的人可以控制浏览器并读取会话，请将端口限制在回环地址或受保护的网络内。

在运行 magpie 或 OpenCode 的进程环境中设置 `ASTUDIO_BROWSER_CDP=http://127.0.0.1:9222`，然后选择“浏览器登录”。也可使用 HTTPS、WS 或 WSS 地址，地址中不得包含用户名或密码。建议使用固定的 HTTP(S) 地址，浏览器重启后插件可重新发现 WebSocket 地址。

在外部 Chromium 的新标签页中登录讯飞账号。每个账号使用独立的 `BrowserContext`，插件不读写默认上下文。登录成功后插件关闭标签页并保留该上下文。取消登录或登录失败时，插件删除本次创建的上下文。

Chromium 重启后，下次查询用量或签到时，插件会把该账号已保存的网页会话写入新的独立上下文。只有 `membership/me` 返回的 UID 与保存的账号身份一致，插件才会将新上下文 ID 和会话一起写回。验证或写入失败时，插件删除新上下文，继续使用原会话。移除配置或端点不可用时，CDP 账号也只使用已保存的会话，不会启动本机浏览器。会话过期后需重新登录。模型调用仍使用模型凭据。

### External Chromium sign-in and recovery (optional)

Use a dedicated Chromium instance you trust. Anyone with access to its debugging port can control the browser and read sessions. Keep the port on loopback or a protected network.

Set `ASTUDIO_BROWSER_CDP=http://127.0.0.1:9222` in the environment of magpie or OpenCode. HTTPS, WS and WSS also work. Omit usernames and passwords from the URL. A stable HTTP(S) endpoint lets the plugin discover the new WebSocket address after a restart.

Choose browser sign-in and sign in to iFLYTEK in the new Chromium tab. Each account gets a separate `BrowserContext`. The plugin leaves the default context untouched. It closes the tab on success and discards the new context on cancellation or failure.

After Chromium restarts, the next usage check or daily check-in restores that account’s saved web session in a new context. The plugin saves the context ID and session together only if the UID from `membership/me` matches the saved account. If verification or storage fails, the plugin discards the new context and uses the previous session. If the endpoint is unavailable or unset, CDP accounts keep using the saved session without launching a local browser. Sign in again when the session expires. Model requests still use the model token.

## 模型

供应商 id `astudio`。目录**按账号实时拉取**（`GET /api/v1/model-manager/models`，读取不计费），含思考档位与限免标记。2026-11 实测目录：

| modelId | 名称 | context | 备注 |
| --- | --- | --- | --- |
| `astronclaw-auto` | Auto | 256k | 智能路由 |
| `spark-x2.6` | Spark-X2.6 | 256k | 抢先体验 |
| `spark-x2.6-4b` | Spark-X2.6-Lite | 1M | **限免** |
| `spark-x2.5` | Spark-X2.5 | 256k | |
| `xopglm52` | GLM-5.2 | 1M | |
| `xopdeepseekv4pro0813` | DeepSeek-V4-Pro | 1M | |
| `xopdsv4flash0731in` | DeepSeek-V4-Flash | 1M | |
| `xdeepseek-flash-in` | DeepSeek-V4.1-Flash | 1M | 目录接口未返回，插件内补位 |
| `zhipu/glm-5.4` | GLM-5.4 | 1M（暂定） | 智谱，经 AStudio 网关转发；目录接口未返回，插件内补位 |
| `zhipu/glm-5.3` | GLM-5.3 | 1M（暂定） | 智谱，同上 |
| `zhipu/glm-5.3-flash` | GLM-5.3-Flash | 1M（暂定） | 智谱，同上 |
| `moonshot/kimi-k2.8-preview` | Kimi-K2.8-Preview | 1M（暂定） | 月之暗面，同上 |

思考档位（none / high / max，随模型）映射为 magpie 的推理档位；上游字段变化以实时目录为准。

目录接口会滞后于桌面端自己的目录：网关已经能调、目录还没列出来的模型，由插件内置的补位表（`EXTRA_CATALOG`）补上，当前即 `xdeepseek-flash-in`（2026-11-13 直调 `/model-gateway/v1/responses` 返 200，同刻目录仍只给 7 个），以及带厂商前缀的 4 个第三方 id（2026-12-19 目录只给 6 个、桌面端列 11 个，这 4 个直调网关返 200，none / high / max 三档都收；plugins#2734）。第三方 id 由智谱、月之暗面经 AStudio 网关转发，扣通用积分；它们的窗口（1M）与输出上限（100000）是按同族模型填的暂定值，上游目录给出真值后改。目录一旦列出同名 slug 就改用目录那一行；目录把它标成 `hidden` 或 `supported_in_api: false` 视为下架，补位表不复活它。

## 每日签到（每日登录积分）

AStudio 有「每日登录积分」：账号面 `client-popups/pending` 里的 `DAILY_REWARD_DIALOG` 是**待领取的每日奖励**，桌面端点「知道了」时发 `POST client-popups/complete`，服务端随后记一笔「每日登录赠送」GRANT 流水（体验版 100 分/天，标准版 200，高级/畅享 400；活动期 31 天有效）。

插件为此提供 magpie 的 `auth.checkin`，**先读当日获得流水**（`points/details?direction=CREDIT`，与网页后台「获得明细」同源，时间窗口按北京时间算）：有 `GRANT` 且 reason 为「每日登录赠送」的入账即已发放——此时**零写**，连弹窗都不读。流水为空才去 pending 里精确筛选 `componentType === "DAILY_REWARD_DIALOG"`、`popupId` 为正整数、`instanceKey` 非空的条目，只对这一条 `POST client-popups/complete`（带桌面端 `clientType` / `studioVersion` 身份头；缺 `clientType` 会被服务端以 `11001001` 拒绝），再以流水认定结果：出现 GRANT 行记 `claimed`；流水尚未出现时按 800ms 间隔再读（最多 4 次、约 3.2s，出现即收工），仍未出现就报 `failed`，**不拿余额差或弹窗文案当证据**。没有待领取弹窗则记 `inactive`。下载奖励、新人礼包、引导等非每日奖励弹窗一律不碰。

签到使用已保存的网页会话 Cookie，不启动 AStudio 客户端或本机浏览器，也不发送模型对话。配置了 CDP 的账号会先检查外部 Chromium 中的上下文，必要时恢复会话。签到需要账号带网页会话（浏览器登录与桌面端登录态方式默认有）；会话过期会提示重新登录。

**实测记录（2026-11-09）**：两个 magpie 保存的账号（一个来自桌面端登录态、一个来自浏览器登录）当日 `points/details` 均为空、pending 各有 1 条 `DAILY_REWARD_DIALOG`；只发一次 `client-popups/complete` 后 2 秒内都出现 `GRANT 每日登录赠送 100`（余额 7900→8000、1100→1200），pending 清空。全程未启动 AStudio 客户端、浏览器或模型对话。仅验证了当天单次领取，跨日/重复领取等边界未宣称已验收。

## 用量

有网页会话时显示真实数据：会员档（体验版/标准版/高级版/畅享版）、通用积分余额（含最近到期批次与时间）、星火积分余额与最早到期时间（`runsOutAt` / `runsOut`：60 天流水里未过期批次按到期日聚合，翻页读取，金额按余额封顶）。两个池子分开算：星火积分只圈 `spark-` 开头的星火模型（限免的不算），用光只挡它们；其它模型扣通用积分，照常路由。星火积分 7 天内到期时，签到消息会追加提醒。所有读取均不计费；模型调用本身才消耗账号额度。401/403/登录异常会把账号标记为需要重新登录。

## 协议与上游

- 模型调用：`POST https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1/responses`（OpenAI Responses，`Authorization: Bearer`）——与 AStudio 桌面端写进 acode 内核的 `base_url` / `wire_api` 完全一致。照桌面端 3.7.3 的请求，另带 `clientType` / `studioVersion` 头，请求体带 `user: <uid>`（#2535）。
- 网关以 200 开流、流里报 `no valid authorization: the account lacks an active order, has insufficient quota, or the order is invalid` 时，插件照桌面端的分类回 429 `insufficient_quota`（桌面端提示「当前模型配额已用尽，请切换其他模型继续使用」）：通常是账号对该模型没有有效订单或额度。但如果所有模型（包括限免的 Spark-X2.6-Lite）都这样报，就是这份凭据的问题，用「读取 AStudio 桌面端登录态」重新添加账号即可（#2535 的报告人就是这样调通的），提示里也会这样说。
- 网关把历史里回放的 reasoning 项算进上下文窗口，自己却不要求回放：同一份 4.27 MB 的请求，不带它们是 49 万 token，带着是 118 万，超过 1,048,576 的窗口（2027-01-01 实测，#3076、yetone/magpie#11796）。所以插件转发 `/responses` 时不回放较早步骤的 reasoning 项，只留最后一步的（那一步的工具调用正等着结果）。真超窗时网关只回 `invalid_prompt`（"invalid request"，200 里带着），没有一个长度字样：请求按字节 ÷ 4 估到窗口八成以上时，插件改回 400 `context_length_exceeded`，话里说 `prompt is too long`，magpie 就按超窗处理。只认这句光秃秃的拒绝，`message` 里说了具体毛病（参数、取值）的照旧原文交回；更小的请求也保留原文；网关给的 `X-Should-Retry` 头照带。
- 模型目录：`GET https://astronstudio-api-volces-prod.xf-yun.com/api/v1/model-manager/models`。
- 账号面：`https://agent.xfyun.cn/xingchen-studio/`（`points/balance`、`membership/me`、`membership/plan-config`、`points/summary`、`client-popups/pending`、`client-popups/complete`，Cookie 会话鉴权 + `clientType` / `studioVersion` 身份头）。

## 风险提示

非官方集成，凭据与协议来自桌面客户端逆向，上游随时可能变更；共享登录态的自动化使用可能违反 AStudio 服务条款，账号风险自担。请勿用于批量/滥用场景。

## 安装与开发

```
magpie plugin add @magpie-community/opencode-astudio-auth
magpie plugin login astudio                 # 选「浏览器登录」「读取 AStudio 桌面端登录态」或「粘贴 modelBearerToken」
magpie provider test astudio spark-x2.6-4b  # 限免模型，验收一发
```

测试（零依赖，Node ≥18 或 Bun）：

```
npm test          # = node --test
# 或 bun test
```

设置 `BROWSER_TEST` 为 Chromium 可执行文件路径可运行真实浏览器测试。CDP 测试使用 OpenSSL 生成临时证书，在回环地址提供登录页和账号接口，无需真实账号。
