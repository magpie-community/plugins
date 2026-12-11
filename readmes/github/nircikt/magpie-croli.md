# magpie-croli

Croli 多智能体客户端网关的 magpie 供应商插件。把 Croli 的免费模型接进 magpie / OpenCode，并集成积分、每日签到、每日任务与邀请功能。

## 功能

- **网关直通**：以 OpenAI 兼容协议转发到 Croli 网关（`ds.croli.net/v1`），支持流式输出与多账号。
- **设备签名**：自动使用本机 Croli 客户端注册的 ECDSA P-256 设备私钥，为每个请求生成 `x-croli-device-*` 签名头（仅 Windows 桌面客户端可得）。本机没有凭据时退化为不签名请求，由上游决定是否放行。
- **三种登录方式**：
  - 从本机 Croli 客户端导入（读取 `auth.json`，用 Clerk 会话换网关 Key，之后可脱离客户端使用）；
  - 浏览器 OAuth（系统默认浏览器，PKCE S256 + 127.0.0.1 回调）；
  - 手动填写 `csk_` 网关 API Key。
- **自动续期**：Clerk `refresh_token` 一次性轮换；刷新成功后原子写回本机登录文件，同账号并发刷新单飞合并；写回前核对磁盘会话归属，绝不覆盖其他账号。
- **积分与额度**：额度卡片显示积分余额、今日免费额度（已用 / 上限 / 重置时间）与邀请完成人数。
- **每日签到**：默认关闭，开启后自动签到；首聊上报仅随真实成功对话、每日最多一次；支持在额度卡片上手动触发「立即签到」（magpie ≥ 0.1.5169）。
- **邀请链接**：读取当前账号的邀请码与完成统计，显示在额度卡片里。
- **模型目录**：按账号拉取真实模型列表（保留上游新增的未知模型，保守能力透传）；失败时回退内置表并带 `magpie.fellBack` 标记，只列出当前账号可用的模型。

## 模型

DeepSeek V4.1 Flash、GPT-6 Luna、GPT-6.1 Sol、GPT-5.6 Sol、GPT-5.6 Luna、Claude Opus 5.5、Claude Sonnet 5、Gemini 4 Argon。

模型名称与可用性以客户端实际展示为准，插件会按网关返回的目录自动过滤。

## 安装

```bash
magpie plugin add github:nircikt/magpie-croli
magpie plugin login croli
```

登录时选择「从本机 Croli 客户端导入」即可自动读取本机登录态；也可以选择浏览器登录或直接粘贴网关 Key。

## 选项

| 选项 | 默认 | 说明 |
|---|---|---|
| 自动签到与每日任务 | 关 | 开启后每日签到；仅真实成功对话触发首聊上报 |
| 回传 Token 用量 | 开 | 流式请求附加 `include_usage` |
| 显示邀请链接 | 关 | 开启后在额度卡片里显示邀请链接与完成人数（邀请两接口并行） |

## 调用边界与错误

- 插件对网关做按账号护栏：60 秒最多 20 次、每天 500 次、最小间隔 1 秒、并发 2；限流/欠费/封禁统一返回 429/403 且 429 必带 `Retry-After`。
- 额度/签到/邀请账户接口只用于积分展示与任务奖励，模型调用失败不依赖它们；纯 API Key 模式没有客户端额度与签到凭证。
- 设备签名准备失败返回 400（不会把 Node 原始 TypeError 暴露给会话）；上游 401 会话失效会标 `x-magpie-sign-in: expired`，网关 Key 仍可用时模型调用不受影响。
- 模型目录失败回退内置表并标记 `magpie.fellBack`；DSL/宿主据此按短 TTL 重取，不把兜底当权威目录。

重装/重载插件后需重新启用 provider：

```bash
magpie plugin off github:nircikt/magpie-croli
magpie plugin on github:nircikt/magpie-croli
magpie provider on croli
```

## 存储

- 登录态由 magpie 保存在 `~/.config/magpie/plugin-auth.json`（模式 600）。
- 设备签名身份只在内存缓存；邀请缓存同时保存在内存与 `~/.cache/magpie/croli-plus-invite-<uid 指纹>.json`，只含邀请码、链接与统计，不含 token。

## 许可

MIT
