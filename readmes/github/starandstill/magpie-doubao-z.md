# magpie-doubao-z

把 **豆包（Doubao）个人版** 的订阅 / 免费体验额度接成 [magpie](https://usemagpie.ai) 网关上的一组模型。

走豆包桌面客户端使用的 AOP / SamanthaDoubao 协议通道（`POST https://www.doubao.com/chat/completion` 的 SSE 流），不是网页额度订阅。

> 非官方插件，与字节跳动 / 豆包无关。

> [!WARNING]
> **每日签到目前有问题，等待修复。**
> 活动详情仍会显示「可签 / 可领 200 额度」，但豆包服务端对签到请求返回 `710010702`（`系统错误`）；实测在豆包电脑版客户端点「立即签到」也会报错，签到不会成功。插件侧只读展示状态、不代签，问题需等待豆包侧修复或账号状态恢复；请不要反复点击签到。

## 使用

从 GitHub 安装：

```sh
magpie plugin add github:starandstill/magpie-doubao-z
```

想锁定版本可以加 tag，例如 `github:starandstill/magpie-doubao-z#v0.1.4`。

本地开发时在仓库目录执行：

```sh
magpie plugin add ./magpie-doubao-z
```

装完登录一次：

```sh
magpie plugin login doubao
```

常用命令：

```sh
magpie provider test doubao     # 发一条测试对话
magpie quota doubao             # 看积分 / 活动赠送额度 / 签到状态
magpie models                   # 看 doubao/<model> 列表
```

`quota` 里会显示订阅额度、活动赠送额度和每日签到状态；插件只读查询，签到请在豆包电脑版客户端完成。**每日签到当前存在服务端异常，见上方警告。**

### 上下文与压缩提醒

- 豆包菜单的 `total_window_size` 标称上下文窗口：豆包 2.1 系列为 256K，其余多档为 300K；这些模型的 `memory_profile` 为 `300k_230` 或 `256k`。
- **300K 是标称总窗口，不是建议顶格使用的输入量。** `300k_230` 档在桌面客户端中约 230K 输入就会触发上下文压缩，且豆包服务端自身还会额外占用约 12K 系统提示词。
- 建议在 OpenCode 或其他客户端里把自动压缩 / 上下文预算设在约 **220K–230K**，不要按 300K 用满；具体压到多少由你在所用客户端里自行决定。
- 插件按服务端标称窗口上报，不会替客户端强制修改或执行压缩。
- OpenCode 里看到的 `limit.output: 300000` 是占位值，不是真实最大输出；豆包模型菜单没有提供最大输出字段。

## 登录

| 方式 | 需要客户端 | 说明 |
| --- | --- | --- |
| 粘贴豆包 Cookie | 不需要 | 从开发者工具或抓包复制完整 Cookie，至少包含 `sessionid` 或 `sessionid_ss`。缺失的设备标识由 `/alice/user/launch` 补齐。 |
| 用浏览器登录豆包 | 不需要 | 插件开一个带调试端口的 Chrome / Edge 窗口，登录后自动读取 Cookie。 |
| 从豆包客户端读取 | 需要已登录豆包客户端 | 数据目录留空会自动查找 `%LOCALAPPDATA%\Doubao\User Data` 等位置。Windows 客户端运行时 Cookies 被独占锁住，插件会用 VSS 卷影快照读取（需要管理员权限）；非管理员可先退出客户端，或改用粘贴 Cookie。 |

导入后凭据存进插件自己的保管库（Windows DPAPI 加密；其他平台本地 key + AES-256-GCM），之后客户端退出登录、切号或卸载都不影响已导入账号。凭据在服务端过期时才需要重新登录。

Linux 只提供「粘贴 Cookie」；浏览器登录和读取桌面客户端只在 Windows / macOS 出现。

## 模型倍率

模型菜单从账号 `/chat` 页面实时解析，再和内置基线取并集；实际可用模型以登录账号的菜单为准。常见模型示例：

| 模型 | 倍率 | 上下文 |
| --- | --- | --- |
| 自动 (`auto`) | 免费档 | 256K |
| 豆包 2.2 Turbo (`seed-2-2-preview`) | 0.05x | 256K |
| DeepSeek V4.1 Flash (`deepseek-v4-1-flash`) | 0.01x | 300K |
| 豆包 2.1 Lite (`seed-lite-7b`) | 0.01x | 256K |
| Kimi K3.2 Flash (`kimi-k3-2-flash`) | 0.08x | 300K |
| Kimi K3.1 Pro / 高速 | 0.95x / 1.44x | 300K |
| Qwen 4 Max / Qwen 3.8 Max / Qwen 3.8 Flash | 0.47x / 0.74x / 0.05x | 300K |
| GLM 5.4 / GLM 5.3 / GLM 5.3 Flash | 0.80x / 0.80x / 0.08x | 300K |
| DeepSeek V4 Pro | 0.46x | 300K |
| MiniMax M4 / 高速 | 0.38x / 0.76x | 300K |
| MiMo V2.6 Pro / Flash | 0.07x / 0.03x | 300K |
| Step 5 | 0.38x | 300K |

倍率来自豆包返回的 `tag_list`，是相对订阅的扣费系数，不是每百万 token 的单价；magpie 的 `rate` 字段会把它渲染成徽章，`cost` 填 0。模型 ID 做了稳定化处理，上游写法变化不会让列表重复。

## 风险

- **非官方接口**：协议来自桌面客户端抓包，豆包客户端更新后可能改变参数或事件格式导致失效。
- **账号风险自担**：频繁请求、批量调用、多账号滥用可能触发风控、限流或账号限制；插件不做绕过验证码、批量注册或刷邀请等操作。
- **风控与验证**：遇到人工验证时插件默认只提示、不自动弹浏览器；需要手动打开 `https://www.doubao.com/chat/` 完成验证。风控期间不要反复重试。
- **工具调用是提示词模拟**：上游 `/chat/completion` 不提供原生 `tools / function calling`，复杂工具调用可能不如原生 API 稳定。
- **采样参数会被忽略**：`temperature`、`top_p`、`stop` 等参数上游没有对应字段。
- **上下文限制**：标称 300K 但实际建议按约 220K–230K 使用，详见上方「上下文与压缩提醒」。
- **缓存命中**：豆包上游不报缓存字段，插件在复用会话时按未重发部分估算 `cached_tokens`；首轮或新会话为 0，多轮复用后才有命中。
- **额度与签到**：额度接口只读展示；签到状态按活动详情里的任务状态识别，可签时提示去豆包电脑版完成。插件不代签——网页接口失败写入会消耗当天额度且无法回滚。**每日签到目前有服务端问题：详情显示可签，但客户端与接口签到都会返回 `710010702 系统错误`，等待修复，请不要反复重试。**
- **本机读取**：读取运行中的 Windows 客户端 Cookies 需要管理员权限做 VSS 快照；不授权时请退出客户端或粘贴 Cookie。
- **凭据保管**：Windows 使用 DPAPI，其他平台使用本地 key + AES-256-GCM；同一用户下的恶意程序仍可能读取本机凭据。

## 开源

本项目以 MIT 许可证开源，见 [LICENSE](LICENSE)。
