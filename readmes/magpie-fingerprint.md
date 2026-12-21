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
- **双保险参考库**：优先联网检查 Dubias 最新参考库；断网或拉取失败时自动回退本地缓存或自定义离线目录（`unified_bank.json` + `shared_detector.bin`），不阻断检测。
- **四态比对 + 账号级桌面/Webhook 告警**：精准区分「一致 / 同家族疑似降级 / 跨家族疑似替换 / 库外模型 / 证据不足 / 非模型输出」，检出异常时显示未读红点角标并触发桌面通知与 Webhook 推送（自动标注具体账号/密钥，冷却去重按账号隔离）。
- **后台多账号/多密钥定时体检与历史对比**：默认关闭，按需开启 6h / 12h / 24h 串行体检；支持「默认路由 / 全部已启用账号（自动同步）/ 指定账号」与外部「多密钥池」独立轮询，提供「标准 3 轮 / 省额度自升级（1 轮一致即过，异常补满 3 轮）/ 快速 1 轮」三种采样策略，支持单账号重测与按账号隔离的历史前后对比。

## 与 `@magpie-community/page-fingerprint` 的区别

- **外部任意接口直测**：除直接检测已接入 Magpie 的提供商与模型外，支持直接填入任意外部 `baseUrl` / `apiKey` / `model`（OpenAI Chat/Responses、Anthropic Messages、Gemini 全 4 协议 + 自动协议探测），不经 Magpie 网关中转。
- **后台定时体检与桌面告警**：内置可选的后台串行体检调度（6h / 12h / 24h，默认关闭）与检出异常时的桌面告警（见下方平台说明）。
- **5 语种透明挑战与四态判定**：逐条展开展示中/英/日/韩/法挑战原文与输出数字序列，精细区分「一致 / 同家族疑似降级 / 跨家族疑似替换 / 库外模型 / 证据不足 / 非模型输出」。
- **双保险离线参考库回退**：联网拉取失败时自动无感回退本地缓存或自定义离线目录（`unified_bank.json` + `shared_detector.bin`）。

## 平台支持说明

- **Windows**：完整支持全部功能，包括 Windows CurrentUser **DPAPI 加密存储外部 API Key** 与 **Windows 原生 Toast 桌面异常通知**。
- **macOS / Linux**：支持手动检测、定时体检、参考库离线回退与历史对比；**DPAPI 加密存 Key 与 Toast 桌面通知仅支持 Windows**，macOS / Linux 下外部定时体检目标仅支持**环境变量引用（`env`）**模式。

## 权限、数据流向与安全

- **读取与网络访问清单**：
  - `magpie.permissions: ["providers:list"]`；
  - 本机 Magpie 网关 `http://127.0.0.1:3425/v1/models`、`http://127.0.0.1:3425/v1/magpie/accounts?models=full` 以及发起的检测请求（定向检测单账号时仅向网关同源附带 `X-Magpie-Account` 头；**检测与后台定时体检均会消耗对应提供商/账号额度**）；
  - 本机 Magpie 配置目录中的 `plugin-providers.json`（不含密钥，仅取 `id` / `name` / `icon`）及已安装插件 `package.json` 的 `magpie.icon`，用于在模型选择器中显示提供商图标（**绝不读取 `providers.json` 或任何密钥/账号文件**）；
  - 外部模式下用户主动填写的 `baseUrl` 与 `apiKey`（手动检测仅内存使用不落盘，结果日志与导出经 `stripSecrets` 脱敏）；
  - 默认在每次检测前以 `GET` 从 `https://lm.ikale.io/data/`（备用 `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`）拉取 Dubias 参考库（不携带任何用户数据，可在设置中关闭或改用本地离线目录）；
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

```sh
bun install
bun test test/
```

---

*English summary*: A standalone Magpie plugin page for LLM model fingerprint detection powered by [`lmfpd-sdk`](https://github.com/Ikaleio/dubias). Compared with `@magpie-community/page-fingerprint`, it adds direct testing of user-typed external APIs (OpenAI Chat/Responses, Anthropic Messages, Gemini), optional scheduled background health checks, Windows-only DPAPI key storage and Toast anomaly alerts (macOS and Linux use environment-variable keys), transparent 5-language challenge/number inspection, automatic offline reference-bank fallback, and 4-state verdicts. Install with `magpie plugin add magpie-fingerprint`.
