# KroWork（Krow）· magpie 供应商插件

把 **Krow（KroWork）** 的模型接进 [magpie](https://usemagpie.ai) 的供应商插件。不用粘贴 API key，用邮箱密码或手机验证码登录即可使用。

非官方插件，与 Krow 官方无关。请只使用你自己的 Krow 账号，并遵守 Krow 的服务条款与风控规则。许可与第三方声明见 [LICENSE](./LICENSE)。

> **不需要安装或运行 KroWork 桌面客户端。** 插件直接调用 Krow 的 Keycloak 登录与云端模型网关，不依赖本地 `krow-app` / `krow-server`、不读取本地 `credentials.bin`，也不需要本机客户端保持登录。

## 在 magpie 里安装

<p>
  <a href="https://usemagpie.ai/p/@pigman18/magpie-krowork">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://usemagpie.ai/img/add-to-magpie-light.svg">
      <img src="https://usemagpie.ai/img/add-to-magpie.svg" alt="Add to magpie" width="176" height="40">
    </picture>
  </a>
</p>

点击上面的按钮会打开 magpie 的插件页并弹出 `@pigman18/magpie-krowork` 的详情，确认后点「安装」即可（链接本身不会自动安装）。

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 填入 npm 包名 `@pigman18/magpie-krowork`，或 GitHub 仓库地址 `https://github.com/pigman18/magpie-krowork`
3. 装好后到 **设置 → 供应商**，启用 **Krow (KroWork)**
4. 在该供应商下点 **添加账号**，选择 **邮箱密码登录** 或 **手机验证码登录**
5. 在模型列表里选一个 `krowork/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add @pigman18/magpie-krowork
magpie plugin login krowork
magpie provider on krowork
```

如果是从本机源码安装，也可以在 magpie 里选择本地目录或填本地路径；更新后重新执行一次 `magpie plugin add` 覆盖即可。

### 登录方式

| 登录方式 | 说明 |
|---|---|
| **邮箱密码登录（Email & password）** | 输入 Krow 账号邮箱与密码；插件走 Keycloak PKCE（S256）完成登录，纯 Node `fetch`，无需浏览器自动化 |
| **手机验证码登录（SMS code）** | 输入 11 位中国大陆手机号，插件请求 Krow 发送短信验证码，输入收到的验证码完成登录；同样走 Keycloak PKCE |

再次执行 `magpie plugin login krowork` 可以添加更多账号；同一账号（相同 `accountId + uid`）会由 magpie 合并，不会产生重复条目。多账号由 magpie 宿主负责路由、故障转移与轮换。

## 提供的模型

模型列表里以 `krowork/` 开头，模型 id 是 Krow model-map 的槽位名：

| 槽位 | 模型 | 代理路径 |
|---|---|---|
| `krow-model-n` | DeepSeek V4.1 Flash | `/deepseek/v2` |
| `krow-model-1` | DeepSeek V4 Pro | `/deepseek/v2` |
| `krow-model-i` | Qwen 3.8 Max | `/ks/v1` |
| `krow-model-j` | Qwen 3.8 Flash | `/ks/v1` |
| `krow-model-k` | GLM 5.3 | `/ks/v1` |
| `krow-model-l` | GLM 5.3 Flash | `/ks/v1` |
| `krow-model-m` | Kimi K3 | `/ks/v1` |

> [!IMPORTANT]
> **模型目录与能力**
>
> - 未登录时使用静态模型表（cn 区 7 个槽位）兜底；登录后点击「重新获取模型」会从 `GET https://llm.krowork.com/config/model-map` 拉官方配置，按实际 `model_id` 与能力更新。
> - 当前仅接入 `provider_type: "openai-chat"` 的模型；`anthropic` / `dashscope` / `openai`（Responses）与图像/特效模型暂未接入。
> - model-map 缓存 10 分钟；上游版本或 `proxy_path` 变更后最多 10 分钟内仍可能使用旧映射。
> - 插件选项或账号 metadata 的 `region` 可设为 `cn`（默认）或 `global`。

### 图片输入

图片能力以官方 model-map 为准，仅对实测与官方不一致的模型做覆盖（目前只有 DeepSeek V4.1 Flash）：

| 槽位 | 模型 | 官方 model-map | 上游实测（红/蓝图） | 插件声明 |
|---|---|---|---|---|
| `krow-model-n` | DeepSeek V4.1 Flash | 不支持图片 | **Red / Blue 均正确** | 图片（覆盖） |
| `krow-model-i` | Qwen 3.8 Max | 支持图片 | Red 正确 | 图片（官方） |
| `krow-model-j` | Qwen 3.8 Flash | 支持图片 | Red / Blue 均正确 | 图片（官方） |
| `krow-model-l` | GLM 5.3 Flash | 支持图片 | Red / Blue 均正确 | 图片（官方） |
| `krow-model-m` | Kimi K3 | 支持图片 | Red / Blue 均正确 | 图片（官方） |
| `krow-model-1` | DeepSeek V4 Pro | 不支持图片 | HTTP 500 upstream request failed | 纯文本（官方） |
| `krow-model-k` | GLM 5.3 | 不支持图片 | HTTP 500 upstream request failed | 纯文本（官方） |

插件只做能力声明与透传，不自动调用其他视觉模型做桥接。

## 请求与路由

- **认证**：`Authorization: Bearer <id_token>`（Krow Keycloak 签发，`client_id=krow-website`，有效期 30 分钟）；`auth.refresh` 用 7 天有效的 `refresh_token` 续期，refresh token 轮换并做单飞去重。
- **模型网关**：`POST https://llm.krowork.com{proxy_path}/chat/completions`，请求体里的 `model` 与 `X-MODEL` 都写实际 `model_id`，SSE 原样透传。
- **设备标识**：`X-Device-Id = sha256(MachineGuid)`，与官方 krow-server 的 `device.id` 一致，不随机生成、不伪造。
- **请求头清理**：不把 `x-magpie-*`、`authorization`、`x-api-key`、`cookie` 等宿主内部头转发给 Krow。
- **模型目录**：登录后 `provider.models` 从官方 model-map 刷新名称、上下文窗口、工具与多模态能力。

## 账号与设备标识

- 账号名（`accountId`）优先使用 OIDC `email`，`uid` 使用 OIDC `sub`；邮箱登录与短信登录同一账号时 `accountId + uid` 相同，magpie 会合并。
- 账号凭据只存在 magpie 自己的账号存储中；插件不读取本地 krow-app 的 `credentials.bin`，也不要求本机客户端运行。
- 多账号共享同一台机器的 `sha256(MachineGuid)` 设备标识与出口 IP；服务端的多账号/风控策略未验证，请自行控制并发与请求量。

## 额度与每日签到

- **额度（usage）**：`GET https://api.krowork.com/krow/commerce/credit/balance`，展示「积分合计」和每个积分项（每日签到 / 免费试用等）的余额、已用比例与过期时间。
- **每日签到（checkin）**：官网 Dashboard 的 **Earn Credits** 页面（`https://krowork.com/dashboard/#/credits/member/earn`）使用下面两个接口：
  - `GET https://api.krowork.com/krow/commerce/checkin/status`，头 `X-User-Timezone: <系统时区>`；
  - `POST https://api.krowork.com/krow/commerce/checkin/claim`，同样带时区头；重复领取返回 `status: 40901`（已领取）。
- 插件通过 magpie 的 `auth.checkin` 钩子接入：未领取时报 `claimed` 并返回积分与连续天数，已领取报 `done`，没有活动报 `inactive`。在 magpie 的 **设置 → 用量 → 插件** 中开启该账号的签到后，magpie 会每天调用一次。
- 实测（2026-12-15）：Krow 签到接口成功领取 `+200` 积分；上游针对部分账号会返回 `HTTP 403 + code=FREE_REWARD_REJECTED`「当前账号暂不满足领取条件」，插件会如实提示该错误，不伪造成功。

## 常见问题

**需要安装 KroWork 客户端吗？**
不需要。插件直接调用 Krow Keycloak 与云端模型网关；卸载本地 `krow-app` / `krow-server` 后仍可登录、列模型、发请求、查额度与签到。

**登录失效了怎么办？**
插件会在 `id_token` 到期前用 `refresh_token` 自动续期；如果 refresh token 失效或 Keycloak 返回 401，重新执行 `magpie plugin login krowork` 登录即可。

**为什么 DeepSeek V4.1 Flash 能发图片，DeepSeek V4 Pro 不行？**
官方 model-map v19 把 DeepSeek V4.1 Flash 标为不支持图片，但实测它可以理解 OpenAI `image_url`（红/蓝图均能正确识别），插件对此模型做了覆盖；DeepSeek V4 Pro 实测带图返回 500，仍按纯文本处理。

**为什么「重新获取模型」后模型能力会变？**
插件优先跟随官方 model-map；静态表只是登录前/拉取失败时的兜底。官方更新模型能力后，点击「重新获取模型」即可同步。

**多账号签到显示「当前账号暂不满足领取条件」？**
这是 Krow 上游返回的业务错误（`FREE_REWARD_REJECTED`），官方客户端也会显示同样提示；不是插件解析错误。

## 开发 / 测试

```bash
node --test test/plugin.test.mjs
```

测试使用本地假 Keycloak / 假模型网关 / 假积分接口，覆盖：

- 邮箱密码登录、短信验证码登录与错误输入
- refresh token 轮换与并发单飞
- 槽位 → 实际 `model_id` / `proxy_path` 路由
- 请求头覆盖与内部头清理、SSE 流透传
- 模型目录刷新与 fallback 标记
- usage 积分窗口与北京时区换算
- 每日签到领取 / 已领取 / 重复领取
- `sha256(MachineGuid)` 设备 ID

## 环境变量（可选）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `KROW_AUTH_BASE_URL` | `https://auth.krowork.com` | Keycloak 地址 |
| `KROW_OIDC_REALM` | `krow` | realm |
| `KROW_OIDC_CLIENT_ID` | `krow-website` | public client id |
| `KROW_REDIRECT_URI` | `https://krowork.com/zh/index` | OIDC redirect_uri（只作为协议参数，不会真的跳转） |
| `KROW_LLM_BASE_URL` | `https://llm.krowork.com` | 模型网关 |
| `KROW_API_BASE_URL` | `https://api.krowork.com` | 积分 / 签到接口 |
| `KROW_DEVICE_ID` | 自动计算 `sha256(MachineGuid)` | 仅测试 / 排障时覆盖设备 ID |
| `KROW_USER_AGENT` | `AsyncOpenAI/Python 2.30.0` | 上游 User-Agent |

## 参考源

| 来源 | 用在哪 |
|---|---|
| [pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)（MIT） | 插件结构、`auth` 钩子与 README 结构参考 |
| [@magpie-community/opencode-loomy-auth](https://github.com/magpie-community/plugins/tree/main/packages/loomy)（MIT） | 短信验证码登录 `method: "code"` 流程参考 |
| Krow 官方网页（`krowork.com` / `auth.krowork.com`） | OIDC 登录、model-map、积分与签到接口 |

## 已知限制

- 仅支持 `provider_type: "openai-chat"` 的模型；其余类型暂未接入。
- Keycloak 若出现滑块/图形验证码或二次验证，纯 HTTP 流程可能需要改成浏览器登录或手动粘贴 token。
- OpenCode 2.x 的 `opencode2.mjs` 适配壳不注册 refresh，`id_token` 过期后可能需要重新登录；Magpie 1.x 宿主会按 `expires` 自动调用 `auth.refresh`。
- model-map 缓存 10 分钟；上游版本或 `proxy_path` 变更后最多 10 分钟内仍可能使用旧槽位映射。
- 多账号共享整机 `sha256(MachineGuid)` 设备标识，服务端风控策略未验证。
- 部分账号每日签到会被上游以 `FREE_REWARD_REJECTED` 拒绝（「当前账号暂不满足领取条件」），这是 Krow 官方行为。

## 许可

MIT。详见 [LICENSE](./LICENSE)。
