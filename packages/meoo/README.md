# Meoo（秒悟）：magpie / OpenCode 供应商插件

中文 | [English](README.en.md)

**Meoo（秒悟，meoo.com）** 的非官方供应商插件：用 Meoo 账号登录，通过 Meoo 的 OpenAI 兼容网关使用其背后的模型，并自动处理账号的积分余额、每日登录签到与项目 API Key。

它只使用已登录账号自身的额度，没有账号池、没有代理轮换，也没有共享额度功能。

## 安装

magpie：

```sh
magpie plugin add @magpie-community/opencode-meoo-auth
magpie plugin login meoo
```

OpenCode，在 `opencode.json` 中：

```json
{ "plugin": ["@magpie-community/opencode-meoo-auth"] }
```

然后运行 `opencode auth login`。

## 登录

| 方式 | magpie | OpenCode 1.x | OpenCode 2.x |
|---|---|---|---|
| 设备授权（`meoo.com/cli/login`） | 支持 | 支持 | 支持 |
| 浏览器登录（本机或外部 Chromium） | 支持 | 不支持（为避免弹出第二个浏览器窗口而隐藏） | 不支持 |
| 粘贴网页 `Cookie` 头 | 支持 | 支持 | 支持 |
| 粘贴个人 AK（`meoo_ak_…`）或完整 JSON 快照 | 支持 | 支持 | 支持 |

浏览器方式是最短的路径：它一步返回身份信息、个人 AK、项目 AK 与网页 Cookie，因此每日签到可以立即使用。

粘贴个人 AK 登录时也会尝试复用已有的项目 Key。如果账号没有可用的项目，插件会创建一个项目并开通其云环境。若这一步失败，登录仍然成功——除非设置了 `MEOO_PROJECT_ID`，此时会显示该错误——插件会在首次获取模型列表时重试。

**项目选择。** 可用项目指你创建、已开通云服务且项目 AK 有效的项目。插件按以下顺序选择：`MEOO_PROJECT_ID`（项目的 `url_id`、`id` 或 `name`；设置了却没有任何可用项匹配，或匹配到的项目云环境中没有项目 API Key 时，登录会明确报错，而不会悄悄改用别的项目），其次账号快照中保存的项目，其次账号的默认项目（仅当 API 返回默认项目时），其次名称看起来像 AI 项目的项目，最后是第一个可用项目。未设置 `MEOO_PROJECT_ID` 时，插件按上述顺序读取每个候选项的云环境，使用第一个能返回项目 API Key 的项目；某个候选项失败则跳过。只有在没有任何可用项目时才会新建项目。

`MEOO_PROJECT_ID` 只在账号**还没有**项目 Key 时生效：如果快照里已有 `projectAk`，`ensureProjectAk` 会立即返回，所以之后再设置该变量不会改变已保存的项目——请重新登录（或清除已保存的项目 Key）重新选择。设置后若无法找到可用项目或项目 Key，**登录会带着该错误失败**，不会悄悄改用另一个项目，也不会只带个人 AK 继续；模型列表也会显示同一错误，而不是回落到静态目录。

**登录会在账号上创建什么：** 申请个人 AK 时会请求 13 个 scope——`cli.compat`、`project.read`、`project.write`、`cloud.read`、`cloud.write`、`cloud.credentials.read`、`cloud.database.read`、`cloud.function.read`、`credit.read`、`entitlement.read`、`user.read`、`release.read`、`source.read`。如果账号没有可用项目，插件还会创建一个项目及其云环境。宿主会把个人 AK、项目 AK、项目 ID 与网页 Cookie 存进账号记录。

### 在 magpie 中使用外部 Chromium

浏览器登录默认使用本机临时配置。使用外部 Chromium 时，在运行 magpie 的环境中设置 `MEOO_BROWSER_CDP`，登录和签到时都要保留此设置。请使用可信的专用浏览器，限制调试端口的访问范围。能访问该端口的人可以控制浏览器。

```sh
export MEOO_BROWSER_CDP=http://127.0.0.1:9222
magpie plugin login meoo
```

选择“浏览器登录”，在外部浏览器新开的标签页中登录。浏览器端点支持 HTTP、HTTPS、WS 和 WSS，地址中不能包含用户名或密码。使用 HTTP 服务发现端点时，插件可在 Chromium 重启后获取新的 WebSocket 地址。

每个账号使用独立的浏览器上下文，插件不读写外部浏览器的默认上下文。Chromium 重启后，插件在下次签到时新建隔离上下文，只恢复该账号保存的 Meoo Cookie。插件先核对 `/api/v1/user/me` 返回的用户 ID 与原账号 ID，再签到。Meoo 接受签到后，插件一并保存新的上下文 ID 和 Cookie。

