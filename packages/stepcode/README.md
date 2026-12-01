# @magpie-community/opencode-stepcode-auth

把 **StepCode**（阶跃星辰的编程客户端）的 StepFun 账号接入 [magpie](https://usemagpie.ai/) 与 [OpenCode](https://opencode.ai/)：agent 以 `stepcode/<model>` 使用 Step Plan 的模型，额度卡片显示 5 小时窗口、7 天窗口与当月积分；按量付费账号显示余额。

供应商 id 固定为 `stepcode`。

## 安装

```sh
magpie plugin add @magpie-community/opencode-stepcode-auth
magpie plugin login stepcode
```

magpie 窗口里在 Plugins 页安装后点登录即可；OpenCode 在 `opencode.json` 里加 `"plugin": ["@magpie-community/opencode-stepcode-auth"]`，再 `opencode auth login`。

## 登录方式

登录时三选一：

1. **读取本机 StepCode 登录（推荐）**——本机装过 StepCode 并登录过即可，插件读 `~/.stepcode/auth.json` 里的 `step.access`，先用一次只读的用量请求确认这把 key 还可用，可用就直接完成登录，不打开浏览器。国内站的 StepCode 用户没有额外步骤。
2. **浏览器登录**——国内站 `platform.stepfun.com`、国际站 `platform.stepfun.ai` 各一个入口。点一下打开授权页，在浏览器里确认后插件轮询取回 key，流程 10 分钟内有效。协议与 StepCode 自己的 `step login` 相同：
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

登录成功后凭据保存在 magpie 的插件凭据文件里，不上传。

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

目录按账号实时拉取 `GET <base>/models`（读取不计费），只保留 `model_type` 为「大语言模型」或「路由模型」的条目，其余类型（语音、图片等）不列。字段映射：`max_input_tokens` → 上下文，`max_output_tokens` → 输出上限，`enable_reason` → 思考，`enable_vision_input` → 图片输入。

未登录时先用一张固定的启动表（`step-5-preview`、`step-3.7-flash`、`step-3.5-flash-2603`、`step-3.5-flash`），登录后整张表被实时目录替换，因此账号实际能用的模型以服务端返回为准。

## 额度

- **Step Plan**：`GET <base>/usage`。计划名与到期时间来自 `plan`；5 小时与 7 天窗口来自 `quota.windows`，按 `used_percent` 与 `resets_at_ms` 换算；积分桶（订阅积分 + 加油包）按 StepFun 的扣减顺序合成一个 `Credits` 窗口，显示已用 / 总量，并给出最早到期的那部分与到期时间。账号没有生效订阅时卡片写明「账号当前没有生效的 Step Plan 订阅」。
- **按量付费**：`GET <base>/accounts`，卡片显示余额。

额度与用量只读，不产生费用。

## 说明

非官方插件：登录协议与端点取自 StepCode 客户端本身，服务端改动可能让它失效。StepCode 与本插件都会更新，失败时先重新登录一次再看。
