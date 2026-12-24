# opencode-lingee-auth

把 **金蝶灵基（Kingdee Lingee）** 的订阅变成 OpenCode / magpie 的供应商，让 Claude Code、Codex、Gemini CLI、OpenCode 等 harness 都能用你的灵基订阅。

插件直接和 `app.lingee.com` 通信，用金蝶云授权（跳浏览器）、灵基账号密码或手机验证码登录，**不需要安装或运行灵基桌面端**；`magpie quota` 能显示积分额度。

> 非官方插件，与金蝶无隶属关系。灵基的登录/模型接口不是公开 API，升级后可能变化；插件会明确报错而不是静默失败。

## 安装

```bash
magpie plugin add /path/to/lingee-plugin
# 发布到 npm 后也可以
magpie plugin add opencode-lingee-auth
```

在 magpie 应用里：插件 → 添加插件 → 填这个文件夹的路径。

## 登录

```bash
magpie plugin login lingee
```

会列出三种方式：

| 方式 | 需要 | 说明 |
| --- | --- | --- |
| 金蝶云授权登录 | 浏览器 | 跳到 `passport.kingdee.com` 登录并授权，浏览器自动回到 magpie；和灵基客户端里的「金蝶云授权登录」走同一套接口 |
| 灵基账号密码 | 账号 + 密码 | 手机号或邮箱；密码用灵基登录页的公钥 RSA 加密后发给 `work/auth/login` |
| 灵基手机验证码 | 手机号 | 先发验证码，再在终端/应用里粘贴收到的验证码 |

金蝶云授权登录的流程（接口细节见「它是怎么工作的」）：

- 插件打开 `passport.kingdee.com` 的授权页，你在浏览器里登录并授权，浏览器被跳回插件在本机随机端口上的地址（灵基客户端用的是 `kingdee-lingee://` 协议）；
- 插件核对 state 后换令牌；只有这个随机端口在监听，只接受带正确 state 的那一次回调，完成后 10 秒关闭，code 和 token 不写日志。

浏览器不在本机时（magpie 跑在服务器、Docker 或 WSL 里），回调页最后跳到的本机地址打不开，浏览器会停在“无法访问”的页面，这是正常的：把地址栏里那条 `http://127.0.0.1:<端口>/cb?…` 整条粘进 magpie 的「回调 URL」输入框（英文界面是 Callback URL），magpie 会在本机打开它（和 Kiro 插件的做法一样）。WSL 下插件监听 `0.0.0.0`，Windows 浏览器经 `127.0.0.1` 能直接连上。

- 账号格式：邮箱直接填写；手机号可填 `13800138000`、`86-13800138000` 或 `+86 13800138000`，插件会统一成灵基登录页使用的 `86-13800138000`。其他国家用 `1-4155551234` 这种“国家码-号码”格式。
- **多租户**：账号密码、手机验证码方式会要求填“租户代码”（登录页里显示的租户 code/name/id 都可以），只填一个默认租户时可以留空。金蝶云授权登录什么都不问：只有一个租户就用它，多个时用灵基给出的默认租户；多个又没有默认租户时会明确报错（见「限制」）。
- **二次验证（MFA）**：如果灵基要求二次验证，插件会提示输入收到的验证码（magpie 的 code 步骤）。
- **人机验证**：账号密码登录走的是灵基登录窗口自己的接口，正常不需要图形验证码；如果服务端触发风控要求验证码，会返回明确错误，此时可改用手机验证码方式。

登录后：

```bash
magpie provider test lingee
magpie provider test lingee deepseek-v4.1-flash
magpie models | grep lingee
```

## 额度（积分）

`magpie quota` 会显示：

- `订阅积分`：已用 / 总额（`work/user/points` 的 `usedPoints` / `totalPoints`）
- `共享积分`：共享池的已用 / 总额（`sharedUsed` / `sharedQuota`）。平时只作展示；订阅积分用满（或账号只有共享池）、共享池还有余额且云端没标记 `depleted` 时，改由它参与路由判断，订阅积分转为展示（仍显示 100%）
- 过期时间（`expireDate`）

额度在 magpie 的供应商账号卡片、`magpie quota` 和网关 `GET /v1/magpie/quotas` 中都能看到。

## 每日签到（成长计划）

灵基客户端的 Growth Program 每天可签到一次领积分（连续签到还有额外点数）。插件实现了 magpie 的 `auth.checkin` 钩子：

- 在 magpie 里打开 lingee 账号的「每日签到」开关后，magpie 每天按设置的时间（`checkinAt`，默认 10:03）自动签一次；只有 magpie 在运行的那天才执行，漏掉的一天不能补。
- 也可以随时手动签：应用账号卡片上的签到按钮，或 `magpie accounts checkin`。
- 已经签过的账号返回 `done`，不会重复领；领取结果（积分、连续天数）由 magpie 记录并显示在账号卡片上。

