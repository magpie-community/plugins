# Bailian Student Edition for Magpie

`magpie-plugin-bailian`（Bailian Student Edition）是面向阿里云百炼用户的 Magpie 插件，尤其适合领取学生 300 元抵扣金的用户。**核心用途是把已确认适用于百炼的代金券余额和到期时间直接显示在 Magpie 里**；账户可用额度、待确认代金券和不适用百炼的代金券分开显示，不再混成一个数字。

> Student Edition 是社区插件的产品定位，不代表阿里云或百炼官方版本。插件仍支持非学生百炼用户，也保留完整的模型发现与推理能力。

插件提供三类能力：

- **余额卡片（重点）**：推荐通过阿里云浏览器 OAuth 换取临时 STS 凭据，再调用 BSS OpenAPI 查询余额；也兼容只读 RAM AccessKey。主指标只统计**已确认适用于百炼的有效代金券余额**；账户可用额度、待确认券和不适用百炼的券分开展示。有已确认的百炼券时，按每张券显示剩余额度进度条和到期提示。
- **对话模型**：用百炼 API Key 从 `/models` 自动获取可用模型，并过滤 embedding、rerank、TTS、ASR、图像和视频生成等非对话模型。
- **模型推理**：把百炼 OpenAI-compatible 端点注册为 Magpie provider，由 Magpie 直接转发对话请求，不需要本地网关。

插件注册的 provider ID 仍为 `bailian-billing`，显示名为 `Bailian Student Edition`；npm 包名和仓库名仍是 `magpie-plugin-bailian`，不影响已有安装与更新。插件不会覆盖或修改用户已有的自定义 `bailian` provider。

## 适合谁

- 用阿里云百炼，尤其是领取学生 300 元抵扣金、想随时知道还剩多少和什么时候到期的用户。
- 希望在 Magpie 里直接切换百炼模型并查看余额，不想额外装本地网关的人。
- 账户里同时有其他阿里云代金券、需要区分“百炼能用”和“待确认”的用户。

## 登录方式

支持三种登录方式。想启用余额卡片，选 1（推荐）或 2；只启用模型和推理、不查询余额，选 3。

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

## 快速开始：查看余额

1. 按上方“安装”安装插件。
2. 执行 `magpie plugin login bailian-billing`，填写 Bailian API Key，并完成浏览器 OAuth 授权（或选择只读 RAM AccessKey）。
3. 执行 `magpie quota bailian-billing`，或在 Magpie 用量页查看余额卡片。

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

这是插件的核心功能。启用余额功能后，用量卡片只展示余额，不包含本月费用或其他消费统计；消费统计由 Magpie 单独记录。

### 额度口径

主指标是**百炼专用抵扣额度**：只统计 `QueryCashCoupons` 中状态有效、已生效、未过期，并且已由规则确认适用于百炼的代金券余额。它不再直接叠加 `QueryAccountBalance.AvailableAmount`，也不再默认把所有有效代金券都算进去。

| 数据项 | 含义 | 是否计入主指标 |
|---|---|---|
| `bailianCouponBalance` | 已确认适用于百炼的有效代金券余额 | 是 |
| `studentCouponBalance` | 已确认属于学生活动的百炼可用券余额；没有已验证学生规则时为 `null` | 是，且属于 `bailianCouponBalance` 的子集 |
| `otherBailianCouponBalance` | 其他已确认适用于百炼的代金券余额 | 是 |
| `unknownCouponBalance` | 适用范围未知或字段不足的有效代金券余额 | 否，单独展示 |
| `notBailianCouponBalance` | 已确认不适用于百炼的有效代金券余额 | 否，单独展示 |
| `accountAvailableAmount` | 阿里云账户可用额度，来自 `QueryAccountBalance.AvailableAmount` | 否，单独展示 |

券查询成功时，`summarizeCoupons()` 计算上述券字段，`buildUsage()` 将结果带入卡片对象，并补充 `accountAvailableAmount`；Magpie 界面通过 `windows` 展示这些金额。学生认证用户常见的场景是一张 300 元抵扣金。如果 BSS 返回的 `ApplicableProducts` 和 `ApplicableScenarios` 匹配已验证规则，它会进入 `bailianCouponBalance`。页头（`plan`）显示 `阿里云百炼 · 云工开物学生券`，卡片只保留必要信息：

