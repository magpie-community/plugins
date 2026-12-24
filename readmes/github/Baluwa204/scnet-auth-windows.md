# 超算互联网 · SCNet Token Plan（Magpie 插件 · Windows 移植版）

[English](README.en.md)

把你的[超算互联网 Token Plan](https://www.scnet.cn/help/docs/mainsite/mass/plans/token-plan.html)接入 [Magpie](https://usemagpie.ai)。在浏览器里登录 SCNet 官网，插件自动读取账号、现有套餐 Key、套餐模型和剩余 Credits，Magpie 里的各个 Agent 就能直接使用这些模型。

这是 [bbingz/scnet-auth](https://github.com/bbingz/scnet-auth)（MIT，v0.3.6）的衍生版本，新增 **Windows 自动登录**、**可选的推荐链接注册入口** 和 **大模型API 新人量包**。不是 SCNet 或 Magpie 官方插件。

- **Windows 浏览器登录：** 插件打开一个仅供本次登录使用的 Edge / Chrome / Brave 独立窗口，登录后自动读取会话、关闭窗口并删除临时资料，不碰你日常浏览器的资料
- **macOS 浏览器登录：** 沿用上游方式，使用默认浏览器并读取其现有 SCNet 会话（首次会弹钥匙串授权）
- **可选推荐链接注册：** 单独一个登录方式，只有主动选择时才会打开带推荐参数的官方注册页；普通登录不带推荐链接
- **大模型API 新人量包：** 单独的登录方式，连接账号下的大模型API Tokens 量包（如新人礼包 1000 万 Tokens），自动领取「大模型API」新人礼包，并复用或创建一把名为「Magpie 量包」的通用 API Key
- **账号与额度：** 账号显示为「超算互联网 · 用户名 · 套餐名」，带剩余 Credits、用量进度和到期时间；支持多账号、移除旧账号
- **模型调用：** 流式输出和工具调用；Magpie 负责把 OpenAI Chat、Responses、Anthropic Messages 协议转发给 SCNet

<img src="docs/account-quota.png" width="600" alt="Magpie 中的账号与额度">

*示例截图：手动配置的演示账号，余额为演示数据。浏览器登录的账号名为「超算互联网 · 用户名 · 套餐名」。*

## 安装

在 Magpie 打开 **插件 → 发现**，搜索「超算」「超算互联网」或 `scnet`，在「非官方插件 · GitHub」区找到 `scnet-auth-windows`，点 **安装**。

也可以命令行安装：

```sh
magpie plugin add github:Baluwa204/scnet-auth-windows
```

如果之前装过上游的 `scnet-auth`，请先 `magpie plugin rm github:bbingz/scnet-auth` 再安装本插件：两个插件声明同一个供应商 ID `scnet-token-plan`，同时装会冲突。Provider ID 没有变，已有账号记录继续有效。

**更新：** 打开 **插件 → 已安装**，在 `scnet-auth-windows` 上点 **更新**。更新会重新加载插件进程，建议在没有 Agent 正在请求时进行。

> 本仓库不是 GitHub Fork（Magpie 的 GitHub 插件列表会排除 Fork），但保留了上游的提交历史和原始 MIT `LICENSE`。

## 浏览器登录

### Windows（本移植版新增）

1. 安装后按 Magpie 的提示登录；或打开 **供应商**：
   - 第一次添加：**添加供应商 → 来自插件 → 超算互联网 · SCNet Token Plan**
   - 已有账号：在该供应商里点 **添加另一个 … 账号**
2. 选择 **浏览器登录超算互联网（Windows 独立登录窗口）**。
3. 插件打开一个专用浏览器窗口，直接进入 SCNet 官方登录页。账号密码、短信、扫码登录都可以。
4. 在窗口里完成登录。插件每 2.5 秒读取一次这个临时窗口里 `scnet.cn` 的会话，并向 SCNet 控制台核对账号、现有套餐密钥、套餐模型和额度。
5. 成功后自动保存，窗口自动关闭，临时浏览器资料（`%TEMP%\scnet-auth-browser-*`）被删除。五分钟内有效。

说明：

- 窗口使用**全新的临时浏览器资料**，不会读取或改动你日常浏览器的登录状态；因此需要在这个新窗口里重新登录一次 SCNet。
- 默认使用系统的默认浏览器；如果默认浏览器不是 Edge、Chrome 或 Brave，会按 Edge → Chrome → Brave 的顺序找已安装的浏览器。只支持 Chromium 内核的这三家。
- 在登录完成前关掉窗口，会立即提示「登录窗口已关闭」，重新发起即可。
- 浏览器读不到（例如只装了其他浏览器、没有桌面环境）时，用下面的手动配置。

### macOS（沿用上游）

1. 打开 **供应商 → 添加供应商 → 来自插件 → 超算互联网 · SCNet Token Plan**（或 **添加另一个 … 账号**）。
2. 选择 **浏览器登录超算互联网（macOS 默认浏览器）**。Magpie 会在默认浏览器打开 SCNet 官方登录页，账号密码、短信或扫码登录均可；浏览器里已经登录过的也行。
3. macOS 弹出「钥匙串访问」提示时点 **允许**，插件用它解密浏览器里的 SCNet 登录状态。
4. 等待自动完成。通常几秒到半分钟，之后 Magpie 里会出现账号、模型和剩余 Credits。

说明：

- 支持 macOS 上的 Chrome（含 Beta / Dev / Canary）、Edge、Brave，要求是**默认浏览器**的普通窗口；无痕窗口读不到。上游只用 Chrome Beta 做过真实账号验证。
- 浏览器里登录的是哪个 SCNet 账号，就连接哪个。要换账号，先在官网退出或切换，再重新发起。
- 同一用户、同一套餐再次登录会更新原账号，不会重复添加。五分钟内没读到会话会超时，不保存任何内容。

### 使用推荐链接注册新账号（可选）

登录方式里的 **使用推荐链接注册新账号（可选）** 是一个独立入口：

- 只有主动选择它时，插件才会打开带推荐参数的 SCNet 官方注册页（推荐人 ID `11385253263`）。普通浏览器登录、手动配置都不会带推荐链接。
- Windows 在独立临时窗口打开；macOS 在默认浏览器打开。注册完成并登录后，如果账号有 Token Plan，后续自动读取账号、套餐、Key 和额度；如果没有 Token Plan，则自动改为连接「大模型API 新人量包」。
- 新注册账号通常没有 Token Plan，而是获得「大模型API」新人礼包。插件会自动领取「大模型API」新人礼包（不领取 CPU / GPU 算力礼包），创建或复用一把名为「Magpie 量包」的通用 API Key，并显示 Tokens 额度。尚未实名或礼包未到账时会继续等待，最长 15 分钟；超时会提示完成实名认证 / 领取新人礼包，不保存不完整的凭据。注册后在活动页点击新人礼包的「立即领取」可按页面引导完成实名认证。
- 已有账号不需要使用这个入口，直接用普通登录即可。
- 这是发布者的邀请链接。注册是否获得奖励或额度以 SCNet 活动页面规则为准，插件本身不承诺任何奖励。

### 连接大模型API新人量包（通用 Key）

登录方式里的 **连接大模型API新人量包（自动创建通用 Key）** 用于把账号下的「大模型API」Tokens 量包接入 Magpie，和 Token Plan 套餐是两类独立账号：

- 走同一个浏览器登录窗口；登录后先校验新人资格，符合条件时只领取「大模型API」这一项新人礼包（不会自动领取 CPU / GPU 算力礼包）。
- 读取账号下全部可用的大模型API Tokens 量包（例如 `GLM-5.3-Flash` 新人礼包、`SCNet-Max` 等），显示剩余 Tokens、已用 / 总额和到期时间；同一模型有多个量包时合并显示。
- 通用 API Key（`sk-` 开头）与 Token Plan 专属 Key（`sk-tp-` 开头）不互通。此方式保存的是通用 Key：如果这个账号还没有保存过通用 Key，插件会在 SCNet 控制台创建一把名为「Magpie 量包」的 Key（全部模型范围），不会修改你已有的 Key；同一账号再次登录会复用已保存的通用 Key，不会重复创建。
- 只列出还有剩余且未过期的量包模型。
- 同一账号可以同时保留 Token Plan 账号和「大模型API 量包」账号，互不影响。
- 手动配置方式仍然不会创建或重置任何 Key。

## 手动配置（Windows / Linux / Safari / 无桌面）

浏览器登录不可用时，选择 **手动配置 API Key（高级 / 无桌面环境）**：

| 步骤 | 怎么填 |
| --- | --- |
| 账号备注 | 例如「主账号」，显示为「超算互联网 · 主账号」。同名备注再次登录会更新原账号。 |
| 模型配置 | DeepSeek 活动套餐选 **Event**（模型 `DeepSeek-V4.1-Flash-1017-Event`）；其他套餐选 **自定义**，填写控制台里的完整模型 ID，用逗号或换行分隔。 |
| 剩余额度 | 想显示 Credits 选 **连接额度查询**，否则选 **暂不查询额度**。 |
| 控制台 Cookie | 仅在连接额度查询时需要，获取方法见下方。 |
| 套餐 | 选与你的 API Key 对应的套餐。 |
| API Key | Token Plan 页面的专属 Key（以 `sk-tp-` 开头）。普通按量付费 Key 不能抵扣套餐额度。 |

<details>
<summary>如何获取控制台 Cookie（仅手动配置需要）</summary>

1. 在浏览器登录 [Token Plan 控制台](https://www.scnet.cn/ui/console/index.html#/llm/token-plan)。
2. 打开开发者工具（macOS `⌥⌘I`，Windows / Linux `F12`），切到 **Network / 网络**。
3. 刷新页面，在请求列表里筛选 `tokenplan/list`。
4. 点开这个请求，在 **Request Headers / 请求标头** 里复制 `Cookie` 的**值**（不要带 `Cookie:` 前缀，也不要复制 `Set-Cookie` 或整段 cURL）。
5. 粘贴到向导里的遮罩输入框。

Cookie 相当于登录凭据，不要发到 Issue、聊天或截图里。

</details>

## 模型

- 浏览器登录自动使用该套餐包含的模型。
- 大模型API 量包账号只列出有剩余且未过期的量包模型，例如 `GLM-5.3-Flash`、`SCNet-Max`。
- 在 Agent 里选择 `scnet-token-plan/<模型 ID>`，例如 `scnet-token-plan/DeepSeek-V4.1-Flash-1017-Event`。
- 插件只列出你的套餐包含的模型，不会把 SCNet 平台上的全部模型都加进来。
- SCNet 没有公布上下文和输出长度上限，插件不设置（显示为 0，即未指定）。

## 剩余额度

账号下会显示剩余 Credits、已用 / 总额、用量百分比和套餐到期时间。

- Credits 由 SCNet 按模型折算，不等于 token 数。
- 额度查询绑定登录时选中的套餐。套餐用完后**新买了套餐**，请重新登录一次，额度才会切换到新套餐。
- 额度查询失败（会话过期、网络问题等）只影响额度显示，不影响模型调用。重新登录即可恢复。

大模型API 量包账号显示剩余 Tokens、按模型汇总的已用 / 总额、百分比和每个量包的到期时间。量包读取失败同样只影响显示，不影响模型调用。

## 移除账号

1. 打开「超算互联网」供应商，点 **添加另一个 … 账号**。
2. 选择 **管理已保存账号（移除旧 KEY）**，再选要移除的账号。
3. 核对名称或 Key 尾号，点 **确认移除这个账号**。确认前点「取消」不会删除任何东西。
4. 看到「已移除」后点「取消」关闭，再重新打开供应商查看。

这里只删除 Magpie 本机保存的这条记录，不会撤销 SCNet 官网的 Key，也不影响其他账号。第一个和最后一个账号都可以移除。

移除全部账号或卸载插件：

```sh
magpie plugin logout scnet-token-plan
magpie plugin rm github:Baluwa204/scnet-auth-windows
```

## 常见问题

**Windows 上没弹出登录窗口？**
确认系统里装有 Edge、Chrome 或 Brave 之一（Microsoft Edge 通常随 Windows 自带）。默认浏览器是其他浏览器（如 360、夸克等）时，插件会自动寻找已安装的 Edge / Chrome / Brave。仍然失败会给出中文提示，可改用手动配置。

**提示「登录窗口已关闭」？**
在登录完成前关掉了独立窗口。重新发起登录，这次等它自动关闭即可。

**连接成了另一个账号？**
Windows 连接的是独立登录窗口里登录的账号（不是你日常浏览器里的账号）；macOS 连接的是默认浏览器当前登录的账号。用「管理已保存账号」移除不需要的那个。

**市场里搜不到？**
确认在 **插件 → 发现** 里搜索，结果在「非官方插件 · GitHub」区。Magpie 会缓存 GitHub 列表约十分钟；如果该区提示有插件没能读取，点「重试」。

**额度显示「控制台会话已失效」？**
SCNet 网页登录过期了。重新浏览器登录即可，模型调用不受影响。

**请求返回 401 / 403 / 429？**
检查套餐是否到期或额度用完，以及模型 ID 是否完整（大小写、日期和 `-Event` 后缀都要一致）。SCNet 的错误会原样交给 Magpie。

**使用限制**
SCNet 规定 Token Plan 仅限本人在 AI 工具中交互式使用，不能用于自动化脚本、应用后端或批量调用，违规可能导致 Key 被封。详见[官方说明](https://www.scnet.cn/help/docs/mainsite/mass/plans/token-plan.html)。

## 隐私与安全

- **Windows 读取什么：** 只读取插件自己启动的临时浏览器窗口（一次性临时资料）中 `scnet.cn` 的 Cookie；读取经 `127.0.0.1` 随机端口的本机 DevTools 协议完成，并在插件进程内按域名、路径、未分区、未过期过滤后才使用。不读取你日常浏览器的资料、其他网站、密码或历史；窗口结束后关闭浏览器并删除临时资料。
- **macOS 读取什么：** 只读访问默认浏览器最近使用的那个资料里 `scnet.cn` 的 Cookie，在数据库查询阶段就限定域名和路径；不扫描其他资料，不复制整个 Cookie 数据库。钥匙串里的解密密钥只在本次登录的内存中使用，结束即清除。
- **保存什么：** 套餐 Key 或通用 Key、SCNet 控制台会话、套餐 / 账号 ID、Key ID 和模型列表，保存在 Magpie 的凭据文件 `~/.config/magpie/plugin-auth.json`（或 `$XDG_CONFIG_HOME/magpie/plugin-auth.json`；Windows 对应 `%USERPROFILE%\.config\magpie\plugin-auth.json`）。
- **发往哪里：** 模型请求只发到 `https://api.scnet.cn/api/llm/v1/chat/completions`；控制台会话只发到 `https://www.scnet.cn` 的固定查询地址。两者都不跟随重定向，也不会混用。
- **推荐链接：** 只在选择「使用推荐链接注册新账号（可选）」时打开官方 `https://www.scnet.cn/sso/register` 页面；不会把 Key 或 Cookie 发给推荐链接以外的地址。
- **不会做：** 手动配置不会创建或重置 Key；只有主动选择「连接大模型API新人量包」且该账号尚未保存通用 Key 时，才会创建一把名为「Magpie 量包」的通用 Key；不会重置或删除已有 Key、不会购买套餐、不会自动领取算力礼包，也不会修改日常浏览器或系统的安全设置。

## 技术信息

| 项目 | 值 |
| --- | --- |
| Provider ID | `scnet-token-plan` |
| 模型 Base URL | `https://api.scnet.cn/api/llm/v1` |
| 额度接口 | `https://www.scnet.cn/acx/charge/account/currentuser/tokenplan/list`（控制台内部接口，可能随网站更新变化） |
| 大模型API 量包接口 | `https://www.scnet.cn/acx/charge/account/llmapi/resource/list/statistics`（控制台内部接口，可能随网站更新变化） |
| 通用 API Key | `https://api.scnet.cn/api/llm/v1`（与 Token Plan 共用 Base URL，Key 不互通） |
| Windows 登录 | 临时浏览器资料 + `--remote-debugging-port=0`（仅 `127.0.0.1`）+ DevTools `Storage.getCookies` |
| 推荐链接 | `https://www.scnet.cn/sso/register?...`（见 `referral.mjs`，推荐人 ID `11385253263`） |
| 运行环境 | Magpie 内置 Bun；独立运行需 Node.js ≥ 22.13 |

登录和额度的实现细节见 [docs/quota-api.md](docs/quota-api.md)。插件按 Magpie 的 OpenCode 插件接口编写，未在原生 OpenCode 中验证。

## 与上游的关系

- 上游：[bbingz/scnet-auth](https://github.com/bbingz/scnet-auth) v0.3.6（MIT）。原始版权与许可保留在 `LICENSE`。
- 本版本改动：Windows 独立登录窗口、可选推荐链接注册入口、大模型API 新人量包（通用 Key）、Windows 单元测试与 CI、文档更新。macOS 登录、Token Plan 额度与模型调用逻辑保持上游实现。
- Provider ID 与账号存储格式不变，可无缝替换上游安装。

## 本机验证记录（2026-12-24）

- 环境：Windows 11 家庭版 10.0.26300、Microsoft Edge 159.0.4402.72、Magpie 0.1.7220（内置 Bun 1.5.0）。
- 在真实 Magpie 中执行 `magpie plugin login scnet-token-plan`，选择「浏览器登录超算互联网（Windows 独立登录窗口）」，在独立 Edge 窗口完成真实账号登录：Magpie 自动识别账号、套餐模型 `DeepSeek-V4.1-Flash-1214-Event`，额度查询正常返回剩余 Credits 与到期时间。
- `magpie provider test scnet-token-plan` 经插件真实调用成功（chat 请求约 1.7 秒完成）。
- 通过 **连接大模型API新人量包（自动创建通用 Key）** 完成真实登录：新人礼包 `giftId 222642` 已领取（`received: true`），读取到 `GLM-5.3-Flash` 与 `SCNet-Max` 的量包，剩余约 1.5 亿 Tokens；插件自动创建并保存了一枚名为「Magpie 量包」的通用 Key。`magpie provider test scnet-token-plan GLM-5.3-Flash SCNet-Max` 两个模型均调用成功（约 1.6 秒）。Token Plan 账号与该量包账号可同时存在。
- 登录窗口关闭后临时资料目录自动删除（Bun 实测约 1 秒内完成）；`npm test` 在 Windows 上 72 项通过/1 项跳过（symlink 权限用例）。
- 推荐链接 `https://www.scnet.cn/sso/register?...` 实测返回 HTTP 200 的 SCNet 官方 `Sign Up` 页面；从 Magpie 也能正常打开推荐注册窗口并取消清理。由于没有第二个可用手机号 / 实名信息，**新账号完整注册与实名流程未做真机端到端验证**；无 Token Plan 时自动连接「大模型API 新人量包」、等待实名 / 礼包到账、超时提示等分支由单元测试（模拟 SCNet 接口）覆盖。

## 开发

```sh
npm ci --ignore-scripts
npm test                                   # 单元测试（Linux / macOS / Windows）
npm pack --dry-run --ignore-scripts
# macOS，已安装 Magpie 和 Bun：在隔离环境中跑真实 Magpie + 模拟 SCNet（上游集成脚本，仅 macOS）
SCNET_TEST_BUN=/absolute/path/to/bun npm run test:magpie
```

集成测试使用临时目录、假凭据和 macOS 沙箱，不会读取或修改你现有的 Magpie 账号，也不会请求真实的 SCNet。

## 参考

- [SCNet Token Plan 说明](https://www.scnet.cn/help/docs/mainsite/mass/plans/token-plan.html)
- [Magpie 插件指南](https://usemagpie.ai/docs/plugins)
- [上游项目 bbingz/scnet-auth](https://github.com/bbingz/scnet-auth)
- [更新记录](CHANGELOG.md)
