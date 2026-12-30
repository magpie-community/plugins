# magpie-sophteam

把 Sophteam（[sophteam.sophnet.com](https://sophteam.sophnet.com)）网页版的频道聊天，以及 SophNet 开放平台（`https://www.sophnet.com/api/open-apis/v1`）接成 magpie / OpenCode 的供应商。

## 它干什么

- 登录三选一：**浏览器登录**（弹出 Chrome 打开 Sophteam 登录页）、**从本机 SophCode 客户端导入**，或**粘贴 SophNet API Key**（开放平台直连）；
- 频道模式：把你的频道（`ch_…`）列成模型，选哪个频道就是和哪个频道的 Agent 说话；发消息走 `POST /api/digital-employee/messages/send`，轮询频道消息把 Agent 回复当模型输出（支持流式）；
- API Key 模式：模型列表来自 `GET https://www.sophnet.com/api/open-apis/v1/models`，对话 `POST .../chat/completions` 原样透传（支持工具调用、流式），额度用 `/projects/balance` + `/projects/usage_detail`；
- 额度卡片：频道模式看余额（信控额度）/今日任务/本月任务；API Key 模式看余额/本月已用/本月 Token。

## 登录

1. magpie → 插件 → Sophteam → **浏览器登录** → 在弹出的窗口里登录；
2. 或者点 **从本机 SophCode 客户端导入**（本机装了 SophCode 桌面版并登录过即可）；
3. 或者点 **SophNet API Key**，粘贴开放平台的 API Key（`sk-…`），插件会先调余额接口校验再保存。

登录态到期前会自动续期（`refreshToken` → `POST /api/sys/login/refresh`，和网页端、SophCode 桌面端同一个接口）：
`expires` 还剩不到 15 分钟时 magpie 会调 `auth.refresh` 换新 token；只有续期被拒（401）才需要重新登录。

## 模型

- 频道账号：模型 id = 频道 id（例如 `sophteam/ch_2a989cfd92f44f55a24ea0237d6be415`），显示名带背后模型与倍率（`DeepSeek · DeepSeek-V4.1-Flash-1017 (0.2x)`）。频道列表来自 `GET /api/digital-employee/home/conversations`。
- API Key 账号：模型 id = 开放平台模型 id（例如 `sophteam/DeepSeek-V4.1-Flash-1214`），能力/上下文/价格取自 `/models` 返回。
- 上下文/输出上限取上游：频道模型按背后模型的显示名去官方模型目录（`https://sophnet.com/sophclaw/sys/openclaw/model-catalog/text`）匹配 `context_length` / `max_tokens`；API Key 模型只取 SophNet `/models` 返回的字段。上游没给就留 0，不写死默认值。

## 注意

频道模式是把网页版的频道当成模型来用，不是官方 API：Agent 回复慢、可能分多条消息、可能不回复（超时 120 秒报错）。一次只能同时用一个频道对话（maxConcurrency 2）。API Key 模式走官方开放平台，速度与工具调用以平台为准。

## 自检

```bash
npm test        # node --test，假后端，不联网
npm run check   # 形状自查
```

## License

MIT
