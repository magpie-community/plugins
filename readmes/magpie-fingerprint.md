<p align="center">
  <img src="page/icon.png" width="96" height="96" alt="magpie-fingerprint">
</p>

# magpie-fingerprint

Magpie 模型指纹检测页面插件，基于开源 [`lmfpd-sdk`](https://github.com/Ikaleio/dubias)（MIT）。在 Magpie 窗口内提供一个独立工作台页面，**直接点选你已接入 Magpie 的提供商与模型**（也支持外部自定义接口）发起多语种数字指纹检测，不拦截任何 Agent 日常请求。

> **免责声明**：检测结果是基于 Dubias 参考库的封闭集合统计排序，不是模型身份的确定性证明。

## 核心功能

- **Magpie 原生双栏模型选择器 + 多账号/多密钥定向检测**：顶部搜索框 + 左侧提供商图标竖栏（全部 / 星标收藏 / 路由组 / 各提供商）+ 右侧分组模型列表（带 `经 magpie` 标签与星标收藏）；当同一提供商下配置了多个账号或密钥时，自动显示账号/密钥选择器（基于 Magpie 原生 `GET /v1/magpie/accounts` 与 `X-Magpie-Account` 定向路由头，绝不读取密钥文件），支持单账号精准定位或多账号/外部多密钥一键顺序批量检测。
- **一键快捷检测**：操作栏自带「标准 3 轮 / 快速 1 轮」和「低思考 / 默认思考」分段切换，按模型声明的 `native_endpoints` 与 `reasoning_levels` 自动适配最优协议与推理强度。
- **5 语种透明挑战**：每次检测随机抽取中 / 英 / 日 / 韩 / 法 5 语种数字挑战，实时展示 3 样本进度、首字节耗时（TTFB）、上游 `response_model`，完成后可展开查看挑战题原文与模型输出的数字序列。
- **参考库**默认允许 SDK 更新本地缓存。关闭「检测前优先联网检查」后，检测只读取指定离线目录或本地缓存。两者都不可用时会提示手动下载或配置目录。离线目录需同时包含 `unified_bank.json` 和 `shared_detector.bin`。
- **检测与告警**区分型号一致、版本差异、同家族异型号、跨家族疑似替换、库外模型、证据不足和非模型输出。定时体检按账号和通知渠道分别去重，版本差异有独立的冷却记录。桌面通知和 Webhook 各自成功后才进入冷却期，失败的渠道在 30 秒后再次检测到同类异常时可重试。未读角标独立更新。
- **定时体检**默认关闭。可设置 0.5 至 720 小时的间隔，按默认路由、全部已启用账号、指定账号或外部多密钥池串行检测。获取账号列表失败时跳过依赖列表的目标，稍后重试。取消未完成的补测不会触发结论告警或推进上次完成时间。

## 批量检测与结果解读

- **粘贴密钥**时每行填写一把密钥，末尾的 `=` 和 `==` 会保留。中间含有等号的自定义密钥可加 `Bearer ` 前缀。使用旧式 `标签=sk-...` 格式需要显式启用标签解析。标签会进入历史与通知，请使用不含敏感信息的别名。
- **批量探测**前先选定用于探测的一行。更换接口的协议、主机或端口后需要重新填写密钥。编辑定时目标时，旧地址的 DPAPI 密文也不会自动带到新地址。
- **采样策略**包括标准 3 轮、快速 1 轮和省额度模式。单轮排名没有校准概率。省额度模式在首轮排名相符且没有模型名或账号路由冲突时结束初筛，否则在首轮样本有效时补至 3 轮。
- **采样状态**可将鼠标移到样本进度卡或挑战详情标题上，立即查看本轮数量、判定原因和评分资格。键盘用户可用 Tab 聚焦状态标签，按 Esc 关闭提示。
- 「采样完成」表示已收齐目标数字，包括 SDK 提前取满并标为 `truncated` 的情况。「有效采样」表示数量未满但 SDK 已接受。「输出受限」表示未能正常完成采样，且服务明确报告生成达到上限。仅凭输出用了 2048 Token 无法判定受限。其他无效样本显示「采样失败」，可查看错误后重测。
- **检测结论**可将鼠标移到结论卡、批量结果、历史或定时体检中的结论标签和百分比上，查看判定依据、声明型号、排名第一的候选、有效样本数和当次门槛。旧记录未保存门槛时会明确标注。也可按 Tab 聚焦，按 Esc 关闭提示。
- **候选排名**中的 `72.2% · 2.333` 表示该候选在参考库内的相对匹配概率为 72.2%，原始排名分数为 2.333。悬停数字可查看说明。库外模型未参与计算，前十名的概率之和可能小于 100%。结论卡只显示第一名的概率，不能据此证明模型身份、推算降级概率或样本通过率。`—` 表示没有可用的校准概率。
- **日期版本**按有效的 `MMDD`、`YYYYMMDD` 或 `YYYY-MM-DD` 后缀识别。声明 `deepseek-v4.1-flash`，若排名首位为同型号的 `-1017` 或 `-1214` 版本，显示「型号一致，识别到日期版本」，不触发异常告警。指定 `-1017` 却匹配 `-1214` 时提示「版本差异」。若只匹配到不带日期的通用型号，则提示证据不足。历史记录保留检测当时的判定。
- **路由提示**与指纹排名分别展示。样本上报的模型名或路由账号不一致时，请按账号复测。定向检测出现账号偏差会保留诊断记录，跳过该账号的结论告警与历史基线更新。
- **历史记录**支持按来源和账号筛选。导出和清空作用于当前结果文件中所有匹配记录，包括列表未显示的记录，不包括轮转归档。删除前会提示范围与条数。临时密钥按批次分隔，跨批次对比请使用定时目标中保存的凭据。
- **立即联网更新**会重新下载完整参考库，加载成功后才替换缓存。失败时会提示当前使用的本地版本。关闭自动检查后，仍可手动执行该操作。

从 v0.5.0 升级时，已有历史和归档不会被自动改写。若曾在批量输入框粘贴带等号的裸密钥，请在分享旧记录前检查标签和别名，避免泄露密钥片段。

## 与 `@magpie-community/page-fingerprint` 的区别

- **外部任意接口直测**：除直接检测已接入 Magpie 的提供商与模型外，支持直接填入任意外部 `baseUrl` / `apiKey` / `model`（OpenAI Chat/Responses、Anthropic Messages、Gemini 全 4 协议 + 自动协议探测），不经 Magpie 网关中转。
- **后台定时体检与桌面告警**支持自定义间隔和异常通知，体检默认关闭。
- **5 语种透明挑战与结果判定**支持逐条查看中/英/日/韩/法挑战原文与输出数字序列，以及各样本上报的模型名称和实际路由。
- **离线参考库回退**可在联网拉取失败时使用本地缓存或自定义离线目录（`unified_bank.json` + `shared_detector.bin`）。

## 平台支持说明

- **Windows**：完整支持全部功能，包括 Windows CurrentUser **DPAPI 加密存储外部 API Key** 与 **Windows 原生 Toast 桌面异常通知**。
- **macOS / Linux** 支持手动检测、定时体检、参考库离线回退与历史对比。外部定时目标通过环境变量（`env`）引用密钥。桌面通知分别调用 `osascript` 和 `notify-send`，需要系统提供对应命令及通知权限。

## 权限、数据流向与安全

- **读取与网络访问清单**：
  - `magpie.permissions: ["providers:list"]`；
  - 本机 Magpie 网关 `http://127.0.0.1:3425/v1/models`、`http://127.0.0.1:3425/v1/magpie/accounts?models=full` 以及发起的检测请求（定向检测单账号时仅向网关同源附带 `X-Magpie-Account` 头；**检测与后台定时体检均会消耗对应提供商/账号额度**）；
  - 本机 Magpie 配置目录中的 `plugin-providers.json`（不含密钥，仅取 `id` / `name` / `icon`）及已安装插件 `package.json` 的 `magpie.icon`，用于在模型选择器中显示提供商图标（**绝不读取 `providers.json` 或任何密钥/账号文件**）；
  - 外部模式下用户主动填写的 `baseUrl` 与 `apiKey`（手动检测仅内存使用不落盘，结果日志与导出经 `stripSecrets` 脱敏）；
  - 允许在线检查时，SDK 可从 `https://lm.ikale.io/data/`（备用 `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`）下载参考库。SDK 可先返回已有缓存并在后台检查更新。离线设置只控制参考库，实际检测仍会请求所选服务。
  - 仅在用户主动点击「检查」按钮时访问 `registry.npmjs.org` 与 `api.github.com` 核对新版本；点击底部 `npm ↗` / `源码 ↗` 时仅允许用系统默认浏览器打开固定的 npm 与 GitHub 仓库地址（严格枚举白名单，不接受任意 URL）。
- **回环服务与端口**：本地工作台仅监听 `127.0.0.1:43881`（可在插件选项 `port` 中修改，若端口被占用会明确报错提示换端口，不会擅自绑定未声明端口），强制校验 `Host`、`Origin`（无通配符 CORS）与随机 `x-fp-token`；壳页跳转前通过 `/api/identity` 核验目标端口身份。
- **独立数据目录**：不与 `@magpie-community/page-fingerprint` 共用目录，数据保存在本包专属的 `magpie-fingerprint/` 目录下（Windows 默认 `%LOCALAPPDATA%\magpie\magpie-fingerprint`，macOS/Linux 默认 `$XDG_CONFIG_HOME/magpie/magpie-fingerprint` 或 `~/.config/magpie/magpie-fingerprint`，包含 `targets.json`、`state.json`、`results.jsonl`）。
- **边界限制**：不注册任何网关 middleware/hooks，不影响正在使用的 Agent；回环工作台仅支持桌面端 / 本机访问。

## 安装

```sh
magpie plugin add magpie-fingerprint
```

安装后在 Magpie 左侧栏打开 **Plugins → 模型指纹检测** 即可使用。

## 测试

维护入口、判定规则和发布前复核步骤见 [开发与运维交接](https://github.com/MyRemme/magpie-fingerprint/blob/v0.5.1/docs/HANDOVER.md)。

```sh
bun install --frozen-lockfile
bun test test/
```

回归测试使用临时数据、模拟模型响应和本地回环服务，无需真实 API Key。Windows 上的 DPAPI 测试需要可用的当前用户配置。GitHub Actions 配置了 Windows、Linux 和 macOS 测试。

---

This Magpie plugin uses [`lmfpd-sdk`](https://github.com/Ikaleio/dubias) for model fingerprinting. It supports direct API testing, scheduled checks, per-account alerts, and local reference banks. Single-sample rankings are uncalibrated. Install with `magpie plugin add magpie-fingerprint`.