```text
阿里云百炼 · 云工开物学生券
¥263.68

学生券          12% (36.32 / 300 元)
学生券          2027-11-27 到期
```

以上金额仅为界面示例。当前学生规则已用脱敏后的真实 `QueryCashCoupons` 样例验证，不会仅凭券名称或 300 元面额判断。

卡片内容：

- 学生券进度条（`学生券`，含 `used`、`amount`、`limit`、`unit`、`runsOutAt`、`runsOut`）和一行到期摘要（`2027-11-27 到期`）；剩余金额由 Magpie 顶层 `balance` 显示，不再重复成行。多张已验证学生券合并为一条进度与合计，到期时间取最近的一张。
- 学生身份已确认但面额缺失或不可信时，不绘制进度条，只显示一行 `面额未确认 · 到期`。
- 非学生百炼券各自保留 `百炼可用代金券` 进度条；有其他百炼券余额时显示 `其他百炼券` 汇总行，为 0 时不显示。
- `待确认代金券` 和 `不适用百炼的代金券` 只在存在时显示，标注“不计入百炼额度”。
- `阿里云账户可用额度`（或现金余额）只在大于 0 时显示，标注“独立口径”。
- `数据状态` 只在缓存命中（`缓存 · 查询于 <时间>`）时显示；实时读取不显示该行，查询失败时直接显示错误，不回退到过期缓存。

### 券分类规则

分类逻辑在 `bss.mjs` 的 `classifyCoupon()`，规则配置在 `coupon-rules.mjs`。当前规则版本为 `2`，按规则顺序匹配：

- `student-300-bailian`：`ApplicableProducts` 精确为“通用（不适用商品名单除外）”、`ApplicableScenarios` 包含“阿里云按量付费账单”、`Description` 包含“云工开物学生专属”、`NominalValue` 为 300，且 `GrantedTime` 位于 `2025-11-11` 至 `2027-03-31` 时，归为 `bailian` 并标记 `student: true`，置信度 `verified`。
- `aliyun-generic-or-bailian-payg`：`ApplicableProducts` 的产品项精确为“通用”或“通用（不适用商品名单除外）”（避免把“通用型NAS”这类产品名误判为通用券），或包含“百炼”产品名，且 `ApplicableScenarios` 包含“按量付费账单”时，归为 `bailian`，置信度 `verified`。
- `aliyun-other-products`：`ApplicableProducts` 非空，且既没有上述通用产品项也没有“百炼”产品名时，归为 `not_bailian`，置信度 `verified`。
- 其他情况，包括缺少 `ApplicableProducts` 或 `ApplicableScenarios`、场景只有“新购”、或没有匹配到已验证规则，一律归为 `unknown`，不计入百炼额度。

规则可以声明 `validFrom` / `validUntil` 控制规则本身的有效时间；匹配条件中的 `grantedFrom` / `grantedUntil` 则按券的 `GrantedTime` 判断领取时间。当前两条通用规则不设截止时间；学生规则按领取时间限定在 `2025-11-11` 至 `2027-03-31`，因此活动结束后，已领取且在有效期内的学生券仍能继续归类。

规则来源：

