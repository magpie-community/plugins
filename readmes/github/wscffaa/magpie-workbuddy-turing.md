<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/hero-light.svg" />
    <img src=".github/assets/hero-light.svg" alt="magpie-workbuddy-turing 图标与标语" width="600" />
  </picture>

  <p><strong>在 macOS、Windows x64（实验性）、Linux、WSL2 和 Docker 上用 Magpie 接入 WorkBuddy 国内版个人账号。</strong>国际版 <code>workbuddy-ai</code>、企业版和 iOA 账号沿用各自的认证方式。</p>

  <p>
    <a href="https://github.com/wscffaa/magpie-workbuddy-turing/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/wscffaa/magpie-workbuddy-turing/ci.yml?style=flat-square&label=CI" alt="CI status" /></a>
    <a href="https://github.com/wscffaa/magpie-workbuddy-turing/releases"><img src="https://img.shields.io/github/v/release/wscffaa/magpie-workbuddy-turing?style=flat-square&color=2563eb" alt="Latest release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/wscffaa/magpie-workbuddy-turing?style=flat-square&color=0f766e" alt="License" /></a>
    <img src="https://img.shields.io/badge/macOS-arm64%20%7C%20x86__64-111827?style=flat-square" alt="macOS supported" />
    <img src="https://img.shields.io/badge/Linux-x86__64%20%7C%20WSL2-1d4ed8?style=flat-square" alt="Linux supported" />
    <a href="#3-windows-x64-实验性支持"><img src="https://img.shields.io/badge/Windows%20x64-experimental-0078d4?style=flat-square" alt="Windows x64 实验性支持" /></a>
    <a href="https://linux.do"><img src="https://img.shields.io/badge/Community-LINUX%20DO-0f172a?style=flat-square" alt="LINUX DO Community" /></a>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Magpie-plugin-6d28d9?style=flat-square" alt="Magpie plugin" />
    <img src="https://img.shields.io/badge/OpenCode-compatible-0284c7?style=flat-square" alt="OpenCode compatible" />
    <img src="https://img.shields.io/badge/WorkBuddy%20CN-X--Device--Token-059669?style=flat-square" alt="WorkBuddy CN" />
    <img src="https://img.shields.io/badge/WorkBuddy%20AI-untouched-475569?style=flat-square" alt="WorkBuddy AI untouched" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square" alt="Node.js 20+" />
  </p>

  <p>
    <a href="#国内版官方限免模型时间表与活动更新说明">限免时间表</a> ·
    <a href="#12-月-25-日腾讯图灵盾风控变动分析">12.25 图灵盾分析</a> ·
    <a href="#快速安装">快速安装</a> ·
    <a href="#agent-skill-与一键发给-ai-安装">Agent Skill</a> ·
    <a href="#这个插件改了什么">改动说明</a> ·
    <a href="#faq">FAQ</a> ·
    <a href="SAFETY.md">安全说明</a> ·
    <a href="SECURITY.md">漏洞反馈</a> ·
    <a href="THIRD_PARTY_NOTICES.md">第三方声明</a> ·
    <a href="CONTRIBUTING.md">参与贡献</a>
    <br />
    <strong>中文</strong> | <a href="README.en.md">English</a>
  </p>
</div>

<a id="workbuddy-cn-limited-time-free-schedule--billing-aliases" name="workbuddy-cn-limited-time-free-schedule--billing-aliases"></a><a id="国内版官方限免模型时间表与活动更新说明" name="国内版官方限免模型时间表与活动更新说明"></a>

## 腾讯 WorkBuddy 国内版新年限免模型接入速览<a id="workbuddy-cn-new-year-free-models-in-magpie" name="workbuddy-cn-new-year-free-models-in-magpie"></a>

