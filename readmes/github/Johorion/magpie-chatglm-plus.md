# magpie-chatglm-plus

<p align="center">
  <img src="page/icon.png" width="96" height="96" alt="ChatGLM Bridge">
</p>

把 [智谱清言 chatglm.cn](https://chatglm.cn/) 网页账号接到 Magpie / OpenCode 的 OpenAI 兼容供应商插件。不需要 API Key，用的是网页账号自己的积分；接上 Magpie 网关后，各类编码代理都能直接选 GLM 模型。

## 支持的模型

| 模型 ID | 说明 |
|---|---|
| `glm-5.4` | 网页版最新模型 |
| `glm-5.3` | 上一代主力模型 |
| `glm-5.3-flash` | 轻量快速，耗积分更少 |

三种模型都能切换推理强度：低 / 高 / 最高，对应清言网页里的快速、深度、极致思考。

## 功能

- 流式输出与思考过程（`reasoning_content`）
- 工具调用：流式、非流式都返回标准 OpenAI `tool_calls`，支持工具结果回填后的多轮工具链
- 图片上传：当前轮的 `image_url` / base64 图片会自动传到清言，最多 6 张，单张上限 20 MB
- 自动续期 access token
- 额度卡片显示积分与会员等级
- 每日签到（Magpie 账号卡片里可开关，默认关）
- 每次对话结束可自动删除清言侧的临时会话，选项里能关

## 安装

```bash
magpie plugin add github:Johorion/magpie-chatglm-plus
magpie plugin login chatglm-bridge
```

登录有两种做法：

1. **浏览器窗口**：本机装有 Chrome、Edge、Chromium 或 Brave 时自动拉起独立窗口，登录完自动返回。
2. **粘贴 `chatglm_refresh_token`**：在 chatglm.cn 登录后按 F12，从 Application → Cookies 里复制这个字段的值。

登录完在客户端里选 `chatglm-bridge/glm-5.4` 或其他模型即可。

## 限制与注意

- 附件只支持图片，PDF、文本等文件暂未接入。
- 访客账号不支持，必须是已登录的正式账号。
- 清言网页接口有频率限制，提示太频繁就等一会儿再试。
- 这是非官方插件，走的是清言网页的非公开接口，随时可能失效，也可能给账号带来风险。
- 令牌保存在本机 Magpie 的配置里，请求只会发到 `chatglm.cn`。

## 校验

```bash
node --test test/*.test.mjs
```

## English

ChatGLM Bridge exposes a chatglm.cn web account to Magpie / OpenCode as an OpenAI-compatible provider. It runs on the web account's credits instead of an API key, giving coding agents access to GLM-5.4, GLM-5.3 and GLM-5.3-Flash through Magpie.

Features: streaming answers with visible reasoning, OpenAI-style tool calls in streaming and non-streaming modes with multi-round tool chains, image uploads (up to 6 per turn, 20 MB each), token renewal, a credits card, optional daily check-in and optional removal of temporary web conversations.

Install:

```bash
magpie plugin add github:Johorion/magpie-chatglm-plus
magpie plugin login chatglm-bridge
```

Sign in through the browser window, or paste a `chatglm_refresh_token` copied from chatglm.cn's cookies. Then choose a `chatglm-bridge/...` model.

Only images are accepted as attachments; guest accounts are not supported. The plugin uses a private web endpoint that may rate-limit, change without notice, or put the account at risk. Credentials stay in the local Magpie config and requests go only to chatglm.cn.

## License

MIT
