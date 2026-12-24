# magpie-hduchat-auth

把杭电内网「杭电 AI（测试版）」作为 [Magpie](https://usemagpie.ai) 的模型供应商。

- 在 **Plugins → 杭电信工上网 → 登录**，首次登录时选择“学校账号密码登录（自动续期）”。
- 输入学校上网账号（I-XG）和密码，插件自动填写学校登录页并接管会话。
- 也支持“浏览器手动登录（验证码）”；遇到验证码或二次验证时，先清除本机凭据，再重新登录并选择手动方式。
- 已保存学校账号密码时，点击账号右侧「重新登录」会直接自动续期登录，不再弹出登录方式选择或账号密码输入框；自动续期使用无界面 Chrome/Edge 在后台完成，不弹出浏览器窗口（手动验证码登录仍会打开可见窗口）。
- 已保存自动续期账号密码时，插件会额外运行一个隐藏的窗口守卫：aTrust 因超时或重新登录被动弹出的主窗口、登录成功通知会立即被隐藏，并把焦点还给原来的前台窗口，不会抢占游戏或其他程序；你自己点击托盘图标或从开始菜单启动 aTrust 时，守卫会识别为主动打开并保留窗口。守卫只处理 `aTrustTray` 的可见窗口，不模拟鼠标键盘。需要手动打开 aTrust 桌面端处理验证码时，先点击「清除本机凭据」即可停止窗口守卫。
- 对话时纯 HTTP 调用 Dify，不启动浏览器，不要求运行 aTrust 客户端。
- 账号密码使用 Windows 当前用户 DPAPI 加密保存；会话失效时自动打开临时浏览器重新登录并重试。学校要求验证码时仍需人工登录。
- Magpie 运行期间，插件每 5 分钟在后台检查一次 aTrust 状态并调用轻量的 Dify passport 接口保活；发现 aTrust 掉线或会话失效会自动用已保存的账号密码后台重连并刷新会话，不需要等到下一次对话才恢复，也不会弹出登录窗口或模拟键鼠。
- 账号列表下方按钮显示“添加另一个 杭电信工上网 账号”；当前版本账号密码、网页会话、Dify token 缓存仍共用同一份 `credential.bin` 记录。
- 点击已有账号右侧的「重新登录」时，如果本机保存过学校账号密码，会自动读取 DPAPI 凭据完成 aTrust 与杭电 AI 登录，不再重复弹出账号密码输入框。
- 登录前会只读检测 aTrust 状态（`aTrustService` / `aTrustVNIC`）；未连接时，插件用已保存的学校账号密码在后台直接调用 aTrust 本地 HTTPS 接口和学校网关密码认证接口完成登录并启动隧道，不弹出 aTrust 窗口，也不模拟鼠标键盘；等虚拟网卡 Up 后再打开无界面浏览器。若可信设备 Cookie 失效导致学校要求图形验证码或二次验证，插件会停止并提示先在 aTrust 桌面端完成一次验证，不会绕过验证。
- 不保存密码的纯浏览器手动登录仍可用，但会话过期后需重新登录。
- 支持在 Magpie 账号卡片点击「清除本机凭据」彻底删除本地密钥（见下方“删除账号与清除密钥”）。
- 支持流式 / 非流式聊天，通过 Magpie 给 Claude Code、Codex 等客户端使用。
- 将网页模型的分析文字适配为 OpenAI `reasoning_content`，DeepSeek Harness 会将其显示为思考，不混入最终回复和会话标题。
- 支持实时增量显示：有开始标记的思考立即进入思考区；网页省略开始标记时，按模型稳定的分析开头（如 `The user…`、`用户问…`、`1. **Analyze…`）立即识别为思考，普通回答则立即作为正文，闭合标记之后的正文也逐段输出。
- 输出 token 用量供 Magpie 统计。网页接口不提供官方 token 计数，因此该统计为字符估算，不代表学校后台计费。
- 支持工具调用：客户端请求带 `tools` 时，插件把工具说明、历史工具调用与工具结果一并写入 Dify 提示词，要求模型用 `<tool_call>{"name":...,"arguments":{...}}</tool_call>` 输出；插件解析为 OpenAI `tool_calls`（流式/非流式均支持），也会兜底识别模型直接输出的 `{"tool":"...",...}` JSON。工具由客户端/Magpie 执行，模型自身不执行任何操作；Dify 网页接口不原生支持函数调用，复杂任务下模型遵循格式的准确率取决于其能力。

## 安装

在 Magpie 的 **Plugins → Discover** 搜索 `magpie-hduchat-auth`。也可在终端运行：

```powershell
magpie plugin add magpie-hduchat-auth
```

安装后打开 **Plugins → 杭电 AI → 登录**，选择“学校账号密码登录”。如果学校要求验证码或二次验证，改用“浏览器手动登录（验证码）”。

要求：Windows、Chrome 或 Edge。学校账号登录后使用网页会话，日常对话无需保持 aTrust 客户端运行；仅当会话失效需要重新登录、且 aTrust 未连接时，插件会在后台用已保存的凭据登录 aTrust（不弹窗、不模拟鼠标键盘），再通过无界面浏览器的学校门户单点登录恢复会话。当前版本不支持文件上传；工具调用由提示词模拟，工具本身由客户端执行。使用需遵守学校服务的授权范围和使用规则；这是社区插件，与学校或 Magpie 官方无关。

## aTrust 桌面端说明

aTrust 桌面端（本机 2.5.16.20）的 Electron 托盘不接受远程调试，旧版通过前台窗口和鼠标键盘模拟登录的方式已被移除。现在插件通过纯 HTTP 完成后台登录：

- 登录前与账号操作中只读检测 `aTrustService` 与 `aTrustVNIC` 状态，账号卡片也提供「检查 aTrust 状态」按钮；
- 未连接时，插件从本机 aTrust 进程动态发现本地 HTTPS 服务端口，读取 aTrust 持久化的可信设备 Cookie（`tid` / `tid.sig`），依次调用本地 `/v1/service/checkMITMAttack`、`/v1/service/getEnv`，向学校网关 `/passport/v1/auth/psw` 提交 RSA 加密的账号密码，再按 SDK 顺序调用 `/v1/service/reportEnvBeforeLogin`、`/passport/v1/auth/authCheck`、`/v1/service/start` 启动隧道，全程不弹出 aTrust 窗口，也不移动鼠标或发送键盘输入；
- 插件会把可信设备 Cookie 保存到凭据目录的 `atrust-trust.json`（随「清除本机凭据」一起删除），以便后续掉线重连时继续免图形验证码后台登录；
- aTrust 连接后，无界面浏览器打开学校门户，页面脚本检测到本机 aTrust 后会自动跳转到 `/chat/<appCode>`，插件随后接管 `sdp_app_session-443` 会话；
- 如果可信设备 Cookie 失效或学校风控要求图形验证码、短信/TOTP，插件会停止并提示先在 aTrust 桌面端完成一次验证，不会绕过这些验证；
- 本地服务端口由进程动态监听，插件每次登录前自动发现，不写死端口。

## 删除账号与清除密钥

Magpie 插件协议没有「账号被删除」回调：在 Magpie 里执行 `plugin logout hduchat` 或删除账号只会移除 `plugin-auth.json` 记录，不会自动调用插件清理磁盘。请使用以下任一方式彻底清除插件保存的本机密钥：

1. **在 Magpie 账号卡片点击「清除本机凭据」**（推荐，先清本机凭据，再在 Magpie 退出/删除该账号）；
2. 或运行独立清理脚本（清理 `credential.bin`、`atrust-trust.json`、临时浏览器 profile、调试日志和内存令牌）：

```powershell
npm run clear-secrets -- --dry-run        # 只列出将删除的文件
npm run clear-secrets                     # 清理本机凭据与临时登录数据
npm run clear-secrets -- --logout         # 同时执行 magpie plugin logout hduchat
```

插件清理范围只包括 `%LOCALAPPDATA%\magpie-hduchat-auth`（或 `HDUCHAT_CREDENTIALS_DIR`）下的 `credential.bin`/`.tmp`、`atrust-trust.json`、`%TEMP%\hduchat-login-*` 临时浏览器目录和 `hduchat-login-debug.log`。Magpie 自己的 `request-archive`、`gateway-conversations`、`usage.jsonl` 等对话/请求归档不受插件控制，需要在 Magpie 中另行清理。DPAPI 密文仅当前 Windows 用户可解密，换机或换用户无法读取。

## 常见问题

**连接超时 / 会话失效**：确认网络能访问学校登录页，再重新登录。会话由学校网关签发，过期后插件会在后台自动续期或重连（每 5 分钟检查一次，Magpie 需保持运行）；如果学校要求图形验证码或二次验证，仍需人工处理。

**显示思考过程**：插件将网页模型用 `think`、`details` 或英文思考前缀标出的分析文字转为 `reasoning_content`；支持这些标记被拆分到多个文本分片的情况。

**隐私**：没有遥测、没有作者服务器。聊天内容只发送给默认的 `hduchat.hziee.edu.cn`，由用户的 Magpie 配置决定其代理。

## 开发

```powershell
npm test
node test/harness.mjs
```

## 许可

MIT。
