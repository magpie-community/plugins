# magpie-plugin-omniai

给 [magpie](https://github.com/) 用的 **OmniAI**（`sub.omniai.cc`）provider 插件。

OmniAI 是基于 [Sub2API](https://github.com/Wei-Shaw/sub2api) 的 AI 网关，提供 OpenAI 兼容接口。这个插件把它的账号体系接进 magpie：**用邮箱密码登录一次，自动拿到 API key，并把模型清单同步给 magpie**。

## 功能

| 功能 | 说明 |
|---|---|
| 邮箱密码登录 | 直接调 `POST /api/v1/auth/login` 换 JWT。OmniAI 没开 Turnstile / 腾讯验证码 / TOTP，可以纯 HTTP 完成 |
| 自动创建 API key | 登录后先找 `magpie-*` 开头的专用 key，没有就新建一把并自动绑定可用分组 |
| 模型自动同步 | 用 key 拉 `/v1/models`，把模型清单交给 magpie，新增模型无需改代码 |
| 余额显示 | 读 `/api/v1/auth/me` 的余额字段，magpie 账号卡片可看余额 |
| 每日签到 | 支持。`GET /api/checkin/status` 查状态，`POST /api/checkin` 领取，连续签到每天多领 $10 |
| 自动签到 | 支持。magpie 每个北京日自动调一次（开关在设置里：`pluginCheckins.omniai`） |

## 上下文窗口

默认 200K。优先级：Magpie 单模型 > Magpie 整站 > 插件 contexts[真实模型名] > contextWindow > 200000。

在模型设置里直接修改，或执行（将 MODEL_ID 换成列表中的完整显示 ID）：

```powershell
magpie model context "omniai/*" 300k
magpie model context "omniai/MODEL_ID" 1m
magpie model spec "omniai/MODEL_ID"
```

宿主未传窗口设置时，插件在构建模型列表时从 XDG_CONFIG_HOME（默认 ~/.config）下的 magpie/providers.json 只读提取本站 contexts。整站修改若仍显示旧值，请重新加载插件或重启 Magpie。设置不改变上游实际接受的最大长度。

## 安装

```bash
magpie plugin add github:KerwinZheung/magpie-plugin-omniai
```

本地开发：

```bash
git clone https://github.com/KerwinZheung/magpie-plugin-omniai.git
cd magpie-plugin-omniai
magpie plugin add "$PWD"
```

## 登录

在 magpie 的插件页面选 **OmniAI 账号登录（邮箱 + 密码，自动创建 key）**，填邮箱和密码即可。

也可以直接填已有的 API key（`sk-…`），但那样就没有余额显示。

## 配置项

| 选项 | 默认值 | 说明 |
|---|---|---|
| `baseUrl` | `https://sub.omniai.cc` | 站点地址。用自建 Sub2API 时改成自己的域名 |

## 实现说明

OmniAI 的接口分三侧：

- **面板侧** `https://sub.omniai.cc/api/v1`：`auth/login`、`auth/me`、`keys`、`groups/available`
- **网关侧** `https://sub.omniai.cc/v1`：`models` 和实际推理请求
- **签到侧** `https://sub.omniai.cc/api/checkin`：`status` 查状态、`POST` 领取（注意不在 `/api/v1` 下）

Sub2API 的响应统一是 `{code, message, data}`，插件里的 `unwrap()` 负责拆包。

签到鉴权用的是面板的 `access_token`——签到页面自己就是从 `localStorage.auth_token` 读同一个值，所以插件把登录拿到的 token 存进 `metadata.accessToken` 复用。

模型条目按 magpie 的内部形状构造（能力放 `capabilities`，上游模型名放 `api.id`），否则 magpie 会把模型当成不支持推理/工具调用。

key 的选取规则：只认 `name` 以 `magpie-` 开头的专用 key，不碰你在面板里手动建的。每把候选 key 都会真探一次 `/v1/models`——面板里可能存在「分组已删除」的 key，它 `status` 还是 active，但调用返回 `403 GROUP_DELETED`。

## 已知限制

1. **两步验证账号不支持自动登录**。如果账号开了 TOTP，登录只会返回 `temp_token`，插件会提示改用 API key。
2. **模型广场可能关闭**。OmniAI 的 `/api/v1/model-plaza` 返回 `Model plaza is not enabled`，所以模型清单走网关侧的 `/v1/models`，不依赖模型广场。
3. **签到接口不在 `/api/v1` 下**。它是 `/api/checkin` 和 `/api/checkin/status`，由 OmniAI 自己加在面板外面（页面是 `/checkin/?user_id=...`），Sub2API 上游并没有这个功能。

## License

MIT