腾讯 WorkBuddy 国内版在下表所列时段对 **DeepSeek-V4.1-Flash**、**GLM-5.3-Flash** 和 **Hy4.1-Flash** 提供 0 积分推理。按[安装说明](#install)配置 macOS、Windows x64（实验性）、Linux、WSL2 或 Docker 后，`magpie-workbuddy-turing`（`v0.2.92-turing.6+`）附上官方 SDK 签发的 `X-Device-Token`，可减少因本地缺少设备令牌而产生的失败（本地签发或从挂载文件读取，取不到时拦截请求并返回 `503 turing_token_unavailable`）。这不能保证 WorkBuddy 服务端接受令牌、保持登录或不返回 `401` / `12153`。插件默认将已知的 `-free` / `-paid` 计费别名改回请求的模型 ID（转发前发现换成其他模型则返回 `503 model_swapped`）。

目录费率和上游响应 ID 来自 2026 年 12 月 31 日的国内版 `/v3/config` 快照及聊天响应。当时 Hy4.1-Flash 已开始限免。

| 模型 | Magpie 模型 ID（免费 / 付费） | 目录费率（免费 / 付费） | 上游 `model`（免费 / 付费） | 官方国内版限免时间（UTC+8） |
| --- | --- | ---: | --- | --- |
| **DeepSeek-V4.1-Flash** | `workbuddy/deepseek-v4.1-flash` / `workbuddy/deepseek-v4.1-flash-paid` | 0 / 0.11 | `deepseek-v4.1-flash-free` / `deepseek-v4.1-flash` | **2026-12-31 至 2027-01-14** |
| **GLM-5.3-Flash** | `workbuddy/glm-5.3-flash` / `workbuddy/glm-5.3-flash-paid` | 0 / 0.08 | `glm-5.3-flash-free` / `glm-5.3-flash` | **2026-12-31 至 2027-01-14** |
| **Hy4.1-Flash** | `workbuddy/hy4.1-flash` / `workbuddy/hy4.1-flash-paid` | 0 / 0.03 | `hy4.1-flash-free` / `hy4.1-flash` | **2026-12-31 至 2027-01-31** |

- **交给 AI 安装。**运行 `npx skills add wscffaa/magpie-workbuddy-turing`，或[复制安装指令给 AI](#copy-to-agent)。在官方桌面端退出同一国内版账号。退出 Magpie 后，在插件检出目录运行 `npm run configure-magpie`，设置 `routing: order`、2 个并发会话和至少 30 分钟的额度刷新间隔。
- **活动更新。**腾讯开始、轮换或结束活动，或变更计费 ID 时，在现有发布版本检出目录运行 `git pull --ff-only`，再运行 `bash install.sh`（Windows 用 `.\install.ps1`）同步已验证的映射。
- **扣费和额度。**`-paid` 请求和常规额度模型按目录费率计费。活动适用范围、每日额度和实际扣费以 WorkBuddy 为准。[12 月 31 日活动报道](https://www.ithome.com/1/050/193.htm)、[腾讯混元 Hy4.1 Flash 发布说明](https://developer.cloud.tencent.com/article/2820650?policyId=1004)。

---

## 12 月 25 日腾讯图灵盾风控变动分析<a id="dec-25-tencent-turing-shield-analysis" name="dec-25-tencent-turing-shield-analysis"></a>

从 **2026 年 12 月 25 日**开始，公开社区出现了「签到还能过，但聊天请求报 `401`，随后出现 `12153: refresh token revoked`」的报告。本节记录本仓库的请求形态对照和公开复现，不证明 WorkBuddy 服务端的撤销原因，也不承诺避免掉线。

1. **服务端新增腾讯图灵盾（Turing Shield）`X-Device-Token` 校验：**
   国内版 `WorkBuddy`（`5.13.x`，接口已切到 `www.workbuddy.cn`）内置了原生模块 `native/turing-sdk/build/Release/turing_sdk.node`（内部模块名 `TuringShield`，`turing-sdk-variant.json` 标记为 `"domestic"`）。客户端在发聊天、查额度/签到、拉取 `/v3/config` 模型列表以及语音请求时，都会调用该模块生成一段 `v3:...` 开头的设备 token（约 1,130～1,220 字符，有效期约 5 分钟）放在 `X-Device-Token` 请求头里，同时不再携带旧的机器指纹头。官方 `@magpie-community/opencode-workbuddy-auth` 是纯 JS 插件，没带 `X-Device-Token`，而且多号共用同一个 `machineOf()` 生成的 `X-Machine-ID`。12 月 25 日后这类请求可能出现 `401`，会话是否被撤销由 WorkBuddy 服务端决定，不能从这段对照单独推出撤销原因。
2. **macOS 与 Linux 的底层差异（为什么两边以前都跑不通）：**
   - **macOS：** 图灵盾底层走系统 `NSURLSession` / GCD 发请求，完成回调挂在主线程 `CFRunLoopGetMain()` 上；脱离 Electron 直接用 Node.js 或 Magpie 自带的 Bun（基于 `libuv` `kqueue`）调 `fetchDeviceToken()` 会因为没人推 `CFRunLoop` 而卡满 15 秒超时。本插件在 Mac 上用 `clang` 编译一小段 `CFRunLoopRunInMode` 代码，0.3～0.5 秒即可拿到 token。
   - **Linux（纯服务器 / Docker / WSL2）：** 腾讯官方客户端只编译了 `darwin` 与 `win32-x64` 两套图灵盾二进制（源码写死 `process.platform === 'darwin' || process.platform === 'win32'`），没有发过 Linux ELF 版 `.node`。本插件在 **WSL2** 下自动复用宿主机 Windows 的 `WorkBuddy` 与 `node.exe`；在 **纯无头 Linux `x86_64` 服务器**上则由安装脚本直接向腾讯官方更新接口拉取 `win32-x64` 安装包、校验 SHA-256 后只解出约 2 MB 的 `turing-sdk` 目录（随即删掉安装包），配合官方 Windows 版 `node.exe` 与无界面 `wine64` 在后台生成真实的 `v3:...` 设备 token（已在 Ubuntu 24.04 `x86_64` 实测跑通）。
3. **设备令牌之外还要分别排查并发、限流和宿主问题：**
   - **并发刷新是客户端竞争风险，不是已确认的官方撤销原因：** refresh token 通常按一次性使用处理。同一个账号若同时由 Magpie、官方桌面端、DeepSeek Harness（DSH）或旧版签到插件续期，可能出现竞争请求。遇到明确的 `12153` 撤销文本时，应停止该账号的重复刷新并重新授权，不能据此推断每次服务端撤销都由并发造成。
   - **`429` / `11140` 与登录撤销要分开：** 高频额度读取、单号请求过密或冷却期批量重登可能先触发限流或账号限制。它们需要等待和降速，不能用反复重登来验证，也不能把 `429` 当作 `12153`。
   - **网络、设备信息和宿主责任要分开记录：** 超时、TLS/代理错误、`ECONNRESET`、Docker/WSL2/Wine 进程问题不能直接证明账号被撤销；`turing_token_unavailable` 更接近本地 SDK、挂载文件、权限或宿主运行时未就绪。令牌长度和本地 `test:live` 成功也不能证明服务器会接受令牌。

国内版网关在 OAuth 登录和续期等受保护请求中可能需要设备令牌。插件在本地无法获取令牌时默认停止对应请求，但 WorkBuddy 服务端仍决定令牌有效性和 OAuth 会话状态。

上述公开报告、代码对照和本机记录不足以证明腾讯的撤销原因。跨平台、跨出口和跨部署的结果不一致时，应保留未验证状态。


## 401/12153 处置与恢复核验<a id="401-12153-handling-and-recovery" name="401-12153-handling-and-recovery"></a>

设备令牌缺失、登录态失效、请求限流和宿主网络问题可能表现相似。本插件只能报告本地可见状态，不能判断 WorkBuddy 服务端撤销原因，也不提供腾讯官方支持承诺。

- **续期失败。** HTTP `429`、`5xx` 和网络错误按临时故障处理。其他续期错误中，单独出现 `invalid_grant` 就表示登录失效。`revoked`（如 `refresh token revoked`）需同时伴随错误码 `12153` 或 HTTP `401`。仅有 `12153` 不足以判定撤销。
- **恢复登录。** 确认失效后，停止对该账号的重复刷新和轮换。关闭其他客户端，只在官方 WorkBuddy 客户端或官方登录页重新授权该账号，完成一次低频请求，再运行 `npm run test:live` 核验本地令牌读取状态。`test:live` 不能证明服务器会接受令牌。
- **续期锁暂不可用。** 插件保留登录状态。同一账号仍有效的访问令牌可以继续使用。令牌已过期时，聊天请求会在本地返回 `503 renewal_pending`，请稍后重试。
- **普通 `401`。** 没有明确撤销文本时，先按一次有界刷新和退避处理。不要仅凭 HTTP 状态码把账号标为已撤销，也不要把本地网络错误当成登录失效。
- **`429` / `11140`。** 这是限流或账号限制的独立类别。停止加压和批量重登，等待冷却并降低请求频率。不要用反复登录验证这类错误。
- **网络和宿主问题。** 超时、TLS/代理错误、`ECONNRESET`、Docker/WSL2/Wine 进程错误要检查出口、进程、挂载和权限。`turing_token_unavailable` 通常先检查 SDK、桥接目录和令牌文件是否在宿主环境中就绪。
- **恢复失败时联系官方支持。** 官方单账号重新授权后，如果官方客户端或官方登录页仍持续返回明确撤销文本，通过 WorkBuddy 官方客户端或官网支持入口联系官方支持。不要发送访问令牌、刷新令牌、设备令牌、Cookie、手机号、邮箱、IP 或完整日志。

可用下面的脱敏模板排查。只填类别和时间，不填凭据原文。

```text
时间（含时区）：
WorkBuddy / 插件 / Magpie 版本：
国内版或国际版：
平台与部署：macOS / Windows / Linux / WSL2 / Docker
账号范围：单账号；是否只有一个主动客户端：是 / 否
事件时间线：官方登录完成 → 首个成功请求 → 首次错误
错误类别：HTTP 状态、错误码和是否包含 invalid_grant/revoked
网络与宿主：直连/代理/TUN；容器或 Wine/WSL2；SDK/挂载自检类别
已做恢复：停止重复刷新、官方单账号重新授权、低频恢复请求
结果：恢复 / 仍失败 / 需要联系官方支持
```

<details>
<summary><strong>排查时记录的结果（不作通用结论）</strong></summary>

- **免费个人号去网页后台建 `ck_` / `pt_` API Key：** `www.workbuddy.cn/profile/keys` 只对付费和企业套餐开放，免费个人号创建不了。
- **开着官方桌面端登同一个号“保活”：** 实测不仅保不住，反而因为两边抢刷一次性 refresh token，两边一起掉得更快。
- **直接照搬 Windows 版脚本到 Mac 或 Linux：** Mac 上缺 `CFRunLoop` 会一直 15 秒超时；Linux 上官方根本没发 ELF 版 `.node`，而且 Wine 下直接用管道读 Windows `node.exe` 的 `stdout` 会触发 `libuv` `EBADF`（本插件通过一次性 `0700` 临时文件回传并立即清理绕开了这个问题）。

</details>

---

<table>
  <tr>
    <td width="58%">
      <img src=".github/assets/showcase-magpie-ui.png" alt="Magpie 插件页面状态与 4 个国内号连续 19 小时实测" width="100%" />
    </td>
    <td width="42%">
      <h3>多平台观察记录（macOS &amp; Ubuntu 24.04 x86_64）<a id="verified-on-macos-arm64--ubuntu-2404-x86_64" name="verified-on-macos-arm64--ubuntu-2404-x86_64"></a></h3>
      <p>仓库里不打包任何腾讯客户端二进制文件：macOS 将本机安装的国内版 SDK 复制到桥接目录；纯 Linux <code>x86_64</code> 在本机直接向腾讯官方接口拉取并校验 SHA-256，只保留 2 MB 的 SDK 文件。</p>
      <p><strong>历史观察记录：DSH 接 Magpie 连续跑 19 小时（4 个国内号）：</strong>累计跑完 <strong>10.18 亿（1.02B）Tokens</strong>（缓存命中率 98.5%），<strong>3,314 / 3,334 次 <code>HTTP 200</code></strong>，该轮记录中有 <strong>0 次</strong> <code>401</code> / <code>12153</code> 掉登录。该记录只描述当时的账号、平台和时间窗口，不代表未来或其他部署一定保持登录。</p>
    </td>
  </tr>
</table>

> [!IMPORTANT]
> 本项目（`0.2.92-turing.6`）基于 [`@magpie-community/opencode-workbuddy-auth@0.2.92`](https://github.com/magpie-community/plugins)（MIT）。安装包只包含源码，不包含腾讯客户端二进制文件或账号凭据。

## 这个插件改了什么<a id="what-this-plugin-changes" name="what-this-plugin-changes"></a>

| 改动点 | 具体做法 |
|---|---|
| **支持 macOS + Linux (`x86_64` / WSL2)** | Mac 用 `shim/cfpump.c` 推 `CFRunLoopRunInMode`；WSL2 直连宿主机 Windows SDK；纯 Linux `x86_64` 通过无头 `wine64` + 一次性临时文件回传调用官方 `win32-x64` SDK（Ubuntu 24.04 实测签发 1,130+ 字符 `v3:...` token） |
| **原生 Windows x64（实验性）** | 自动识别本机 WorkBuddy 客户端版本和国内版 SDK，可选编译 Win32 消息泵 `shim/winpump.c` |
| **国内版 5 处请求钩子** | 在 OAuth 登录和续期（`call`）、查额度和签到（`meterAsked`）、`/v3/config`、语音和聊天请求中附加 `X-Device-Token`，并在附加令牌时去掉冲突的 `X-Machine-ID` / `X-Session-ID`。 |
| **国际版保持原样** | 国际版 `workbuddy-ai` 和 API Key 模式直接跳过这段逻辑；如果检测到 SDK 不是 `domestic` 国内版也会直接停用，两边能在同一个插件里一起用 |
| **内存缓存 4 分钟** | 拿到的设备 token 只在内存里缓存 4 分钟（最多不超过 5 分钟，不长期落盘，并发请求只取一次），子进程带超时保护 |
| **跟进官方 `0.2.92`** | 已同步官方 `0.2.92` 对复杂工具参数 `$ref` 递归展开的限流修复，避免畸形工具定义卡住插件进程 |
| **响应模型一致性检查** | 见[限免时间表与计费别名](#workbuddy-cn-limited-time-free-schedule--billing-aliases)。遇到未知的不一致时，转发前返回 `503 model_swapped`，转发中则中止流。将 `allow_free_alias` 设为 `false` 可要求 ID 完全一致。 |
| **不分发闭源二进制** | 仓库只放源码（CI 拦截 `.node` 文件入库）。macOS 和 Windows 复用本机 SDK，WSL2 复用宿主机 SDK，独立 Linux 在本机下载并校验 SDK |

## 工作原理<a id="how-it-works" name="how-it-works"></a>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/arch-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/arch-light.svg" />
    <img src=".github/assets/arch-light.svg" alt="调用流程：Magpie 插件通过独立子进程调用本机官方图灵盾 SDK 签发 X-Device-Token" width="100%" />
  </picture>
</div>

在 Linux 上，WSL2 直接调用宿主机的 Windows SDK，纯 `x86_64` 通过 Wine 调用校验过的 SDK，`arm64` 或容器可以挂载由授权服务提供的设备令牌文件。

<a id="install" name="install"></a>

## 快速安装<a id="quick-start" name="quick-start"></a>

### 1. macOS（`arm64` / `x86_64`）<a id="1-macos-arm64--x86_64" name="1-macos-arm64--x86_64"></a>

前置条件：已安装国内版 `WorkBuddy.app`（默认 `/Applications/WorkBuddy.app`），Node.js `>= 20`，以及 Xcode 命令行工具（`xcode-select --install`）。

```bash
git clone https://github.com/wscffaa/magpie-workbuddy-turing.git
cd magpie-workbuddy-turing
bash install.sh
```

### 2. Linux（WSL2、纯 `x86_64` 和令牌文件）<a id="2-linux-wsl2-standalone-x86_64-and-token-file" name="2-linux-wsl2-standalone-x86_64-and-token-file"></a>

- **WSL2**　先在 Windows 宿主机安装国内版 WorkBuddy 和 `node.exe`。把仓库克隆到 `/mnt/c` 下，再运行 `bash install.sh`。WSL2 会直接调用 Windows SDK，无需 Wine。
- **纯无头 Linux `x86_64`（推荐）**　安装 `wine64` 和 `p7zip-full`，再运行 `bash install.sh`。脚本校验官方安装包与官方 `node.exe` 的 SHA-256，并从安装包提取约 2 MB 的 SDK。子进程通过原子文件回传 SDK 签发的 `v3:...` 令牌。
- **Linux `arm64` 或容器**　在 Magpie 进程的环境中把 `WORKBUDDY_DEVICE_TOKEN_FILE` 指向只读挂载的 SDK 签发令牌文件。支持纯文本 `v3:...` 或 `{"token":"v3:..."}` JSON，整个文件上限为 64 KiB。

纯 Ubuntu 或 Debian `x86_64` 先安装以下依赖。

```bash
sudo apt-get update && sudo apt-get install -y wine64 p7zip-full curl unzip python3
```

```bash
git clone https://github.com/wscffaa/magpie-workbuddy-turing.git
cd magpie-workbuddy-turing
bash install.sh
```

使用令牌文件模式时，先克隆 Provider 仓库，再进入检出目录运行以下命令。请把示例路径换成实际的只读挂载路径。

```bash
export WORKBUDDY_DEVICE_TOKEN_FILE=/run/secrets/workbuddy-device-token
bash install.sh
npm run test:live
```

`install.sh` 会跳过本地 SDK 桥接模块，通过 Magpie CLI 添加 Provider 并运行自检。文件模式自检要求 `v3:...` 令牌至少有 1,000 个字符。请在 Magpie 服务或容器环境中设置同一个变量。如果 Magpie 已在运行，请重启它。

### 3. Windows x64 实验性支持<a id="3-windows-x64-experimental" name="3-windows-x64-experimental"></a>

请先安装国内版 WorkBuddy、独立的 x64 Node.js `>= 20` 和 Magpie CLI。**尚未验证真实 Windows SDK 能否签发设备令牌**。

```powershell
git clone https://github.com/wscffaa/magpie-workbuddy-turing.git
cd magpie-workbuddy-turing
# $env:WORKBUDDY_APP_PATH = 'D:\Apps\WorkBuddy'
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` 安装桥接模块，将插件添加到 Magpie，然后运行本机自检。使用自定义安装路径时，把 `WORKBUDDY_APP_PATH` 设为包含 `resources` 的目录。只安装桥接模块可运行 `npm run setup-shim`。脚本通过目录联接指向 `resources\app.asar.unpacked\native\turing-sdk` 下的原生模块。检测到 MSVC 或 `clang-cl` 时会编译可选的 `winpump.node`，没有编译器时由 Node 子进程直接调用 SDK。

### 所有平台<a id="all-platforms" name="all-platforms"></a>

装好后记得把官方原版插件关掉，免得两个插件抢同一个 `workbuddy` ID：

```bash
magpie plugin off @magpie-community/opencode-workbuddy-auth
```

<a id="copy-to-agent" name="copy-to-agent"></a>

## Agent Skill 与一键发给 AI 安装<a id="agent-skill--copy-to-agent" name="agent-skill--copy-to-agent"></a>

用 Skills CLI 安装[跨平台技能](skills/magpie-workbuddy-turing/SKILL.md)，或在 Claude Code 中添加 marketplace。

```bash
npx skills add wscffaa/magpie-workbuddy-turing
```

```text
/plugin marketplace add wscffaa/magpie-workbuddy-turing
```

在 Claude Code 2.1.275 或更新版本中，也可以一步完成安装。

```text
/plugin install magpie-workbuddy-turing --marketplace wscffaa/magpie-workbuddy-turing
```

也可以把下面的 Copy-to-Agent 提示词发给编码助手，让它按本机平台安装并验证。需要中文回复时，在末尾加上 `请用简体中文报告结果。`。

```text
Install wscffaa/magpie-workbuddy-turing in Magpie. Check the platform, Node.js 20+, and which Magpie instance will be changed.
1. macOS uses WorkBuddy CN in /Applications/WorkBuddy.app and clang. WSL2 uses WorkBuddy CN and node.exe on the Windows host, with the checkout under /mnt/c. Standalone Linux x86_64 uses wine64, 7z, curl, unzip, and python3. Run bash install.sh on these platforms.
2. Native Windows x64 uses WorkBuddy CN and x64 Node.js. Run install.ps1 and report any SDK or junction errors. On Linux arm64 or in a container, point WORKBUDDY_DEVICE_TOKEN_FILE at a read-only mount with an authorized SDK-issued token file of at most 64 KiB, then run bash install.sh from the provider checkout.
3. Disable @magpie-community/opencode-workbuddy-auth and magpie-workbuddy-plus in that Magpie instance. Sign out inside WorkBuddy.app for accounts used in Magpie. Preview with npm run configure-magpie -- --dry-run and apply with npm run configure-magpie after quitting Magpie.
4. Run npm test and npm run test:live. Report the pass status and timings. Keep account and device tokens out of the output.
```

## 日常防掉线设置建议<a id="recommended-magpie-settings" name="recommended-magpie-settings"></a>

在插件检出目录预览改动，退出 Magpie 后应用。

```sh
npm run configure-magpie -- --dry-run
npm run configure-magpie
```

命令将查额度间隔设为至少 30 分钟，并开启国内版签到。国内版按账号顺序路由，并发会话上限为两个。零个或一个账号时限制每分钟四次请求，两个及以上账号时限制每分钟五次。可用 `--profile single` 或 `--profile pool` 手动选档。[配置示例](examples/magpie/README.zh.md)说明了每个参数、可选的国际版回退和本地备份方式。

> [!WARNING]
> 从 Magpie 插件界面安装后仍需可用的桥接模块或设备令牌文件。请在检出目录运行 `npm run setup-shim`（也可运行对应系统的安装脚本），再用 `npm run test:live` 自检。没有可用令牌时，受保护的国内版请求会在发送前停止。聊天和语音返回 `503 turing_token_unavailable`，保留已保存的登录。

- **每个账号只在一个客户端使用。** 在 Magpie 停用 `@magpie-community/opencode-workbuddy-auth` 和 `magpie-workbuddy-plus`。在 `WorkBuddy.app` 内退出 Magpie 正在使用的账号，避免两个客户端同时消耗一次性刷新令牌。
- **macOS。** 安装脚本会把校验过的国内版 SDK（约 2 MB）复制到本地桥接目录。退出账号后可关闭桌面端，以后移除桌面端也不影响桥接模块。
- **长期运行的 Linux 账号池。** Wine 使用虚拟环境的设备指纹，令牌约 1,070 字符。如果有获授权的 Mac 或 Windows 主机能持续更新令牌，可将原生 SDK 签发的令牌（常见约 1,180 字符）通过 `WORKBUDDY_DEVICE_TOKEN_FILE` 只读挂载，使 Linux 重启前后仍由同一环境签发。令牌长度会变化，无法据此判断能否通过服务端校验。

### Docker 持久化部署<a id="docker-persistent-deployment" name="docker-persistent-deployment"></a>

在 `ghcr.io/yetone/magpie` 的插件界面安装后，容器只具备 JavaScript 插件。Wine 和国内版 SDK 需要单独配置。临时安装在容器可写层的依赖会在重建时丢失，即使 OAuth 仍显示已登录，聊天也可能尚未就绪。

- **只读挂载令牌。** 由获授权的 SDK 签发端持续更新文件。将文件所在目录只读挂载到 `/config/` 下，使容器能读到原子替换后的文件。在 Magpie 服务环境中设置 `WORKBUDDY_DEVICE_TOKEN_FILE=/config/workbuddy-runtime/device-token`。官方镜像以非 root 用户（UID `65532`）运行，每次替换后的文件和沿途目录都要允许该用户读取和进入，例如用 GID `65532`、文件权限 `0640` 和目录权限 `0750`。
- **派生 Linux x86_64 镜像。** 将 `wine64` 装入镜像，并用 `WORKBUDDY_TURING_SHIM_DIR=/config/magpie-workbuddy-turing-shim` 指定桥接目录。挂载 `/config` 卷会覆盖镜像同路径的文件。部署时从镜像把桥接文件复制到卷内，或直接在卷内运行安装脚本。

启用聊天路由前，在容器内的插件检出目录用服务的环境变量和挂载运行 `npm run test:live`。

## FAQ

<details>
<summary><strong>环境变量、Linux arm64 文件模式、临时关闭与卸载方法</strong></summary>

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `MAGPIE_WORKBUDDY_DEVICE_TOKEN` | 开启 | 设为 `0` / `false` / `off` 可临时关闭设备令牌注入 |
| `MAGPIE_WORKBUDDY_FAIL_OPEN` | 未设置 | 设为 `1` / `true` / `yes` / `on` 时，获取不到令牌也会发送请求 |
| `WORKBUDDY_APP_PATH` | macOS 为 `/Applications/WorkBuddy.app`，Windows 自动查找 | 国内版 WorkBuddy 安装根目录，例如 `%LOCALAPPDATA%\Programs\WorkBuddy` |
| `WORKBUDDY_TURING_SHIM_DIR` | macOS / Linux 为 `~/.local/share/magpie-workbuddy-turing-shim`，Windows 为 `%LOCALAPPDATA%\magpie-workbuddy-turing-shim` | 安装、运行和卸载时使用的桥接模块专用目录 |
| `WORKBUDDY_DEVICE_TOKEN_FILE` | 未设置 | 运行时优先于所有 SDK 设置。Linux `arm64` 或容器环境下读取外部同步的 token 文件（支持纯文本 `v3:...` 或 `{"token":"v3:..."}` JSON，上限 64 KiB） |
| `WORKBUDDY_WINE_BIN` | 自动查找 | Linux `x86_64` 手动指定 `wine64` 可执行文件路径 |
| `WORKBUDDY_TURING_SDK_DIR` | 自动查找 | 运行时指定 SDK 或桥接目录，优先于 `WORKBUDDY_SDK_PATH`。在 macOS 上，桥接目录需要 `cfpump.node`，直接指定原始 SDK 时需要国内版标记。 |
| `WORKBUDDY_SDK_PATH` | 未设置 | Windows 上直接指定解包后的 `turing-sdk` 目录，优先于默认桥接模块 |
| `WORKBUDDY_NODE_BIN` | 自动查找 | macOS / Windows 手动指定子进程 Node.js 路径 |
| `WORKBUDDY_APP_VERSION` | `5.13.2` | 传给 `sdk.configure()` 的客户端版本号 |

- **会影响国际版 `workbuddy-ai` 吗？** 不会。`site.ai === true` 和 API Key 模式不会进入设备头逻辑，单测里专门校验了请求头不会被改动。
- **哪些 OAuth 请求会携带令牌？** 国内版网关在账号身份明确前处理 `/v2/plugin/auth/state` 和 `/v2/plugin/auth/token`。个人国内版账号在查账号、续期、查用量、拉取模型列表、语音和聊天时使用设备令牌。已知企业账号、企业端点和 iOA 账号沿用各自的认证方式。`/v2/plugin/accounts` 保留原请求头。受保护的请求在缺少可用设备令牌时默认在本地终止。
- **遇到 `token-file-invalid-size`？** 检查挂载的是普通文件，大小介于 1 和 65,536 字节。JSON 封装和空白字符都计入文件大小。
- **如何自定义 Windows 桥接目录？** 将 `WORKBUDDY_TURING_SHIM_DIR` 设为本机专用目录的绝对路径，安装、启动 Magpie 和卸载时保持一致。初次安装请使用空目录，脚本会拒绝覆盖无法识别的非空目录。
- **Windows 上 SDK 的 `variant` 校验失败怎么办？** 检查 SDK 根目录和 `build\Release` 中的 `turing-sdk-variant.json`。每份现有文件都必须是有效的 JSON，且包含 `"variant": "domestic"`。
- **如何卸载桥接模块？** 在项目目录运行 `npm run uninstall-shim`。Windows 通过 PowerShell 只移除已识别的桥接文件和 SDK 目录联接，保留其他文件和 WorkBuddy 安装目录。macOS / Linux 调用 `bash scripts/uninstall-shim.sh` 移除整个桥接目录。
- **跑单元测试（无需安装客户端）：** `npm test`。
- **如何运行本机自检？** 运行 `npm run test:live`。成功时 JSON 包含 `ok`、平台、运行模式、令牌长度、首次获取和缓存命中的耗时。文件模式还报告所读文件的修改时间 `fileMtimeMs`（Unix 毫秒）。可与签发端的写入时间对照检查挂载。令牌有效性和 OAuth 会话状态由 WorkBuddy 服务端判定。

</details>

## 社区与致谢<a id="community--acknowledgments" name="community--acknowledgments"></a>

- 供应商主逻辑与登录状态管理来自 [`@magpie-community/opencode-workbuddy-auth`](https://github.com/magpie-community/plugins)（MIT）。
- 感谢 [LINUX DO](https://linux.do) 社区佬友们关于 `12153` 掉线原因与 Linux 部署需求的讨论和反馈。

<details>
<summary>Star History</summary>

[![Star History Chart](https://api.star-history.com/svg?repos=wscffaa/magpie-workbuddy-turing&type=Date)](https://star-history.com/#wscffaa/magpie-workbuddy-turing&Date)

</details>

## 协议<a id="license" name="license"></a>

MIT — 详见 [LICENSE](LICENSE)、[SAFETY.md](SAFETY.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
