<img align="right" width="108" height="108" src="magpie/boot/icon.svg" alt="Muse 微信桥">

# Muse 微信桥 · 喜鹊插件

在微信里直接和 Muse 聊天。获得授权后，Muse 还能从群聊和私聊里发现与你有关的安排，把重要变化发回你自己的 ClawBot，晚上再给一份日报。

[在喜鹊中安装](https://usemagpie.ai/p/github/pette888/wechat-muse-deployment-guide) · [下载插件包](https://github.com/pette888/wechat-muse-deployment-guide/releases/latest) · [接入说明](docs/magpie.md) · [反馈问题](https://github.com/pette888/wechat-muse-deployment-guide/issues/new)

~~~powershell
magpie plugin add github:pette888/wechat-muse-deployment-guide
~~~

打开喜鹊侧栏的“Muse 微信桥”，就能看本机审阅、脱敏重试、补查进度，以及 Muse 与 Codex 的续问和转达回执。已在用的桥继续运行。侧栏更新不会覆盖已部署的微信桥，后台升级请使用原安装的管理入口。插件只展示状态，首次配对和选择读取范围在安装工具里完成。

**断线后的回复**　新版 Linux 收发桥重新连上 Muse 后，会检查本人收件旁聊，只补发断线期间漏掉的可见文字回复。已发送和发送结果不明的消息都会跳过。首次启用从当前记录开始，历史消息不会补发。已有用户请看[收发桥升级与核对](docs/linux-setup.md#resume)。

## 第一次接入微信

打开插件的“安装与接入”，先检查本机喜鹊线路。也可以把下面这句话发给能操作你电脑的 AI。

~~~text
请按 https://github.com/pette888/wechat-muse-deployment-guide 根目录的 AGENTS.md 帮我部署。复用已有配置，微信自动分析只用喜鹊本机脱敏，自动补齐依赖，需要我扫码或授权时提示我，完成后继续。
~~~

[给 AI 的部署说明](AGENTS.md) · [下载完整项目 ZIP](https://github.com/pette888/wechat-muse-deployment-guide/archive/refs/heads/main.zip) · [测试与隐私](docs/verification.md) · [手动部署](docs/manual.md) · [故障恢复](docs/troubleshooting.md)

<a name="start"></a>

## 不用 AI 也能启动

在 Windows 上把 ZIP 解压到独立目录。需要自动分析时，先按[接入说明](docs/magpie.md#route)准备喜鹊本机线路，再双击根目录的 `Install.cmd`。使用普通用户权限。中断后从同一个入口继续，程序会核对已有配置。请保留原版本和运行目录。系统拦截脚本时，请先核实来源与本机策略，详见[启动说明](AGENTS.md#start)。

| 你想怎么用 | 需要什么 | 电脑关机后 |
|---|---|---|
| 只在微信和 Muse 聊天 | 本人微信、可用的 ClawBot 和 Muse 账号，以及一台 Linux 主机。已有收发配对可复用。[免费主机开通示例](#free-linux) | Linux 端持续在线时仍可收发 |
| 从授权聊天中发现重要事项 | 除收发桥外，还需要 Windows 微信、Alpha 和喜鹊本机脱敏 | 本机分析暂停，恢复后按授权补查 |
| 新装每 90 分钟补查、每晚 21 点汇总 | 让 Muse 的周期任务访问受限交换目录，并投递到本人收发旁聊 | 依赖本机数据的任务需要电脑在线 |

程序可准备独立 Python、Alpha 安装包、SDK 依赖、蓝牙工具、Linux 收发桥、托盘和登录任务。选择自己的 Linux 主机后，程序使用 Windows OpenSSH 公钥登录。无需开放桥接服务端口。它不会替你购买服务器或创建账号。

首次配对要用手机 Muse 确认设备、微信扫码。蓝牙驱动切换和恢复需本人核准。首次分析配对适配 Windows x64 和单个 `8087:0033` 蓝牙控制器。只需双向聊天时可[仅安装收发桥](AGENTS.md#start)。

<a name="free-linux"></a>

## 我用的免费 Linux 主机

我的微信收发桥运行在 Altare 的 Ubuntu 24.04 沙盒里。第一个团队自带 [Always Free 免费额度](https://altare.gg/en/help/getting-started/free-package)，我没绑卡，也没付服务器费。已有可用的 Linux 主机可以直接复用。

1. 在 [Altare 控制台](https://console.altare.gg/) 用邮箱注册，按提示完成验证。在账号设置的 `Connected accounts` 里[关联 Matador](https://altare.gg/en/help/getting-started/link-discord-account)，才能启动和管理应用。绑定后无法自行解绑，请先核对账号。
2. 在团队设置的 `SSH keys` 里添加 [SSH 公钥](docs/manual.md#migrate)，私钥留在自己的电脑上。
3. 在 `Apps` 里选 `New app`，再从 `Software` 进入 [Sandboxes](https://docs.altare.gg/sandboxes)。选择 Ubuntu 24.04、当前有空位的免费区域和密钥登录，在团队免费额度内分配资源并启动。
4. 从沙盒概览页的 SSH 命令里找到用户名、主机名和端口。核对主机指纹后，在本机安装器里填写连接信息。

我后来换机房用过 2 个 [bolts](https://docs.altare.gg/platform/bolts)，这种积分可以每天签到领取。首次开通无需购买积分。可用区域和额度以控制台为准，沙盒重启后记得[检查收发桥是否在运行](docs/manual.md#switch)。

<a name="design"></a>

## 一条改期通知怎么到微信

> **虚构群消息**　明天早上 9 点在 1203 教室开会，邮件里有参会人名单。
>
> **后来更正**　改到 10 点，教室也换成了 1302。
>
> **希望收到的提醒**　明早会议改到 10 点，在 1302 教室。

Windows 桥作为本机 Agent 把正文交给喜鹊。喜鹊按本机规则脱敏，结果通过专用本机线路回到桥。桥通过原有 Muse SDK 提供给分析旁聊。

![微信消息经喜鹊本机脱敏后交给 Muse 审阅和提醒](docs/v14-flow.svg)

1. **Alpha 提供数据。** 按所选范围订阅新消息和撤回，保留断线补查。可授权所有普通会话和后续新增会话。排除本人的自聊和 ClawBot 回流会话。普通会话中，能确认是你发出的回复只用作上下文，不能单独触发提醒。
2. **喜鹊在本机脱敏。** 自动审阅只有[这一条线路](docs/magpie.md#route)。脱敏未启用、配置异常或网关断开时，相关消息在本机等待重试。没有命中规则的文字会保留。
3. **先合并普通群聊，再交给 Muse。** 群里安静 1 分钟、最早一条等了 3 分钟或批次满时提交，私聊和可识别的点名优先。 独立分析旁聊判断事项与你的关系，遇到改期、取消或撤回时重新核对。Windows 桥在投递前复查来源和收件人，已经发出的微信无法自动收回。
4. **ClawBot 只向绑定本人提醒。** 有效的新事项立即交给收发专用旁聊。定时任务只补交确认还没交给 Muse 的事项。已提交或回执不明的记录不盲目重发。同一批里的重复标题和相同摘要会合并。日报仍可汇总已经提醒过、当天仍有效的事项。

**日报怎样区分你和群友？** 重要候选排在前面，接着是你本人发出的消息。别人的发言可以帮助理解通知，不能当作你的经历和偏好。记忆整理需本人单独同意。[查看来源与记忆规则](docs/muse-tasks.md#owner)

**遇到短时掉线怎么办？** 当 Alpha 仍在线、授权和绑定一致、Muse 正在重连时，定时补查和日报的首次读取默认最多等待 25 秒。到时仍无法读取，就保留原游标，等恢复后补查。读取失败的时段仍需核对。

![本人微信和 Muse 收发专用会话之间经 Linux 桥双向收发](docs/bridge-flow.svg)

**隐私边界**　自动分析的脱敏片段和必要上下文会进入 Muse 云端。直接和 ClawBot 的聊天经过自己的 Linux 服务器与 Muse，另走收发通道。手动查询与本机历史可能包含原文。仓库只提供源码、工具、文档和虚构样本，不含个人微信库、账号、私钥、配对或真实运行日志。

**可选的多轮讨论**　你可以在 Muse 里说“找 Codex 商量一下这个方案”。[绑定专用旁聊](local-bridge/ruri-link/README.md)后，Muse 可以就同一问题追问，讨论结束再把结论带回原私聊。已送达的结论不会重复转达。只有本人要求分工时才使用子代理。讨论不执行电脑操作，也不代发微信。

已有收件服务的电脑沿用原入口。公开包可手动查一次，也可在前台订阅消息。只安装侧栏不会启动收件、创建任务或消耗模型额度。

<a name="verify"></a>

## 实际测到了什么

| 验证 | 结果 |
|---|---|
| 本次公开版回归 | 检查喜鹊调用、待审重试、绑定、回流、撤回、补查、插件和安装恢复。[测试范围与结果](docs/verification.md) |
| 真实重要消息 | 一条自然发生的事项从微信来源到本人电脑微信实收约 **28 秒**，只收到一次，下一轮补查没有再次领取 |
| 主动提醒 | 一次虚构提醒从交给 Muse 到电脑微信实收约 **8 秒** |
| 喜鹊本机测试 | 隔离网关在全局脱敏开启和关闭时，均能为固定开启脱敏的微信桥遮盖虚构邮箱、保留教室号。另一个客户端按全局开关处理 |

微信实收时间来自此前的 V14 运行记录。本次没有重做全新配对、整机重启或真实微信投递测试。[查看测试方法和已知问题](docs/verification.md)

<a name="alerts"></a>

## 安装后看这里

- **任务和微信实收**　[配置补查与 21 点日报](docs/muse-tasks.md) · [双向聊天与实际送达](docs/manual.md#verify) · [能聊天却没收到日报](docs/manual.md#alerts)
- **分步操作**　[Windows 分析端](docs/windows-setup.md) · [Linux 收发端](docs/linux-setup.md) · [蓝牙配对](docs/ble-setup.md) · [Alpha](docs/alpha-setup.md) · [喜鹊本机线路](docs/magpie.md#route)
- **开发与维护**　[完整本机源码](local-bridge/README.md) · [运行手册](local-bridge/V13.md) · [脱敏验证](docs/verification.md) · [消息链路与时延](docs/architecture.md) · [项目展示](docs/showcase.md)

<a name="pair"></a><a name="migrate"></a><a name="subscribe"></a><a name="switch"></a>

原指南的分步操作已移到手册，保留[设备配对](docs/manual.md#pair)、[凭据迁移](docs/manual.md#migrate)、[旁聊订阅](docs/manual.md#subscribe)和[切换与回退](docs/manual.md#switch)。

安装完成时，统一入口会生成两份适配本机路径的任务文本。需要在有权限的 Muse 私密管理会话核实周期任务和唯一收件目标。**服务在线、任务启用和本人微信实收是三件事。** 旧版本号 V3、V13 仍用于兼容目录和协议。旧标签 [v1.0.0](https://github.com/pette888/wechat-muse-deployment-guide/tree/v1.0.0) 保留最初的手动指南。

本项目为社区作品。本机脱敏由[喜鹊](https://github.com/yetone/magpie)处理。感谢 [Muse Gadget SDK](https://github.com/meta/muse-gadget-sdk)、[Alpha](https://github.com/Alpha-zua/alpha-releases)、[wechat-muse-bridge](https://github.com/cdle/wechat-muse-bridge)、[Windows BLE 配对工具](https://github.com/mayaakarin/muse-gadget-windows-ble-pairing)与 [Bumble](https://github.com/google/bumble) 的维护者。第三方软件与模型遵循各自许可。详见[版权与许可](LICENSE)。