## 使用

```bash
magpie claude lingee/deepseek-v4.1-flash
magpie codex lingee/kimi-k3
```

或在 magpie 应用里给任意 agent 选 `lingee/<model>`。

## 模型

插件把灵基桌面端「开发」页模型选择器里的条目原样提供给 magpie。客户端读的是租户目录 `GET /maas/proxy/v1/lingee/model-config?env=production&tenantId=<租户>`（它自己的 sidecar 调的是 `/maas/v1/lingee/model-config`），取 `domain` 为 `build` / `build_kd_claude` 的行：租户自己的行在前，公共的默认场景行在后，按档位（快速 → 深度 → 专家）和 `orderNumber` 排序；当前租户有哪些条目，用 `magpie models | grep lingee` 看。

- **id**：条目在 magpie 里的 id 就是它在客户端里的档位名（`GLM-5.4` → `glm-5.4`，`快速` → `fast`），档位背后的模型换了 id 也不变。已经发布过的 id 保持原样（`glm-5.3-high`、`glm-5.2-max`、`tencent-hy4`）。
- **快速 / 深度 / 专家** 是客户端里的档位，不是某个模型：它们的键在目录里是几个模型共用的，插件每个档位只留一条。客户端不给档位提供「思考强度」，插件也不提供。
- **能力键**：优先用目录里该模型同一档位的 `work_manage/…/lg_harness_turn`，没有就依次取 `work`、`task`、`work_daily_office`、`manage_ling` 的对话键，再没有就用选择器那一行自己的键（租户自己的模型和深度、专家档位属于这一种，桌面端发的也是这个键）。这些键都用真实账号发过一次对话确认可用。
- **上下文**按客户端的规则算：固定四档 200K / 400K / 600K / 1M，按该行 `capability.limit.context` 截断（没写就按 1M），magpie 里填用户能选到的最大值；客户端自己默认选 200K，magpie 没有这个选择器。
- **输出上限**来自该行的 `capability.limit.output`；没有就取能力键那一行的 `customProperties.max_tokens`，再没有取同档位对话行的 `max_tokens`，最后才用内置表或 32k。客户端自己还有一张内置兜底表（它的 `maas-models.json`），插件没有镜像，所以没有 capability 的行（如 GLM-5.3-Flash）在这里显示 32k，客户端显示 131k；Qwen4-Max 按客户端的 131k 写进了内置表。
- **识图**以目录的 `capability` 为准（`modalities.input` 含 `image`，或 `attachment: true`）；目录没写图像输入的行按纯文本提供给 magpie。例外是 Qwen4-Max：目录没有 capability，内置表按实测能读图标了 `verifiedImage`，图片直接发给它，不再让 magpie 另发一次视觉请求。
- **推理档位**是目录里 `modelLevelProps.reasoningEffortOptions` 的真实 `reasoning_effort`，原样发给上游；档位条目没有。目录没写档位的行按客户端的实际表现给 low / high / max（GLM-5.4 的租户行就是这样）。在 magpie 里选了哪个档位就发哪个；没选时插件把这次用的能力键那一行目录行的 `customProperties` 补进请求（见「它是怎么工作的」）。
- **价格**：目录不带每 token 价格，只有内置表里有的模型会显示价格，新模型在 magpie 里显示为 0；积分按目录里该行的倍率计。
- 客户端下架的模型会跟着消失。内置表只在登录前、没有目录可读时用。
- magpie 默认只显示你勾选的模型；其余模型在 `magpie models` 里会列在 “not exposed (not picked)” 下，用 `magpie provider models lingee +<model>` 加上，或在 magpie 应用里勾选。
- 实测同一道中等难度题（12 个约数的最小整数），low → max 的 reasoning tokens：
  - DeepSeek V4.1 Flash：318 → 900（max 用满输出预算）
  - GLM-5.3 High：125 → 898
  - GLM-5.4（租户键）：2 → 94
  - Kimi K3：443 → 797

  说明档位有效，但简单问题上 low/high 可能差别很小，`max` 更容易把输出预算全花在思考上（max_tokens 小时可能只返回思考、正文为空）。
- 如果套餐新增模型，插件不用改：客户端选择器里出现后，列表、顺序、id、倍率、上下文、思考强度、输出上限和对话请求的默认参数都跟着目录走。例外只有两处：新的**档位**（fast / deep / expert 之外）要加进 `TIER_RANK`，否则会被当成普通模型；要在 magpie 里显示**价格**的话，把每 token 价格加进 `FALLBACK` 表。

