# verta-magpie-auth

> **English:** a [magpie](https://usemagpie.ai) provider plugin that puts **Vetra / NextOra** models into local coding agents: web (ADFS SSO) sign-in only, no background renewal (an expired token asks for a sign-in again), upstream thread reuse, and bridging to OpenAI Chat Completions and Anthropic Messages with local tool calls.

这是一个 [magpie](https://usemagpie.ai) 插件，用来把 Vetra 的模型接入本机编程工具。

只支持一种登录方式：**网页登录**。插件通过独立的 Edge/Chrome profile 完成 ADFS 登录，把网页版会话桥接到 OpenAI Chat Completions 和 Anthropic Messages（含本地工具调用）。

## 登录

- 在 magpie 里登录 Vetra，选 **网页登录**，插件会打开一个 Edge/Chrome 窗口，直接停在网页版自己的 SSO 入口，登录完成后窗口自动关闭。不用先手动打开网页版。
- 窗口用的是插件自己的 profile，和平时用浏览器的窗口互不影响，也不会改你的默认浏览器数据。
- 登录窗口没关掉（比如还要换密码、等验证码）也会保留：重新点一次网页登录会复用这个窗口，不会新开一个。
- ADFS 的 WIA 页面一直没反应时，插件会自己切到同一请求的密码表单，不用你手动改地址。

## 到期之后

网页版发的是会话 token，没有 refresh grant，窗口一关会话也就没了，所以**插件不在后台续期**：

- 不会自动开浏览器，也不会悄悄起后台窗口；
- token 过期后请求直接返回 401，账号被标成需要重新登录，magpie 里重新给出“网页登录”入口；
- 提示语是“Vetra 登录已过期，请在 magpie 中重新登录（网页登录）”，登录一次就恢复。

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

从 GitHub 安装时 magpie 会读出 `package.json` 的 `name` 和 `version`（`magpie plugin ls` 显示 `verta-magpie-auth 6.0.0`），所以升级前记得同步改 `version`。

插件只从仓库安装，magpie 里不要留本地路径的 spec：本地路径没有版本号，`magpie plugin update` 也不会碰它。

## 配置

| 变量 / 选项 | 说明 |
| --- | --- |
| `base` / `VETRA_BASE` | 网页版地址，默认指向 Vetra 网页版入口，可覆盖为其他部署 |
| `VETRA_BROWSER` | 指定 Edge/Chrome 可执行文件 |
| `DATA_DIR` | 覆盖 profile、会话线程和 marker 的保存目录 |
| `TOKEN_KEY` | localStorage 中的 token 键名，默认 `adfs_token` |
| `KEEP_SYSTEM` / `keepSystem` | 保留客户端 system 提示词（默认只提取 cwd 等上下文） |
| `VETRA_THREADS` / `VETRA_THREAD_TTL` | 上游会话复用开关与 TTL |

**本项目仅供学习使用。**
