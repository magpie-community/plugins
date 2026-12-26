# 玻尔 · Bohrium for Agents

让 Codex、Claude Code 和支持 OpenAI 兼容接口的本机 Agent 通过 Magpie 调用[玻尔模型网关](https://token.bohrium.com)里的模型。每位使用者在自己的 Magpie 中登录，按自己 AccessKey 的付费方式结算。

**[在 Magpie 中安装](https://usemagpie.ai/p/github/daaixx114514/bohrium-magpie-bridge?lang=zh)** · [接入检查](#接入检查) · [问题反馈](https://github.com/daaixx114514/bohrium-magpie-bridge/issues)

这是 [daaixx114514](https://github.com/daaixx114514) 维护的社区分支，基于 DaBin 的 [bohrium-bridge v0.2.1](https://github.com/DaBinBinah/bohrium-bridge/tree/v0.2.1)，沿用 [MIT 许可](LICENSE)。本分支增加 Agent 模型排序、本机接入检查、结算错误提示与流式回归测试。玻尔与 Magpie 均未对本分支作官方背书。

## 安装和登录

1. 在 Magpie 插件页添加 `github:daaixx114514/bohrium-magpie-bridge`，或执行下方命令。若已安装其他使用 `bohrium` 的插件，请在「已安装」里选择由本插件提供该供应商。
2. 在[玻尔模型网关](https://token.bohrium.com)登录，创建或选择个人 AccessKey。核对密钥的计费方式、余额和模型权限。玻尔桌面端可用的型号和权益以模型网关实际开放的范围为准。
3. 在 Magpie 选择「打开玻尔模型网关，粘贴并验证 AccessKey」，将密钥填入登录框，刷新模型列表。验证登录时只读取模型目录，实际推理可能单独计费。

```sh
magpie plugin add github:daaixx114514/bohrium-magpie-bridge
magpie plugin login bohrium
magpie provider models bohrium
```

**安装提示**　Magpie 可能提示本插件会读取环境变量或调用浏览器。安装前请核对来源和警告涉及的代码。手动运行的 [Node 检查器](scripts/check-agent.mjs) 只从环境变量读取本机网关密钥、端口和模型名。[PowerShell 脚本](scripts/check-agent.ps1) 调用 Magpie 签发和撤销临时密钥。可选的每日任务使用独立 Chrome 目录，普通模型调用无需开启。命令行遇到警告时，请在交互终端查看并确认。

## 给其他 Agent 使用

**Magpie 已识别的 Agent** 可以在「Agents」中选择「玻尔 · Bohrium for Agents」的模型。以下命令只查看可选模型，切换模型会改变对应 Agent 的设置。

```sh
magpie models codex
magpie models claude
```

**自定义客户端** 可以使用 Magpie 网关的 Chat Completions 兼容接口。打开 Magpie 的「网关」，为各个 Agent 单独签发本地密钥，按需将允许的模型限制为 `bohrium/*`，设置期限或预算。

| 客户端字段 | 填写内容 |
| --- | --- |
| 接口类型 | OpenAI 兼容的 Chat Completions |
| Base URL | `http://127.0.0.1:3425/v1`，按本机实际端口调整 |
| API Key | 这个 Agent 专用的 Magpie 网关密钥 |
| Model | 例如 `bohrium/deepseek-v4.1-flash`，以实际目录为准 |

玻尔 AccessKey 交给 Magpie 保存即可。Agent 的消息、附件和工具结果会经 Magpie 转发到玻尔，使用前请检查内容。不要把密钥放进提示词、公共配置、日志或 Git 仓库。

## 接入检查

下载本仓库或克隆到本机，在仓库根目录使用 Node.js 20.3+ 运行。检查器只连接本机回环地址，不跟随重定向。默认只读目录。对话和流式检查各发送一次短请求，工具检查最多发送两次，按玻尔实际用量计费。

**PowerShell** 方式会从 Magpie 获取一个两分钟有效、仅能调用 `bohrium/*` 的网关密钥，用完立即撤销。需要能在终端运行 `magpie`。

```powershell
./scripts/check-agent.ps1
./scripts/check-agent.ps1 chat
./scripts/check-agent.ps1 stream
./scripts/check-agent.ps1 tools
```

**跨平台** 方式从当前进程环境变量 `MAGPIE_GATEWAY_KEY` 读取已有的本机网关密钥。可通过 `MAGPIE_GATEWAY_PORT` 指定端口，通过 `BOHRIUM_MODEL` 指定完整型号，例如 `bohrium/deepseek-v4.1-flash`。

```sh
npm run check:agent
npm run check:agent -- --chat
npm run check:agent -- --stream
npm run check:agent -- --tools
```

检查器要求对话返回 `OK`，流式响应还要带正常结束信号。工具检查仅允许一次无参数的 `read_marker`，在内存生成六位随机数并核对第二轮回复，不执行模型生成的代码。失败时退出码非零。可在 Magpie 用量页核对实际供应商、模型和用量。

## 模型选择与故障排查

- Magpie 可能只向 Agent 显示部分型号。在本机测试的 0.1.7725 版中，未手动选择时默认展示前 24 个。本插件优先排列支持工具的聊天模型，保留完整目录。插件选项「使用玻尔原始排序」可以恢复原顺序，修改后请重新获取模型。
- 默认每个型号一行，根据目录声明 Chat Completions、Responses 或 Anthropic Messages。需要指定协议时开启「显示原生协议别名」并刷新，选择相应的 `@messages` 或 `@responses` 型号。工具、图片输入和推理档位依具体模型而定。
- 未登录时可能看到预设型号。网络异常时插件可保留之前的目录。部分密钥能读取模型但不能查余额，这时用量卡片会显示余额未知。请到[玻尔门户](https://token.bohrium.com)核对。

| 现象 | 建议 |
| --- | --- |
| 401 / 403 | 检查本机网关密钥、玻尔登录和所选型号的访问权限 |
| 402 / `insufficient_funds` | 核对当前 AccessKey 的计费方式与可用余额或套餐额度 |
| 405 | 检查客户端的接口地址、请求方法和网络设置 |
| 429 / 账号休息中 | 查看 Magpie 路由记录和上游限额，等账号恢复后再试 |
| 502 / 空回复 | 查看路由记录，检查上游响应格式、输出长度与所选协议 |

## 可选的每日任务

模型调用只需 AccessKey。若使用从上游保留的每日任务功能，请先阅读下面的说明。任务会提交真实网页请求、留下历史记录，可能消耗光子。

1. 在运行 Magpie 的电脑上安装 Google Chrome。首次使用时打开「用量 → 玻尔 → 执行每日任务」，也可以执行 `magpie quota action bohrium run_daily`。
2. 确认后在专用 Chrome 窗口登录与 AccessKey 对应的玻尔账号。首次等待登录约 65 秒。登录后插件会点击官方任务中心的「一键领取任务」，按页面状态尝试执行下表中的任务。提交会产生网页历史，可能消耗光子。首次超时或登录过期可重新点击按钮。
3. 在 Magpie 设置的「用量 → 插件」中开启玻尔自动签到。Magpie 运行时按自己的签到计划调度，后续使用专用浏览器在后台执行。关闭此开关可停用定时执行。
4. 在用量卡片查看结果。完成数来自官方任务页，提交后最多刷新三次。进度有延迟时可再点「执行每日任务」复查，或用「任务进度」打开官方页面。领取任务和光子到账各自以玻尔记录为准。

| 任务 | 自动操作 |
| --- | --- |
| Web 端 | 新建网页提问，默认询问如何检查论文实验的可复现性。 |
| 学术写作 | 提交一份科研数据可复现性提纲的写作需求。 |
| 文献阅读 | 在本账号材料目录放置 `paper.pdf` 后，上传该文件并提问研究问题、方法和局限。未提供文件时跳过。 |
| 桌面客户端、手机 App | 列在待完成清单中，请在对应产品里提问。 |

专用目录为 `~/.bohrium-bridge/<密钥摘要>/`，每个 AccessKey 独立。缺少 PDF 时，执行结果会显示本账号材料目录。可在其中放置 UTF-8 文件 `web.txt`、`writing.txt`、`reading.txt` 替换默认提问，每份最多 16000 字节。只放入愿意提交给玻尔的资料。文件会用于后续每日任务，移走 PDF 后停止上传。

Chrome 自行管理该目录下的网页登录，首次请确认选择了正确的网页账号。切换 AccessKey 后需要单独登录。请勿分享此目录。插件按北京时间在每种任务首次发送或上传前记录日期。即使回执超时，当天也跳过该项的重复提交。遇到验证或页面变化时请在官网查看进度。

## 开发

```sh
npm ci
npm test
```

自动化测试使用模拟响应，不要求真实账号。入口 `index.mjs` 导出 `BohriumBridgePlugin`。本地开发可在项目根目录执行 `magpie plugin add "$PWD"`，保留该目录，源码变化后关闭再启用此插件。模型请求发往 `https://open.bohrium.com/openapi/model-gateway/v1`，余额查询使用同域名下的 `/openapi/v1/billing/balance`。

参考 [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)。上游还参考了 [magpie-bohr](https://github.com/aqiu817/magpie-bohr) 和 [magpie-plugin-bohrium](https://github.com/sudojia/magpie-plugin-bohrium) 的模型字段与兼容设计。

## English

This MIT-licensed community project is derived from [DaBin's bohrium-bridge v0.2.1](https://github.com/DaBinBinah/bohrium-bridge/tree/v0.2.1). Install with `magpie plugin add github:daaixx114514/bohrium-magpie-bridge`, then run `magpie plugin login bohrium` and `magpie provider models bohrium`. Each user needs a personal [Bohrium Model Gateway](https://token.bohrium.com) AccessKey and sufficient credit.

Review Magpie's installation warnings before confirming. The standalone Node checker reads the local gateway key, port and model name. Its PowerShell wrapper issues and revokes a temporary Magpie key. The optional daily tasks use a separate Chrome profile and can submit real prompts and a PDF you supply.

Select a `bohrium/<model-id>` in Magpie or point your local agent to `http://127.0.0.1:3425/v1` with its own Magpie gateway key. Keep the upstream AccessKey in Magpie. With Node.js 20.3+ and `MAGPIE_GATEWAY_KEY` set, run `npm run check:agent` in this repository to list visible models. Append `-- --chat`, `-- --stream` or `-- --tools` for billable checks.
