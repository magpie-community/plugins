# UA PRO

独立的 Magpie 出站请求配置插件，内置 **Codex / Claude Code 请求模板**，支持 Responses、Anthropic Messages、Chat Completions 和 Gemini。模板随插件提供，可按连接或模型应用，支持版本保存、测试与回退。

npm 包名：[`opencode-claude-code-ua`](https://www.npmjs.com/package/opencode-claude-code-ua)。供应商 ID：`ua-pro`。无 npm 运行依赖。

> GitHub 版 **0.4.0.1** 修复 AnyRouter 余额与签到、AgentRouter 新密码保存及宿主同步，并支持站点账号代理。在 Magpie 手动添加框填写 `github:1466109846/ua-pro#v0.4.0.1`。管理页侧栏显示实际运行版本。[更新日志](CHANGELOG.md)

## 操作入口索引

| 要做什么 | 入口与说明 |
|---|---|
| 第一次填写地址和 Key | [安装与打开管理页](#安装与打开管理页) |
| 已登录后再次管理、添加账号 | [从供应商账号入口打开](#已登录后再次管理或添加账号)，不必回插件中心找设置 |
| 编辑连接、获取模型和应用模板 | [快速配置](#快速配置) |
| 配置站点余额与签到 | [余额与签到](#余额与签到) |
| 站点要经代理才能访问 | [经代理访问站点](#经代理访问站点) |
| 核对请求协议和出站 UA | [验证入站上游与出站-ua](#验证入站上游与出站-ua) |

## 安装与打开管理页

安装 **0.4.0.1** 时，在 Magpie「插件 → 添加插件」的手动添加框中填写：

```text
github:1466109846/ua-pro#v0.4.0.1
```

或使用终端：

```sh
magpie plugin add "github:1466109846/ua-pro#v0.4.0.1"
magpie plugin login ua-pro
```

也可下载本版 Release 的 ZIP，解压后使用插件目录。本版只发布到 GitHub；四段版本号 `0.4.0.1` 不是 npm 的标准三段 SemVer，npm 同名包不代表此版本。发布文件只包含插件运行代码、页面资源、README 和 CHANGELOG；许可及第三方版权说明包含在本 README 中。

首次配置时，点击插件的 **登录 → 连接上游 API key**，按顺序填写上游地址、API key，再选择请求模板。列表从 Web 管理页的**模板库**读取，包含自定义模板和已保存的版本。选择具体版本会将它绑定到这次登录的账号。要沿用插件的默认规则，选择 **自动**。

### 已登录后再次管理或添加账号

首次填写完成、UA PRO 显示 **已登录**后，插件中心的卡片可能不再显示登录／管理按钮。后续操作改从供应商的账号入口进入，**不需要回插件中心找插件做设置，也不需要卸载重装**：

1. 打开 Magpie **模型 → 供应商**，点击 **UA PRO**。
2. 在账号区域点击 **添加另一个 UA PRO 账号**（添加账号入口）。
3. 选择 **打开 UA PRO 管理**可管理已有连接和模板。选择 **连接上游 API key**可为新账号填写地址和 Key，再选择已保存的模板版本。所选模板支持多种协议时，接着选择这次连接使用的上游协议。

“打开 UA PRO 管理”是打开管理页的登录方式，不代表必须重复填写已有 Key。也可以随时在终端执行 `magpie plugin login ua-pro`，再选择同一管理方式。

在 **管理连接**中查看、编辑已保存连接；它打开“连接与模型”，不执行模型请求。从 Magpie 打开管理页保存普通连接后，连接显示在 **UA PRO → 账号列表**中，而不是新增一个同名供应商。概览会显示实际注册状态。

概览中的 **宿主账号与连接对应关系**分别列出宿主账号数和 WebUI 连接数。宿主原生 Key 账号与 WebUI 保存的连接是两种来源；失效登录引用会明确标为未关联，不会当作可用 Key。只有确认后才可移除失效引用，其他账号、模板和签到记录保留。

在 Magpie 里删除原生 Key 账号或改了它的上游地址后，UA PRO 中原来的 `host.*` 连接显示“宿主账号已失效”，并写明是哪种情况。这类 Key 只保存在 Magpie，**同步到宿主** 无法恢复。需要时在 Magpie 重新添加账号，否则删除这个连接；账号已改用新地址时，删除旧连接不会移除该 Magpie 账号。

从 Magpie 打开的管理页点击 **保存连接**，会把本次连接的账号同步到运行中的宿主。勾选独立显示的新站点会注册成单独的供应商，无需停用、启用或重启插件；正在进行的请求继续运行。上游 Key 保留在 UA PRO 状态文件，宿主账号只保存连接引用。若由独立 `node setup.mjs` 保存，需从 Magpie 打开管理页，点击 **同步到宿主**；两者须使用同一个 UA 状态文件。

### 移除独立供应商

在 **模型 → 供应商** 中点开目标站点，例如 **UA PRO · Gemini**，点击底部的 **移除** 并确认。Magpie 将它移出活动列表，保留登录和连接设置。之后可以在 **已移除** 中点击 **加回来**。

要同时删除保存的连接，从 **打开 UA PRO 管理 → 管理连接** 编辑目标连接，点击 **删除连接**。同一独立站点有多个账号时，其他账号仍可用。最后一个连接删除后，该独立供应商也从活动列表移除。

如果曾在旧版点过「移除」，升级后该站点会继续隐藏。只有想找回该站点、且「已移除」里也找不到它时，才需要下面的一次性恢复。打开已登录的 **Magpie Web 面板**，在浏览器开发者工具的控制台执行以下命令。`id` 使用移除时的完整标识，大小写与当时一致。这里以 `ua-pro-Gemini` 为例。

```js
const restored = await fetch('/api/provider/show', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 'ua-pro-Gemini' })
})
if (restored.ok) location.reload()
```

恢复后，列表显示一条 **UA PRO · Gemini**，可以继续使用原有账号和模型。

也支持 GitHub 源码来源。在 Magpie 的手动添加框填写，或使用终端：

```sh
magpie plugin add "github:1466109846/ua-pro#v0.4.0.1"
```

**发现页的 GitHub 卡片不一定安装源码**：当仓库对应的 npm 包存在时，Magpie 会优先安装 npm 的 `latest`。本版通过 GitHub Release 发布，请使用上面的 `#v0.4.0.1` 来源明确选择这个版本，避免获取旧 npm 包。

npm 与 GitHub 来源二选一，不要重复安装。管理页侧栏显示实际运行版本，用于核对安装是否更新。

### 独立打开管理页

需要 Node.js 22 或以上。在下载的插件目录运行：

```sh
node setup.mjs
```

打开终端输出的本机链接。管理服务仅监听回环地址，链接只在本次会话有效。独立工具只保存本地状态；在 Magpie 打开管理页后可点击 **同步到宿主**，两处需使用同一个 UA 状态文件。

## 快速配置

1. 打开 **连接与模型 → 添加连接**，填写名称、上游 Base URL、认证方式和 API key。
2. 点击 **获取模型**，选择需要的模型，追加或替换到列表，再保存连接。
3. 使用自动模板，或在 **应用模板**中选择一个已保存的模板版本。
4. 打开 **测试**，检查最终地址、模型、协议和模板，再确认发送请求。
5. 从 Magpie 打开的管理页保存连接后，回到供应商列表选择该账号；单独修改模型路由后，可在 Magpie 重新获取模型。

客户端连接 **Magpie 本地网关**，使用 Magpie 网关密钥，不是上游 API key。模型引用可从测试页复制：

- 主池：`ua-pro/<模型 ID>`。
- 独立站点：`ua-pro-<siteId>/<模型 ID>`。

勾选 **在 Magpie 中独立显示此站点**并填写站点 ID，可将连接显示为独立供应商。最多 8 个独立站点，每个站点可配置多个账号。

## 连接与模型

Base URL 可填写站点根地址，或以 `/v1`、`/v1beta` 结尾的地址。远程地址要求 HTTPS，本机回环可使用 HTTP。自定义协议根路径可保留部署前缀，例如 `/anthropic/v1`；不要填写外域 URL、查询参数或具体请求路径。

| 认证方式 | 发送方式 |
|---|---|
| `api-key` | Messages 使用 `x-api-key`，Gemini 使用 `x-goog-api-key`，Responses / Chat 使用 Bearer |
| `bearer` | 始终使用 Bearer，填写纯 key |
| `custom` | 填写完整 Authorization 值 |
| `none` | 不发送认证 |

编辑同一地址的连接时，留空 key 可保留已有密钥；更换地址需要重新填写凭据。通过 Magpie 保存的账号凭据由宿主管理，不会复制到模板。

模型查询只读取列表，不发送生成请求。选择模型只修改草稿，保存后才生效；失败、取消或空列表不会清空手填内容。缓存模型会标明来源与时间，不会冒充本次查询成功。

每个连接可以设置默认协议、模型级协议覆盖，以及连接级或模型级模板绑定。自动协议是按模型名推断的，不保证上游支持；明确知道接口类型时，应保存固定协议。

测试页显示 **已保存的生产上游**。仅切换测试协议不会修改连接；需要保存时，点击 **将本次协议与模板保存为此模型路由**。插件不会在请求失败后自动更换 key、模型或协议。

## 模板与版本

模板名后的 `@` 表示插件内的修订号，`CLI` 后是对应的 Claude Code 客户端版本。

| 模板 | 用途 |
|---|---|
| Codex@1 | 内置只读的 Responses 请求规则 |
| Claude Code @2（CLI 2.1.329） | 新连接的 Messages 请求头模板，保留原始请求正文 |
| Claude Code @1（CLI 2.1.296） | 历史 Messages 兼容规则，可用于已有绑定和回退 |
| Claude Code VS Code 2.1.316 | 可编辑的 VS Code / Agent SDK 模板，保留原有 14 项请求头 |

新连接自动绑定时，Responses 用 Codex@1，Messages 用 Claude Code @2，Chat / Gemini 使用普通转发。升级后，已有连接和模型继续使用各自保存的版本。要切换，请在 **连接与模型 → 应用模板 → 指定模板版本** 选择对应的 CLI 版本，再应用到目标连接或模型。

要自定义规则：

1. 在 **模板库 → 新增模板**中选择一个模板作为基线。
2. 修改名称、UA、请求头或正文规则，**保存新版本**。
3. 预览或测试后，**应用**到指定连接或模型。

保存与应用分开。保存 v2 不影响仍绑定 v1 的连接；回退时选择历史版本重新应用。被引用的版本不能删除，归档不会中断已有绑定。JSON 导入只创建草稿，不自动保存或应用。

请求头支持覆盖、补缺、删除和保留；参数按 `defaults → overrides → remove` 处理。模板不能覆盖 Authorization、API key、Cookie 等认证头，也不执行用户脚本。默认保护模型、消息、工具与流式选择；计数接口不执行生成参数覆盖。

`@2` 的样本来自 Windows x64 上的 `claude -p`。它发送的 UA 是 `claude-cli/2.1.329 (external, sdk-cli)`。`@2` 给第三方 Messages 请求设置这个 UA，并补齐缺少的 beta 和 Stainless 等请求头。已有非空 beta 和原生 Claude 客户端头优先，会话头沿用已有值或宿主提供的会话 ID。请求正文原样转发。历史 `@1` 的正文兼容规则会补充系统提示和元数据，适合需要该行为的连接。

### Messages 反代要求提示缓存键

`gpt-6-astra-cc-format` 使用 Messages 接口。自动路由会识别这个精确模型名；连接若已固定为其他协议，请给该模型单独设置 Messages 覆盖。

当反代返回 `prompt_cache_key is required` 时，可复制 Claude Code 模板，在 **请求正文 → 提示缓存键（高级，反代）**中选择 **会话缓存键**，保存新版本，再仅应用到需要它的模型。插件在最终出站正文中按会话、模型和连接凭据作用域补缺，保留已有非空键，不向计数请求添加；未开启的模板不改变正文。

这是反代扩展，不是标准 Messages 必填字段。不要把 `{{session.id}}` 填入正文 defaults，它不会在该区域展开；也不要让所有会话共用一个固定值。缺少可用会话信息时会明确报错，不生成每次变化或跨会话共享的缓存键。

## 余额与签到

### 在 Magpie 用量页查看余额

UA PRO 中已配置的连接可以复用模型 Key 查询站点支持的用量接口：

- **NewAPI**：显示 Key 剩余额度；站点明确授权账号级查询时，才显示账号余额。Key 额度不等于账号总余额。
- **不限额 Key**：不会显示成零余额。站点额度倍率无法确认时，金额会标注估算。
- **仅支持累计消耗的站点**：显示已用金额与“余额未知”，不把未知余额当成 0。

在 **余额与签到**页点击 **刷新全部余额**，可同时读取站点账号余额和已配置连接的 Key 用量。Key 余额不依赖签到凭据；签到账号缺少凭据、读取失败或被停用时，不会阻止对应连接的 Key 余额查询。两类读数分别展示，不混合汇总。

用量刷新只查询数据，不会自动登录或签到。用量页显示的是添加到 UA PRO 的连接，余额是否可读取取决于站点接口与权限；目前不提供余额趋势图。

如果提示 **Key 用量接口返回的不是 JSON**，该接口可能返回了网页、验证页或空响应，不代表模型 Key 无效。已经能用 Cookie 读取站点账号余额时，请将该账号明确绑定到相应连接；不要用 Key 替代 Cookie，也不要绕过站点验证码。

填写连接地址和模型 Key 时，也可在 **余额与签到账号**旁点击 **在此添加 Cookie / 令牌（可选）**，就在当前页创建站点账号。连接名称、站点根地址会自动带入；选择 Cookie 或系统访问令牌并补充用户 ID 后，创建的账号会选入当前连接草稿，再点击 **保存连接**完成绑定。这个步骤不是必填项，跳过仍可正常保存和使用模型 Key。

账号保存只保存本地配置，不执行登录、刷新或签到，也不会把模型 Key 当作站点凭据。定时、额度倍率、历史记录和后续编辑仍在独立 **余额与签到**页管理。

### 添加签到账号

打开 **余额与签到 → 添加账号**，选择站点类型：

| 站点类型 | 签到所需凭据 |
|---|---|
| NewAPI | 站点根地址、数字用户 ID、登录 Cookie 或有签到权限的系统访问令牌；AnyRouter 官方站点只能用 `nap_` 访问令牌 |
| AgentRouter | 站点地址、登录用户名和密码；用户 ID 可留空，由成功登录确认 |

NewAPI 账号可以在账号编辑页或连接内的「在此添加 Cookie / 令牌」选择签到协议：

- **自动**（默认）：`https://anyrouter.top` 使用 `nap_` 访问令牌签到。在站点 `/security` 页面创建令牌，勾选 `profile:read`、`wallet:read`、`wallet:write`，认证方式选 **系统访问令牌**。插件先读站点月历，站点确认当天未签到时才提交一次。该站点已不接受登录 Cookie，Cookie 和 `sk-` 模型 key 会在联网前提示改用令牌。其他站点使用标准 New API 签到月历。现有账号自动采用这条规则。
- **标准 New API**：先查站点月历，仅在站点确认当天尚未签到时提交。站点省略余额统计字段时仍可核对用户 ID 并签到。
- **旧版 AnyRouter**：仍使用 `/api/user/sign_in` 的兼容站点可手动选此项，AnyRouter 官方站点已不再接受这种方式。认证方式选 **Cookie**，填写站点数字用户 ID 和含 `session` 的登录 Cookie。可直接粘贴浏览器请求中的整行 `Cookie:`。站点要求验证时，在站点页面完成验证并核对当日记录。

AnyRouter 官方站点的**余额和签到都不受协议选项影响**：即使保存的是“标准 New API”或旧版协议，仍按官方网页的 PAT 月历流程执行。余额需要 `profile:read`，签到状态需要 `wallet:read`，领取还需要 `wallet:write`。点击“签到”先核对站点月历；今天已签就更新为“今日已签到”，不再提交领取。余额刷新不会触发签到，也不会清除此前签到的“需要验证”记录；修复后可单独点击一次“签到”重新核对。首次余额查询失败且没有历史读数时显示“查询失败”，不会把空值称为缓存余额。

AgentRouter 通过登录领取每日额度，成功返回的 session 仅保存在本机，用于之后的余额查询。模型 API key 不能替代签到账号凭据。

更换 AgentRouter 密码时，编辑对应账号，直接输入新密码并保存。留空保留已存密码；要删除密码时，先清空输入框，再勾选“清除已存密码”。输入新密码后，清除选项会禁用。页面收到落盘确认后显示“登录密码已更新”，保存本身不验证站点是否接受该密码。旧编辑页保存时若提示账号已变更，请重新读取列表、关闭旧编辑框，再打开对应账号编辑。

同一站点身份有多个别名时，签到只复用相同登录凭据的结果。批量签到遇到别名凭据不一致会提示冲突；请选择密码正确的那一项单独签到，或先统一各别名的凭据。旧密码请求仍在进行时，新密码不会加入该请求；等待原请求结束后再手动签到。

添加账号后：

1. 在 **连接与模型 → 编辑连接 → 余额与签到账号**中选择对应账号并保存；仅在账号页填 Cookie、看到余额，还不代表该账号已绑定给宿主连接。
2. 从 Magpie 打开的管理页会把绑定同步到对应宿主账号。点击 **同步并返回 Magpie** 后，只有所有启用连接都获确认，才会结束本次宿主授权，由 Magpie 正常完成登录回调并恢复当前会话所属供应商的显示状态。独立 ID 超过 8 个槽位回退到主池时，从独立供应商打开的会话不会声称主 UA PRO 已恢复；回到主 UA PRO 打开管理并同步，才能恢复主行。其他 provider 会列出供分别核对。返回后刷新列表。若主 **UA PRO** 显示“已登录，但不在此列表中”，点 **加回来**，不要删除连接或重建 Key。

绑定不修改模型 Key、协议或模板。同站点、同数字用户 ID 的账号修改签到类型或登录用户名时，已有 PAT／Cookie 和余额记录保留；更换站点或用户 ID 不会沿用原账号凭据。

一般只能绑定同站点账号；AgentRouter 支持 `agentrouter.org` 与 `ps.air-outer.com` 的双地址配置。已删除或异站绑定会提示失效，不会自动换成另一个账号。站点要求验证码时，需前往站点完成验证。

### 经代理访问站点

Magpie 的「模型 → 供应商」一行是一个供应商。WebUI 概览显示的 `ua-pro` 是主供应商 **UA PRO**；点开它，在「账号」中查找连接对应的账号名。`UA PRO · 站点 ID` 是独立供应商，不是主供应商的账号列表。注册状态只表示已核对宿主账号记录，不代表该供应商行当前可见。

找不到主行时，在「查找供应商」搜账号名或 `ua-pro`，也可展开「已关闭的供应商」。如果主 UA PRO 显示“已登录，但不在此列表中”，点「加回来」；提示曾被收起时，在「＋ 添加供应商 → 已从 magpie 移除」找同一项。这个操作保留账号和已选模型，不需要删除连接或重新输入 Key。

UA PRO 的「代理地址」单独保存在 WebUI 的站点账号中，不会改动 Magpie 的供应商代理。

- 设置 **Magpie 供应商请求代理**：在 Magpie 的供应商列表中编辑对应 UA PRO 账号，打开 **高级 → 代理**，选择“全局代理”“直连”或“自定义”。一个供应商里的多个宿主账号还可分别设置代理。
- 设置 **UA PRO 站点账号代理**：本机直连不了站点（例如提示“无法连接站点”）时，在账号编辑页或连接内的「在此添加 Cookie / 令牌」填写 **代理地址（可选）**，例如 `http://127.0.0.1:7890`。它只用于这个站点账号的余额查询、签到和 AgentRouter 登录，不改变模型请求和连接 Key 用量。
- 站点账号代理留空时，UA PRO 沿用宿主为**本次请求**提供的代理。Magpie 的用量查询会选取账号代理；「立即签到」、管理页操作和定时签到不能保证拿到相同设置。要让签到固定走代理，请在该连接绑定的站点账号中填写地址。
- 独立管理工具不属于 Magpie 宿主上下文。填写站点账号代理时，独立工具也会使用它；留空时独立工具直连。
- UA PRO 站点账号目前只支持 `http://主机:端口` 形式的 HTTP 代理。Clash、v2rayN 等客户端填 HTTP 端口或混合端口；不支持 SOCKS、HTTPS 代理和带账号密码的地址。Magpie 自身的供应商代理支持类型以宿主设置为准。
- 代理没有运行、拒绝连接或返回代理自己的错误页时，提示“经代理访问站点失败”。站点本身返回的错误仍按站点原因显示。
- 代理只解决网络可达。AnyRouter / AgentRouter 返回已支持的 ESA `acw_sc__v2` 数据挑战时，插件在本次操作内处理边缘 Cookie，只重试一次只读 GET，不执行站点脚本。验证码、Cloudflare 验证或不支持的页面仍提示前往站点处理；登录和签到 POST 不因验证页而重发。是否能通过真实站点验证取决于站点当前规则。

### 每日定时签到

在账号编辑页开启定时签到，设置每天的时间和 IANA 时区，例如 `Asia/Shanghai`。

- 需要 Magpie 插件进程保持运行；关闭管理页面不影响定时任务。
- 独立运行 `node setup.mjs` 不启动定时签到。
- 开启定时后仍可手动签到；同日已尝试或领取时，插件定时器不会重复提交。
- 错过指定分钟不补跑，失败或结果未知不自动重试。
- 不要同时开启 Magpie 自身的自动签到计划，以免两套计划重复执行。

签到是否领取成功以站点返回为准。余额变化和消耗增量来自两次成功读取，不等于“今日用量”。

## 测试请求

| 测试层次 | 行为 |
|---|---|
| 本地转换预览 | 不联网，展示脱敏后的 URL、请求头、正文和规则变化 |
| 模型列表检查 | 读取模型目录，不证明模型可以生成回复 |
| 实际模型请求 | 经确认后发送一次请求，支持普通／流式，可能产生费用 |

发送前的确认框展示最终地址、模型、协议和模板。测试路径覆盖只影响本次测试；自定义正文不会因切换模型或协议而被静默覆盖。HTTP 200 中的错误 JSON 或错误 SSE 仍显示为失败。

### 验证入站、上游与出站 UA

发送一次请求后，在 Magpie **用量／请求记录**中找到对应记录，核对入站路径、上游路径和出站 UA。Responses 转发记录可这样阅读：

| 记录字段 | 示例与含义 |
|---|---|
| 入站 | `/v1/responses`：客户端请求 Magpie 时使用的接口 |
| 上游 | `/v1/responses`：Magpie 向模型服务转发时选择的接口；与入站相同表示没有跨协议转换 |
| 出站 UA | `codex_cli_rs/0.159.0 (Windows; x86_64) …`：该条记录显示的出站客户端标识，可核对是否使用了预期模板 |
| 流式、输入／输出用量和耗时 | 核对请求模式、模型及执行结果，不代表所有模型都具有相同能力 |

Messages 模型应核对上游路径为 `/v1/messages`；模型服务可能与客户端使用不同协议，要以上游路径为准。UA 是请求标识，不是账号授权证明；这一行记录也不能证明全部请求头和正文参数都已被上游接受。若要检查 `prompt_cache_key` 等字段，需查看对应请求的脱敏出站预览或实际请求正文，而不能仅凭 UA 判断。

## 数据与安全

从 Magpie 启动时，默认把数据保存在 **Magpie 配置目录下的 `ua-pro/`**，不写入可被升级或卸载替换的插件安装包。实际路径可在管理页 **设置 → 存储位置**查看。

| 默认文件（相对于数据目录） | 用途 |
|---|---|
| `ua-pro.json` | 模板、连接、绑定及本地保存的连接凭据 |
| `ua-pro.json.models.json` | 模型目录、来源与时间，不含 key |
| `accounts.json` | 站点账号、Cookie 和显式保存的登录凭据 |
| `schedule-claims/` | 每日签到防重复记录 |

`uaFile` 插件选项或 `UA_PRO_FILE` 环境变量可指定 UA 状态文件的绝对路径，其他账号数据随该目录保存。独立 `node setup.mjs` 的默认数据目录仍是插件的 `runtime/`；要与宿主使用相同数据，需明确指定同一个 UA 状态文件。

升级时，只会复制当前本插件安装目录中仍存在的配置到尚未使用的宿主持久目录，不覆盖已有数据，原文件保留。若旧安装目录已经被删除，缺失的 Key、Cookie 或模板不能从宿主登录引用恢复。

本地凭据以文件权限保护的明文保存，不是加密保险库。不要分享数据目录、`runtime/`、配置副本或含秘密的自定义请求头。仅连接自己拥有或已获授权的 API。

## 常见问题

**如何再次打开管理页？**

已登录后从 **模型 → 供应商 → UA PRO → 添加另一个 UA PRO 账号 → 打开 UA PRO 管理**进入，不必回插件中心找设置。终端也可执行 `magpie plugin login ua-pro`。管理会话过期后需重新打开，刷新页面不能延长授权。

**宿主能获取模型，独立管理工具却失败？**

独立 Node 进程不继承 Magpie 账号代理。可从 Magpie 打开管理页，或为独立进程配置网络环境。站点账号的余额和签到可以在账号里单独填写代理地址，见[经代理访问站点](#经代理访问站点)。

**Magpie 原生菜单的“测试此模型”是灰色？**

当前宿主可能把插件的 Gemini 模型标记为不可独立测试。本版不修改宿主菜单；请打开 **UA PRO 管理 → 连接与模型 → 对应连接的测试**，选择模型后点击 **发送实际测试**，核对连接和最终地址再确认发送。模型列表检查只读取目录，不验证生成能力。

**模型列表成功，生成却返回 404？**

检查上游协议、协议根路径和模型引用。目录读取成功不代表站点支持该生成接口。

**保存后为什么没有生效？**

模板要先保存、再应用。若连接仅在独立管理工具保存，从 Magpie 打开管理页后点击 **同步到宿主**。宿主已确认注册但列表尚未更新时，重新打开供应商列表即可，不需要重启插件。

## 反馈与许可

- [GitHub 仓库](https://github.com/1466109846/ua-pro)
- [问题反馈](https://github.com/1466109846/ua-pro/issues)
- [npm 包](https://www.npmjs.com/package/opencode-claude-code-ua)

本项目按 MIT 许可分发。为使发行包只保留插件本体、README 和 CHANGELOG，完整许可与第三方说明集中保留如下。

### 第三方代码说明

- Profile 配置、设置服务、New API 账号与调度以及部分界面基于 `magpie-codex-profile` 0.7.0，按 MIT 许可复用和适配。原始作者：Magpie Codex Profile contributors。
- 初始 Codex / Claude 转换模板及部分兼容算法参考并适配 MIT 项目 [FischelChern/sub2api-magpie-plugin](https://github.com/FischelChern/sub2api-magpie-plugin) 0.4.16，固定提交 `a22d079b241e630fc05d4ed2890580156c7828dd`。
- AnyRouter 的 ESA 数据挑战与站点接口处理参考 MIT 项目 [Guardinary/opencode-anyrouter-auth](https://github.com/Guardinary/opencode-anyrouter-auth)；AgentRouter 的站点请求处理参考 MIT 项目 [roiding/opencode-agentrouter-auth](https://github.com/roiding/opencode-agentrouter-auth)。对应版权声明为 Copyright (c) 2026 alexcarterio and contributors；AnyRouter 项目另含 Portions Copyright (c) 2026 ZhaoJun233。
- 未包含参考项目的用户配置、凭据、抓包、截图或其他运行数据。

兼容模板用于已获授权的上游 API，不提供订阅 OAuth、设备认证、账单签名或额外访问权限。

### MIT License

```text
MIT License

Copyright (c) 2026 Magpie Codex Profile contributors
Copyright (c) 2026 sub2api-magpie-plugin contributors
Copyright (c) 2026 Claude Code UA contributors
Copyright (c) 2026 alexcarterio and contributors
Portions Copyright (c) 2026 ZhaoJun233

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 更新日志

- [完整更新日志](CHANGELOG.md)
- [GitHub Releases](https://github.com/1466109846/ua-pro/releases)