## 它是怎么工作的

### 登录

金蝶云授权登录（和灵基客户端的「金蝶云授权登录」同一套接口）：

- `GET https://app.lingee.com/auth/api/public/oauth2/config` 取 `clientId`、`authorizationUri`、`redirectUri` 和一次性的 `state`；
- 打开 `authorizationUri?client_id=…&response_type=code&redirect_uri=<redirectUri>?client_type=http://127.0.0.1:<端口>/cb?x&state=…`；
- 回调页按 `client_type` 把浏览器跳到本机端口，`src/loopback.mjs` 收到 `code` 和 `state`；
- `POST /work/auth/user-tenants {code, state}` 定租户，`POST /work/auth/oauth2/login {code, state, tenantId}` 换 kwork token；
- `GET /work/auth/tenant-token` 用 kwork token 换租户令牌（`tenantUserToken` / `tenantRefreshToken` / `expiresAt`）。

账号密码 / 手机验证码：

- `GET https://app.lingee.com/work/auth/rsa/publicKey` 取公钥；
- `POST /work/auth/login`（密码用公钥 RSA/PKCS#1 v1.5 加密）或 `/send-login-code` + `/login-by-code`；
- 如需要，`POST /work/auth/switch-tenant` 选租户；
- `GET /work/auth/tenant-token` 用 kwork token 换租户令牌。

### 对话

- `POST https://app.lingee.com/maas/proxy/v1/chat/completions`，带
  `Authorization: Bearer <tenantUserToken>`、`X-Lingee-Tenant-User-Token`、`X-Lingee-Token`、
  `X-Lingee-Tenant-Id` / `X-Lingee-Account-Id` / `X-Lingee-User-Id` 和 `Cookie: kwork_token=…`；
- 模型名用租户目录里的能力键（`lg:…`），并把目录里这一行的 `customProperties` 中的
  `enable_thinking` / `thinking_budget` / `reasoning_effort` / `tool_stream` 补进请求：请求里已经有的
  不覆盖（magpie 选的档位优先），`tool_stream` 只在请求带 tools 时补。这些默认值在读模型列表时
  记下；这次进程还没读过列表时，第一条对话会自己读一次目录；
- 租户令牌快到期时用 `auth.refresh` 重新换；kwork token 失效则标记账号需要重新登录。

### 每日签到

- `GET /api/discovery/growth/user/overview` 读 `signIn.signedInToday` / `todayRewardPoints`；
- 未签时 `POST /api/discovery/growth/user/sign-in`，返回的 `grantedPoints` 是本次领取的积分；
- 两个请求都带 `Authorization: Bearer <kwork token>` 和 `Cookie: kwork_token=…`，与客户端的成长计划页一致。

### 请求特征

- 请求头是白名单：只发灵基自己的头，外加 `Content-Type`、`Accept`、`Accept-Language` 和
  Lingee 客户端风格的 `User-Agent`（`…app/lingee/1.10.1 Chrome/128…`）。
- agent/magpie 的 `authorization`（`Bearer magpie`）、
  `x-api-key`、`x-stainless-*`、`anthropic-*`、`x-title`、`x-app`、cookies、
  `Origin`/`Referer` 以及 agent 的 `User-Agent` 都不会转发给上游。
- 请求体是标准的 chat/completions 字段，插件只追加目录行的默认值（见「对话」），不添加 magpie 专有字段。

## 限制

- **云端接口不是公开 API**：金蝶云授权、账号密码/验证码/SMS 登录、积分和模型目录都来自灵基客户端自己的接口；服务端升级或调整风控后可能需要更新插件。
- 需要能访问 `https://app.lingee.com`（测试环境可用 `LINGEE_CLOUD_BASE=https://test.lingee.com`）。
- **金蝶云授权登录不能中途选租户**：多个租户且灵基没有给出默认租户时会被拒绝；灵基客户端是弹页让你选，选中的会存成默认。要指定租户，用账号密码或验证码方式。

## 安全

