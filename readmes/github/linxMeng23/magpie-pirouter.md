# Magpie 的 PiRouter · Astra Free 插件
这是非官方本地插件，不自动登录网页，不在插件目录保存密码或 API Key。

## Windows / macOS / Linux 安装
1. 在 [PiRouter 官网](https://pirouter.ai/zh) 登录、创建你自己的 API Key。建议用 $0 余额的工作区，**不要为此测试充值**。
2. 解压附件，保留整个 `magpie-pirouter-astra-free` 文件夹。从上一级目录打开终端：
   ```sh
   magpie plugin add ./magpie-pirouter-astra-free
   magpie plugin login pirouter-astra-free
   ```
   如果用 Windows PowerShell，第一行也可以写成 `magpie plugin add .\magpie-pirouter-astra-free`。
3. 在 Magpie 的登录提示里粘贴 API Key（不要把 Key 发给聊天、写到代码或提交到 GitHub）。
4. 选择 `PiRouter · Astra Free only` 的 `GPT-6.2 Astra (Free until 2026-12-15 HKT)`。可用 `magpie provider test pirouter-astra-free` 发一条实际测试；这会连接 PiRouter。

## 免费时段
PiRouter 公告活动到北京时间 2026 年 12 月 15 日 23:59:59。到期后，名字带 free 的模型也可能按标准费率收费。本插件依本机系统时间在 12 月 16 日 00:00 起拒绝新请求，只允许指定免费模型，不降级到付费模型。活动条款仍以 PiRouter 为准；本地截止保护并不是对供应商账单的保证，建议使用 $0 钱包。

接口固定为 `https://api.pirouter.ai/v1`，不跟随重定向，不把 Key 发往其他地址。插件用 Magpie 的官方 API-key 插件接口。只验证了模拟网关路径，没有用真实账号或付费请求进行测试。当前文档以文本请求为主。

- [PiRouter 免费活动](https://pirouter.ai/blog/gpt-6-3-astra-and-free-gpt-6-2-astra-launch)
- [Magpie 插件接口与本地安装](https://usemagpie.ai/docs/plugins)
- [参考的社区插件](https://github.com/magpie-community/plugins/tree/main/packages/cloudflare-workers-ai)

有 Node.js 20 或更新版本时，进入插件目录运行 `npm test`，离线测试不需要 API Key。
