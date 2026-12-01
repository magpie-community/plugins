# opencode-codely-auth

把团结 Codely（Tuanjie Cowork）的订阅接入 [magpie](https://usemagpie.ai) 和 OpenCode。

非官方。它读取 Codely 桌面端在本机保存的登录 token，换成 LiteLLM key，并按 Codely CLI 的方式给每次聊天请求签名。

**简体中文** | [English](README.en.md)

## 安装

```sh
magpie plugin add git+https://github.com/futureYYY/codely-magpie-plugin.git#main
# 或从本地目录安装
magpie plugin add /path/to/codely-magpie-plugin
```

需要本机已安装 Codely 桌面端，并且它的 CLI 在 `PATH` 里（安装器会自动加）。如果不在，用 `CODELY_CLI` 指向 `codely.exe`。

## 兼容性

实测环境：Codely CLI `1.0.0-release.76.819c700`、magpie `0.1.5085`、Windows。

- 每个用户登录的是**自己的** Codely 账号，仓库不含任何凭据。
- 需要 Codely 桌面端已安装并登录；它的 CLI 要在 `PATH` 里。
- 登录文件不在默认位置：设 `CODELY_SETTINGS` 指向它，或选 **Codely session token** 手动粘贴 `ContinueAccessToken`。
- CLI 不在 `PATH`：设 `CODELY_CLI` 指向 `codely.exe` / `codely`，或设 `CODELY_SIGNING_KEY` 为它里面的 64 位 hex 常量。
- 不同的后端域名：设 `CODELY_WEB` 和 `CODELY_API`。
- macOS / Linux 未实测；默认按 `~/.codely/cowork-settings.json` 读取，路径不同就手动粘贴 token。
- Codely 改了签名算法或接口时，需要更新插件。

## 登录

```sh
magpie plugin login codely
```

选 **Import from Codely on this computer**（读 `~/.codely/cowork-settings.json`），或选 **Codely session token** 粘贴 `ContinueAccessToken`。

## 模型

按账号的 `/v1/models` 动态获取；目前常见：

- `codely/codely-basic` — Basic（DeepSeek-V4.1-Flash）
- `codely/codely-core` — Core
- `codely/codely-flash` — Flash
- `codely/codely-air` — Air
- `codely/codely-vl` — VL

> `Basic`、`Flash`、`Air` 在网关里都是 DeepSeek-V4.1-Flash 的别名，倍率不同；插件用短名区分，列表里不会再出现三个同名条目。

## 每日签到

Codely 的签到走本机运行中的 Codely 客户端（`controlPlane/initUosPointsCheckIn` / `checkInUosPoints`）。在 magpie 的 Settings → Usage → Plugins 打开 Codely 签到后，每天自动调用：

- **需要 Codely 正在运行**；没开时返回 `inactive`，打开 Codely 后客户端自己也会签到；
- 如果返回 `control plane returned no snapshot`，说明 Codely 的 hubcore 没拿到云 token：重启 Codely；它的 UOS 客户端不读系统代理，内网模式可能需要额外网络配置；
- 实测每次 +300 积分；签到进度（本月 X/30 天）与阶段奖励以 Codely 客户端显示为准。

## 工作原理

1. 用 session token 调 `GET https://codely.tuanjie.cn/api/api-token/cli-api-key`，换到 `sk-…` LiteLLM key。
2. `GET https://codely-litellm.tuanjie.cn/v1/models`。
3. `POST https://codely-litellm.tuanjie.cn/v1/chat/completions`，带：

```
X-Codely-Signature: v1.<unix 秒>.<base64url hmac>
```

HMAC 链与 Codely CLI 一致：

```
material   = HMAC-SHA256(K, "codely-signing-v1")
signingKey = HMAC-SHA256(material, cli_api_key)
signature  = base64url(HMAC-SHA256(signingKey, "v1\n<path>\n<ts>"))
```

请求体里的 `litellm_session_id` / `metadata.session_id` 必须是 UUID，`metadata.litellm_conversation_id` 的毫秒时间戳要与 `<ts>` 对齐。客户端没带时插件会自动补齐。

## 注意

- 非官方，与团结 / Unity 中国无关。
- 签名常量 `K` **不在本仓库里**。插件在运行时从本机 Codely CLI 读取（`PATH` 或 `CODELY_CLI`），或用 `CODELY_SIGNING_KEY` 提供。Codely 轮换它时，新版 CLI 能自动跟上，旧版会失效。
- 在 Codely 客户端之外使用订阅可能违反其条款；请用你能承受损失的账号。
- session token 到期（JWT 过期）后需要重新导入。
- 本仓库不含任何 token；magpie 把导入的登录信息存在它本地的插件凭据里。

## 许可证

MIT
