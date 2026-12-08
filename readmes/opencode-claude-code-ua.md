# UA PRO

UA PRO 是 Magpie 的上游连接与请求模板插件。它把模型服务的地址、Key、模型和模板放在一个管理页中，按连接或模型调整出站请求的 User-Agent、请求头和正文规则。

支持 **OpenAI Responses、Anthropic Messages、Chat Completions、Gemini** 四种协议。模板随插件提供，可复制修改、保存版本和回退；另提供站点余额查询与签到。

## 安装

在 Magpie **插件 → 添加插件**的手动添加框中填写：

```text
github:1466109846/ua-pro#v4.1.0
```

也可在终端执行：

```sh
magpie plugin add "github:1466109846/ua-pro#v4.1.0"
magpie plugin login ua-pro
```

此版本通过 [GitHub Releases](https://github.com/1466109846/ua-pro/releases) 提供。使用上面的指定版本来源；npm 同名包不代表此版本。安装后可在管理页侧栏核对实际运行版本。

## 开始使用

1. **打开管理页**：首次配置时选择 **登录 → 打开 UA PRO 管理**。已登录后，从 **模型 → 供应商 → UA PRO → 添加另一个密钥／账号 → 打开 UA PRO 管理**进入，也可执行 `magpie plugin login ua-pro`。
2. **添加连接**：在 **连接与模型**中填写名称、上游 Base URL、认证方式和 API key，点击 **获取模型**，选好模型后保存。
3. **选择模板**：可先用 **自动**，或在 **应用模板**中选择具体模板版本。一个连接可以使用统一模板，也可以给某个模型单独指定。
4. **测试并使用**：打开连接的 **测试**，核对模型、协议、地址和模板，确认发送实际测试。完成后点击 **同步并返回 Magpie**，在宿主中选择对应供应商和模型。

只需要快速接入时，也可选择 **连接上游 API key**，按提示填写地址、Key 和模板。

普通连接显示在 **UA PRO** 的账号列表里；勾选 **在 Magpie 中独立显示此站点**后，会显示为 **UA PRO · 站点 ID**。最多支持 32 个独立站点，每个站点可以有多个账号。槽位用满时保留连接配置并提示处理，不会把新独立站点合并到 UA PRO。

Agent 连接的是 **Magpie 本地网关**，使用网关密钥。模型引用为 `ua-pro/<模型 ID>`，独立站点为 `ua-pro-<站点 ID>/<模型 ID>`；上游 API key 填在连接中。

## 提供哪些模板

`@1`、`@2` 表示模板修订号，与表中的客户端版本不同。内置模板只读，修改时先复制；Claude Code VS Code 模板是随插件初始化的可编辑模板。

| 模板 | 适用协议 | 作用 |
|---|---|---|
| **Codex @1** · 客户端 0.159.0 | Responses | 补充 Codex 的 UA、版本及会话相关请求头，保留请求正文。新建 Responses 连接的自动选择。 |
| **Codex @2** · 客户端 0.159.0 | Responses、Chat Completions、Gemini | 将 Codex 请求头模板扩展到更多协议；Responses 专用规则仅在对应协议下生效，保留请求正文。需手动选择。 |
| **Claude Code @2** · CLI 2.1.329 | Anthropic Messages | 补充 Claude Code UA、缺失的兼容请求头和会话信息，保留请求正文。新建 Messages 连接的自动选择。 |
| **Claude Code @1** · CLI 2.1.296 | Anthropic Messages | 历史兼容模板；除请求头外，还会为第三方请求补充身份提示词和 `metadata.user_id`。适合需要这些正文规则的连接或旧版本回退。 |
| **Claude Code VS Code 2.1.316** | Anthropic Messages | 使用 VS Code／Agent SDK 风格的 UA、beta 和 Stainless 请求头，保留请求正文；可作为自定义模板的起点。 |
| **Antigravity CLI @1** · 客户端 1.1.22 | Gemini | 补充 Antigravity CLI 的 UA，保留 Gemini 请求正文。新建 Gemini 连接的自动选择。 |

**自动选择**按连接实际使用的协议匹配：Responses → Codex @1，Messages → Claude Code @2，Gemini → Antigravity CLI @1；Chat Completions 默认不套用模板。已有连接保留保存时绑定的版本，不会因插件更新自动切换。

模板调整的是请求格式与客户端标识，不会增加账号权限，也不会让上游凭空支持另一种协议。选择时先确认模型实际使用的接口。

### 自定义与切换版本

在 **模板库**复制一个模板，修改 UA、请求头或正文规则，**保存新版本**，再**应用**到目标连接或模型。保存版本不会自动替换已有绑定；回退时重新应用历史版本即可。

模板不能覆盖 API key、Authorization、Cookie 等认证头。需要给反代添加 `prompt_cache_key` 时，可在自定义模板的 **请求正文 → 提示缓存键**中开启会话缓存键，只应用到要求该字段的模型。

## 余额与签到（可选）

模型 Key 可以查询站点支持的 Key 用量接口。账号余额和签到需要单独配置站点凭据，不影响模型连接的使用。

### 签到支持站点

在 **余额与签到 → 添加账号**中选择站点类型与对应模板：

| 站点／模板 | 所需凭据 | 签到方式 |
|---|---|---|
| **AnyRouter 官方站点 [anyrouter.top](https://anyrouter.top)** | 数字用户 ID，以及在 `/security` 创建的 `nap_` 访问令牌，勾选 `profile:read`、`wallet:read`、`wallet:write`。 | 选择 NewAPI 类型、系统访问令牌认证；读取月历后领取。模型 Key 和登录 Cookie 不能代替访问令牌。 |
| **AgentRouter [agentrouter.org](https://agentrouter.org)** | 站点地址、登录用户名和密码；用户 ID 可由成功登录确认。 | 选择 AgentRouter 类型，通过登录接口签到。查询余额仍需有效的 Cookie 或账号令牌及数字用户 ID。 |
| **NewAPI 兼容站点** | 站点地址、数字用户 ID、登录 Cookie 或有相应权限的系统访问令牌。 | 选择 NewAPI 类型，站点需启用并兼容 `/api/user/checkin` 月历接口。 |
| **Sub2API Panel**（如星驰／Xingchi） | API 站点地址、账号标识（邮箱或登录名）、Web Token；可选刷新令牌。 | 选择 Sub2API 类型和 Panel 模板，使用 `/api/v1/user/checkin`。 |
| **Sub2API Custom**（如 ChatflowsAI、OmniAI） | 同上。 | 选择 Custom 模板，使用 `/api/checkin/status` 和 `/api/checkin`。 |
| **Sub2API Redeem**（如 Apifuli、Apikey Casa） | 同上。 | 选择 Redeem 模板，使用 `/api/v1/redeem/checkin`。 |

Sub2API 的站点名称是接口模板示例，需按站点实际接口选择，并自行提供有效凭据；不代表已逐站完成真实账号验证。站点要求验证码或浏览器验证时，需用户自行完成。

Sub2API 在 **余额与签到 → 添加账号 → 站点类型**中选择，也可在连接的添加站点账号表单中选择。先登录自己的站点，在浏览器开发者工具的 **Application → Local Storage** 中获取 `auth_token`，填入 **Web Token**；`refresh_token` 可填入刷新令牌。模型 API key 不能代替 Web Token。账号标识用于区分同一站点的多个账号，请为同一个账号保持一致。

Sub2API 的三个签到变体对应不同站点接口：**Panel** 使用 `/api/v1/user/checkin`（如星驰），**Custom** 使用 `/api/checkin/status` 和 `/api/checkin`（如 ChatflowsAI、OmniAI），**Redeem** 使用 `/api/v1/redeem/checkin`（如 Apifuli、Apikey Casa）。按站点实际实现选择，填写 API 根地址；网页登录地址与 API 地址不同时，可另填登录地址作为备忘。签到前读取状态，提交结果不确定时记录“结果未确认”，不自动重试。

Sub2API **余额接口**默认自动识别，依次读取 `/api/v1/user/profile`、`/api/v1/auth/me`、`/api/v1/users/profile`，仅在接口返回 404 或 405 时切换；也可在账号表单中指定其中一个接口。使用 Web Token 读取 `data.balance`，按填写的单位显示，支持六位小数及负余额；专用余额、冻结余额不叠加到账户钱包。接口未提供的累计用量、请求数显示为“未知”，余额变化不当作消费统计。余额查询或签到状态读取遇到 401 时，可用刷新令牌续期一次，更新后的令牌保存在本机。

保存账号后，在 **连接与模型 → 编辑连接 → 余额与签到账号**中绑定它，再保存连接。也可在编辑连接时点击 **在此添加 Cookie / 令牌（可选）**。

- **刷新余额**只读取数据，不触发签到。Key 剩余额度与站点账号总余额分开显示；查询失败不等于余额为零。
- **定时签到**在账号中设置时间与时区，需要 Magpie 插件保持运行。不要同时开启两套自动签到计划。
- **站点账号代理**可填写 `http://127.0.0.1:端口`，用于该账号的余额、签到和登录；模型请求代理仍在 Magpie 的供应商／账号设置中配置。

## 常见问题

**Magpie 的 Gemini「测试此模型」为什么是灰色？**

部分宿主版本未放开 Google 插件的测试入口，上游已有 [#3460](https://github.com/yetone/magpie/issues/3460) 和 [#6596](https://github.com/yetone/magpie/issues/6596)。目前请在 **UA PRO 管理页 → 连接与模型 → 测试**中发送实际测试。此问题等待 Magpie 上游修复，插件不修改或替换宿主程序。

**能获取模型，为什么实际请求失败？**

模型列表检查只验证目录可读。生成请求还取决于模型权限、上游协议和接口路径；先在测试页核对这些信息。实际测试会发出请求，可能产生费用；本地转换预览不联网。

**配置保存在哪里？**

从 Magpie 启动时，数据保存在 **Magpie 配置目录下的 `ua-pro/`**，实际位置见管理页 **设置 → 存储位置**。备份该目录即可保留连接、模板和站点账号。凭据以明文保存在本机文件中，不要公开上传或分享。

**可以独立打开管理页吗？**

可以。安装 Node.js 22 或以上，在插件目录运行 `node setup.mjs`，打开终端给出的本机链接。独立工具默认使用自己的 `runtime/` 数据；如需与 Magpie 共用配置，用 `UA_PRO_FILE` 指向相同的状态文件，再从宿主管理页同步连接。

## 反馈与许可

- [GitHub 仓库](https://github.com/1466109846/ua-pro)
- [问题反馈](https://github.com/1466109846/ua-pro/issues)
- [npm 包](https://www.npmjs.com/package/opencode-claude-code-ua)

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
