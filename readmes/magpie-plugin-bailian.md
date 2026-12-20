# Bailian Complete for Magpie

`magpie-plugin-bailian` 是面向 Magpie 的阿里云百炼完整供应商插件，提供三类能力：

- **对话模型**：用百炼 API Key 从 `/models` 自动获取可用模型，并过滤 embedding、rerank、TTS、ASR、图像和视频生成等非对话模型。
- **模型推理**：把百炼 OpenAI-compatible 端点注册为 Magpie provider，由 Magpie 直接转发对话请求，不需要本地网关。
- **余额卡片**：推荐通过阿里云浏览器 OAuth 换取临时 STS 凭据，再调用 BSS OpenAPI 查询余额；也兼容只读 RAM AccessKey。主指标为可用额度与有效代金券的合计；有有效代金券时按每张券分别显示剩余额度进度条和到期提示。

插件注册的 provider ID 为 `bailian-billing`，显示名为 `Bailian Complete`。插件不会覆盖或修改用户已有的自定义 `bailian` provider。

## 登录方式

支持三种登录方式：

1. **Bailian API Key + 阿里云浏览器授权（推荐）**：同时启用模型、推理和余额卡片，不需要创建长期 RAM AccessKey。
2. **Bailian API Key + RAM AccessKey（手工兼容）**：组织限制 OAuth，或希望使用固定只读凭据时使用。
3. **Bailian API Key only（仅模型）**：只启用模型和推理，不查询余额。

各凭据的用途如下：

- **Bailian API Key**：调用百炼 `/models` 和 OpenAI-compatible 推理接口，通常以 `sk-` 开头。
- **浏览器 OAuth 登录**：只用于换取查询余额和代金券的临时 STS 凭据。OAuth token 不充当百炼 API Key；STS 凭据只保存在内存缓存中，不写入磁盘。
- **RAM AccessKey ID / Secret（兼容方式）**：只用于查询阿里云账户余额和代金券，不会发给百炼模型接口。

完整登录会在保存前同时校验 `/models`、`QueryAccountBalance` 和 `QueryCashCoupons`。只要任一接口鉴权或权限校验失败，就不会保存登录。

