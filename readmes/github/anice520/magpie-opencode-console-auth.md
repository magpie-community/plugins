# OpenCode Console & Go

Sign in to OpenCode Console in a browser and choose the workspace to use in Magpie. This community plugin offers two ways to use that workspace.

| Provider | Models |
| --- | --- |
| `opencode-go-account` | OpenCode Go subscription models |
| `opencode-console-account` | OpenCode Console pay-as-you-go models |

The existing Zen Free plugin uses the public free endpoint. This plugin uses your Console account and its workspace's Go allowance or paid credits. Choose the provider that matches how you want the request billed.

## Install and sign in

In Magpie, add the plugin from **Plugins**, then choose browser sign-in for the provider you want. Verify the device code and select the intended workspace. No API key entry is needed.

```sh
magpie plugin add github:anice520/magpie-opencode-console-auth
magpie plugin login opencode-go-account
magpie quota
```

Use `magpie plugin login opencode-console-account` for pay-as-you-go. Model names start with the provider ID, for example `opencode-go-account/deepseek-v4.1-flash`.

## Model selection and privacy

Magpie lists models for the signed-in account and workspace. The package includes a starter list for use before the first successful refresh. Refresh the model list after a catalog or workspace change. Where supported, the plugin reports the reasoning levels and sampling settings from the model catalog.

Some promotional Go models allow the provider to train or improve models using prompts and replies. Check [OpenCode Go’s data policies](https://opencode.ai/docs/console/go/) for the selected model before sending private code. Free models can have separate usage limits.

## Usage

Magpie's Usage page shows the selected workspace, the Go 5-hour, weekly and monthly windows with their reset times, and any readable Console budgets in USD. Console budgets apply to paid usage, including Go Extra Usage paid from credits. They are displayed for Go without blocking requests that are still covered by the subscription.

The plugin excludes models marked free for this account from the Go quota windows. When available, the Extra Usage row shows whether Go can spend workspace credit after the subscription limit is reached.

The displayed cache write price uses the lowest advertised tier. Longer retention can cost more.

Budget remaining is the amount left under a spending limit. When available, the plugin also displays the workspace prepaid balance and the Go paid period end and confirmed renewal state. The monthly quota reset is independent of the plan renewal date. These optional details use undocumented Console UI endpoints and may be absent if unavailable or unrecognized. Quota and budget reads continue independently. For full plan and billing details, visit [Console billing](https://opencode.ai/docs/console/billing/).

## Credentials and requests

Magpie stores the access and refresh tokens in `plugin-auth.json` and renews them for the selected account through `auth.refresh`. The plugin sends credentials only to `https://opencode.ai`, rejects redirects, and does not read browser cookies.

The package also ships OpenCode 1.x and 2.x entry points. Standalone OpenCode users sign in again after expiry. Sign in again when upgrading an older OpenCode 1.x installation that did not retain the workspace ID. Existing Magpie credentials need no migration.

The plugin uses OpenCode's device authorization with the public `opencode-cli` client ID and sends its own User-Agent. Model discovery reads the public catalog and applies the selected workspace's model settings. An empty settings object leaves the catalog unchanged. Explicitly disabled models stay hidden. An invalid catalog leaves Magpie's previous list in place. Inference uses the protocol declared by the model and preserves conversation IDs. A standalone model test gets its own ID.

When workspace configuration temporarily fails in standalone OpenCode, the provider can filter a fresh public catalog to the model IDs allowed by the last successful configuration for the same credentials and workspace. It uses current catalog details and checks newly listed models once the configuration refresh succeeds. The provider keeps up to eight sets of model IDs in memory for the lifetime of the plugin instance. A workspace 401 or 403 clears saved IDs and publishes an empty list until discovery succeeds again. Invalid responses remain errors.

## Development

```sh
bun test
```

The tests mock OpenCode responses and use synthetic accounts. For upstream changes, see OpenCode's [device authorization](https://github.com/anomalyco/opencode/blob/cbe71595e1f370ff91b3081872b96bbe56519c41/packages/core/src/plugin/provider/opencode.ts), [usage and budget responses](https://github.com/anomalyco/opencode/blob/cbe71595e1f370ff91b3081872b96bbe56519c41/packages/core/src/usage-limits.ts), and [workspace configuration](https://github.com/anomalyco/opencode/blob/cbe71595e1f370ff91b3081872b96bbe56519c41/packages/core/src/config/plugin/provider.ts). The bundled snapshots contain chat model metadata from the public [Go](https://opencode.ai/inference/go/v1/models) and [Console](https://opencode.ai/inference/v1/models) catalogs. The OpenCode icon's MIT notice is in `assets/LICENSE-opencode.txt`.

## 中文

在 Magpie 的「插件」中添加后，从服务商页面选择浏览器登录，核对设备码并选定工作区。使用 Go 订阅选 `opencode-go-account`，使用 Console 充值余额按量付费选 `opencode-console-account`。

插件按当前账号和工作区获取模型，首次刷新成功前使用内置列表。模型目录或工作区设置有变动时，可以手动刷新。插件会在支持的模型上提供相应的推理强度选项和采样设置。

部分 Go 限时免费模型允许服务商将输入和回复用于训练或改进模型。发送私有代码前，请先查阅[所选模型的数据使用政策](https://opencode.ai/docs/console/go/)。免费模型不计入 Go 订阅额度，但可能有独立的使用上限。

缓存写入价格有多档时，单价按最低档估算，较长的缓存保留时间可能产生更高费用。

「用量」页显示 Go 的 5 小时、每周和每月额度及重置时间，以及可读的 Console 预算。预算剩余是还能支出的预算上限。可读取时也显示工作区预付余额、Go 付费周期结束时间、已确认的续费状态和 Extra Usage 开关。月度额度重置时间与续费日期彼此独立。这些可选信息来自未公开文档的 Console 界面接口，不可用或格式不符合预期时会省略，不影响额度和预算读取。

独立运行 OpenCode 时，如果工作区配置暂时读取失败，插件可按同一凭据和工作区上次成功配置允许的模型 ID，过滤最新的公共模型目录。插件仍可读取最新的模型详情，并在配置恢复后检查新增模型。每个插件实例最多在内存中缓存八组模型 ID。工作区返回 401 或 403 时，插件会清除已保存的模型 ID 并显示空列表，直至刷新成功。无效响应仍会报错。