- [QueryCashCoupons 官方文档](https://help.aliyun.com/zh/user-center/developer-reference/api-bssopenapi-2017-12-14-querycashcoupons)：`ApplicableProducts`、`ApplicableScenarios`、`Balance`、`NominalValue`、`Status`、`EffectiveTime`、`ExpiryTime` 等字段定义。
- [“云工开物”高校计划-阿里云百炼活动](https://docs.bailian.console.aliyun.com/zh/model-studio/introduction-to-yungongkaiwu)：学生 300 元抵扣金可抵扣百炼后付费模型服务，以及按领取时间区分的商品/模型限制。

**学生券身份按当前 BSS 字段自动标记。** 规则依据 2026-12-21 查询到的脱敏样例启用：`ApplicableProducts` 为“通用（不适用商品名单除外）”、`Description` 为“阿里云云工开物学生专属代金券”、面额 300 元，且适用场景包含按量付费账单。若后续活动字段变化，应更新 `coupon-rules.mjs` 中的匹配条件、来源、测试和规则版本，而不是放宽为仅按券名匹配。

注意：插件只判断**券级**适用范围，不判断某个具体模型是否可抵扣。学生券对具体模型/商品的限制以当年官方活动规则和账单为准；例如 2026-07-14 之后领取的云工开物 300 元抵扣金，对部分百炼后付费商品和模型有排除。

当前卡片为了分开展示账户可用额度、待确认券、学生券明细和数据状态，始终包含 `windows`。Magpie 只在 `balance` 非空且 `windows` 为空时记录余额历史，因此当前版本不会绘制 “Balance over time” 曲线；这是额度口径与明细展示的取舍。

仅模型登录不会显示余额；用量卡片会提示重新登录，并在重新登录时选择浏览器授权或只读 RAM AccessKey。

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
magpie quota bailian-billing --json
magpie models
```

- `magpie providers` 中应出现 `bailian-billing` / `Bailian Student Edition`。
- `magpie quota bailian-billing --json` 中，顶层 `balance` 只统计已确认适用于百炼的代金券余额；有已验证学生券时，`windows` 包含一条 `学生券` 进度窗口（`used`、`amount`、`limit`、`unit`，有到期时间时带 `runsOutAt`、`runsOut`）和一行 `学生券` 到期摘要（`<日期> 到期`；面额不可信时为 `面额未确认 · <日期> 到期`）。非学生百炼券各有一个 `百炼可用代金券` 进度窗口；`其他百炼券` 仅在余额大于 0 时出现。另有 `待确认代金券`、`不适用百炼的代金券`（存在时）、`阿里云账户可用额度`（大于 0 时）和缓存时的 `数据状态` 行。没有已确认百炼券时，顶层 `balance` 为空，不把账户可用额度伪装成百炼券额度。当前输出中 `kind` 为 `balance`。
- `数据状态` 行只在缓存命中时显示 `缓存 · 查询于 <时间>`；实时读取不显示该行，查询失败时显示错误，不使用过期缓存冒充实时数据。
- 当前卡片始终包含 `windows`，因此不会绘制 “Balance over time” 曲线；这是分开展示账户额度与券状态的取舍。
- `magpie models` 中应出现动态同步的百炼对话模型，例如 `bailian-billing/qwen-plus`。
- 可以在 Agent 中选用 `bailian-billing/<model-id>`，或运行 `magpie provider test bailian-billing <model-id>` 检查推理链路。

## 刷新、缓存与错误处理

- 余额读取成功后会在内存中缓存 60 秒，不同凭据不共用缓存；不写磁盘缓存。缓存命中时卡片追加 `数据状态` 行 `缓存 · 查询于 <时间>`，实时读取不显示该行；缓存过期后重新查询，失败时返回错误，不回退到旧缓存。
- 余额查询遇到网络错误、HTTP 429 或 5xx 时自动重试一次，重试时生成新的签名 nonce。
- OAuth 登录失效、refresh token 被拒绝，或 RAM AccessKey / Secret 被拒绝时，余额卡片会标记登录失效，并提示重新登录。
- 插件使用 OAuth access token 换取 STS；STS 只在内存中缓存，距到期不足 60 秒时重新换取，不写入磁盘。
- OAuth access token 到期前 120 秒由 Magpie 触发刷新；服务端返回新的 refresh token 时，以新值替换旧值。未获得 refresh token 时不执行刷新，access token 到期后提示重新登录。
- RAM 权限不足时会明确提示缺少 `bss:DescribeAcccount` 或 `bss:DescribeCoupons`。
- 登录失败时，浏览器回调页和 Magpie 提示会尽量附带服务端返回的 HTTP 状态码或错误码（如 `invalid_grant`、`unauthorized_client`、`Forbidden.RAM`），用于区分 OAuth 应用授权、凭据和 BSS 权限问题。
- 余额查询失败时卡片显示错误；仅代金券查询失败时，会回退为“阿里云账户可用额度”“阿里云现金余额”和一条标有读取失败的“百炼可用代金券”提示。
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
