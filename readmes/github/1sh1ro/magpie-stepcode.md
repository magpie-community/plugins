# magpie-stepcode

把 **StepCode**（阶跃星辰的编程客户端）的 StepFun 账号接入 [magpie](https://usemagpie.ai/) 与 [OpenCode](https://opencode.ai/)：agent 以 `stepcode/<model>` 使用 StepCode 能用的模型，包括 `step-5`、`step-5-preview`、`step-3.7-flash` 等活动模型；额度卡片显示活动额度、5 小时窗口、7 天窗口与当月积分，按量付费账号显示余额。

请求带上 StepCode 客户端的标识头 `x-step-client: stepcode-desktop`。StepCode 领取的试用额度只对带这个头的请求放行；不带它，即使账号有额度，Step Plan 端点也返回 `no active step plan subscription`。

供应商 id 固定为 `stepcode`。

## 安装

```sh
magpie plugin add github:1sh1ro/magpie-stepcode
magpie plugin login stepcode
```

magpie 窗口里在 Plugins 页安装后点登录即可；仓库带 `magpie-plugin` 话题，也会出现在 Plugins → Discover → Unofficial。OpenCode 用本地路径加载仓库根目录，或在发布到 npm 之后把包名写进 `opencode.json` 的 `"plugin"`，再 `opencode auth login`。

这个仓库与社区市场的 `@magpie-community/opencode-stepcode-auth` 内容相同，两条安装路径指向同一份实现。两个包同时装上时，magpie 只用一个来服务 `stepcode`，插件行上写明是哪一个在服务、哪一个只是也登录过；账号与凭据是同一份。

## 与 magpie 内置 StepFun 供应商的区别

magpie 自带的 StepFun / StepFun (China) 用粘贴的 key，按量付费或 Step Plan，登录与请求都不经过 StepCode。

- 登录：这里复用 StepCode 桌面端已经登录的账号，或走 StepCode 自己的浏览器 `cli-login`，不用先复制 key。
- 请求：带 `x-step-client: stepcode-desktop`，走 StepCode 客户端通道，活动额度与 `step-5` 这类活动模型只在这条通道放行。
- 模型：内置供应商只看服务端 `/models`；这里再合并 StepCode 客户端的模型表，活动模型也能选。
- 额度：没有订阅时读活动额度（`ListMyCreditGrants`），内置供应商没有这张卡。

同一个账号在内置供应商和本插件同时登录，花的是同一份额度。

## 登录方式

登录时三选一：

1. **读取本机 StepCode 登录（推荐）**——本机装过 StepCode 并登录过即可，插件读 `~/.stepcode/auth.json` 里的 `step.access`，先用一次只读的用量请求确认这把 key 还可用，可用就直接完成登录，不打开浏览器。国内站的 StepCode 用户没有额外步骤。
2. **浏览器登录**——国内站 `platform.stepfun.com`、国际站 `platform.stepfun.ai` 各一个入口。点一下打开授权页，在浏览器里确认后插件轮询取回 key；等待上限 15 分钟，浏览器里点拒绝会立刻结束。协议与 StepCode 自己的 `step login` 相同：
   ```
   建流程  POST <platform>/api/stdhttp/v1/cli-login/init
           Authorization: Bearer <32 字节随机数>
           body: {profile, origin, client: {name:"stepcode", version, platform}}
        → {flow_id, poll_interval_sec, expires_at}
   授权页  GET  <platform>/cli-login-remote?flow_id=<flow_id>
   取凭据  GET  <platform>/api/stdhttp/v1/cli-login/poll/<flow_id>
        → {state: pending | failed | ready}；ready 带 credential.api_key 与 uid
   ```
3. **粘贴 API Key**——点开后直接填 key；插件自动识别国内站 / 国际站与 Step Plan / 按量付费（与本机 StepCode 登录是同一把 key 时沿用它的 profile）。Magpie 只在同一个 key 同时被 Step Plan 与按量付费端点接受时追问一次实际用途；OpenCode 不调用 Magpie 的 `ask` 钩子，所以会按静态问题固定再问一次站点与用途。确认后再保存。

登录成功后凭据保存在 magpie 的插件凭据文件里，不上传。浏览器登录会把查询活动额度用的 StepFun 会话（access / refresh token）一并存在同一份凭据里；本机登录不存，每次从 `~/.stepcode/step-login.json` 重读。

## 站点与端点

| | 国内站 | 国际站 |
| --- | --- | --- |
| 登录 | `platform.stepfun.com` | `platform.stepfun.ai` |
| Step Plan | `api.stepfun.com/step_plan/v1` | `api.stepfun.ai/step_plan/v1` |
| 按量付费 | `api.stepfun.com/v1` | `api.stepfun.ai/v1` |
| 目录 | `…/step_plan/v1/models` | 同左（按用途换前缀） |
| 用量 | `…/step_plan/v1/usage` | 同左 |

两个站点的账号互不相通，国内站的 key 打到国际站会明确返回 `401`。

## 模型

模型列表由两张表合并：

- 服务端实时目录 `GET <base>/models`（读取不计费），只保留 `model_type` 为「大语言模型」或「路由模型」的条目，重名保留第一条。
- StepCode 客户端的模型表（`step-5`、`step-5-preview`、`step-3.7-flash`、`step-router-v1`、`step-gui`、`step-1o-turbo-vision`、`step-3.5-flash-2603`、`step-3.5-flash`）补上目录不列的活动模型；语音模型不在其中，因为它们不是对话模型。

字段映射：`max_input_tokens` → 上下文，`max_output_tokens` → 输出上限，`enable_reason` → 思考，`enable_vision_input` → 图片输入。

## 额度

- **Step Plan**：`GET <base>/usage`。计划名与到期时间来自 `plan`；5 小时与 7 天窗口来自 `quota.windows`，按 `used_percent` 与 `resets_at_ms` 换算；积分桶（订阅积分 + 加油包）按 StepFun 的扣减顺序合成一个 `Credits` 窗口，显示已用 / 总量，并给出最早到期的那部分与到期时间。
- **活动额度**：`/usage` 不反映 StepCode 活动领取的额度，所以每次读额度都会额外调平台 dashboard 的 `ListMyCreditGrants`，会话取自本机 `~/.stepcode/step-login.json`（本机登录）或登录回包里的 `credential.login`（浏览器登录）。有订阅时它作为额外的「活动额度」窗口挂在订阅卡后面，没有订阅时它就是主卡；读不到只少这一张，不影响订阅与余额。卡片显示已用 / 总量与最早到期那一笔的剩余。两边都读不到时才写「账号当前没有生效的 Step Plan 订阅」。

  续期只用于浏览器登录的会话，且只续一次、续完留在内存里复用。本机登录的会话属于 StepCode 桌面端，插件不替它续期，也不动它的 refresh token；会话过期时卡片空着，等 StepCode 自己刷新 `step-login.json`。
- **按量付费**：`GET <base>/accounts`，卡片显示 `¥` / `$` 余额。

额度与用量只读，不产生费用。

## 常见问题

- **点「粘贴 StepFun API Key」后登录框变空或直接消失**：0.1.0 里国内站 Step Plan 的组合会被拼成不存在的 `step_plan_cn`，选完站点与类型后插件抛错，登录框就只剩一条错误条。0.2.0 起按 `profileIdOf` 映射到四个档案名，0.2.2 又修了续期缓存的失效，先 `magpie plugin update` 升到最新版再看。
- **对话报 `no active step plan subscription`**：0.2.0 起每个请求都带 `x-step-client: stepcode-desktop`，StepCode 领取的活动额度与 `step-5` 这类活动模型只认这个头。仍出现这条，说明账号既没有生效的 Step Plan 订阅，也没有可用的活动额度；用 StepCode 桌面端确认一下账号，或换有额度的账号登录。
- **想手动加请求头**：不需要，插件已经自动带 `x-step-client` 与 `x-step-client-version`；magpie 的供应商编辑器目前不提供自定义请求头。
- **对话报 403，响应是一段「请求已被阻断」的网页**：StepFun 的 WAF 对 `User-Agent` 里带 `magpie` 的请求一律返回 403，GET 与 POST 都一样；magpie 的网关默认用 `magpie/<version>` 发上游请求，所以经过网关的对话会被拦，而插件自己发的模型列表请求不带这个 UA，能过。0.2.3 起插件把上游请求的 `User-Agent` 写成 `StepCode/<version>`，与 `x-step-client` 保持一致，对话恢复。WAF 还有内容规则，`../../etc/passwd`、`$(cat /etc/shadow)` 这类片段也会命中，那种请求改 UA 也过不去。

## 风险

这个插件把请求伪装成 StepCode 客户端（`x-step-client: stepcode-desktop` 与 `User-Agent: StepCode/<version>`），用来避开 StepFun 针对 magpie 的 WAF 拦截。StepFun 的服务条款是否允许第三方客户端使用 StepCode 的额度，由使用者自己判断；账号被限制、额度被收回等后果由使用者自行承担。

## 说明

非官方插件：登录协议与端点取自 StepCode 客户端本身，服务端改动可能让它失效。StepCode 与本插件都会更新，失败时先重新登录一次再看。
