# verta-magpie-auth

> **English:** a [magpie](https://usemagpie.ai) provider plugin that puts **Vetra / NextOra** models into local coding agents: web (ADFS SSO) sign-in only, automatic session renewal in a hidden headless browser, upstream thread reuse, and bridging to OpenAI Chat Completions and Anthropic Messages with local tool calls.

这是一个 [magpie](https://usemagpie.ai) 插件，用来把 Vetra 的模型接入本机编程工具。

只支持一种登录方式：**网页登录**。插件通过独立的 Edge/Chrome profile 完成 ADFS 登录，把网页版会话桥接到 OpenAI Chat Completions 和 Anthropic Messages（含本地工具调用）。

## 登录与自动续期

- 在 magpie 中重新登录 Vetra，选择 **网页登录**，在弹出的窗口中完成 ADFS 登录即可绑定。窗口直接打开网页版的 SSO 入口，不再先停在登录页。
- 登录成功后，插件会把 ADFS 会话（含 HttpOnly 的会话 cookie）交给一个隐藏的 headless 浏览器进程，窗口随之关闭。之后的续期都在这个进程里完成，不弹出、不置前窗口，也不再要求输入密码。
- 交接会先等登录窗口真正释放 profile（最多 5 秒），再启动隐藏进程，并在 15 秒内反复重试直到隐藏进程的调试端口真的应答；中途起不来不会假装成功，否则下一次续期就得重新登录。
- 续期先打开网页版本体：profile 里已有可用 token 时直接复用；需要新 token 时才走网页版自己的 `/sso/adfs/login`。这样即使页面停在 `/login` 也不会死等。
- 隐藏进程每 `VETRA_KEEPER_WARM`（默认 1 小时）在第二个隐藏标签页里重新走一次 SSO，保持 ADFS 会话活跃并换到新 token。主页面保持不动，失败也不会把它留在登录表单上。
- ADFS 的 WIA 页面迟迟没有结果时会自动切到密码表单；只有手动登录会打开可见窗口。
- 如果 ADFS 会话本身已经失效（例如关机超过 SSO 会话有效期），续期会失败，插件把账号标记为已过期，magpie 会重新显示“网页登录”入口；登录一次后隐藏会话继续接管。

> ADFS 的会话有效期由服务端决定。插件通过定时续期让它保持活跃；如果服务端配置了绝对过期时间，仍需按该周期重新登录一次。

## 模型列表

模型列表来自网页版自己的 `/api/models`，因此与网页下拉框一致：

- 模型 ID 使用返回的 `name`（运行上下文的 `model_name`），显示名称使用 `display_name`；
- 只对 `supports_reasoning_effort` 为真的模型展开 `minimal`、`low`、`medium`、`high` 四档推理强度；
- `supports_thinking` 决定模型是否标记为推理模型；
- 推理强度默认 `medium`，与网页版 pro 模式一致；
- 列表刷新失败时保留上一次成功的列表，接口不可用时回退到内置的 `gpt-5.5`、`gpt-5.4`、`gpt-5.4-mini`、`gpt-5-mini`。

## 使用

```
magpie plugin add github:MCapricorns/verta-magpie-auth   # 从 GitHub 安装，magpie 能看到版本号
magpie plugin update                                    # 有新提交时升级到仓库最新版本
magpie plugin login vetra                               # 打开登录窗口
```

从 GitHub 安装时 magpie 会读出 `package.json` 的 `name` 和 `version`（`magpie plugin ls` 显示 `verta-magpie-auth 5.1.0`），所以升级前记得同步改 `version`。

插件只从仓库安装，magpie 里不要留本地路径的 spec：本地路径没有版本号，`magpie plugin update` 也不会碰它。

## 配置

| 变量 / 选项 | 说明 |
| --- | --- |
| `base` / `VETRA_BASE` | 网页版地址，默认指向 Vetra 网页版入口，可覆盖为其他部署 |
| `VETRA_BROWSER` | 指定 Edge/Chrome 可执行文件 |
| `DATA_DIR` | 覆盖 profile、会话线程和 marker 的保存目录 |
| `TOKEN_KEY` | localStorage 中的 token 键名，默认 `adfs_token` |
| `VETRA_KEEPER_WARM` | 隐藏会话的续期间隔（毫秒），默认 3600000；设为 0 关闭定时续期 |
| `KEEP_SYSTEM` / `keepSystem` | 保留客户端 system 提示词（默认只提取 cwd 等上下文） |
| `VETRA_THREADS` / `VETRA_THREAD_TTL` | 上游会话复用开关与 TTL |

**本项目仅供学习使用。**
