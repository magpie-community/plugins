# magpie-duckai

把 [Duck.ai](https://duck.ai) 接入 magpie 的供应商插件：匿名免登录与订阅 Token 双通道，支持对话上下文、流式对话、联网搜索、生图、额度窗口和每日签到。

安装：

```powershell
magpie plugin add github:nircikt/magpie-duckai
```

然后在供应商列表选择 Duck.ai：免费模型点「免登录 · 直接启用」；付费模型点「订阅账号 · Token 登录」，粘贴 access token（登录 duck.ai 后，从任意 `/duckchat/v1/` 请求的 `Authorization: Bearer` 获取）。可选填 `ddg_auth_refresh_token` cookie 自动续期。

验证：

```powershell
magpie plugin list
magpie providers
magpie provider test duckai
magpie models
```

对话通道需要 Python 3.9+ 与 `curl_cffi`：

```bash
pip install curl_cffi
```

插件自动探测 `py -3` / `python` / `python3`；也可在插件选项里设置：

```json
{ "python": "C:\\Python312\\python.exe", "proxy": "http://127.0.0.1:7897" }
```

`proxy` 留空时使用 `HTTPS_PROXY` / `HTTP_PROXY`。缺少 Python 解释器时只有对话不可用，登录、额度、签到和模型目录仍可使用。

工具和本机文件：

- Magpie 的 Agent 模式会把该代理可用的工具定义发送给插件。插件提示 Duck.ai 按定义生成单个 JSON 动作，再转换成标准工具调用交回 Magpie；文件读写由本机 Agent 按其权限执行，插件不直接读写磁盘。
- 需要在 Magpie 的 Agent/编码代理中使用，并确认该代理已启用 `read`、`write` 等文件工具。仅在普通聊天窗口使用，或没有随请求发送文件工具时，插件不能访问本机文件。
- Duck.ai 上游不原生执行 Magpie 的函数工具；桥接仅接受本次请求明确提供、且参数符合工具 schema 的动作。未识别为有效动作的内容作为普通答复返回。

常用说明：

- 免费通道提供 6 个对话模型与 1 个生图模型；订阅通道另含 Plus/Pro 付费模型，模型目录以用户实际返回为准。
- 上游不支持图片/PDF 输入或常规采样参数；`max_tokens` 等限制需写入提示词。
- 生图走 `/v1/images/generations`，一次一张、返回 base64；尺寸由上游决定，回包给出实测宽高。
- 每日签到是确认额度刷新并记录连续天数，不发放额外额度；额度在 UTC 0 点重置。
- 连续 418 多为出口风控，换代理线；429 为额度用尽，等重置或分散出口；付费模型 404 通常是 token 过期。

Development: `npm test && npm run check`

MIT。挑战求解器移植自 [duckai-cpa](https://github.com/LandmineHQ/duckai-cpa)（MIT），许可证见 `LICENSES/duckai-cpa-LICENSE`。本项目与 DuckDuckGo 无隶属关系。
