# Wabi → magpie 插件与本地反代

这个目录包含两种接入方式：

1. **magpie 插件**：在 magpie 里新增 `Wabi` provider，模型为 `wabi/wabi`。
2. **独立 OpenAI 兼容反代**：`proxy.mjs` 监听 `127.0.0.1:3426`，提供 `/v1/models` 和 `/v1/chat/completions`。

Wabi 当前没有公开的 OpenAI API。实现复用了已登录 Wabi 客户端使用的接口：Firebase refresh token 换短期 ID token，按 Magpie 会话复用 private thread，发送消息，轮询 assistant 完成消息。

- 同一个 Magpie 会话只创建一次 Wabi thread，后续只发送新增的用户消息 / tool result，不再重复发送完整聊天记录。
- 支持工具调用模拟：当请求带 `tools` 时，插件把工具定义告诉 Wabi，要求它用 JSON 返回 `tool_calls`，再转换回 OpenAI `tool_calls` / Anthropic `tool_use`。Claude Code、Codex 等 Agent 可以通过 Magpie 执行本地读写、运行命令等工具。
- 声明的上下文窗口为 1,000,000 tokens、输出 32,768 tokens（Magpie 用这些值决定何时压缩和展示；Wabi 服务端实际上下文由 Wabi 决定）。

## 1. 安装插件

```sh
magpie plugin add /root/workspace/magpie-wabi
```

## 2. 登录 Wabi

先从已登录的 Wabi Android 客户端提取 Firebase refresh token。root/Shizuku 环境可以执行：

```sh
adb shell 'run-as ai.wabi.android.app cat shared_prefs/com.google.firebase.auth.api.Store.*.xml' > firebase_auth.xml
```

也可以在手机 shell 中复制：

```sh
cp /data/data/ai.wabi.android.app/shared_prefs/com.google.firebase.auth.api.Store.*.xml /sdcard/Download/firebase_auth.xml
```

然后把 **文件内容** 粘贴给 magpie 的登录提示；插件会从 XML / JSON 中只提取 `refresh_token`：

```sh
magpie plugin login wabi 1
```

也可以只粘贴 refresh token 本身。插件不会把完整 XML 保存为凭据。

验证：

```sh
magpie providers
magpie plugin list --json
```

看到 `Wabi ... signed in` 和 `wabi/wabi` 即可。之后给任意支持自定义 base URL / provider 的 Agent 选择 `wabi/wabi`。

## 3. 独立反代

推荐把 token 放在权限为 600 的文件中：

```sh
mkdir -p ~/.config/wabi-proxy
umask 077
printf '%s\n' 'YOUR_FIREBASE_REFRESH_TOKEN' > ~/.config/wabi-proxy/refresh-token
cat > ~/.config/wabi-proxy/auth.json <<'JSON'
{"refreshToken":"YOUR_FIREBASE_REFRESH_TOKEN"}
JSON
chmod 600 ~/.config/wabi-proxy/auth.json
```

启动：

```sh
WABI_AUTH_FILE="$HOME/.config/wabi-proxy/auth.json" \
node /root/workspace/magpie-wabi/proxy.mjs
```

默认地址：`http://127.0.0.1:3426/v1`

测试：

```sh
curl http://127.0.0.1:3426/health
curl http://127.0.0.1:3426/v1/models
curl http://127.0.0.1:3426/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"wabi","messages":[{"role":"user","content":"你好"}],"stream":false}'
```

环境变量：

| 变量 | 默认值 | 作用 |
|---|---:|---|
| `WABI_REFRESH_TOKEN` | — | 直接提供 refresh token，优先于文件 |
| `WABI_UID` | — | 可选，通常可省略，插件会从 Firebase token 得到 |
| `WABI_AUTH_FILE` | `~/.config/wabi-proxy/auth.json` | 凭据文件 |
| `WABI_PROXY_HOST` | `127.0.0.1` | 监听地址 |
| `WABI_PROXY_PORT` | `3426` | 监听端口 |
| `WABI_PROXY_KEY` | — | 设置后要求 `Authorization: Bearer ...` |
| `WABI_TIMEOUT_MS` | `300000` | 单次 Wabi turn 超时 |
| `WABI_KEEP_THREADS` | `0` | 设为 `1` 保留临时 thread 便于调试 |

只需要反代时，建议继续监听 `127.0.0.1`；如果要让局域网或公网访问，请在前面加 TLS / 认证层，并设置 `WABI_PROXY_KEY`。

## 已验证

- Wabi Android 2.3.0 的 Firebase refresh token 交换成功。
- `GET /api/v1/me` 鉴权成功。
- 创建 private thread、发送消息、获取 assistant 完成消息成功。
- 独立反代的 OpenAI Chat Completions 流式与非流式响应成功。
- magpie plugin host 加载成功，`wabi/wabi` 请求成功。

## 限制

- Wabi 端以文本 thread 处理请求；图片只会被转成 `[image omitted]`，不会上传。
- 工具调用是提示词模拟，不是 Wabi 原生 function calling；模型偶尔可能返回普通文本而不是工具调用 JSON，复杂项目建议在 Claude Code / Codex 里实际试用。
- Wabi 本身是带服务端工具的 Agent，插件会在提示词里要求它不要使用自己的工具；它偶尔仍可能自己查网页或运行代码，返回结果可能变慢。
- 每个会话的 Wabi thread 会保留在 Wabi 账号里（最多缓存 64 个会话，超出时删除最旧的）；想完全清理可在 Wabi 客户端删除标题为 `Magpie chat` 的线程。
- 回复在 Wabi 完成后一次性返回，流式响应是单个内容块；单轮延迟通常十几秒到几十秒。
- refresh token 是登录凭据，只放在本地 600 权限文件或 magpie 自己的凭据存储中。
