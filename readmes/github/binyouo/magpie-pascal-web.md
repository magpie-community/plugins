# opencode-pascal-web-auth

[Pascal Editor](https://editor.pascal.app) 网页聊天里的「其他模型」（GPT、Claude、Gemini、GLM、Kimi、DeepSeek、Grok、Ergo），接进 [magpie](https://usemagpie.ai) 和 OpenCode。

**Provider id:** `pascal-web`

> 非官方插件，与 Pascal 无关。它用你自己的登录访问编辑器的内部接口，接口随时可能变，账号风险自负。

## 安装

```sh
magpie plugin add github:binyouo/magpie-pascal-web
magpie plugin login pascal-web
```

## 登录

- **从本机浏览器读取（推荐）**：先在浏览器里登录 editor.pascal.app，再点一下即可。支持 macOS 和 Linux 上的 Chrome、Chromium、Edge、Brave、Vivaldi，以及 macOS 上的 Arc。
- **手动粘贴**：填 session cookie（`__Secure-better-auth.session_token`）和项目 id（编辑器网址里的 `project_…`）。Windows 请用这种方式。

cookie 过期时，插件会从浏览器重新读取同一账号的登录。cookie 等同于登录凭据，不要分享给别人。

## 模型

| 系列 | 模型 id |
| --- | --- |
| GPT | `gpt-6-3-astra` `gpt-6-2-astra` `gpt-6-2-sol` `gpt-6-1-terra` |
| Claude | `claude-fable-5-2` `claude-opus-5-6` `claude-sonnet-5-6` |
| Gemini | `gemini-4-carbon` `gemini-4-neon` `gemini-helium` |
| DeepSeek | `deepseek-v4-pro` `deepseek-v4-1-flash` |
| 其他 | `glm-5-4` `kimi-k3-1-pro` `grok-4-7` `amazon-ergo-1-0` |

## 功能

- 流式输出、思考强度（`reasoning_effort`）和缓存用量统计
- 工具调用：通过提示词模拟，一次回复最多 20 个
- 图片输入：DeepSeek、Kimi 和 Ergo 不支持
- 在 magpie 里显示剩余 credits

## 限制

- 消耗你 Pascal 账号的 credits，对话会在所选项目里留下记录。
- 只读，不能修改 Pascal 场景。
- 工具调用靠模型配合，`tool_choice` 不能保证强制生效。
- 单次请求约 4.5 MB 上限，超出时从最旧的图片开始省略。

## 测试

```sh
node --test index.test.mjs
```

## License

MIT