浏览器授权复用阿里云 CLI 的公开 `official-cli` OAuth 应用与 PKCE 流程，不依赖本机安装 `aliyun` CLI，也不需要自行创建 OAuth 应用。阿里云官方流程说明见 [配置阿里云 CLI OAuth 凭证](https://help.aliyun.com/zh/cli/oauth-credentials)。

## 准备凭据

### Bailian API Key

在阿里云百炼控制台创建 API Key，并确认它属于要使用的业务空间。中国站默认端点为：

```text
https://dashscope.aliyuncs.com/compatible-mode/v1
```

如果使用百炼业务空间专属域名，请在插件选项中设置 `baseURL`。

### 浏览器 OAuth

使用前需完成以下阿里云侧配置：

- 若账号尚未安装 `official-cli`，由管理员进入 RAM 控制台的“集成管理 > OAuth 应用”，安装官方 CLI 应用。
- RAM 用户或角色需由管理员加入 `official-cli` 的“允许访问的身份”列表。主账号也需确认已安装该应用；SSO 角色按相同方式加入允许访问身份。
- 登录身份必须具备 `bss:DescribeAcccount` 和 `bss:DescribeCoupons` 权限。RAM 用户请绑定下方的最小只读策略。

登录期间，插件会尝试在 `127.0.0.1` 的 `12345`–`12349` 中监听一个可用端口，以 `/cli/callback` 作为回调地址，并使用 PKCE 和随机 `state` 完成授权。监听只在登录期间存在，授权完成、取消或 5 分钟超时后关闭。

授权成功后，插件会用 OAuth access token 换取临时 STS 凭据，再用 STS 签名调用 BSS。插件只在 STS 距到期超过 60 秒时复用缓存，否则重新换取；STS 不会写入磁盘。OAuth access token 和可轮换的 refresh token 由 Magpie 保存在本地 `plugin-auth.json` 中。服务端返回 refresh token 时，Magpie 会在 access token 到期前自动刷新，不需要重复进行浏览器登录；如果服务端未返回 refresh token，本次登录仍然有效，但 access token 到期后需要重新登录。

### 只读 RAM AccessKey（兼容方式）

组织不允许使用 OAuth，或需要使用固定只读凭据时，可使用这种兼容方式。不要使用主账号 AccessKey，也不要授予 `AdministratorAccess`。建议新建只读 RAM 用户并授予以下最小自定义策略：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "bss:DescribeAcccount",
        "bss:DescribeCoupons"
      ],
      "Resource": "*"
    }
  ]
}
```

`bss:DescribeAcccount` 是阿里云 BSS 的原始拼写，`Acccount` 不要改成 `DescribeAccount`。这两个 Action 分别对应 `QueryAccountBalance` 和 `QueryCashCoupons`。

只在 OAuth 不适用时才为该 RAM 用户创建 AccessKey，并妥善保存 AccessKey ID 与 AccessKey Secret。仅启用模型时不需要阿里云余额凭据。

## 安装

从 npm 安装：

```powershell
magpie plugin add npm:magpie-plugin-bailian
```

也可以直接从 GitHub 安装：

```powershell
magpie plugin add github:OOU-YEE/magpie-plugin-bailian
```

安装后登录：

```powershell
magpie plugin login bailian-billing
```

登录记录由 Magpie 保存在其数据目录下的 `plugin-auth.json` 中。Windows 默认路径为 `%USERPROFILE%\.config\magpie\plugin-auth.json`，可通过 `magpie data` 查看实际目录。不要把该文件提交到 Git 或发送给他人。

首次安装后，如果 `magpie providers` 里还没有出现 `bailian-billing`，先打开 Magpie 或启动 `magpie serve`，让插件宿主完成首次发现，再执行 `magpie sync`。

## 模型与推理

插件按以下方式请求模型列表：

```text
<baseURL>/models?limit=100&after=<last_id>
```

并按 `has_more` 和 `last_id` 翻页，最多读取 20 页。模型列表会去重，并过滤已知的非对话模型。模型定义通过 `@ai-sdk/openai-compatible` 接入，`api.url` 指向配置的 `baseURL`，推理请求由 Magpie 直接发送到百炼。

百炼 `/models` 只返回模型 ID、创建时间和归属等基础信息，不提供完整的上下文和输出上限。插件会根据模型 ID 推断视觉、推理、工具调用、上下文和输出限制；默认值只是保守估计，模型能力或限额调整时请以阿里云百炼官方文档为准。

模型列表刷新行为：

- `/models` 返回 401 或 403 时，插件会让 Magpie 将该登录标记为失效。
- 网络错误、429、5xx 或响应异常时，回退到上一次同步到的模型列表，避免已有模型突然消失。
- 没有模型登录记录时，不会请求 `/models`。

## 余额卡片

启用余额功能后，用量卡片只展示余额，不包含本月费用或其他消费统计；消费统计由 Magpie 单独记录。

卡片以**可用额度 + 有效代金券**为主指标，数据来自：

- **可用额度**：来自 `QueryAccountBalance.AvailableAmount`。
- **有效代金券**：从 `QueryCashCoupons` 中筛选状态为 `Available`、已生效且尚未过期的券，并将其剩余余额计入合计。

插件把两者相加后作为顶层 `balance` 返回，例如可用额度为 `¥1,234.50`、有效代金券为 `¥263.68` 时：

```text
¥1,498.18
```

有有效代金券时，`windows` 中每张有效代金券各对应一个独立的 `代金券` 窗口：

- 每张券的剩余额度 / 面额
- 剩余百分比
- 每张券的剩余金额、到期时间和倒计时

例如有两张有效代金券，面额分别为 `¥300.00`、`¥80.00`，剩余分别为 `¥200.00`、`¥63.68`，则会显示两条进度条：一条是 `200 / 300 元 · 剩余 66.7%`，另一条是 `63.68 / 80 元 · 剩余 79.6%`，并各自显示到期提示。面额取 `NominalValue`，缺失时以当前余额代替。

顶层 `balance` 仍保留可用额度与所有有效代金券的合计。没有有效代金券时 `windows` 为空，用量页仍可显示 “Balance over time” 曲线；有代金券窗口时，Magpie 当前不会绘制该余额历史曲线，因为 Magpie 只在 `balance` 非空且 `windows` 为空时记录余额历史。

注意：

- 可用额度没有可用的“总额”和“已用百分比”，因此不会单独绘制进度条；没有有效代金券时，卡片只显示余额和历史曲线。
- `QueryCashCoupons` 返回的是整个阿里云账号的代金券，可能包含不适用于百炼的券；每个代金券窗口对应其中一张有效券。
- 主指标里的可用额度直接采用 `QueryAccountBalance.AvailableAmount`，插件只在其上叠加有效代金券；不要把它理解为阿里云控制台的“可用余额”口径。
- 仅模型登录不会显示余额；用量卡片会提示重新登录，并在重新登录时选择浏览器授权或只读 RAM AccessKey。

## 可选配置

默认模型端点为：

```text
https://dashscope.aliyuncs.com/compatible-mode/v1
```

默认 BSS 余额端点为：

```text
https://business.aliyuncs.com/
```

可通过插件选项覆盖。以下示例使用中国北京业务空间的专属模型域名：

```powershell
magpie plugin options github:OOU-YEE/magpie-plugin-bailian '{"baseURL":"https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1"}'
```

国际站需将 `oauthSite` 设为 `INTL`；该选项控制 OAuth 登录站点和默认 BSS 端点，默认值为 `CN`。国际站示例：

```json
{
  "baseURL": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  "endpoint": "https://business.ap-southeast-1.aliyuncs.com/",
  "oauthSite": "INTL"
}
```

若通过其他 spec 安装，请将命令中的 `github:OOU-YEE/magpie-plugin-bailian` 替换为对应安装 spec；也可以在 Magpie 桌面端的插件选项界面填写。`baseURL` 和 `endpoint` 必须是 HTTPS 地址，不能包含用户名、密码、query 或 fragment。切换 `oauthSite` 后必须重新登录；修改 `baseURL` 后，新配置会用于后续模型请求，重新登录可同步更新登录元数据。

## 验证

```powershell
magpie sync
magpie providers
magpie models
magpie quota bailian-billing
```

- `magpie providers` 中应出现 `bailian-billing` / `Bailian Complete`。
- `magpie models` 中应出现动态同步的百炼对话模型，例如 `bailian-billing/qwen-plus`。
- `magpie quota bailian-billing --json` 中应包含可用额度与有效代金券合计的顶层 `balance`；有有效代金券时 `windows` 中每张有效券各有一个 `代金券` 窗口（含 `used`、`amount`、`limit`、`unit`，有到期时间的券还带 `runsOutAt`、`runsOut`）；无有效代金券时 `windows` 为空。当前输出中 `kind` 为 `balance`。
- 没有有效代金券时，连续成功读取两次后，用量页的余额卡片应显示 “Balance over time” 曲线；有有效代金券时，应逐张显示代金券进度条和到期提示。
- 可以在 Agent 中选用 `bailian-billing/<model-id>`，或运行 `magpie provider test bailian-billing <model-id>` 检查推理链路。

## 刷新、缓存与错误处理

- 余额读取成功后会在内存中缓存 60 秒，不同凭据不共用缓存；不写磁盘缓存。
- 余额查询遇到网络错误、HTTP 429 或 5xx 时自动重试一次，重试时生成新的签名 nonce。
- OAuth 登录失效、refresh token 被拒绝，或 RAM AccessKey / Secret 被拒绝时，余额卡片会标记登录失效，并提示重新登录。
- 插件使用 OAuth access token 换取 STS；STS 只在内存中缓存，距到期不足 60 秒时重新换取，不写入磁盘。
- OAuth access token 到期前 120 秒由 Magpie 触发刷新；服务端返回新的 refresh token 时，以新值替换旧值。未获得 refresh token 时不执行刷新，access token 到期后提示重新登录。
- RAM 权限不足时会明确提示缺少 `bss:DescribeAcccount` 或 `bss:DescribeCoupons`。
- 登录失败时，浏览器回调页和 Magpie 提示会尽量附带服务端返回的 HTTP 状态码或错误码（如 `invalid_grant`、`unauthorized_client`、`Forbidden.RAM`），用于区分 OAuth 应用授权、凭据和 BSS 权限问题。
- 余额查询失败时卡片显示错误；仅代金券查询失败时，会回退为“可用额度”“现金余额”和一条标有读取失败的“有效代金券”提示。
- 错误信息会移除 API Key、AccessKey、Secret、签名等敏感字段并限制长度。

## 安全说明

- 模型请求只发往配置的百炼 HTTPS `baseURL`；余额请求只发往配置的阿里云 BSS HTTPS 端点。
- OAuth 登录、刷新和 STS 换取只发往阿里云官方 OAuth 端点：中国站为 `signin.aliyun.com` 和 `oauth.aliyun.com`，国际站为 `signin.alibabacloud.com` 和 `oauth.alibabacloud.com`。
- 插件只在浏览器 OAuth 登录期间尝试监听 `127.0.0.1:12345`–`12349` 中的一个端口，授权完成、取消或超时后关闭；不发送遥测，也不接管或覆盖自定义 `bailian` provider。
- API Key、OAuth access / refresh token 由 Magpie 保存在本地登录记录中；临时 STS 凭据只保存在插件内存中。手工 RAM AccessKey 也会由 Magpie 保存在本地。
- OAuth 使用阿里云 CLI 的公开 `official-cli` 应用和 PKCE，不内嵌客户端密钥。
- 建议 RAM 用户只授予上述两个 BSS 只读 Action，并定期轮换 AccessKey；怀疑泄露时立即在 RAM 控制台禁用并删除。
- 卸载插件后，如需彻底清除本地登录记录，优先在 Magpie 中删除对应登录。若手工编辑 `plugin-auth.json`，只删除属于该 provider 的记录，不要删除其他 provider 的记录或整个文件。

## 本地开发

需要 Node.js 20.10 或更高版本。插件本身零第三方运行时依赖。

```powershell
npm run check
npm test
npm pack --dry-run
```

## License

[MIT](LICENSE)
