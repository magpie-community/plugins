# ZenMux Builder & PAYG for Magpie

在 Magpie 里使用 ZenMux Builder 订阅和按量付费。Builder 显示 5 小时、7 天用量与重置时间、剩余提前重置次数以及 ZenMux 返回的账号异常，并支持按窗口重置和每日定时的自动额度预热。PAYG 显示美元余额。

## 安装

建议使用 Magpie 0.1.4839 或更新版本。在 Magpie 的 **插件 → 发现** 安装框输入以下地址。

```text
github:Alcatraz-Zhang/magpie-zenmux-platform
```

也可以用命令行安装。

```sh
magpie plugin add github:Alcatraz-Zhang/magpie-zenmux-platform
```

如果使用本地源码，在同一个安装框旁点文件夹按钮，选择含有 `package.json` 的目录。

## 登录

| Magpie 供应商 | 推理 Key | 可选的 Platform Key |
| --- | --- | --- |
| ZenMux Builder Plan | 订阅 Key（提示 `sk-subs-…`） | `sk-mgmt-…`，读取当前套餐、5 小时和 7 天额度、剩余提前重置次数及账号状态 |
| ZenMux PAYG | 按量 Key（提示 `sk-payg-…`） | `sk-mgmt-…`，读取 PAYG 余额 |

至少登录一个推理入口。只用 Builder 时可以跳过 PAYG 登录，只用 PAYG 时可以跳过 Builder 登录。先在 Magpie 输入可选的 Platform Key，再填写推理 Key 并提交。两个字段都使用密码框，登录在 Magpie 内完成。前缀是输入提示，插件依据输入项区分用途，服务端负责认证。每个登录项的 Platform Key 由 Magpie 随该项保存。配额或余额查询失败时，Usage 页面会显示原因。

Builder 的模型列表取 ZenMux 推理目录和实际套餐的交集，包括套餐目录里的限时模型。跳过 Platform Key 时，只展示付费 Builder 套餐共有的模型。套餐目录查询失败时会报告错误。PAYG 使用 ZenMux 的推理模型目录。

如果当前 Magpie 在 PAYG 行显示「套餐」，可以在 **ZenMux PAYG → 编辑 → 高级 → 计费** 选择 **按量付费** 后保存。

## Builder 自动额度预热

插件支持类似 Magpie 内置的自动额度预热：当 Builder 的 5 小时或 7 天滚动窗口重置且尚未启动时，后台会每 5 分钟通过 Platform Key 检查一次额度，并自动发送一条极短请求启动计时。预热请求会通过 Magpie 的用量上报接口记录为 `warmup`，可在请求日志中查看。

- **按窗口重置自动预热**：在 **ZenMux Builder Plan → 编辑 → 插件选项** 中按需开启 **自动预热 7 天窗口** 或 **自动预热 5 小时窗口**（默认关闭，改完即时生效）。
- **每日定时预热 5 小时窗口**：在 **插件 → 已安装 → ZenMux Builder & PAYG → Options** 中配置本机时区的 24 小时制时间点，例如：

```json
{
  "dailyWarmupTimes": ["06:00"]
}
```

配置了 `dailyWarmupTimes` 后，即使未开启「自动预热 5 小时窗口」，也会在设定时间点自动启动空闲的 5 小时窗口（支持多个时间点，电脑休眠错过后 1 小时内唤醒仍会补发）。距离下一个定时点不足 5 小时时，会自动暂缓 5 小时窗口以及同为空闲的 7 天窗口的重置预热，等定时点一并启动。

安全护栏：每个 Builder 账号需配置同一账号的 Builder Key 和 Platform Key，且必须在 Magpie 和 ZenMux 控制台都关闭 Extra Usage。预热状态保存在 Magpie 配置目录的 `zenmux-warmup.json`（不保存明文 Key），重启不会重复预热，失败最多连续重试 3 次，未确认启动时按 15 分钟至 4 小时指数退避。

## Extra Usage 和路由

在 **ZenMux Builder Plan → 编辑 → 插件选项** 里设置 **由 ZenMux 处理 Extra Usage**。请与 [ZenMux 订阅控制台](https://zenmux.ai/platform/subscription) 的 Extra Usage 状态保持一致。Magpie 中的开关只改变本地路由行为。路由组顺序、条件规则、会话设置和用户设置的用量上限仍由 Magpie 执行。

- **开启**时，Magpie 仍能读取额度，Builder 用完额度后仍是可选项。如果 Magpie 选中 Builder，ZenMux 会用同一个 Sub Key 处理超额计费。要在 ZenMux 控制台为 Extra Usage 关联 PAYG Key。
- **关闭**时（默认），Magpie 可根据 Builder 的额度做路由。要用 Magpie 做 PAYG 兜底，请登录两个供应商，创建一个顺序路由组，把 Builder 模型放前面、PAYG 模型放后面，并在客户端选择该路由组。跳过 Platform Key 时，Magpie 无法预知剩余额度，仍可在上游返回额度耗尽错误后尝试下一项。

插件按 ZenMux 目录声明每个模型支持的协议。请求可以经 OpenAI Responses、OpenAI Chat Completions、Anthropic Messages 或 Gemini Vertex 原生转发，流式响应直接传回 Magpie。公开目录临时不可用时，以 OpenAI 兼容模型列表提供 Chat Completions。当前目录针对文本对话模型，带图片输入的对话模型也可列出。

凭证只随对应请求发给 `https://zenmux.ai`。推理、额度和余额使用各自的 API，带凭证的请求禁用 HTTP 重定向。插件没有运行时第三方依赖。可用 Node.js 22 或更新版本运行 `npm test`。

## English

Enter `github:Alcatraz-Zhang/magpie-zenmux-platform` in Magpie → Plugins → Discover. Sign in to **ZenMux Builder Plan** with a subscription key or **ZenMux PAYG** with a pay-as-you-go key. Add an optional Platform Key for quota, resets, account status or balance. Builder uses the intersection of paid plans when the key is omitted. Match the Builder provider’s Extra Usage toggle to the ZenMux console. Turn it on for ZenMux-managed overage using the original subscription key. Turn it off to let a Magpie routing group use Builder quota and fall back to PAYG.

Turn on **Auto warm-up 7-day window** or **Auto warm-up 5-hour window** in the Builder provider's plugin options, and optionally set `"dailyWarmupTimes": ["06:00"]` in **Plugins → Installed → Options** to start idle 5-hour windows at local times of day. Use a matching Platform Key and turn off Extra Usage in both Magpie and ZenMux.

[Magpie plugin documentation](https://usemagpie.ai/docs/plugins) · [ZenMux Platform API](https://zenmux.ai/docs/api/platform/subscription-detail.html) · [ZenMux Extra Usage](https://zenmux.ai/docs/guide/subscription.html#extra-usage-automatic-overage-switching)

The plugin uses Magpie's documented provider hooks. [NieiR/magpie-zenmux](https://github.com/NieiR/magpie-zenmux) and [DylanLIiii/magpie-zenmux](https://github.com/DylanLIiii/magpie-zenmux) were used as references for ZenMux behavior.

The ZenMux icon comes from DylanLIiii’s plugin. Its MIT notice is included in [assets/LICENSE](assets/LICENSE). [Original SVG](https://github.com/DylanLIiii/magpie-zenmux/blob/3c3f017/logo.svg)
