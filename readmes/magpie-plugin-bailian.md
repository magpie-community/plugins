# Bailian Student Edition for Magpie

面向阿里云百炼用户的 Magpie 插件，提供百炼模型接入、自动模型发现，以及阿里云账户与代金券余额查询。

**专为云工开物学生 300 元抵扣金用户优化。**

插件能够识别已确认适用于百炼的代金券，将学生券余额、使用进度和到期时间直接展示在 Magpie 中。同时，将账户可用额度、待确认代金券和不适用百炼的代金券分别统计，避免额度混淆。

> **关于 Student Edition**
>
> Student Edition 是社区插件的产品定位，并非阿里云或百炼官方版本。插件同样支持非学生百炼用户，并保留完整的模型发现与推理能力。

## ✨ 功能特性

- **学生券余额管理**：自动识别符合规则的云工开物学生 300 元抵扣金，展示剩余金额、使用进度和最近到期时间。
- **精准代金券分类**：区分百炼可用、待确认和不适用百炼的代金券，只有经过规则确认的有效代金券才计入百炼专用额度。
- **阿里云账户余额**：独立展示账户可用额度，不与百炼代金券余额混合统计。
- **自动发现模型**：通过百炼 API `/models` 获取可用模型，自动过滤 Embedding、Rerank、TTS、ASR、图像和视频生成等非对话模型。
- **原生模型推理**：将百炼 OpenAI-compatible API 注册为 Magpie Provider，由 Magpie 直接转发请求，无需额外部署本地网关。
- **灵活的身份认证**：支持阿里云浏览器 OAuth、只读 RAM AccessKey，以及仅使用 Bailian API Key 的模型接入方式。

Provider ID：`bailian-billing`

显示名称：`Bailian Student Edition`

npm 包名及仓库名：`magpie-plugin-bailian`

不会覆盖或修改用户已有的自定义 `bailian` Provider。

## 🖥️ 界面展示

### 学生券余额卡片

启用余额查询后，已确认适用于百炼的学生券会作为主要余额指标展示。

示例：

```text
阿里云百炼 · 云工开物学生券
¥263.68

学生券          88% (263.68 / 300 元)
学生券          2027-11-27 到期
```

以上金额仅为界面示例。

### 快捷面板

支持详细和极简两种展示布局：

