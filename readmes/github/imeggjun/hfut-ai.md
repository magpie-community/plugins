# HFUT AI

<img src="https://raw.githubusercontent.com/imeggjun/hfut-ai/main/assets/hfut-logo.png" width="88" alt="合肥工业大学校徽">

把合肥工业大学 AI4S 科研一体化平台的模型接到 Magpie 里。第一次使用或登录失效时，它会临时弹出一个专用的 Chrome 登录窗口，你在里面正常登录学校账号；登录完成后窗口会自动关闭，之后在后台无窗口运行，不会常驻一个 Chrome 窗口。只有需要登录，或你主动点「打开 AI4S 平台」时才会出现可见窗口。登录完成后在 Magpie 里选模型就能对话，不用每次再翻信息门户。Magpie 的 HFUT AI 账号卡片还会显示今日 Token 额度、已用与剩余量、重置时间、近 30 天用量和分模型用量。

项目也提供一个只监听本机的 OpenAI 兼容代理，方便其他本地客户端接入。HFUT AI 是开源的社区工具，不是学校官方客户端，也不替代学校通知。

## 学校开放信息

根据合肥工业大学信息化建设与管理办公室 **2026 年 12 月 24 日** 的通知：

- 面向全体师生开放 **4 款主流模型**，由中国移动安徽公司通过移动云提供算力，**自通知发布之日起免费开放 2 个月**（以学校通知为准）。
- 入口：登录信息门户 `one.hfut.edu.cn` → 业务系统 → 教学科研 → **AI4S 科研一体化平台**。
- 当前可用 `DeepSeek-V4.1-Flash`、`GLM-5.3`、`GLM-5.3-Flash`、`Qwen3.8-Flash` 四个模型，实际列表以平台页面为准。
- **额度与每日限额**：平台「API 与模型接入」页当前显示每日 Token 上限为 **1 亿**，并会展示当日用量和近 30 天用量；具体额度和调整以你账号页面及学校通知为准。HFUT AI 只读取和展示，不绕过或放大限额。
- 使用时需要接入校园网并完成学校统一认证；账号仅限本人使用，请保护个人隐私和学校数据安全。

## 安装

