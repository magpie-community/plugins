# magpie-sophteam

把 Sophteam（[sophteam.sophnet.com](https://sophteam.sophnet.com)）网页版的频道聊天接成 magpie / OpenCode 的供应商。

## 它干什么

- 登录：**浏览器登录**（弹 Chrome 到 `sophteam.sophnet.com/?invite=QEN29U`，登录后自动读 localStorage 的 session token）或**从本机 SophCode 客户端导入**（读 Electron safeStorage 里的 Business token）；
- 插件把你的频道（`ch_…`）列成模型 —— 选哪个频道就是和哪个频道的 Agent 说话；
- 发消息走 `POST /api/digital-employee/messages/send`，然后轮询频道消息，把 Agent 的回复当模型输出返回（支持流式）；
- 额度卡片：余额（信控额度）、今日任务、本月任务。

## 登录

1. magpie → 插件 → Sophteam → **浏览器登录** → 弹出的窗口里登录（自带邀请链接 `https://sophteam.sophnet.com/?invite=QEN29U`）；
2. 或者点 **从本机 SophCode 客户端导入**（本机装了 SophCode 桌面版并登录过即可）。

登录态到期前会自动续期（`refreshToken` → `POST /api/sys/login/refresh`，和网页端、SophCode 桌面端同一个接口）：
`expires` 还剩不到 15 分钟时 magpie 会调 `auth.refresh` 换新 token；只有续期被拒（401）才需要重新登录。

## 模型

模型 id = 频道 id（例如 `sophteam/ch_2a989cfd92f44f55a24ea0237d6be415`），显示名带背后模型与倍率（`DeepSeek · DeepSeek-V4.1-Flash-1017 (0.2x)`）。频道列表来自 `GET /api/digital-employee/home/conversations`。

## 注意

这是把网页版的频道当成模型来用，不是官方 API：Agent 回复慢、可能分多条消息、可能不回复（超时 120 秒报错）。一次只能同时用一个频道对话（maxConcurrency 2）。

## 自检

```bash
npm test        # node --test，假后端，不联网
npm run check   # 形状自查
```

## License

MIT
