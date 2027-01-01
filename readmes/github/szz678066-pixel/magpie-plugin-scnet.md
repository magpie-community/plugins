# magpie-plugin-scnet

超算互联网（SCNet）合并增强包，统一 `provider` id 为 `scnet`，同时取代旧的 `magpie-scnet-auth`、`@johorion/magpie-scnet-proxy` 与已卸载 `magpie-scnet-plus` 遗留槽位问题。

- 支持既有 `type:"oauth"` + `access:"sk-..."` + `cookies` 槽位直接跑模型、查额度、签到和自动续期（`auth.refresh`）。
- 登录方式：
  1. 手机号验证码登录（纯 API 短信，无需浏览器）
  2. 独立 Google Chrome 窗口网页登录（只用 `chrome.exe`，独立临时 user-data-dir，自动抓 Cookie）
  3. 账号密码登录（RSA PKCS1 加密，遇图形验证码清晰报错并建议换短信）
  4. 粘贴 API Key (`sk-...`)
  5. 一键导入本机已有 SCNet 会话（只读 `plugin-auth.json` 中 `scnet` / `scnet#*` 或 `~/.sclaw` 凭据，不直接写文件）
- 签到回查 `redeem-status === 20` 防假成功；请求头 `Token` 使用 Cookie 的 Token 值，`version: 4.2.3`；所有返回均带非空 `message`。
- 插件自有状态与锁默认存放 `D:/MagpieData/scnet`（环境变量 `SCNET_DATA_DIR` 覆盖）。

## 安装

```bash
magpie plugin add gh:<owner>/magpie-plugin-scnet
```
