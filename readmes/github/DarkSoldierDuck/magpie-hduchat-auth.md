# magpie-hduchat-auth

把杭电内网「杭电 AI（测试版）」作为 [Magpie](https://usemagpie.ai) 的模型供应商。

- 在 **Plugins → 杭电 AI → 登录** 选择“学校账号密码登录（自动续期）”。
- 输入学校上网账号（I-XG）和密码，插件自动填写学校登录页并接管会话。
- 也可选择“浏览器手动登录（验证码）”；遇到验证码或二次验证时使用此方式。
- 对话时纯 HTTP 调用 Dify，不启动浏览器，不要求运行 aTrust 客户端。
- 账号密码使用 Windows 当前用户 DPAPI 加密保存；会话失效时自动打开临时浏览器重新登录并重试。学校要求验证码时仍需人工登录。
- 不保存密码的纯浏览器手动登录仍可用，但会话过期后需重新登录。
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

要求：Windows、Chrome 或 Edge。学校账号登录后使用网页会话，无需保持 aTrust 客户端运行。当前版本仅实现文本对话；不支持文件上传和工具调用。使用需遵守学校服务的授权范围和使用规则；这是社区插件，与学校或 Magpie 官方无关。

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
