<p align="center">
  <img src="./icon.svg" width="96" height="96" alt="Penguin Go">
</p>

# Penguin Go Magpie 插件

[Penguin Go](https://go.penguin.ooo/) 的 Magpie / OpenCode 供应商插件，供应商 ID 为 `penguingo`。它把 OpenAI Responses、Chat Completions 和基础 Images 请求转换为 MMSP，支持完整模型目录、流式对话、生图、余额查询和 Magpie 的每日签到调度。

这是独立维护的第三方插件，不是 Penguin Go 或 Magpie 官方项目。

## 功能

- 从 Penguin Go 实时读取 `GET /api/v1/models`，保留所有模型 ID 并按已知类型声明模态。
- Responses 与 Chat Completions 请求都转换到 `POST /api/v1/stream`。
- 支持两种对话协议的流式文本、思考摘要、工具调用、工具结果和用量。
- Images `POST /images/generations` 支持基础文生图和 MMSP 图片流输出。
- 支持浏览器登录、网页 Cookie / 令牌登录和 API Key 登录。
- 余额查询读取 `/api/me/balance`，签到通过 `auth.checkin` 接入 Magpie 调度。
- 浏览器登录使用独立临时 Chrome / Edge 配置目录，结束后清理。

## 安装

从 GitHub 安装：

```powershell
magpie plugin add github:SorenBoot/magpie-plugin-penguingo
magpie plugin login penguingo
```

本地源码安装：

```powershell
magpie plugin add .
magpie plugin login penguingo
```

登录后模型显示为 `penguingo/<模型 ID>`。

## 登录方式

| 登录方式 | 模型调用 | 余额 | 自动签到 |
| --- | --- | --- | --- |
| 浏览器登录 | 支持，自动复用或创建一个 API Key | 支持 | 支持 |
| API Key | 支持 | 不支持 | 不支持 |
| 网页 Cookie / 令牌 | 支持，可附带已有 API Key | 支持 | 支持 |

### 浏览器登录

浏览器登录会打开独立的 Chrome / Edge 临时窗口。用户在 Penguin Go 完成 OAuth 登录后，插件读取同源 Cookie 和 CSRF 会话，取得账号的余额与签到信息；模型请求使用同一个账号的 API Key。临时浏览器目录在登录完成、取消或超时后删除。

### 网页 Cookie / 令牌

Penguin Go 的网页会话是 HttpOnly Cookie，不使用其他站点那种 localStorage `access_token`。因此这里要求粘贴请求头里的 `Cookie`，而不是页面的 `document.cookie`：

1. 在浏览器登录 `https://go.penguin.ooo/`。
2. 打开开发者工具 → Network，刷新页面，选择 `/api/session` 请求。
3. 复制 Request Headers 里的 `Cookie`。
4. 运行 `magpie plugin login penguingo`，选择「Penguin Go 网页 Cookie（余额与签到）」，粘贴 Cookie。

可以同时填写已有 API Key；留空时插件会复用或创建一个 Key。也接受下面的 JSON：

```json
{
  "cookie": "relay_session=...",
  "apiKey": "sk-..."
}
```

API Key 登录只保存 Key，不读取 Cookie，因此只能调用模型，不能查询余额或签到。

可通过 `PENGUINGO_BROWSER` 指定 Chrome / Edge 可执行文件，通过 `PENGUINGO_PROFILE` 指定临时浏览器目录的父目录。

## 模型与限制

模型列表来自 Penguin Go 的实时目录，插件保留接口返回的所有模型 ID。识别出的图片、TTS、ASR、Embedding、视频、搜索和抓取模型会展示对应模态；搜索、抓取、语音、Embedding 和视频模型目前仅展示，尚未接入这些专用接口。没有已知规格的模型仍会列出，但上下文和输出限制显示为未知。

MMSP 转换使用无状态完整消息列表：

- Responses 与 Chat 的工具定义映射到 `config.tools`，调用和结果映射到 MMSP 工具内容项。
- 思考摘要和 provider fidelity 随 Responses reasoning 项或 Chat 扩展字段传递。
- Responses 与 Chat 的图片输入支持 URL 和 base64 data URI；具体可看图能力由模型目录的输入模态声明。
- Images 只支持 `/images/generations` 文生图、单张输出、PNG 请求和插件可映射的尺寸/比例；暂不支持参考图编辑、公开图片 URL、指定质量/复杂度参数和非 PNG 输出格式。
- Chat 明确拒绝尚未映射到 MMSP 的 `stop`、`top_p`、频率/存在惩罚、`seed`、`logprobs` 和 JSON `response_format` 等参数，避免请求成功却忽略设置。

Images 默认返回 `b64_json`。Magpie 的 OpenAI Images API 会把尺寸转换成 MMSP 的宽高比与 `1K`/`2K` 档位，实际像素尺寸由上游模型决定。

## 客户端身份与 PenguinHarness

PenguinHarness 开源客户端在模型请求和模型列表请求中自报：

```text
User-Agent: penguinharness/<VERSION>
```

实测当前 Penguin Go 的 MMSP `/api/v1/models` 和 `/api/v1/stream` 在该标识下正常返回，并未被 UA 硬拦。

## 余额与签到

余额来自 `GET /api/me/balance`，签到状态来自 `/api/me/shell`，领取使用 `POST /api/me/daily-checkin`。账本单位除以 `1e12` 后以人民币展示。

插件通过 `auth.checkin` 接入 Magpie 的签到调度，不自行启动定时器。还需要在 Magpie 的「供应商 → Penguin Go → 编辑 → 高级 → 签到」中为账号开启签到并设置时间；安装插件后不会自动替你打开这个开关。

签到只处理当天资格，不执行补签。站点当天已签到、签到暂停或奖励配置为 0 时不会重复提交领取。

## 常见问题

### `403 permission_error / vip_required`

这是把 Penguin Go 当成普通 OpenAI `/chat/completions` 接口时返回的错误。插件走 MMSP `POST /api/v1/stream`，不需要切换到其他兼容端点。

### 余额显示需要浏览器登录

API Key 只能调用模型。余额和签到需要网页 Cookie；请使用浏览器登录或网页 Cookie 登录。

### 网页会话过期

重新执行 `magpie plugin login penguingo`，选择浏览器登录或网页 Cookie 登录。API Key 不受网页 Cookie 过期影响。

### 找不到 Chrome / Edge

设置 `PENGUINGO_BROWSER` 指向浏览器可执行文件，或改用网页 Cookie 登录。

## 隐私

- API Key、网页 Cookie 和 CSRF 信息由 Magpie 的插件认证存储保存，插件不写入源码、README 或日志。
- 浏览器登录使用独立临时配置目录，结束后删除；不会读取用户日常浏览器配置。
- Cookie 等同登录凭据，请勿提交到 Git、截图或公开聊天。
- 插件只在 Penguin Go 同源请求上发送模型 Key；跨源请求不会携带 Key。

## 开发与验证

```powershell
npm test
```

测试使用本地 mock 站点验证 MMSP 请求、Responses 与 Chat 路由、生图流、工具调用、余额和签到。此前已在真实 Magpie 宿主中验证插件加载、实时模型目录和 Responses 调用；本版本新增的 Chat 与 Images 路由由本地集成测试覆盖。真实网页账号的余额和签到需要在安装后通过浏览器登录验证。


## License

MIT
