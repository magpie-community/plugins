# magpie-PhanthyCode

把 [PhanthyCode](https://code.phanthy.com) 的模型接进 magpie。

> **风险提示**：本项目是非官方第三方客户端。使用第三方客户端 / 反代会触发服务端风控，账号可能被禁用或封禁，风控问题尚未解决；插件无法解封，请勿在重要账号上使用。

## 功能

- 浏览器 OAuth 登录，令牌过期自动续期
- 也可从本机官方桌面端导入短效令牌（只读，不影响桌面端）
- 模型目录跟随账号，登录后显示当前套餐可用的模型
- 额度卡片显示积分、临期积分和套餐用量；每日签到自动领取

## 安装

```bash
magpie plugin add github:baijiu666/magpie-PhanthyCode
```

## 使用

安装后在 provider 列表选择 PhanthyCode，按提示登录，再选模型即可对话。

## 自检

```bash
npm test
npm run check
```

## License

MIT，见 [LICENSE](./LICENSE)。