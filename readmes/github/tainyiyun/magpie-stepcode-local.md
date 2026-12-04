# magpie-stepcode-local

把 **StepFun Step Plan / 按量付费** 接入 [magpie](https://usemagpie.ai/)（也兼容 OpenCode 的 provider 插件接口）。
登录直接读本机 **StepCode** 已保存的 key，或粘贴一把 key；agent 以 `stepcode-local/<model>` 使用。

> 非官方插件，与 StepFun 无关。

## 安装

```sh
magpie plugin add github:tainyiyun/magpie-stepcode-local
magpie plugin login stepcode-local
```

登录时二选一：

1. **读取本机 StepCode 的登录**：读 `~/.stepcode/auth.json` 里的 `step.access` 与 `step.profile`，先用一次只读请求确认这把 key 可用，再保存。不打开浏览器。
2. **粘贴 StepFun API Key**：同时选站点与用途（国内 / 国际 × Step Plan / 按量付费），插件用只读接口确认后才保存。

## 功能

- 模型：实时读 `GET <base>/models`，只保留「大语言模型」「路由模型」，再补上客户端通道才有的模型（`step-5`、`step-5-preview`、`step-3.7-flash`、`step-router-v1` 等），同名取第一条。
- 额度：Step Plan 读 `GET <base>/usage`（5 小时窗口、7 天窗口、积分桶合成的 Credits 窗口、到期时间）；按量付费读 `GET <base>/accounts`（`¥` / `$` 余额）。额度读取只读，不产生费用。
- 失效处理：401 / 403 会标记为需要重新登录（`signIn: "expired"`）。

## 站点与端点

| | 国内站 | 国际站 |
| --- | --- | --- |
| Step Plan | `api.stepfun.com/step_plan/v1` | `api.stepfun.ai/step_plan/v1` |
| 按量付费 | `api.stepfun.com/v1` | `api.stepfun.ai/v1` |

两个站点的账号互不相通。

## 请求头：本插件会标识为 StepCode 桌面端

在作者的机器上实测：同一把 StepCode 保存的 key，走国内 Step Plan 端点时，只有带 `x-step-client: stepcode-desktop` 才能正常对话；不带时返回 `no active step plan subscription`，只改 `User-Agent` 没有用。

所以本插件在所有请求里发送：

```
x-step-client: stepcode-desktop
x-step-client-version: 1.0.1
user-agent: StepCode/1.0.1
```

这等于让请求看起来来自 StepCode 桌面端。请在知情的前提下使用：

- 它只用于你自己账号、你自己本机 StepCode 已保存的 key。
- StepFun 是否允许第三方这样调用，取决于它的服务条款，本插件作者不代表 StepFun 做任何保证；服务端随时可能改变这一行为。
- 如果你不接受这种做法，请不要安装，或改用只发自己客户端名的 key（普通 StepFun API Key）。

## 与现有 StepCode 插件的区别

社区市场里已有 `@magpie-community/opencode-stepcode-auth`（提供者 id `stepcode`）。两者的差别：

| | 本插件 `stepcode-local` | `opencode-stepcode-auth` |
| --- | --- | --- |
| 请求标识 | `x-step-client: stepcode-desktop` 与 `StepCode/<version>` | 同样走 StepCode 自己的客户端通道 |
| 活动额度卡片 | 无（`/usage` 显示的是订阅额度，走活动额度时会显示「没有生效的订阅」，仅供参考） | 有（读取 StepCode 的会话 token） |
| 浏览器登录 | 无 | 有 |
| 读取 `step-login.json` 会话 | 不读 | 读 |

取舍：想要活动额度卡片和浏览器登录，用现有插件；只想要一个更轻量、不碰 StepCode 会话 token 的接入，用本插件。

## 隐私与安全

- key 只在本机读取，只发往 StepFun 自己的 API 域名（`api.stepfun.com` / `api.stepfun.ai`），不上传到其他地方。
- 不读取 `~/.stepcode/step-login.json`。
- 请求使用 `redirect: "error"`，遇到重定向直接报错，避免带着 key 被转走。
- 不在日志、报错里输出 key。

## 已知限制

- 额度卡片可能不准：用 StepCode 活动额度时，`/usage` 会报「账号当前没有生效的 Step Plan 订阅」，但对话本身正常。
- 登录协议、请求头和端点取自实测行为，服务端改动可能让它失效。

## 开发

```sh
node --test index.test.mjs     # 12 个测试，不联网
```

测试辅助函数放在 `export const _internal`，入口文件不导出别的函数，因为 magpie 会把每个导出的函数当作插件调用。

## License

MIT