- **密码**：只在内存中使用，用灵基下发的 RSA 公钥加密后发给 `https://app.lingee.com/work/auth/login`；不写日志、不持久化。magpie 的登录输入框会掩码显示。
- **令牌**：kwork token、租户令牌由 magpie 保存在 `plugin-auth.json`（权限 600）。这是 OAuth 供应商的常规做法。
- 插件不把你的账号/密码/令牌发给除 `app.lingee.com` 之外的任何地方。
- 发往灵基的请求头是白名单（见「请求特征」）；`Authorization: Bearer magpie` 是 agent 到本机 magpie 网关的本地令牌，插件会把它换成灵基租户令牌，不会出现在上游请求里。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `用户不存在或密码错误` | 检查账号格式（邮箱或 `86-138…`）和密码 |
| 提示二次验证 | 按提示输入收到的验证码；若没有收到，重新登录或改用手机验证码 |
| 提示需要图形验证码/风控 | 改用“灵基手机验证码”方式 |
| `该账号属于多个租户` | 账号密码/验证码方式：重新登录，在“租户代码”里填登录页显示的企业/租户。金蝶云授权登录：先在灵基客户端里登录一次并选好租户（那次选择会存成默认租户），或改用前两种方式 |
| 金蝶云授权登录后浏览器停在“无法访问” | magpie 不在浏览器所在的电脑上：把地址栏里那条 `http://127.0.0.1:…` 整条粘进 magpie 的「回调 URL」 |
| 金蝶云授权登录报 `认证失败` | code 已过期或已被用过：重新登录一次 |
| 用一段时间后 401 | kwork token 过期；重新 `magpie plugin login lingee` |
| 云端模型列表为空 | 检查 `LINGEE_ENV` 和网络/代理；或 `magpie provider test lingee` 看具体错误 |
| 签到显示 inactive | 这个账号没有参与灵基成长计划，或签到未开启；在灵基客户端里确认 Growth Program |
| 改了插件代码 | 终端里每条 magpie 命令都会按文件夹当前内容加载；应用里把插件关掉再打开 |

环境变量：

- `LINGEE_CLOUD_BASE`：云端基地址，默认 `https://app.lingee.com`
- `LINGEE_ENV`：模型目录的 `env` 参数，默认 `production`
- `LINGEE_USER_AGENT`：覆盖发往灵基的 User-Agent，默认模拟 `app/lingee/1.10.1`
- `LINGEE_LOOPBACK_HOST`：金蝶云授权登录本机监听的地址；默认 WSL 下 `0.0.0.0`（Windows 浏览器经 `127.0.0.1` 访问），其他系统 `127.0.0.1`

## 开发与测试

```bash
bun test                      # 单元测试（不需要账号）
```

当前验证记录：

- 云端账号（真实账号）：账号密码登录、租户令牌交换、`provider test`（约 0.5–0.7 s）、`magpie quota`（订阅积分 / 共享积分 / 有效期）、云端直连对话和经 magpie 网关的对话（含 `reasoning_effort`）全部通过；带 `Authorization: Bearer magpie` 和 Claude Code 头的网关请求返回 200，上游只收到灵基租户令牌和灵基 UA。
- 长上下文实测：DeepSeek V4.1 Flash 在 212,864 / 508,952 / 970,963 输入 token 时均返回 200，超过 100 万 token 返回 `Range of input length should be [1, 1000000]`；DeepSeek V4 Pro 在 508,670 token 时返回 200。结论是这两个模型的真实输入上限为 1M，客户端统一上报的 200k 只是保守值。
- 本地模拟的 `app.lingee.com` 覆盖了登录后的 loader（请求头白名单、模型键、思考参数）、模型目录、积分、签到、令牌刷新和账户构建的端到端测试，以及金蝶云授权登录的整条链路（配置、回调监听、租户、换 token），40 个测试全部通过。
- 金蝶云授权登录用真实账号在 2026-12-15 验证过：授权页（`redirect_uri` 带 `client_type=http://127.0.0.1:<端口>/cb?x`）能正常登录授权，回调页把浏览器跳回本机端口（Windows 浏览器 → WSL 监听 `0.0.0.0`），state 核对一致，`user-tenants` / `oauth2/login` / `tenant-token` / 积分 / 模型目录全部 200；magpie 的「回调 URL」粘贴路径用它的 `loopbackPorts` 逻辑验证过能识别我们的端口。
- 多租户账号的金蝶云授权登录没有真实账号可验证，行为按灵基客户端的代码实现（单租户、默认租户；需要选择时报错）。
- 签到接口用真实账号验证过：`overview` 的字段与客户端一致；首次 `magpie accounts checkin` 返回 `claimed +5`，再跑一次返回 `done`（already），不会重复领取。
- Qwen4-Max 在 2026-12-24 用真实账号实测：两张生成的数字图（7 和 3）都答对，`max_tokens: 131072` 和 `200000` 都返回 200；目录里它的行 `capability` 为 null。
- 共享积分接管只有单元测试覆盖；真实账号的 `/work/user/points` 里有 `depleted`（当前 `false`），额度用满时的接管行为没有账号可验证。
- 测试和仓库里不使用真实密码；SMS/MFA 的完整分支依赖服务端实际触发，遇到时按终端提示输入验证码即可。

## 许可

MIT。非官方插件，与金蝶无隶属关系；请使用你自己的合法订阅。
