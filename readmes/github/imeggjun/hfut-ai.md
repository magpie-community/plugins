# HFUT AI

在 [Magpie](https://usemagpie.ai/) 或其他 OpenAI 兼容客户端中使用合肥工业大学 AI4S 平台的模型。社区维护，非学校官方客户端。

**使用前请准备好学校账号和 AI4S API Key。** 学校统一认证用于访问平台，API Key 用于调用模型。两者都需要。

## 接入 Magpie

需要 Google Chrome、Node.js 22+ 和 Magpie。请按学校要求连接校园网。macOS 已通过模拟网关测试，Windows 已补充常见安装路径识别，仍需实机验证。

### 1. 安装插件

```bash
git clone https://github.com/imeggjun/hfut-ai.git
cd hfut-ai
npm ci
magpie plugin add "$PWD"
```

在 macOS 上，如果终端找不到 `magpie`，可将最后一行换成 `/Applications/magpie.app/Contents/MacOS/magpie plugin add "$PWD"`。插件从本地目录加载，安装后请保留该目录。

**Windows 压缩包安装**　解压到新目录，在含有 `package.json` 的文件夹打开 PowerShell。请保留原来的启动脚本、配置和自定义插件目录，避免覆盖已有改动。更新前先等当前任务完成，退出 Magpie，并关闭旧版代理。确认旧服务确实是 HFUT AI 后可在新版目录执行 `node bin/hfut-ai.mjs stop`，无需执行 `logout`。

```powershell
node --version
npm.cmd ci
magpie plugin add "$($PWD.Path)"
```

如果 `magpie` 不在 PATH，使用已安装的 Magpie 可执行文件完整路径调用同一命令。找不到浏览器或 Node.js 时，可用 `HFUT_AI_CHROME_PATH`、`HFUT_AI_NODE` 指定对应的可执行文件。安装后重新启动 Magpie。使用 DeepSeek Harness 连接 Magpie 时，保留 Magpie 网关地址，选用 `hfut-ai/GLM-5.3` 等带前缀的模型。只有直连代理才使用下方的 8787 地址和无前缀名称。

### 2. 填写密钥并登录

1. 打开[学校信息门户](https://one.hfut.edu.cn/)，进入「业务系统 → 教学科研 → AI4S 科研一体化平台」，在「API 与模型接入 → API 密钥」创建密钥。已有密钥可跳过。
2. 在 Magpie 的「插件 → HFUT AI → 填写 AI4S API Key」粘贴密钥本身，**不要加 `Bearer` 前缀**。
3. 如果弹出专用 Chrome 窗口，请完成学校统一认证。插件会在获取有效模型列表后确认登录成功。

### 3. 验证调用

在 Magpie 选择一个 `hfut-ai/` 开头的模型，发送一条短消息。账号具备用量接口权限时，可在账号卡片查看额度和用量。

模型示例包括 `DeepSeek-V4.1-Flash`、`GLM-5.3`、`GLM-5.3-Flash` 和 `Qwen3.8-Flash`。可用模型和额度以平台账号页面为准。[查看四款模型的小样本评测](bench/REPORT.md)

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 学校已登录，仍提示缺少或无效 API Key | 在插件里重新填写 AI4S 密钥。仅登录学校账号无法调用模型。 |
| 学校会话过期，或误关登录窗口 | 在插件卡片点「切换登录窗口」，完成认证后重试。无需更换有效密钥。 |
| 能看到模型，但对话失败 | 在平台检查该模型的调用权限、剩余额度和限流提示。 |
| 代理版本或目标不匹配 | 确认端口上运行的是旧版 HFUT AI 后，在项目目录执行 `node bin/hfut-ai.mjs stop`，再重试。 |

## 长对话、工具调用与流式兼容

从 0.4.0 起，上述四款模型的 `POST /v1/chat/completions` 默认先收取完整 JSON。确认结束原因及工具参数后，代理按客户端要求返回 JSON 或标准 SSE。**首字会晚一些**，等待时每 15 秒发送 SSE 保活注释。保活后出现的错误会通过 SSE 错误事件返回。单份上游回复最多缓冲 32 MiB。要恢复原始透传，可在启动代理前设置 `HFUT_AI_BUFFER_CHAT=0`。其他模型及接口继续透传。

- **只看到 Time Context** 时，在 PowerShell 运行下面的命令。`version` 应与插件版本一致，`loggedIn` 表示学校会话状态。`bufferedChat.active` 大于 0 表示还有请求在处理，先不要重复提交。`completed` 统计本次启动后成功处理的模型请求，一轮工具任务可能包含多次请求。
- **临时故障** 包括断流、残缺 JSON、408、临时 429 及常见 5xx。交付正文或工具前最多再试两次，默认等 3 秒、8 秒。有有效 `Retry-After` 时按其等待，超过 10 分钟则停止。重试可能额外消耗平台额度。登录失效、权限不足、明确的额度不足或长度截断不重试。
- **Token 上限** 要区分上下文、单次输出和账号额度。优先采用平台返回的有效限制。平台未声明时，DeepSeek 的上下文和单次输出回退值为 1,048,576 和 393,216，另三款为 1,000,000 和 131,072。这些值来自客户端配置，未经满长度验证。代理不会自动调高请求里的 `max_tokens`。

```powershell
Invoke-RestMethod 'http://127.0.0.1:8787/__hfut/status' |
  Select-Object version, loggedIn, bufferedChat, recovery | ConvertTo-Json -Depth 4
```

### 网页工具后出现 400

`data_inspection_failed` 表示平台审核未通过，单凭错误码无法定位触发内容。默认保留原文并返回错误。若允许在缺少部分网页资料时继续，可在启动代理的 PowerShell 窗口运行以下命令，并保持窗口打开。已经启动的代理需要先退出。

```powershell
$env:HFUT_AI_WEB_RECOVERY = '1'
node bin/hfut-ai.mjs start
```

只有平台明确拒绝输入、且能对应到完整的工具批次时，才会在请求副本里将该批次的 `web_fetch` 和 `web_search` 文本结果标为缺失，再试一次，计入上述重试上限。用户问题、其他工具结果和本地聊天记录保持原样。普通文本回答会提示缺失，结构化输出和工具参数不会插入提示。请另行核对重要结论。

若客户端提供稳定的 `prompt_cache_key`，代理用它区分会话，兼容模式下不向平台转发该键。仅在相同凭据、模型、会话和工具批次匹配时复用处理结果。已追加追问的失败批次还须有此前的输入拒绝记录，且之后只有用户消息。指纹仅存在内存中，最多 256 条，有效期一小时。代理重启后无法核验旧失败记录，也不会读取 Harness 的历史文件。

## 其他 OpenAI 兼容客户端

在项目目录执行 `node bin/hfut-ai.mjs start`，按提示登录，并保持终端运行。若 Magpie 已启动代理，可直接使用以下配置。

| 设置 | 填写内容 |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API Key | AI4S 平台签发的密钥 |
| Model | 平台返回的原始模型 ID，例如 `GLM-5.3`，不加 `hfut-ai/` |

```bash
node bin/hfut-ai.mjs status  # 检查学校登录状态
node bin/hfut-ai.mjs usage   # 查看额度，需要代理运行
node bin/hfut-ai.mjs stop    # 关闭代理和专用 Chrome，保留登录资料
node bin/hfut-ai.mjs logout  # 清除专用 Chrome 的学校登录状态
```

## 隐私与开发

代理仅监听本机 `127.0.0.1`。学校登录使用独立的 Chrome 用户目录，插件不读取日常浏览器的 Cookie。API Key 由 Magpie 或调用方管理，请勿将密钥、Cookie 或含凭据的截图提交到仓库或 Issue。

运行 `npm test` 检查插件和代理逻辑。运行 `npm run test:e2e` 使用真实 Chrome、模拟网关和测试凭据验证登录、四路并发、流式响应及会话恢复，无需学校账号。

代码采用 [MIT 许可](LICENSE)。[校徽](assets/hfut-logo.png)来自[合肥工业大学官网](https://www.hfut.edu.cn/images/favicon.ico)，版权归学校所有。