恢复失败时，插件销毁新建的上下文，保留原账号记录。请检查端点配置，会话过期时请重新登录。CDP 账号不会改用本机浏览器，其他登录方式保持原有行为。

## 签到（每日登录积分）

Meoo 的每日积分是**网页侧**奖励：需要用网页 Cookie 领取，设备授权流程拿不到 Cookie。

- 用浏览器方式登录或粘贴 `Cookie` 头，Cookie 就会被保存，之后签到即可直接使用。
- 设备授权登录的账号没有网页 Cookie。签到会报告 `inactive`，并提示改用浏览器方式或粘贴 Cookie 头——本包**不会**读取本机浏览器的 Cookie 存储。
- 领取动作是 `GET /api/mc/entitlement/init`。返回的结果如实上报：`claimed`、`done`、`inactive`、`ineligible`、`captcha`、`failed`。

本包不会创建账号、刷邀请奖励或破解验证码。

## 用量窗口

有网页 Cookie 时，每笔积分发放都是一个独立窗口，名称带来源与有效期：

- `登录赠送（7天）`——每日登录积分，有效期 7 天（不是到当天午夜）；
- `订阅赠送（本周期）`——订阅赠送积分，在当前周期结束时过期；
- 其它来源保留厂商自己的名称。

每个窗口都带 `runsOutAt`，因此 magpie 的路由会优先使用积分最早到期的账号。没有 Cookie（或读不到任何批次）时，插件回退到单个 `积分` 窗口：

- 当 `/account/points` 返回账号账本（`totalGranted` 与 `totalConsumed`）时，窗口用这些总量计算 `used` / `amount` / `limit`（余额为负时，已用百分比可以超过 100%）；
- 没有账本总量时，正的 `availableBalance` 使用钱包窗口；余额为 0 或以下时报告 `used: 100`（剩余 0%），不再伪造“剩余 100%”；
- 读不到任何数值余额时，窗口显式标为 `textOnly`，显示 `余额未知`，绝不写 `used: 0`。

## 模型

模型通过 Meoo 的 OpenAI 兼容网关（`https://api.meoo.host/meoo-ai/compatible-mode/v1`）调用。可用模型列表从项目 AK 的 `/models` 实时获取；取不到时使用内置静态列表兜底（静态列表同时带有每个模型的价格）。实际可选模型以当前账号与项目可用的列表为准。

## 网关行为

- **1 MiB 请求体**：Meoo 网关会拒绝超过 1 MiB 的聊天请求体。低于该上限的请求原样发送。超过时，插件会裁剪 `messages`（旧图片 → 过长文本 → 最早的轮次；`tools` 和最后一条消息始终保留，工具调用及其结果成对丢弃）。收到 413 时，会以一半预算再裁剪一次。
- **推理档位**：推理模型声明 `low / medium / high` 变体（`reasoning_effort`），对应 magpie 的 Fast / Balanced / Deep 选择器。
- **实时模型目录**：模型列表来自项目 AK 的 `/models`，取不到时回落到带每模型价格的静态列表。
- **客户端身份**：控制面调用走 Meoo 官方 CLI 兼容通道，带与 `meoo-cli` 相同的 `X-Meoo-Client: cli` 头；网关调用携带 Chrome User-Agent，因为网关会拒绝其它客户端。插件不会改写系统提示词、模型名或厂商标识。

## OpenCode 2.x 的限制

OpenCode 2.x 通过 `opencode2.mjs` 加载本包，它只包含登录、供应商配置、模型与请求 loader。magpie 专有的钩子（`usage`、`checkin`）在这里不会被调用；模型仍可正常使用。

## 凭据

**登录信息存哪里**：插件把凭据交给宿主保存——magpie 保存在其配置目录的 `plugin-auth.json`（权限 600，格式与 OpenCode 的 `auth.json` 相同）；OpenCode 保存在自己的 `auth.json`。账号记录包含个人 AK、项目 AK、项目 ID 与网页 Cookie；设置 `MEOO_BROWSER_CDP` 时，恢复流程还会把保存的 Meoo Cookie 发给所配置的 Chromium 实例。账号元数据中只额外保存浏览器上下文 ID。

## 许可与第三方

MIT。协议结论与工程实现参考了若干 MIT 许可项目；见 [THIRD_PARTY_NOTICES.md](https://github.com/magpie-community/plugins/blob/main/packages/meoo/THIRD_PARTY_NOTICES.md)。本项目与 Meoo 无关联。请使用你自己的账号及其自身额度。