| 详细视图 | 极简视图 |
| --- | --- |
| ![快捷面板详细视图](https://raw.githubusercontent.com/OOU-YEE/magpie-plugin-bailian/main/docs/assets/quick-panel-detailed.png) | ![快捷面板极简视图](https://raw.githubusercontent.com/OOU-YEE/magpie-plugin-bailian/main/docs/assets/quick-panel-minimal.png) |

### 主窗口

![主窗口余额卡片](https://raw.githubusercontent.com/OOU-YEE/magpie-plugin-bailian/main/docs/assets/main-window.png)

**余额展示规则：**

- 顶部金额为已确认适用于百炼的有效代金券余额。
- 学生券展示剩余比例、剩余金额和总额。
- 多张已确认学生券合并展示，最近到期时间作为到期摘要。
- 其他百炼券、待确认券、不适用券及账户可用额度按需补充展示。
- 缓存命中时显示数据状态；实时查询不额外显示状态行。

## 🚀 安装与快速开始

### 安装

推荐通过 npm 安装：

```powershell
magpie plugin add npm:magpie-plugin-bailian
```

也可以直接从 GitHub 安装：

```powershell
magpie plugin add github:OOU-YEE/magpie-plugin-bailian
```

### 登录

根据使用需求选择登录方式：

| 登录方式 | 模型与推理 | 余额查询 |
| --- | :---: | :---: |
| Bailian API Key + 浏览器 OAuth | ✓ | ✓ |
| Bailian API Key + RAM AccessKey | ✓ | ✓ |
| Bailian API Key only | ✓ | — |

推荐使用第一种方式，不需要自行创建长期 RAM AccessKey。

登录命令：

```powershell
magpie plugin login bailian-billing
```

查询余额：

```powershell
magpie quota bailian-billing
```

登录后也可以在 Magpie 用量页面查看余额卡片。

如果首次安装后，`magpie providers` 中没有出现 `bailian-billing`，请先打开 Magpie 或启动 `magpie serve`，然后执行：

```powershell
magpie sync
```

登录记录保存在 Magpie 数据目录的 `plugin-auth.json` 中。请勿将其提交到 Git 或分享给他人。

## 🔐 登录方式与凭据

插件支持三种登录方式。

### 1. Bailian API Key + 阿里云浏览器 OAuth（推荐）

同时启用：

- 百炼模型发现
- 模型推理
- 阿里云账户余额查询
- 代金券查询

OAuth 用于获取查询余额所需的临时 STS 凭据，不需要自行创建 OAuth 应用或长期 RAM AccessKey。

### 2. Bailian API Key + RAM AccessKey

适用于组织限制 OAuth，或者希望使用固定只读凭据的场景。

需要提供：

- Bailian API Key
- RAM AccessKey ID
- RAM AccessKey Secret

RAM 凭据仅用于阿里云账户余额及代金券查询，不会发送给百炼模型接口。

### 3. Bailian API Key only

仅启用模型发现与推理。

不查询阿里云账户余额和代金券，因此不需要配置 OAuth 或 RAM 凭据。

### 各凭据的用途

| 凭据 | 用途 |
| --- | --- |
| Bailian API Key | 调用 `/models` 和 OpenAI-compatible 推理接口 |
| OAuth Access Token | 换取查询余额所需的临时 STS 凭据 |
| OAuth Refresh Token | 在支持时自动刷新 OAuth 登录状态 |
| RAM AccessKey ID / Secret | 兼容方式下签名调用 BSS OpenAPI |

Bailian API Key 通常以 `sk-` 开头，需要确认其所属业务空间。

完整登录会在保存前同时校验：

- `/models`
- `QueryAccountBalance`
- `QueryCashCoupons`

任一接口鉴权或权限校验失败，都不会保存本次登录。

## ⚙️ 凭据准备

### Bailian API Key

在阿里云百炼控制台创建 API Key，并确认其属于需要使用的业务空间。

中国站默认模型端点：

```text
https://dashscope.aliyuncs.com/compatible-mode/v1
```

如果使用业务空间专属域名，可以通过插件选项设置 `baseURL`。

### 浏览器 OAuth

插件复用阿里云 CLI 的公开 `official-cli` OAuth 应用及 PKCE 授权流程。

不依赖本机安装 `aliyun` CLI，也不需要自行创建 OAuth 应用。

阿里云官方说明：

[配置阿里云 CLI OAuth 凭证](https://help.aliyun.com/zh/cli/oauth-credentials)

使用前需要完成以下阿里云侧配置：

1. 如果账号尚未安装 `official-cli`，请由管理员进入 RAM 控制台的「集成管理 > OAuth 应用」，安装官方 CLI 应用。
2. RAM 用户或角色需要由管理员加入 `official-cli` 的「允许访问的身份」列表。
3. 主账号也需要确认已安装该应用；SSO 角色按照相同方式加入允许访问身份。
4. 登录身份需要具备 `bss:DescribeAcccount` 和 `bss:DescribeCoupons` 权限。

RAM 用户请参考下方的最小只读权限策略。

**授权流程说明：**

- 插件在 `127.0.0.1` 的 `12345`–`12349` 端口范围内选择可用端口。
- 使用 `/cli/callback` 作为本地回调地址。
- 使用 PKCE 和随机 `state` 完成授权。
- 本地监听仅在登录期间存在。
- 授权完成、用户取消或超时（默认 5 分钟，可由 `loginTimeoutMs` 选项调整，超时提示按实际时长显示）后，自动关闭监听服务。
- 取消或超时时会同时中止正在进行的 OAuth 换取、STS 查询和登录校验请求，不再后台空跑。

授权成功后，插件使用 OAuth Access Token 换取临时 STS 凭据，再通过 STS 签名调用阿里云 BSS。

插件会尝试用临时 STS 凭据调用只读 STS `GetCallerIdentity`（不额外消耗 BSS 权限）获取稳定身份标识作为 `accountId`，使同一身份重复浏览器登录时合并为同一 Magpie 账号，并在余额卡片显示 RAM 用户名；该查询超时（默认 1 秒）或失败时会回退为原有行为，不阻塞登录成功。

学生券到期日期按北京时间（`Asia/Shanghai`）显示，避免跨零点时因 UTC 日期截断导致少算一天。

STS 凭据仅保存在内存缓存中：

- 距离过期时间超过 60 秒时可以复用。
- 距离过期不足 60 秒时重新获取。
- 缓存按 LRU 淘汰（最多 64 条），每次写入时顺带清理已临近过期或已过期的条目，避免长期运行或多账号切换后无限增长。
- 若缓存的 STS 被 BSS 以鉴权错误拒绝（例如 STS 被服务端提前作废），会自动失效旧缓存并重新换取一次 STS 重试；只有重新换取的 STS 确实变化时才重试查询，避免循环请求。
- 不会写入磁盘。

OAuth Access Token 和可轮换的 Refresh Token 由 Magpie 保存在本地 `plugin-auth.json` 中。

服务端返回 Refresh Token 时，Magpie 会在 Access Token 到期前自动刷新，无需重复浏览器授权。如果服务端没有返回 Refresh Token，本次登录仍然有效，但 Access Token 到期后需要重新登录。

### 只读 RAM AccessKey（兼容方式）

仅在 OAuth 不适用时使用。

**安全建议：**

- 不要使用阿里云主账号 AccessKey。
- 不要授予 `AdministratorAccess`。
- 建议单独创建只读 RAM 用户。
- 只授予余额和代金券查询所需的最小权限。

最小自定义策略：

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

注意：`bss:DescribeAcccount` 是阿里云 BSS 的原始拼写，`Acccount` 不要改成 `Account`。

这两个 Action 分别对应：

- `bss:DescribeAcccount` → `QueryAccountBalance`
- `bss:DescribeCoupons` → `QueryCashCoupons`

仅启用模型和推理时，不需要配置阿里云余额凭据。

## 🤖 模型发现与推理

插件通过百炼模型列表接口动态获取可用模型：

```text
<baseURL>/models?limit=100&after=<last_id>
```

模型列表支持分页：

- 根据 `has_more` 和 `last_id` 翻页。
- 最多读取 20 页。
- 对模型 ID 去重。
- 过滤已知非对话模型。

模型通过 `@ai-sdk/openai-compatible` 接入 Magpie，`api.url` 指向配置的 `baseURL`，推理请求由 Magpie 直接发送到百炼。

### 模型能力识别

百炼 `/models` 仅返回模型 ID、创建时间和归属等基础信息，不提供完整的上下文长度及输出限制。

因此，插件优先读取 Magpie 本地已同步的 models.dev 目录（`~/.cache/magpie/models.json` 中 `alibaba-cn` / `alibaba` 条目）合并模型元数据，缺失项再根据模型 ID 正则兜底推断：

- 视觉能力
- 输入模态（文本、图片、视频等）
- 推理能力
- 工具调用能力
- 上下文长度
- 输出限制
- 采样温度能力
- 模型标签 `tag`（如 `1M ctx`、`vision`、`thinking`，用于在 Magpie 模型列表中快速识别）
- 推理档位（`variants`）：仅对官方 Chat Completions 文档明确支持 `reasoning_effort` 的模型族提供，其余推理模型保持空档位，避免向不支持该参数的模型发送 `reasoning_effort` 触发报错。

合并元数据只用于补全模型属性：模型 ID 始终以当前账号实时请求的 `/models` 列表为准，目录里存在但业务空间未开通的模型不会被加进来；本地没有 models.dev 缓存文件时自动退回正则推断，不额外发起网络请求。

价格字段不硬编码为 0 或标记为免费：按量付费价格随模型与业务空间浮动，留给用户在 Magpie 中按需配置或参考官方定价。

这些能力和限制属于插件推断值，不代表阿里云官方保证。模型能力或限额发生变化时，请以百炼官方文档为准。

### 模型列表刷新

| 情况 | 处理方式 |
| --- | --- |
| HTTP 401 / 403 | 将登录标记为失效 |
| 网络错误 | 回退到上一次同步的模型列表，并在 Magpie 界面标记回退原因 |
| HTTP 429 / 5xx | 回退到上一次同步的模型列表，并在 Magpie 界面标记回退原因 |
| 响应异常或 `/models` 返回了非列表结构 | 保留上一次同步的模型列表，并标记回退原因 |
| 请求成功但没有任何对话模型（含仅返回非对话模型的空间） | 视为真实空列表返回，允许清空已下架模型 |
| 没有模型登录记录 | 不请求 `/models` |

## 💰 余额卡片

余额卡片是本插件的核心功能。

启用后，用量卡片只展示账户余额及代金券信息，不包含本月费用或其他消费统计。消费统计由 Magpie 单独记录。

### 额度统计口径

主指标为**百炼专用抵扣额度**。

只有同时满足以下条件的代金券才会计入：

- 来自 `QueryCashCoupons` 查询结果。
- 状态有效。
- 已生效。
- 尚未过期。
- 已由插件规则确认适用于百炼。

插件不会直接将 `QueryAccountBalance.AvailableAmount` 与代金券余额相加，也不会默认把所有有效代金券计入百炼额度。

| 数据字段 | 含义 | 计入主指标 |
| --- | --- | :---: |
| `bailianCouponBalance` | 已确认适用于百炼的有效代金券余额 | ✓ |
| `studentCouponBalance` | 已确认属于学生活动的百炼可用券余额 | ✓ |
| `otherBailianCouponBalance` | 其他已确认适用于百炼的代金券余额 | ✓ |
| `unknownCouponBalance` | 适用范围未知或字段不足的有效代金券余额 | — |
| `notBailianCouponBalance` | 已确认不适用于百炼的有效代金券余额 | — |
| `accountAvailableAmount` | 阿里云账户可用额度 | — |

`studentCouponBalance` 是 `bailianCouponBalance` 的子集，不应重复相加。

没有已验证学生券规则时，`studentCouponBalance` 为 `null`。

### 卡片展示规则

- **学生券**：多张已验证学生券合并显示余额和进度，到期摘要取最近一张学生券的到期时间。
- **面额未确认**：学生券身份已确认，但面额缺失或不可信时，不绘制进度条，只显示到期信息。
- **其他百炼券**：面额已确认的非学生百炼券保留进度条，并在有余额时显示其他百炼券汇总；面额缺失或不可信时不拿余额冒充面额绘制进度条，改为显示 `面额未确认 · 余额 ¥X · <日期> 到期` 文本行（不计进度，余额仍正常计入顶部百炼专用额度合计）。
- **待确认代金券**：仅在存在时显示，并明确标注不计入百炼额度。
- **不适用百炼的代金券**：仅在存在时显示，并明确标注不计入百炼额度。
- **阿里云账户可用额度**：仅在金额大于 0 时显示，并标注为独立口径。
- **数据状态**：缓存命中时显示 `缓存 · 查询于 <时间>`；实时读取不显示该行。
- **查询失败**：显示错误信息，不使用过期缓存冒充实时数据。

当只有模型登录而没有余额查询凭据时，卡片不会显示余额，并提示重新登录。

## 🧩 代金券分类规则

分类逻辑位于 `bss.mjs` 的 `classifyCoupon()`，规则配置位于 `coupon-rules.mjs`。

当前规则版本：`3`

插件按照规则顺序匹配。

### 1. 学生 300 元代金券

规则 ID：`student-300-bailian`

必须同时满足：

| 字段 | 匹配条件 |
| --- | --- |
| `ApplicableProducts` | 精确为「通用（不适用商品名单除外）」 |
| `ApplicableScenarios` | 包含「阿里云按量付费账单」 |
| `Description` | 包含「云工开物学生专属」 |
| `NominalValue` | 300 |
| `GrantedTime` | 北京时间 2025-11-11 00:00:00 至 2027-03-31 23:59:59 |

符合条件时，分类为 `bailian`，并标记 `student: true`，置信度为 `verified`。

### 2. 通用或百炼按量付费代金券

规则 ID：`aliyun-generic-or-bailian-payg`

满足以下条件：

- `ApplicableProducts` 的产品项精确为「通用」或「通用（不适用商品名单除外）」；或者包含「百炼」产品名。
- `ApplicableScenarios` 包含「按量付费账单」。

符合条件时分类为 `bailian`，置信度为 `verified`。

其中，通用产品项采用精确匹配，避免将「通用型NAS」等其他产品误判为通用券。

### 3. 其他阿里云产品代金券

规则 ID：`aliyun-other-products`

当 `ApplicableProducts` 非空，且既不包含上述通用产品项，也不包含「百炼」产品名时，分类为 `not_bailian`，置信度为 `verified`。

### 4. 未知代金券

其他无法匹配已验证规则的情况，统一归类为 `unknown`，不计入百炼专用额度。

例如：

- 缺少 `ApplicableProducts`。
- 缺少 `ApplicableScenarios`。
- 适用场景只有「新购」。
- 现有规则无法确认其适用范围。

### 规则有效期

规则支持以下时间字段：

- `validFrom` / `validUntil`：控制规则本身的有效时间。
- `grantedFrom` / `grantedUntil`：根据代金券的 `GrantedTime` 判断领取时间。

当前两条通用规则不设置截止时间。

学生券规则限定领取时间为北京时间：

```text
2025-11-11 00:00:00
至
2027-03-31 23:59:59
```

因此，活动结束后，已经领取且仍处于有效期内的学生券仍然可以继续识别。

### 规则依据

- [QueryCashCoupons 官方 API 文档](https://help.aliyun.com/zh/user-center/developer-reference/api-bssopenapi-2017-12-14-querycashcoupons)：提供 `ApplicableProducts`、`ApplicableScenarios`、`Balance`、`NominalValue`、`Status`、`EffectiveTime`、`ExpiryTime` 等字段定义。
- [「云工开物」高校计划 - 阿里云百炼活动](https://docs.bailian.console.aliyun.com/zh/model-studio/introduction-to-yungongkaiwu)：说明学生 300 元抵扣金的适用范围及活动限制。

**学生券识别依据**

当前学生券规则已根据 2026-12-21 查询到的脱敏真实 `QueryCashCoupons` 样例验证。

识别条件包括：

- `ApplicableProducts` 为「通用（不适用商品名单除外）」。
- `Description` 为「阿里云云工开物学生专属代金券」。
- 面额为 300 元。
- 适用场景包含按量付费账单。

如果后续活动调整导致 BSS 返回字段发生变化，应更新 `coupon-rules.mjs` 中的匹配条件、规则来源、测试和规则版本。

**不要将识别逻辑放宽为仅凭券名称或面额判断。**

> **重要说明：** 插件只判断代金券级别的适用范围，不判断某个具体模型是否可以抵扣。学生券对具体模型或商品的限制，以当年官方活动规则和实际账单为准。例如，2026-07-14 之后领取的云工开物 300 元抵扣金，对部分百炼后付费商品和模型存在排除限制。

## 🔧 可选配置

### 默认端点

中国站百炼模型端点：

```text
https://dashscope.aliyuncs.com/compatible-mode/v1
```

阿里云 BSS 余额端点：

```text
https://business.aliyuncs.com/
```

### 自定义模型端点

例如，使用中国北京业务空间的专属模型域名：

```powershell
magpie plugin options github:OOU-YEE/magpie-plugin-bailian '{"baseURL":"https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1"}'
```

### 国际站配置

国际站需要将 `oauthSite` 设置为 `INTL`。

该选项同时控制 OAuth 登录站点和默认 BSS 端点。

```json
{
  "baseURL": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  "endpoint": "https://business.ap-southeast-1.aliyuncs.com/",
  "oauthSite": "INTL"
}
```

### 配置说明

- `baseURL`：百炼模型 API 端点。
- `endpoint`：阿里云 BSS API 端点。
- `oauthSite`：OAuth 站点，支持 `CN` 和 `INTL`，默认为 `CN`。

通过其他 spec 安装时，请将命令中的 `github:OOU-YEE/magpie-plugin-bailian` 替换为对应安装 spec。

也可以在 Magpie 桌面端的插件选项界面填写。

**配置限制：**

- `baseURL` 和 `endpoint` 必须使用 HTTPS。
- 不允许包含用户名、密码、query 或 fragment。
- 修改 `oauthSite` 后必须重新登录。
- 修改 `baseURL` 后，新配置会用于后续模型请求；重新登录可以同步更新登录元数据。

## 🧪 验证与测试

安装并登录后，可以通过以下命令检查插件状态：

```powershell
magpie sync
magpie providers
magpie quota bailian-billing --json
magpie models
```

### Provider 检查

`magpie providers` 中应出现：

```text
bailian-billing
Bailian Student Edition
```

### 余额检查

执行：

```powershell
magpie quota bailian-billing --json
```

预期行为：

- 顶层 `balance` 只统计已确认适用于百炼的代金券余额。
- 存在已验证学生券时，`windows` 包含学生券进度窗口和到期摘要。
- 学生券进度窗口包含 `used`、`amount`、`limit`、`unit`，有到期时间时还包含 `runsOutAt`、`runsOut`。
- 面额不可信时显示 `面额未确认 · <日期> 到期`，不绘制进度条。
- 非学生百炼券在面额已确认时分别提供 `百炼可用代金券` 进度窗口；面额缺失时提供 `百炼可用代金券` 文本窗口（显示剩余余额与到期时间，不绘制进度条）。
- `其他百炼券` 仅在余额大于 0 时显示。
- 待确认券和不适用百炼的代金券仅在存在时显示。
- 阿里云账户可用额度仅在大于 0 时显示。
- 缓存命中时显示 `数据状态` 行。
- 没有已确认百炼券时，顶层 `balance` 为空，不会将账户可用额度伪装成百炼券额度。

当前输出中 `kind` 为 `balance`。

### 模型检查

执行：

```powershell
magpie models
```

应当可以看到动态同步的百炼对话模型，例如：

```text
bailian-billing/qwen-plus
```

也可以通过以下命令检查推理链路：

```powershell
magpie provider test bailian-billing <model-id>
```

或者在 Agent 中选择：

```text
bailian-billing/<model-id>
```

### 界面检查

- 包含 `windows` 时，可以在主窗口查看余额走势。
- 快捷面板支持详细和极简两种展示样式。
- 缓存数据会显示缓存时间。
- 实时查询不会显示缓存状态。
- 查询失败时显示错误，不会使用过期缓存冒充实时余额。

## 🔄 刷新、缓存与错误处理

### 余额缓存

- 查询成功后，在内存中缓存 60 秒。
- 不同凭据不共用缓存。
- 不写入磁盘缓存。
- 缓存命中时显示 `缓存 · 查询于 <时间>`。
- 缓存过期后重新查询。
- 查询失败时返回错误，不回退到过期缓存。

### 请求重试

余额查询遇到以下情况时自动重试一次：

- 网络错误。
- HTTP 429。
- HTTP 5xx。

重试时会生成新的签名 nonce，并重新取当前时间生成 `Timestamp`（即使调用方传入了初始 nonce 也不会复用到第二次请求，避免触发阿里云 nonce 重放拒绝）。遇到 HTTP 429 时优先遵循响应头 `Retry-After`（秒数或 HTTP 日期）作为退避时间，上限 30 秒。

余额查询结果内存缓存同样采用 LRU 淘汰（最多 128 个凭据键），过期条目读取后即清除。

若 OAuth `Access Token` 在本地过期时间之前就被服务端作废（STS `/v1/exchange` 返回 `invalid_token` / `invalid_grant` 等），卡片会明确提示“Access Token 已被服务端提前作废或失效”，并将登录标记为失效（`signIn: 'expired'`），提示由 Magpie 触发刷新或重新授权。

### OAuth 与凭据刷新

- OAuth Access Token 到期前 120 秒由 Magpie 触发刷新。
- 服务端返回新的 Refresh Token 时，以新值替换旧值。
- STS 凭据只保存在内存中，距离到期不足 60 秒时重新获取。
- Refresh Token 被拒绝时，提示重新登录。
- 服务端未返回 Refresh Token 时，Access Token 到期后需要重新登录。
- RAM AccessKey 或 Secret 被拒绝时，余额卡片会标记登录失效。

### 权限与异常提示

- RAM 权限不足时，明确提示缺少 `bss:DescribeAcccount` 或 `bss:DescribeCoupons`。
- OAuth 登录失败时，尽量附带服务端 HTTP 状态码或错误码，例如 `invalid_grant`、`unauthorized_client`、`Forbidden.RAM`。
- 浏览器回调页和 Magpie 提示会尽量保留有助于定位问题的错误信息。
- 仅代金券查询失败时，回退为账户可用额度、现金余额及标记读取失败的百炼代金券提示。
- 余额查询失败时，卡片显示错误信息。

错误信息会移除 API Key、AccessKey、Secret、签名等敏感字段，并限制输出长度。

## 🛡️ 安全说明

- 模型请求只发送至配置的百炼 HTTPS `baseURL`。
- 余额请求只发送至配置的阿里云 BSS HTTPS 端点。
- OAuth 登录、刷新及 STS 凭据换取只发送至阿里云官方 OAuth 端点。
  - 中国站：`signin.aliyun.com`、`oauth.aliyun.com`
  - 国际站：`signin.alibabacloud.com`、`oauth.alibabacloud.com`
- 浏览器 OAuth 期间，插件仅尝试监听 `127.0.0.1:12345`–`12349` 中的一个端口，授权完成、取消或超时后关闭。
- OAuth 使用阿里云 CLI 公开的 `official-cli` 应用和 PKCE，不内嵌客户端密钥。
- 插件不发送遥测数据。
- 插件不会接管或覆盖用户已有的自定义 `bailian` Provider。
- API Key、OAuth Access Token、Refresh Token 及手工 RAM AccessKey 由 Magpie 保存在本地登录记录中。
- 临时 STS 凭据仅保存在插件内存中。

建议 RAM 用户仅授予所需的两个 BSS 只读 Action，并定期轮换 AccessKey。

如果怀疑凭据泄露，请立即在 RAM 控制台禁用并删除对应 AccessKey。

卸载插件后，如果需要彻底清除本地登录记录，优先在 Magpie 中删除对应登录。若手工编辑 `plugin-auth.json`，只删除属于该 Provider 的记录，不要删除其他 Provider 的记录或整个文件。

## 🧑‍💻 本地开发

### 环境要求

- Node.js 20.10 或更高版本。
- 插件本身零第三方运行时依赖。

### 检查与测试

```powershell
npm run check
npm test
npm pack --dry-run
```

## 📄 License

[MIT](LICENSE)
