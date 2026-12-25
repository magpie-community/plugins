# 简蛋 TokenPlan 供应商插件

给 magpie（也兼容 OpenCode v1）用的供应商插件：用简蛋账号登录，把简蛋 TokenPlan 套餐里的模型接入 magpie。

## 安装

- 在 magpie 的「插件 → 发现 → 非官方插件 · GitHub」里找到「简蛋 TokenPlan」安装；或终端：
  `magpie plugin add github:pengboyuebig/opencode-jiandan-tokenplan-auth`
- 本地开发时也可直接加载文件夹：`magpie plugin add ./`
- 安装后在「简蛋 TokenPlan」供应商那一行点「登录简蛋」（终端：`magpie plugin login jiandan`）。

## 登录方式

- 登录使用 OAuth 授权码 + PKCE + DPoP：插件在本机起一个回环地址接收回调，浏览器里登录简蛋后自动完成，不需要手动复制 token。
- 登录信息保存在 magpie 的 `plugin-auth.json`（权限 600），包含访问令牌、刷新令牌和 DPoP 密钥；token 到期前由 magpie 自动续期。

## 模型与额度

- 模型列表按账号实时从简蛋 TokenPlan 读取（`/api/easy_egg/v1/models`），未登录时显示内置的默认列表；`provider.models` 是 magpie 的钩子，在 OpenCode 下会显示内置默认列表。
- 请求经插件转成 DPoP 签名的 `Authorization: DPoP <token>`，发往 `https://tokenrhythm.studio/api/easy_egg/v1`。
- 用量卡片通过 `getMyPlan` + `listPlans` 显示套餐名称、剩余积分 / 总额度与到期时间。

## 插件选项（可选）

在 `plugins.json` 里该项的 `options` 中设置：

```json
{ "origin": "https://tokenrhythm.studio", "callbackPort": 0, "loginTimeoutMs": 300000, "reuseDesktopInstallation": true }
```

- `origin`：简蛋站点地址，默认生产环境 `https://tokenrhythm.studio`（测试线路为 `https://lane.tokenrhythm.studio`）。
- `callbackPort`：本地回调端口，默认 `0` 由系统分配；被占用时也会自动改用空闲端口。
- `loginTimeoutMs`：等待浏览器登录的超时时间（毫秒），默认 5 分钟。
- `reuseDesktopInstallation`：默认 `true`，登录时复用本机简蛋桌面端 `token_plan_device.json` 里的 `installation_id`，让设备标识与桌面端一致；设为 `false` 时使用插件自己生成并保存在 magpie 配置目录 `jiandan-tokenplan/installation.json` 的标识（OpenCode 下保存在 `~/.config/opencode/jiandan-tokenplan/installation.json`）。

## 客户端指纹

插件按简蛋桌面端客户端（`opensquilla-gateway` 的 `token_plan_auth` / `llm_client`）的实际行为发送身份信息：

- 授权码换 token：`Content-Type`、`Accept`、`Dpop`、`Accept-Encoding: identity`、`Connection: close`，加上设备头 `X-Tokenrhythm-Device-Name`、`X-Tokenrhythm-Device-Os`、`User-Agent`、`X-Client-App`；表单顺序为 `grant_type, client_id, code, redirect_uri, code_verifier`，15 秒超时。
- 刷新 token：只带 `Content-Type`、`Accept`、`Dpop`、`Accept-Encoding: identity`、`Connection: close` 和 urllib 默认 `User-Agent: Python-urllib/3.12`（无 `X-Client-App`/设备头）；表单顺序 `grant_type, client_id, refresh_token`；到期前 60 秒续期。
- 模型 / 套餐 / 账号资料请求：`Authorization: DPoP <token>`、`Dpop` 签名、`User-Agent`、`X-Client-App`、`Accept: application/json`、`Accept-Encoding: identity`、`Connection: close`，不带设备头。
- 模型推理请求：`Connection: keep-alive`、`Content-Type: application/json`、`DPoP` 签名、`X-Conversation-Id`（标准 UUID），流式带 `Accept: text/event-stream`，Anthropic 路径带 `anthropic-version: 2023-06-01`。
- `User-Agent` 为 `SimpleEgg/0.6.1 OpenSquilla/<opensquilla 版本>`（与桌面端一致，可用 `SIMPLEEGG_UA` 覆盖），`X-Client-App` 为 `simpleegg`；`installation_id` 默认复用桌面端；DPoP `iat` 按服务端 `Date` 头校时。
- 换 token 时校验返回的 `client_id` 与 `scope` 覆盖申请范围；`expires_in` 默认 900 秒、最小按 30 秒计。
- 刷新 token 仅在 401 错误码为 `ACCOUNT_TOKEN_EXPIRED` / `ACCOUNT_TOKEN_INVALID` / `AUTHENTICATION_ERROR`（或响应里解析不出错误码）时触发一次；其他明确的错误码直接返回，不刷新。

底层网络栈仍是 Bun `fetch`，TLS/HTTP2 指纹、HTTP 头顺序、JSON 正文字符间距无法与桌面端 Python 客户端完全一致。
