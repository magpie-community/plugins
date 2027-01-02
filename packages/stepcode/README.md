# @magpie-community/opencode-stepcode-auth

把 **StepCode**（阶跃星辰的编程客户端）的 StepFun 账号接入 [magpie](https://usemagpie.ai/) 与 [OpenCode](https://opencode.ai/)：agent 以 `stepcode/<model>` 使用 StepCode 能用的模型，包括 `step-5`、`step-5-preview`、`step-3.7-flash` 等活动模型；额度卡片显示活动额度、5 小时窗口、7 天窗口与当月积分，按量付费账号显示余额。

请求带上 StepCode 客户端的标识头 `x-step-client: stepcode-desktop`。StepCode 领取的试用额度只对带这个头的请求放行；不带它，即使账号有额度，Step Plan 端点也返回 `no active step plan subscription`。

0.2.3 起请求的 `User-Agent` 也写成 `StepCode/<version>`。StepFun 的 WAF 对 `User-Agent` 里带 `magpie` 的请求一律返回 403（GET 与 POST 都一样），而 magpie 的网关默认用 `magpie/<version>` 发上游请求，不带这层标识的对话请求会被拦在模型前面。

供应商 id 固定为 `stepcode`。

## 安装

```sh
magpie plugin add @magpie-community/opencode-stepcode-auth
magpie plugin login stepcode
```

magpie 窗口里在 Plugins 页安装后点登录即可；OpenCode 在 `opencode.json` 里加 `"plugin": ["@magpie-community/opencode-stepcode-auth"]`，再 `opencode auth login`。

这个包与作者的仓库 [1sh1ro/magpie-stepcode](https://github.com/1sh1ro/magpie-stepcode) 内容相同，两条安装路径指向同一份实现。两个包同时装上时，magpie 只用一个来服务 `stepcode`，插件行上写明是哪一个在服务、哪一个只是也登录过；账号与凭据是同一份。

## 与 magpie 内置 StepFun 供应商的区别

magpie 自带的 StepFun / StepFun (China) 用粘贴的 key，按量付费或 Step Plan，登录与请求都不经过 StepCode。

- 登录：这里复用 StepCode 桌面端已经登录的账号，或走 StepCode 自己的浏览器 `cli-login`，不用先复制 key。
- 请求：带 `x-step-client: stepcode-desktop`，走 StepCode 客户端通道，活动额度与 `step-5` 这类活动模型只在这条通道放行。
- 模型：内置供应商只看服务端 `/models`；这里再合并 StepCode 客户端的模型表，活动模型也能选。
- 额度：没有订阅时读活动额度（`ListMyCreditGrants`），内置供应商没有这张卡。

同一个账号在内置供应商和本插件同时登录，花的是同一份额度。

## 登录方式

登录时四选一：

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
3. **粘贴 API Key**——填站点（国内站 / 国际站）、key 的类型（Step Plan / 按量付费）与 key 本身，插件先用只读请求确认，再保存。
4. **从指定 StepCode 目录登录（多账号）**——填写另一份 StepCode 登录目录，例如 `~/.stepcode-b`。目录里要有 `auth.json`；有 `step-login.json` 时一并读取，活动额度卡片才能显示数字。插件会校验 key，并把该账号的 key、uid 与 Oasis 会话存进它自己的账号凭据，不依赖默认 `~/.stepcode`，适合从另一台 Windows 复制登录后添加第二个账号。

登录成功后凭据保存在 magpie 的插件凭据文件里，不上传。浏览器登录和目录登录会把查询活动额度用的 StepFun 会话（access / refresh token）一并存在该账号的凭据里；本机登录不存，每次从 `~/.stepcode/step-login.json` 重读。

### 多账号示例

把另一台 Windows 上已登录账号的 `.stepcode` 复制到 WSL 的独立目录：

```sh
mkdir -p ~/.stepcode-b
cp /mnt/c/Users/<用户名>/.stepcode/auth.json /mnt/c/Users/<用户名>/.stepcode/step-login.json ~/.stepcode-b/
```

然后在 magpie Plugins → StepCode 选择「从指定 StepCode 目录登录（多账号）」，填 `~/.stepcode-b`。默认的 `~/.stepcode` 账号保持不动；第二个账号会成为独立的 `stepcode#<后缀>` 条目，两张活动额度卡片各读各的会话。目录登录的会话过期时插件会用自己的 refresh token 续期并写回该账号凭据。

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
- **活动额度**：`/usage` 不反映 StepCode 活动领取的额度，所以每次读额度都会额外调平台 dashboard 的 `ListMyCreditGrants`，会话取自本机 `~/.stepcode/step-login.json`（本机登录）或登录回包 / 指定目录里的 `step-login.json`（浏览器登录与目录登录）。有订阅时它作为额外的「活动额度」窗口挂在订阅卡后面，没有订阅时它就是主卡；读不到只少这一张，不影响订阅与余额。卡片显示已用 / 总量与最早到期那一笔的剩余。两边都读不到时才写「账号当前没有生效的 Step Plan 订阅」。

  续期只用于浏览器登录和目录登录的会话，且只续一次、续完留在内存里复用，能写回宿主时也会存回该账号凭据。本机登录的会话属于 StepCode 桌面端，插件不替它续期，也不动它的 refresh token；会话过期时卡片空着，等 StepCode 自己刷新 `step-login.json`。
- **按量付费**：`GET <base>/accounts`，卡片显示 `¥` / `$` 余额。

额度与用量只读，不产生费用。

## 风险

这个插件把请求伪装成 StepCode 客户端（`x-step-client: stepcode-desktop` 与 `User-Agent: StepCode/<version>`），用来避开 StepFun 针对 magpie 的 WAF 拦截。StepFun 的服务条款是否允许第三方客户端使用 StepCode 的额度，由使用者自己判断；账号被限制、额度被收回等后果由使用者自行承担。

## 说明

非官方插件：登录协议与端点取自 StepCode 客户端本身，服务端改动可能让它失效。StepCode 与本插件都会更新，失败时先重新登录一次再看。
