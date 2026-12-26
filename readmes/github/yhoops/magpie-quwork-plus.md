<p align="center">
  <img src="./assets/readme/logo.svg" width="72" height="72" alt="QuWork Plus 加号标识">
</p>

<h1 align="center">QuWork Plus</h1>

<p align="center">在 Magpie 中使用 QuWork 模型，集中管理账号、积分与权益。</p>

<p align="center">
  <a href="#模型与对话">模型与对话</a> ·
  <a href="#账号管理">账号管理</a> ·
  <a href="#专属工作台">专属工作台</a>
</p>

---

**QuWork Plus** 是一款面向 Magpie 的 QuWork 插件。从账号接入到模型对话，从积分查询到日常权益，把常用操作放在同一个工作台中。

## 安装与开始使用

在 Magpie 的「插件 → 发现」中打开 [QuWork Plus 插件详情](https://usemagpie.ai/p/github/yhoops/magpie-quwork-plus)，确认后安装。

也可在终端运行：

```powershell
magpie plugin add github:yhoops/magpie-quwork-plus
```

安装后，在供应商 `quwork-plus` 下选择登录方式，完成登录并选择可用模型。账号信息由 Magpie 保存在配置目录的 `plugin-auth.json` 中，不会写入插件源码。

## 模型与对话

- 在 Magpie 中选择 QuWork 提供的模型，进行流式对话。
- 查看并手动刷新模型目录，按模型能力使用图片等多模态输入。
- 可用目录由平台与账号决定，可包含 DeepSeek、Qwen、GLM、Kimi、MiniMax 等模型系列。
- 支持多个账号，按需管理不同账号的模型访问。

## 账号管理

支持手机验证码登录、Windows 浏览器登录、粘贴凭据，以及 JSON / NDJSON 批量导入。

在账号列表中搜索、排序和选择操作对象，查看接入状态与到期时间；也可以批量导入、移除本机记录，或为账号绑定微信。

## 积分与权益

**积分一目了然。** 查看账号余额、永久积分与受限积分，按所选账号刷新，也可一次刷新全部账号。

**日常操作集中处理。** 查询签到状态、领取每日签到、查看月度权益、提交数字订单兑换。

**邀请信息随时查看。** 查看邀请摘要与记录，复制邀请码，手动发起绑定。

## 专属工作台

账号、邀请、权益、设置四个页面，按任务划分，不必在多个入口之间来回切换。

- **按需刷新**：默认打开工作台不自动查询平台，可自行开启一次自动刷新。
- **批量操作**：先选择账号，再执行操作；逐项查看成功或失败的结果。
- **浅色与深色**：跟随系统主题，适配桌面与窄屏浏览。
- **本机管理**：通过本机工作台管理账号；登录、对话和业务操作按需连接 QuWork 服务。

## 适用范围

需要 Magpie 与有效的 QuWork 账号。可用模型、积分及权益以账号状态和平台实际提供的服务为准。

## 许可证

[MIT](./LICENSE)
