# magpie-ddesign

堆友（d.design）供应商插件，适用于 magpie 0.1.5560。Provider id 保持 `ddesign`，不注册任何 MCP 工具；账号状态、签到与奖励都走用量卡片，不占每次请求的上行字节。

Install (authoritative spec):

```powershell
magpie plugin rm magpie-ddesign
magpie plugin add github:nircikt/magpie-ddesign
magpie provider on ddesign
```

Back up `plugin-auth.json`, `providers.json`, `plugins.json`, `limit-notices.json` before switching. Verify with: `magpie plugin list`, `magpie providers`, `magpie provider test ddesign`, `magpie models`. Expected: 53 models (12 usable text, 7 image, 34 video).

Development: `node scripts/check.mjs && node --test tests/*.test.mjs`

浏览器登录（手机号/扫码）或粘贴站点 Cookie；`DDESIGN_BROWSER` 可指定浏览器，`DDESIGN_LOGIN_TIMEOUT_MS` 控制登录超时。插件支持文本/图片生成、视频生成 loader（宿主开放视频路由后可用）、每日签到、任务领奖、活动页，以及带余额、今日/近30天积分消耗、到期、待办和五个操作按钮的用量卡片。「查看积分明细」可看最近 10 笔流水；堆豆是站点钱包余额，站点没有总额度口径，不显示虚构的百分比。签到每天 80 堆豆；免费额度为 7 组视频模型各 2 次（V2V/I2V 分别计算），低单价文本模型与 Qwen-Image 2.0、万相2.7-image、自由灵感模版可覆盖大部分日常使用，带 `vip` 标记的图片模型需要会员。未登录的浏览器环境可用 Cookie 登录；上游 401 会标记账号失效，不会反复重试。