需要 macOS、Google Chrome、Node.js 22 或更高版本，以及 [Magpie](https://usemagpie.ai/)。使用期间请按学校要求接入校园网。

在 Magpie 的「插件 → 发现」里找到 **HFUT AI**（社区 / 非官方插件），或直接执行：

```bash
magpie plugin add github:imeggjun/hfut-ai
```

也可以先把仓库克隆到本地，再用文件夹方式安装（适合改代码或本地验证）：

```bash
git clone https://github.com/imeggjun/hfut-ai.git
magpie plugin add ./hfut-ai
```

目前没有发布到 npm；`magpie plugin add hfut-ai` 这条按包名安装的命令要等 npm 发布后才能使用。插件仓库已经打上 `magpie-plugin` 话题，Magpie 会把它列在「非官方插件 · GitHub」里，并标注不是官方审核插件。

## 第一次使用

1. **登录学校账号**：打开 Magpie 的「插件 → HFUT AI」，点「① 登录 HFUT AI（弹出浏览器窗口）」。电脑会临时弹出一个专用的 Chrome 窗口并打开学校登录页，请在这个窗口里输入学号、密码并完成二次验证。登录成功后窗口会自动关闭，并切换到后台无窗口模式，不需要手动关闭，也不会继续占着桌面。
2. **创建 API Key**：登录完成后，在 Magpie 的「插件 → HFUT AI」卡片点「打开 AI4S 平台」，会临时打开一个可见的平台窗口（也可以在终端运行 `node bin/hfut-ai.mjs open http://172.31.243.207`）。在平台左侧进入「API 与模型接入」，找到「API 密钥」，新建一个密钥并复制。创建完成后可以直接关掉平台窗口；之后后台需要时会自动以无窗口方式恢复会话。这个密钥只属于你，不要发到群里、截图或写进代码。
3. **把 Key 交给 Magpie**：回到 Magpie 的「插件 → HFUT AI」，点「② 填写 AI4S API Key」，粘贴密钥并保存。如果这时学校登录还没完成，这一步也会自动弹出登录窗口并等你登录，登录完成后窗口同样会自动关闭。
4. **选模型开始用**：在 Magpie 的模型列表里选择 `hfut-ai/DeepSeek-V4.1-Flash`、`hfut-ai/GLM-5.3`、`hfut-ai/GLM-5.3-Flash` 或 `hfut-ai/Qwen3.8-Flash`，就可以对话或让 Agent 调用。

为什么既要登录又要 Key：学校账号用于通过统一认证和校园网关，真正调用模型时，平台还会检查它签发的 AI4S API Key。两步都走平台自己的页面，HFUT AI 不代填密码，也不保存你的学校密码。

## 额度与状态

HFUT AI 会通过同一个专用 Chrome 会话读取平台自己的额度接口，并展示在 Magpie 里：

- **今日 Token**：平台给出的每日上限、今日已用、剩余量和下次重置时间；如果账号被平台设为不限量，会直接显示「不限量」。
- **今日请求**：今天已经发起的调用次数；平台没有给请求上限时只作为参考信息，不参与路由限制。
- **近 30 天**：近 30 天总 Token 和请求次数。
- **分模型用量**：近 30 天每个调用过的模型各用了多少 Token、多少次。

查看方式：在 Magpie 的「插件 → HFUT AI」账号卡片查看，或运行 `magpie quota hfut-ai`；也可以在本地代理运行时执行：

```bash
node bin/hfut-ai.mjs usage
node bin/hfut-ai.mjs usage --json
```

如果本地代理还没启动，额度卡片会提示先使用任一模型，或点击卡片上的「打开 AI4S 平台」。用量数据只读，HFUT AI 不会修改、重置、绕过或放大学校额度；平台接口变更或字段缺失时会明确显示不可用，不会猜测数字。平台当前返回的 `balance` 与 `compute_credit_balance` 是计算额度字段，并不是现金余额；HFUT AI 只展示真正影响模型调用的 Token 限额。

## 速度参考

2026-12-25 晚间通过本地代理直接请求各测 3 次（小样本，仅供参考；平台恢复登录后可在 Magpie 内按模型复测）：

- `Qwen3.8-Flash`：最快最稳，首字约 0.7 秒，约 1 秒完成。
- `DeepSeek-V4.1-Flash`：回答简洁，通常 1–3 秒完成，偶有首字波动。
- `GLM-5.3-Flash`：首字约 1.5 秒，完整回答约 2–3.5 秒。
- `GLM-5.3`：思考过程较长，简单问题也要约 6–13 秒，更适合不赶时间的复杂任务。

测试问题、完整数据和口径见 [BENCHMARK.md](./BENCHMARK.md)。实际速度会受网络和平台负载影响。

## 日常使用

- 以后直接打开 Magpie 用即可。平时由后台无窗口的 Chrome 进程维持登录态和本地代理，不会弹窗或常驻可见窗口；只有登录失效，或你主动点「打开 AI4S 平台」时才出现窗口。学校登录态保存在工具专用的 Chrome profile 里，不会动你平时用的 Chrome。
- 登录过期时，请求会返回 `401`，同时自动弹出学校登录窗口；重新登录完成后窗口会自动关闭并回到后台无窗口模式，重试刚才的操作即可，不用重启 Magpie。已有 API Key 时重新登录会保留原 Key，不会被占位值覆盖。
- 没看到登录窗口：在 Dock 里找专用 Chrome 窗口，或再点一次「① 登录 HFUT AI」。
- 提示缺少或无效 API Key：回到平台「API 与模型接入」创建或重新复制 Key，再点「② 填写 AI4S API Key」。
- 平台提示额度或限流：以 AI4S 平台页面和学校通知为准。
- 清除本工具的学校登录态：`node bin/hfut-ai.mjs logout`（只清专用 profile，不影响日常 Chrome）。
- 关闭本地代理和专用 Chrome：`node bin/hfut-ai.mjs stop`（保留 profile 目录，下次启动仍复用登录态）。

## 命令行使用（可选）

适合想在终端或其他 OpenAI 兼容客户端里直接调用的人。在项目目录执行：

```bash
npm install
node bin/hfut-ai.mjs start --target http://172.31.243.207 --port 8787
```

首次启动需要在专用 Chrome 窗口中正常登录；登录完成后窗口会自动关闭，本地代理在后台无窗口继续运行。之后把本地 Base URL 设为 `http://127.0.0.1:8787/v1`，并带上在平台创建的 API Key：

```bash
export HFUT_AI4S_API_KEY='在 AI4S 平台「API 密钥」页创建的 Key'
curl -sS -H "Authorization: Bearer $HFUT_AI4S_API_KEY" \
  http://127.0.0.1:8787/v1/models
```

流式对话：

```bash
curl -sS -X POST http://127.0.0.1:8787/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $HFUT_AI4S_API_KEY" \
  -d '{"model":"DeepSeek-V4.1-Flash","messages":[{"role":"user","content":"你好"}],"stream":true}'
```

`GET /v1` 返回 404 是上游平台的正常提示，检查连通性请用 `/v1/models`。

| 命令 | 作用 |
| --- | --- |
| `node bin/hfut-ai.mjs start [--target URL] [--port N] [--no-window]` | 后台无窗口启动本地反向代理；只在需要登录时弹出登录窗口，登录完成后自动收起（默认目标 `http://172.31.243.207`，默认端口 `8787`） |
| `node bin/hfut-ai.mjs open <内网URL>` | 在工具浏览器里打开平台页面，需要时先登录 |
| `node bin/hfut-ai.mjs status` | 检查当前登录是否有效 |
| `node bin/hfut-ai.mjs usage [--json] [--port N]` | 读取每日额度、今日用量、近 30 天用量和分模型用量（需本地代理正在运行） |
| `node bin/hfut-ai.mjs logout` | 清除专用 profile 的登录状态 |
| `node bin/hfut-ai.mjs stop [--port N]` | 关闭本地代理和专用 Chrome（保留 profile） |

`start` 按 Ctrl+C 只停止代理，后台无窗口的 Chrome 进程会继续保留登录会话；`stop` 会同时关闭代理和后台 Chrome。`--no-window` 仅用于无桌面的自动化测试。代理只允许监听 `127.0.0.1`。高级环境变量：`HFUT_AI_DATA_DIR`、`HFUT_AI_CHROME_PATH`、`HFUT_AI_PORT`、`HFUT_AI_TARGET`、`HFUT_AI_LOG=0`、`HFUT_AI_GATEWAY`（测试/自部署用）。插件版本更新后会重启旧版代理并关闭旧版遗留的可见 Chrome 窗口，然后按后台无窗口模式恢复会话。

## 安全与隐私

- 不读取日常 Chrome 的 Cookie 数据库，不使用 macOS Keychain，不导出或缓存 Cookie，不自动填写学校账号密码，不绕过验证码。
- 学校登录态只按浏览器正常方式保存在工具自己的 Chrome profile 中。
- 源码和仓库里没有真实 API Key、网关密钥、Cookie、学号姓名或个人路径。网关加密参数在登录后从学校网关动态获取，只保存在内存中。
- API Key 由你在 Magpie 或命令行提供：Magpie 保存在自己的登录信息里（权限 600），命令行只做请求头透传，不写日志、不落盘。
- 本地代理只监听 `127.0.0.1`，校验 `Host` 和精确同源来源（其他本机端口或外部网页发起的跨域请求会返回 `403`），只转发到指定目标，不向局域网开放；日志只记录方法、路径、状态码和耗时，不记录查询串、请求头、Cookie、Key 或响应体。
- 额度读取通过平台官方接口 `/v2/billing/me`、`/v2/billing/me/usage-overview` 和 `/v2/my-models`，只使用专用 Chrome 的会话；不导出平台 Token，不读取浏览器 Cookie 数据库。

## 开发与测试

```bash
npm test          # URL 转换、额度报告、Magpie 插件钩子、代理同源校验、源码隐私检查
npm run test:e2e  # 本地模拟网关端到端：真实可见登录窗口→登录后自动关闭→后台无窗口代理→SSE/gzip→重启复用→过期弹窗重登→主动打开平台→stop 清理→冷启动恢复
```

端到端测试全部使用模拟网关和假凭据，不会访问真实 WebVPN。真实环境的验证记录见 [BENCHMARK.md](./BENCHMARK.md)。

## 目录结构

```text
bin/hfut-ai.mjs          命令行入口（bin/hfut-webvpn.mjs 仅为旧路径兼容）
src/wengine.mjs          网瑞达 Wengine URL 转换与目标拼接（key/iv 运行时传入）
src/session.mjs          专用 Chrome、CDP 连接、登录窗口、页面内流式 fetch
src/proxy.mjs            仅 127.0.0.1 的本地反向代理与登录提示页
src/platform.mjs         平台额度、用量与分模型统计的解析和展示
src/magpie-plugin.mjs    Magpie / OpenCode 供应商插件入口
assets/hfut-logo.png     学校官网公开的校徽图片（插件图标）
test/                    单元测试与模拟端到端测试
```

## 开源与致谢

项目代码使用 MIT License，欢迎提交 Issue 和 Pull Request。它是社区维护的便利工具，与学校官方无关；请仅用于你有权访问的校内资源，并遵守学校的账号、网络与数据安全规定。

插件图标和 README 中的校徽来自合肥工业大学官网公开资源 `https://www.hfut.edu.cn/images/favicon.ico`（保存在 `assets/hfut-logo.png`）。校徽版权归合肥工业大学所有，这里仅用于标识学校来源，不代表学校认可或运营本项目。
