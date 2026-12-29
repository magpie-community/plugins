# magpie-quwork-max

QuWork（QuWork 桌面客户端背后的账号与模型网关）的 magpie 插件：手机号验证码登录、额度卡片显示积分、并提供 QuWork 的 Anthropic 兼容模型网关。

## 功能

- 手机号 + 短信验证码登录（`/api/sendVerifyCode` → `/api/user/client/login`），可重发、带 60 秒冷却与错误重试
- 短信验证成功后自动打开浏览器弹出**微信扫码绑定**二维码；扫码后把回调链接贴回即可绑定，绑定成功后静默完成登录初始化（扫码步骤输入 `0` 可跳过绑定）
- 已经绑定过微信的账号登录时直接跳过二维码，不再重复扫码
- **每日签到**：magpie 的签到面板（每账号开关 / 全部签到 / 立即签到）调用 `/api/user/daily-reward/status` → `/api/user/daily-reward/claim`，每天自动签到一次
- 额度卡片：读取 `/api/user/self`，显示总积分余额、限时积分；有订阅时按 `used_points / total_points` 画订阅额度条并附到期时间
- 模型网关：`https://llm.quwork.cn/v1`（Anthropic Messages 协议），模型表来自 QuWork 官方模型配置
- 也支持粘贴 accessToken（`localStorage.user.token`）登录

## 安装

```bash
magpie plugin add "D:\项目\反代\magpie-quwork"
magpie plugin login quwork
```

## 登录后

登录成功后额度卡片显示 `1099.99 积分` 这类余额；聊天里选择 `quwork/deepseek-flash` 等模型即可。

## 自检

```bash
node --test
node scripts/check.mjs
```

## License

MIT
