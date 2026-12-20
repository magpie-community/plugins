<div align="center">

<img src="assets/branding/loongpass.png" alt="LoongPass" width="80" height="80">

# LoongPass

### 把 AI 账号、免费奖励与积分到期放在一起

[![下载最新版](https://img.shields.io/github/v/release/SailingLoong/LoongPass?label=下载最新版&color=2ea44f&style=for-the-badge)](https://github.com/SailingLoong/LoongPass/releases/latest)

[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg)](https://github.com/SailingLoong/LoongPass/releases)
[![Flutter](https://img.shields.io/badge/built%20with-Flutter-02569b.svg)](https://flutter.dev)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)


[官方网站与下载](https://loongpass.com) · [更新记录](https://github.com/SailingLoong/LoongPass/releases) · [问题反馈](https://github.com/SailingLoong/LoongPass/issues)

</div>

## 它替你做什么

多个 AI 平台、国内与海外版本、不同账号的余额和到期时间，集中放进同一个桌面工作区。

- **多账号授权与恢复**。通过平台官方页面登录，核对账号身份后保存，重启继续使用。
- **免费奖励辅助领取**。检查平台实际开放的签到或活动，记录发送状态和官方回执，保留未知结果以防重复提交。
- **余额与到期查看**。按平台原单位汇总后最多显示两位小数。近 7 天利用率按到期批次的消耗总量除以同批发放总量计算。缺少结算时，有完整发放量和余量的批次会标注「到期前观测」，不计入已确认的到期损失。
- **连续登录**。在「我的应用」选一个应用，完成官方登录后可以直接使用，或点「再登录一个」继续添加。需要时可换应用，最后一次为本次登录的账号开放模型权限或辅助签到。中途取消会保留已经保存的账号。
- **应用和套餐**。在套餐内管理账号。模型详情按应用、地区和套餐显示适用额度；同一用户的模型别名、到期批次与总余额分别核对，共享范围待核实的额度保留原口径。
- **紧凑账号工作区**。支持搜索、筛选、分页、常用账号和平台排序，并提供跨平台总览及活动记录。
- **签名应用更新**。独立设置辅助检查下载与 Beta 更新渠道，按所选渠道获取后续版本。

<img src="docs/images/workspace.png" alt="LoongPass 账号工作区，使用虚构账号与演示数据" width="1024">

界面示意由实际 Flutter 组件渲染，账号与数值均为虚构数据。

在「应用 → 全部账号」可以按手机尾号或邮箱可见部分搜索。登录后，LoongPass 使用该账号的授权核对平台资料，将脱敏手机号和邮箱分别保存在本机。账号昵称旁会列出两者，方便在辅助签到、模型权限和切换确认时辨认身份。已有账号也会在资料更新时补全。点进「账号资料」可查看平台提供的信息。两项都未提供时，可选填本机登录备注。

## 三分钟上手

1. 从官网或 GitHub Release 下载对应系统的安装包。
2. 在侧栏选择平台及地区，点击授权并在官方页面完成登录。
3. 核对身份并保存账号，再查看余额、到期信息与已确认领取记录。
4. 在「辅助签到」核对已授权账号；需要用户验证的活动在该账号详情操作。重启后会恢复已保存账号。

国内版与海外版使用各自的官方授权入口，账号、凭据和领取记录分别保存。奖励开放时间、账号及设备资格、最终发放均以平台官方响应为准。

## 安装

| 系统 | 安装包 | 使用方式 |
| --- | --- | --- |
| macOS 12 及以上 | [Universal ZIP](https://github.com/SailingLoong/LoongPass/releases/latest/download/LoongPass-macOS-universal.zip) | 包含 Apple Silicon 和 Intel 架构，解压后将 LoongPass.app 放入应用程序目录 |
| Windows 10 / 11 x64 | [安装版](https://github.com/SailingLoong/LoongPass/releases/latest/download/LoongPass-Windows-x64-Setup.exe) | 按当前用户安装 |
| Windows x64 | [便携 ZIP](https://github.com/SailingLoong/LoongPass/releases/latest/download/LoongPass-Windows-x64.zip) | 完整解压后运行 LoongPass.exe，保留同目录 DLL 和 data 文件夹 |

每个 Release 附带 `SHA256SUMS` 与 `SOURCE_COMMIT`，用于核对安装包和源码版本。Windows 安装版与便携包共用用户数据目录，应用内更新使用安装程序。

从 1.0.4-beta.76 起，macOS 发布包使用 Developer ID Application 证书签名，并随应用附带 Apple 公证票据。Windows 包尚未配置 Authenticode 发布者签名。应用更新包另有发布密钥签名，由原生更新器验证。实际设备与功能验收范围记录在 [VALIDATION.md](VALIDATION.md)。

## 支持的平台

| 平台 | 授权与账号 | 奖励及积分 |
| --- | --- | --- |
| WorkBuddy | 官方授权、多账号保存，macOS 支持官方客户端账号切换 | 签到、余额及领取记录 |
| MiniMax CN / MiniMax | 国内与海外入口独立 | 签到、余额、奖励批次与到期信息 |
| TRAE CN | 官方设备身份导入与官网授权 | 余额、领取及到期信息 |
| ZCode 智谱 BigModel | 官方授权、多账号和固定设备绑定 | 官方活动发现、领取、余额与到期批次 |
| Loomy（macOS） | 本人手机号短信验证，多账号保存 | 每日赠送池、余额和领取记录，不反复补充已消耗赠送池 |
| Codex（macOS） | 官方授权、多账号保存和本机登录切换，保留原项目、对话与设置 | 不提供签到或积分 |
| Cloudflare Workers AI | 使用 Account ID 和 API Token，核实 Workers Free 后开放模型 | 每日 Neurons 余额和重置时间，官方统计有延迟 |
| 书生·端砚 | 使用端砚科研模型 API Key | 墨点余额请在端砚控制台查看 |

Workers AI 支持 Llama 3.3 70B 文本和 Llama 4 Scout 图文输入。为目标账号单独创建 API Token，授予 Workers AI 读写、Account Settings 读取和 Account Analytics 读取权限。请在控制台核对 Workers 套餐，无法核实免费套餐时仅查看额度。升级为付费套餐前请先停用此账号，避免超额计费。每日额度按 UTC 零点重置，详见 [Workers AI 定价](https://developers.cloudflare.com/workers-ai/platform/pricing/)。

端砚按密钥可用的对话模型和[已验证的渠道清单](https://loongpass.com/catalog/v1/models.json)开放，支持 DeepSeek、GLM、Kimi、Qwen 和书生等模型。各模型按[端砚当前价表](https://discovery.intern-ai.org.cn/api/tokenplan/v1/public/models?page=1&page_size=50)消耗同一账号的墨点，赠送额度也会随调用减少。API Key 无法查询墨点余额。实际测试范围见[端砚跨设备验证](docs/verification/2026-12-14-inkstone.md)。

使用已有端砚 API Key，不读取浏览器登录态，不创建或清理控制台密钥。macOS 也可在应用私有目录的 `ProviderImports` 下放置 `inkstone.key`，目录和文件须仅限本人访问。启动时如尚未保存端砚账号，应用会验证并导入，读回匹配后移除原文件。是否启用本机模型和发布给 Magpie 仍由用户决定。

升级后，已退役应用的登录、奖励记录和模型授权会先备份在本机私有迁移目录，再从在用账号和模型连接中移除。已保留应用的账号和历史调用记录不受影响。

ZCode 授权和请求上下文由原生插件提供。新账号沿用原生设备生成逻辑，重新授权保留已绑定设备；明确换绑时只使用已保存且未占用的设备。个人与团队入口共享同一官方账号的活动领取记录，未知结果不会因换绑或重新添加账号而重置。

TRAE CN 沿用原生插件提供的授权方式和设备身份管理，按授权窗口的提示操作。

Codex 使用已安装官方客户端的登录流程，支持现有文件凭据存储。添加账号不会改变当前登录；切换时正常退出并按需重开官方客户端，延续可核实的本机项目和对话偏好。云端对话、订阅与工作区权限仍属于各自账号。凭据应用与客户端身份核实分别展示，实际验收范围见 [Codex 验证记录](docs/verification/2026-11-07-codex-accounts.md)。

首页「一键辅助签到」显示本次可处理的人数，旁边可选择账号。应用页只处理本应用的候选身份，辅助签到页按应用与搜索范围处理。「全部账号及原因」可找回已保存的账号，在同一行完成官方验证或重新授权。每个辅助签到按钮旁的注意图标支持悬停、键盘聚焦和轻点。账号刷新与辅助签到合计最多同时处理 3 个账号，同一来源最多 2 个，插件声明更低上限时按插件上限执行。按钮数字是待检查的账号数，实际领取结果以平台回执为准。启动、定时检查和账号变更只更新状态；旧版的账号领取开关不再触发提交。结果待核验时保留记录，按官方活动周期和等待时间处理。

## 模型、应用与账号

- 在「应用 → 开放模型」选择这个应用可以提供的模型。国内版和海外版各有一份清单。打开账号的「用于本机模型」后，新旧账号都按所属应用的清单和各自的官方权益提供模型。升级时会清除旧版逐账号选择或暂停的模型。
- 在「模型」按官方模型 ID 发布或停止发布，查看各应用来源、账号覆盖和实际可用状态。平台目录明确列出但当前套餐受限的型号会标注「当前套餐未开放」，仅已获该型号权益的账号可承接请求。在「应用设置」管理 ZCode 额度来源或 WorkBuddy 邀请码。ZCode 账号还可单独限用赠送额度。
- 「调用用量」按所选期间展示实际使用的模型和承接账号，可继续查看单笔请求。无法核实的归因单独列出。改变当前供给权限保留之前的调用记录。

## 应用更新

设置提供两个独立开关。

- **自动检查并预下载更新**。新安装默认开启，已有关闭设置继续保留。检查、下载和准备状态直接显示在页面与侧栏，准备好后点击「重启并更新」即可安装。macOS 也会在退出时安装已准备好的更新。
- **接收 Beta 版更新**。默认关闭。关闭时只接收正式版，开启时也接收测试版。手动检查遵循同一渠道选择。

常规检查和下载不另开更新窗口；安装需要系统授权时仍由操作系统提示。更新按构建号比较版本，并保留本机账号与设置。beta 29 及后续 macOS 版本可通过应用内更新升级。

## 数据与隐私

授权以明文保存在本机应用私有目录。macOS 使用 `~/Library/Application Support/LoongPass`，目录权限 0700、文件权限 0600。Windows 使用 `%APPDATA%\LoongPass`，通过当前用户与 SYSTEM 的私有访问控制保护文件。

保存采用唯一写入者、版本比较、原子替换和读回核对。账号授权发送至对应平台的官方接口。请保管账号目录，提交问题时移除令牌、设备标识及原始认证响应。

积分按官方单位展示。到期明细缺失时显示未知，已发放额度与当前剩余额度分别处理。

最近领取只展示已确认记录，后续领取未确认时保留上次成功。旧记录没有具体时刻时显示时间未知；
领取金额与余额观测分开显示，套餐、附加额度与活动权益按原生数据分别展示，不合并重叠额度。
到期明细展示原生接口可核实的到期时间与剩余量，缺失时显示未知。表格不会因搜索或查看明细而触发签到。

工作区包含总览、账号与积分、模型连接、辅助签到和设置。点开账号或模型会进入主区详情页。返回时可继续查看原来的搜索结果或日历日期。侧栏默认展开当前页面的平台或模型，可以收起、调整平台顺序或隐藏快捷入口。

## Magpie 模型服务

LoongPass 的 Magpie 插件安装、独立发布、账号授权与社区收录说明见
[LoongPass for Magpie](docs/magpie-plugin.md)。可在 Magpie 的手动安装框输入
`github:SailingLoong/LoongPass`，或运行 `magpie plugin add github:SailingLoong/LoongPass`。
插件连接本机 LoongPass；多账号、辅助签到、余额与到期管理、即将过期的适用积分优先使用、
官方 App 账号切换等能力由 LoongPass 提供，各平台支持与验收范围分别说明。

插件授权到 LoongPass 本机服务，使用应用保存的账号与逐账号本地调用授权。
与直接在 Magpie 登录对应平台的插件共用同一官方账号及积分池；安装插件不会增加额度。

LoongPass 使用固定版本的 Magpie 原生插件宿主和完整上游插件包。原生插件负责授权、续期、模型目录和供应方请求；Magpie 负责客户端协议、模型分组、账号选路与推理恢复。

1. 在「应用」添加账号并启用模型调用，在该应用的「开放模型」选择允许的模型，再到「模型」发布给客户端。
2. 展开连接设置，打开本机模型服务并点击「连接 Magpie」。应用通过 Magpie 原生命令安装本地插件、保存逐账号授权并同步模型分组。
3. 在 Magpie 中选择 **loongpass/auto**（原生 ID 为 `group/loongpass-auto`），保持 LoongPass 运行。网关也接受旧的 `loongpass/auto` 请求别名。

升级后，如果 WorkBuddy 的旧对话仍显示 `custom-local:loongpass/auto`，请在 Magpie 同步完成后重启 WorkBuddy，在该对话的模型菜单里重新选择 **loongpass/auto** 路由组。

在「模型 → 全部模型」搜索并发布要使用的型号。升级沿用原来的发布状态。其他应用已发布的同名模型可以使用新增的已授权来源，可在「应用」中单独停用。关闭最后一个适用模型后，Magpie 中的 Auto 路由组也会移除。

生图模型单独发布，不参与聊天 Auto。在「使用模型」复制模型组 ID，带参考图时用 `/v1/images/edits` 提交 `model`、`prompt` 和 `image` 文件。文生图使用 `/v1/images/generations`。实际生图会消耗适用的积分或套餐额度。渠道列出的型号仍可能受账号权限限制。[生图渠道与验证范围](docs/verification/2026-12-20-image-models.md)

决策模型独立发布，不进入聊天 Auto。发布 `intern-decision-4b` 后，在「使用模型」复制模型组 ID，作为 Magpie 的 `/v1/systemone` 或 `/v1/decisions` 请求中的 `model`。

在 Magpie 的「路由」中调整分组顺序，已连接的 LoongPass 每分钟检查一次。默认「模型优先」按这个顺序选择，组内沿用各模型的可用账号和额度排序。「积分到期优先」在相同的模型范围内先选可消费且最早到期的积分，到期相同再按 Magpie 顺序选择。账号没有任何可用候选时，「账号与积分」会标出“无可用模型”。

应用启动、保存账号授权和「刷新账号与额度」会更新账号来源，运行期间每 15 分钟再查一次。客户端在启动和每 6 小时检查官网型号目录，校验签名后更新厂商 ID、渠道别名与端砚已验证的原始型号。应用开放设置与发布选择保存在本机。网络中断时使用最近一次验证成功的目录或内置快照。新型号在「全部模型」可查，勾选发布后才加入 Magpie。渠道调用协议变更仍通过插件和应用更新交付。[官方型号目录](https://loongpass.com/catalog/v1/models.json) · [各应用模型授权与接入范围](docs/verification/2026-12-03-regional-model-connections.md)

新会话优先使用本模型适用剩余额度最早到期的可用账号，到期未知的账号后置。同一会话、同一模型优先复用上次成功账号，账号不可用时由 Magpie 原生选路与恢复接续。已确认失效的授权、耗尽或过期的适用额度会退出可用候选。标准名称来自官方模型 ID，渠道别名保留原始调用 ID。尚未核实的模型保留来源标识，进入 auto 前需要确认其标准名称。

本机服务监听 `127.0.0.1:3426`。Magpie 只保存逐账号的本地调用授权，供应方凭据由 LoongPass 私有目录内的原生宿主独占管理。撤销、删除或重新授权账号后，旧调用授权失效。旧版自定义 LoongPass 来源在新授权确认、备份成功后通过 Magpie 原生命令移除；只识别地址和旧密钥均匹配的来源。

ZCode 的 `-Trial` 模型仅使用 Start Plan 赠送权益；普通模型沿用上游 `freeFirst`，赠送优先，再使用账号已有套餐，不购买套餐或充值。模型调用采用 Magpie 原生恢复，断流恢复可能额外消耗额度；无需设置旧版要求的禁用重试环境变量。未知签到仍保留待核验记录，不盲目再次领取。

来源锁定、维护方法和兼容补丁见 [原生运行时说明](runtime/README.md)。实际验收记录会区分模拟、构建与真实接入，不由模型目录加载成功推断实际调用成功。

DeepSeek Harness 的父子会话可共用这条模型链路。开启 Agent Teams、选择子 agent 模型，以及为独立 Superagent profile 配置模型，见 [Teams / Superagent 接入指南](docs/dsh-multi-agent.md)。

飞书可通过长连接向本机 DSH 派发任务，接收结果与审批。固定版本安装、独立 profile 配置和使用步骤见 [飞书接入指南](docs/dsh-feishu.md)。

## 本机诊断

在「设置 → 运行与数据」打开日志文件夹。macOS 默认位于 `~/Library/Logs/LoongPass/`，Windows 位于 `%LOCALAPPDATA%/LoongPass/Logs/`。每天一个 JSONL 操作文件，记录会话、页面、操作、后台任务起止和 Dart 异常栈。连续悬停、滚动和编辑按交互合并，输入内容、账号标识、剪贴板、请求正文及凭据均不写入。

macOS 下次启动后从系统诊断报告提取本应用的故障线程、栈帧和模块 UUID。存在同一进程、同一启动时间范围的操作时，`crash-*.json` 中的 `lastOperation` 指向日志文件、会话及最后的序号。诊断文件只保留当天和前六个本地日，应用持续运行时跨日清理，退出期间到期的文件在下次启动时清理。

## 从源码构建

使用`pubspec.yaml` 指定的 Flutter 和锁定依赖。macOS 还需 Xcode 与仓库指定的 Rust 工具链，Windows 还需 Visual Studio 2022 的 C++ 桌面开发工具、CMake、Python、NuGet CLI 与 PowerShell 7。

macOS 构建使用稳定 SDK 的独立副本，包含 Flutter 官方的浮层和节点拆分修复。LoongPass 还在向 macOS 提交辅助功能更新时，按字段是否可编辑传递文本框角色。升级 SDK 时，用原生回归检查验证只读、禁用、恢复编辑和浮层切换后，再移除已由上游修复的部分。[Flutter #193372](https://github.com/flutter/flutter/pull/193372) · [Flutter #195829](https://github.com/flutter/flutter/pull/195829) · [Flutter #196761](https://github.com/flutter/flutter/issues/196761)

```bash
sdk_bin=$(python3 tool/macos_flutter.py) && export PATH="$sdk_bin:$PATH"
flutter pub get --enforce-lockfile
xcodebuild -resolvePackageDependencies -project macos/Runner.xcodeproj -scheme Runner -clonedSourcePackagesDirPath build/macos/SourcePackages
python3 tool/check.py
python3 tool/build_macos_release.py
```

对外分发的 macOS ZIP 使用 Developer ID Application 证书签名，再提交 Apple 公证。安装证书及其私钥后，用 `xcrun notarytool store-credentials LoongPass` 在钥匙串保存并验证公证凭据。使用自己的 Apple Developer Team ID 打包。

```bash
python3 tool/notarize_macos.py build/macos/Build/Products/Release/LoongPass.app \
  dist/LoongPass-macOS-universal.zip --team-id "$MACOS_DEVELOPER_TEAM_ID" --keychain-profile LoongPass
```

GitHub Actions 的 `macos-release` 环境只允许 `main` 分支和 `v*` 发布标签。环境变量为 `MACOS_DEVELOPER_TEAM_ID`、`NOTARY_KEY_ID`、`NOTARY_ISSUER_ID`。环境 Secrets 保存 `MACOS_CERTIFICATE_P12_BASE64`、`MACOS_CERTIFICATE_PASSWORD` 和 `NOTARY_KEY_P8_BASE64`，分别对应 Base64 编码的签名身份、导出密码和 Base64 编码的 App Store Connect 团队私钥。

手动从 `main` 运行 Desktop release 并选择 macOS，可以取得已公证的 `LoongPass-macOS-universal` 候选包。签名任务核对同一次构建的提交和归档校验值，使用临时钥匙串签名，公证成功后装订票据，再检查最终 ZIP 的 Gatekeeper 结果和启动窗口。推送发布标签时，Sparkle 对该 ZIP 和更新清单签名。

Windows 构建与打包可在 PowerShell 执行。

```powershell
flutter pub get --enforce-lockfile
$env:WINSPARKLE_SDK = Join-Path $env:LOCALAPPDATA 'LoongPass-build-cache\WinSparkle'
if (!(Test-Path $env:WINSPARKLE_SDK)) {
  .\tool\build_winsparkle.ps1 -Destination $env:WINSPARKLE_SDK
}
flutter build windows --release
.\tool\package_windows.ps1
```

安装程序打包使用 Inno Setup 6。正式发布由 GitHub Actions 构建两个平台，检查通过后生成签名更新清单并发布 Release。

WinSparkle SDK 从固定上游提交构建，通过自定义界面桥接复用其检查、下载、签名校验、跳过版本与安装流程。构建输入和 SDK 文件均核对哈希，缓存只保留最终 SDK，编译中间目录完成后清理。macOS 的原生接口检查也可通过 `SPARKLE_FRAMEWORK_ROOT` 复用已校验的同版本 SDK，路径指向 `Sparkle.framework` 所在目录。

## 开源与致谢

LoongPass 以 MIT 许可公开。账号与活动适配参考 LoongPort、workbuddy-switch 和 zcode-switch，并保留原作者声明。第三方组件的来源和许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
