# magpie-hduchat-auth

把杭电内网「杭电 AI（测试版）」作为 [Magpie](https://usemagpie.ai) 的模型供应商。

- 在 **Plugins → 杭电 AI → 登录** 选择“学校账号密码登录（自动续期）”。
- 输入学校上网账号（I-XG）和密码，插件自动填写学校登录页并接管会话。
- 也可选择“浏览器手动登录（验证码）”；遇到验证码或二次验证时使用此方式。
- 对话时纯 HTTP 调用 Dify，不启动浏览器，不要求运行 aTrust 客户端。
- 账号密码使用 Windows 当前用户 DPAPI 加密保存；会话失效时自动打开临时浏览器重新登录并重试。学校要求验证码时仍需人工登录。
- 单一 Magpie 账号：插件设置 `single: true`，账号密码、网页会话、Dify token 缓存都只归属同一份 `credential.bin` 记录，不再产生第二个账号条目。
- aTrust 桌面端仅做只读状态检测（`aTrustService` / `aTrustVNIC`），并在登录超时时提示；Sangfor aTrust 没有公开的账号密码 CLI/协议/RPC 登录接口，会话也与浏览器隔离，因此插件不会用 UI 自动化操作 aTrust 客户端，也不会绕过其验证码或二次验证。
- 不保存密码的纯浏览器手动登录仍可用，但会话过期后需重新登录。
- 支持在 Magpie 账号卡片点击「清除本机凭据」彻底删除本地密钥（见下方“删除账号与清除密钥”）。
- 支持流式 / 非流式聊天，通过 Magpie 给 Claude Code、Codex 等客户端使用。
- 将网页模型的分析文字适配为 OpenAI `reasoning_content`，DeepSeek Harness 会将其显示为思考，不混入最终回复和会话标题。
- 支持实时增量显示：有开始标记的思考立即进入思考区；网页省略开始标记时，按模型稳定的分析开头（如 `The user…`、`用户问…`、`1. **Analyze…`）立即识别为思考，普通回答则立即作为正文，闭合标记之后的正文也逐段输出。
- 输出 token 用量供 Magpie 统计。网页接口不提供官方 token 计数，因此该统计为字符估算，不代表学校后台计费。

## 安装

在 Magpie 的 **Plugins → Discover** 搜索 `magpie-hduchat-auth`。也可在终端运行：

```powershell
magpie plugin add magpie-hduchat-auth
```

安装后打开 **Plugins → 杭电 AI → 登录**，选择“学校账号密码登录”。如果学校要求验证码或二次验证，改用“浏览器手动登录（验证码）”。

要求：Windows、Chrome 或 Edge。学校账号登录后使用网页会话，无需保持 aTrust 客户端运行。若学校网关要求先连接 aTrust 隧道，请手动打开并连接 aTrust 桌面端；插件只检测其状态，不自动提交 aTrust 登录，也不替代网页 Dify 会话。当前版本仅实现文本对话；不支持文件上传和工具调用。使用需遵守学校服务的授权范围和使用规则；这是社区插件，与学校或 Magpie 官方无关。

## aTrust 桌面端说明

插件已评估过 Sangfor aTrust 桌面端（本机 2.5.16.20）：其命令行/协议仅负责拉起托盘，本地 HTTP/Thrift RPC 只有状态查询、隧道与注销方法，没有“提交账号密码登录”的公开入口；Electron 托盘禁止远程调试，且自带 Chromium 配置目录与浏览器隔离，无法把 aTrust 登录态直接变成 Dify 的 `sdp_app_session-443` 会话。托盘内登录同样会遇到图形验证码、短信/TOTP 或可信设备验证。

因此本插件不实现高风险且不可靠的 UIA 自动填表，而是：

- 登录前与账号操作中只读检测 `aTrustService` 与 `aTrustVNIC` 状态；
- 账号卡片提供「检查 aTrust 状态」按钮；
- 如页面加载超时且 aTrust 未连接，提示先手动连接 aTrust。

## 删除账号与清除密钥

Magpie 插件协议没有「账号被删除」回调：在 Magpie 里执行 `plugin logout hduchat` 或删除账号只会移除 `plugin-auth.json` 记录，不会自动调用插件清理磁盘。请使用以下任一方式彻底清除插件保存的本机密钥：

1. **在 Magpie 账号卡片点击「清除本机凭据」**（推荐，先清本机凭据，再在 Magpie 退出/删除该账号）；
2. 或运行独立清理脚本（清理 `credential.bin`、临时浏览器 profile、调试日志和内存令牌）：

```powershell
npm run clear-secrets -- --dry-run        # 只列出将删除的文件
npm run clear-secrets                     # 清理本机凭据与临时登录数据
npm run clear-secrets -- --logout         # 同时执行 magpie plugin logout hduchat
```

插件清理范围只包括 `%LOCALAPPDATA%\magpie-hduchat-auth`（或 `HDUCHAT_CREDENTIALS_DIR`）下的 `credential.bin`/`.tmp`、`%TEMP%\hduchat-login-*` 临时浏览器目录和 `hduchat-login-debug.log`。Magpie 自己的 `request-archive`、`gateway-conversations`、`usage.jsonl` 等对话/请求归档不受插件控制，需要在 Magpie 中另行清理。DPAPI 密文仅当前 Windows 用户可解密，换机或换用户无法读取。

## 常见问题

**连接超时 / 会话失效**：确认网络能访问学校登录页，再重新登录。会话由学校网关签发，过期后需要重新登录。

**显示思考过程**：插件将网页模型用 `think`、`details` 或英文思考前缀标出的分析文字转为 `reasoning_content`；支持这些标记被拆分到多个文本分片的情况。

**隐私**：没有遥测、没有作者服务器。聊天内容只发送给默认的 `hduchat.hziee.edu.cn`，由用户的 Magpie 配置决定其代理。

## 开发

```powershell
npm test
node test/harness.mjs
```

## 许可

MIT。
