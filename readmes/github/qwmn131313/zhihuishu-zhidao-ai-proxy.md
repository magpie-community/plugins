# 智慧树知到 AI 反代

把**智慧树 / 知到网页版**里的「课程 AI（课程问答 / 学习助手）」封装成 **Magpie** 的 OpenAI 兼容 Provider 插件：复用你已登录的智慧树网页 Cookie，把课程 AI 变成 `zhs/chatHome` 模型，任何接入 Magpie 的 Agent / 客户端都能直接使用。

> 非官方插件，与智慧树官方无关。智慧树没有公开课程 AI 的 API Key，本插件通过网页登录 Cookie 调用网页自身使用的接口；接口或风控可能随时变化，请仅使用自己的账号并自行评估账号风险。

## 功能特性

- **网页登录**：在 Magpie 点登录，自动打开独立临时 profile 的 Edge / Chrome 窗口，支持扫码、账号密码、学号登录，成功后自动读取 `.zhihuishu.com` Cookie 并关闭清理浏览器。
- **粘贴 Cookie 兜底**：浏览器登录不方便时，可以粘贴已登录 zhihuishu.com 的整段 `Cookie` 请求头。
- **OpenAI 兼容反代**：提供 `POST /v1/chat/completions`，支持**非流式**与 **`stream: true` SSE 流式**输出，以 `data: [DONE]` 结束。
- **课程列表与选课**：登录后自动缓存课程列表；默认使用第一门课，也可把每门课单独列为 `zhs/course-<课程ID>` 直接切换。
- **多轮上下文**：把 OpenAI `messages`（system + 历史 + 当前问题）整理成单个 `query` 发给课程 AI。
- **清晰的错误提示**：未登录 / 登录过期 / 无课程权限 / 上游超时 / 空返回等均返回 OpenAI 风格错误 JSON，不会挂起客户端。
- **零运行时依赖**：仅使用 Node / Bun 内置 API，不引入第三方依赖。
- **隐私安全**：Cookie 仅保存在 Magpie 自己的插件凭据存储中，不写入插件目录、不打印到日志、不在界面显示原文，账号只显示脱敏信息。

## 通过 npm 安装到 Magpie

### 方式一：Magpie 图形界面安装（推荐）

1. 打开 Magpie，进入 **插件（Plugins）→ 发现（Discover）**。
2. 在搜索框输入 `magpie-zhs-web`（或 `智慧树` / `zhs`）。
3. 在「npm 上的插件」结果中找到本插件，点击 **安装**。
4. 安装完成后到「智慧树网页版 AI」这一行点击 **登录**，选择浏览器登录或粘贴 Cookie。

### 方式二：命令行 npm 安装

先安装并打开 Magpie，然后执行：

```bash
magpie plugin add magpie-zhs-web
```

安装完成后登录智慧树：

```bash
magpie plugin login zhs
```

命令会列出登录方式：

1. **浏览器登录（打开智慧树登录页）**（推荐）
2. **粘贴 Cookie 登录（兜底）**

也可以直接指定方式：

```bash
magpie plugin login zhs 1   # 浏览器登录
magpie plugin login zhs 2   # 粘贴 Cookie
```

### 方式三：指定版本安装

```bash
magpie plugin add magpie-zhs-web@0.1.0
```

> 说明：Magpie 会通过 Bun 自动把 npm 包安装到自己的插件目录，**不需要**手动 `npm install` 到 Magpie 安装目录，也不要在 Magpie 的插件目录里执行 `npm link` 之类的操作。

### 如果 npm 上暂时搜不到

在 npm 包尚未发布或被镜像缓存延迟时，可以临时从 GitHub 安装：

```bash
magpie plugin add github:qwmn131313/zhihuishu-zhidao-ai-proxy
```

或从本地目录安装：

```bash
magpie plugin add "C:\path\to\zhs-magpie-plugin"
```

## 登录智慧树

### 1. 浏览器登录（推荐）

`magpie plugin login zhs` 选择方式 1，或在 Magpie 界面点击「智慧树网页版 AI」的登录并选择 **浏览器登录（打开智慧树登录页）**。

插件会启动一个使用临时 profile 的独立 Edge / Chrome 窗口并打开 `https://passport.zhihuishu.com/login`：

- 在窗口里正常登录（扫码 / 账号密码 / 学号均可）；
- 插件每 1~5 秒通过 CDP 读取该临时 profile 的 `.zhihuishu.com` Cookie；
- 通过 CAS 换票和 `getLoginUserInfo` 校验登录态后，抓取课程列表并保存；
- 登录成功后自动关闭浏览器、删除临时 profile；
- 8 分钟未完成会自动关闭窗口并结束登录。

### 2. 粘贴 Cookie 登录（兜底）

选择方式 2，插件会提示粘贴 Cookie。在已登录 `zhihuishu.com` 的浏览器开发者工具中，从任意同域请求的 Request Headers 复制整段 `Cookie` 值粘贴即可（至少包含 `CASTGC` / `CASLOGC` / `SESSION` 等登录态字段）。

登录信息只保存在 Magpie 的 `plugin-auth.json` 中（由 Magpie 宿主管理），界面只显示脱敏姓名（如 `张*明`）。

## 使用

登录成功后，模型会出现在 `GET http://127.0.0.1:3425/v1/models` 中：

- `zhs/chatHome`：默认课程模型，默认使用账号课程列表第一门课；
- `zhs/course-<课程ID>`：每门课程对应的模型（可在模型选择器直接切换课程，插件的 `course_models` 选项可关闭）。

### OpenAI 兼容调用示例

任何支持自定义 OpenAI 兼容接口的客户端都可以这样配置：

- Base URL：`http://127.0.0.1:3425/v1`
- API Key：任意非空值（本地网关默认不校验，或填写你在 Magpie 中配置的网关 Key）
- Model：`zhs/chatHome`

```bash
curl http://127.0.0.1:3425/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer magpie" \
  -d '{
    "model": "zhs/chatHome",
    "messages": [{"role": "user", "content": "帮我解释一下极限的定义"}],
    "stream": true
  }'
```

### 查看模型列表

```bash
curl http://127.0.0.1:3425/v1/models
```

## 模型与选课

- 默认课程选择优先级：环境变量 `ZHS_COURSE_ID`（课程 ID 或名称关键字）→ 登录时保存的默认课程 → 课程列表第一门。
- 登录时会把脱敏姓名、`{courseId, courseName, recruitId}` 课程列表与默认课程缓存到账号 metadata（不含 Cookie）。
- 智慧课程需要 `mapUid` 时，插件会调用 `get-course-mapUid` 并缓存；普通知到课程 `map_uid` 留空、`sc_map_uid=course_id`。也可用 `ZHS_COURSE_REQUIRE_MAP=1` 强制获取。
- 插件选项 `course_models`（默认开启）：开启后每门课程显示为 `zhs/course-<课程ID>`；关闭后只保留 `zhs/chatHome`。

## 请求转换与上游行为

OpenAI `messages` → 单个 `query`：

- 只有一条用户消息时原样发送；
- 多条消息时按 `【系统设定】` + `【历史对话】` + `【当前问题】` 拼成单个 `query` 以保留多轮上下文；
- 过长时优先保留当前问题和最近历史、压缩系统提示，默认上限 8000 字符（`ZHS_MAX_PROMPT_CHARS` 可调；上游 Dify 对超长输入会返回 HTTP 400，不建议设置过大）。

**面向 Agent 的适配**：Coding Agent（Qoder / Claude Code / Codex 等）会把系统提示词、记忆提醒、可用工具列表、既往对话全部塞进 `messages`，其中真正的用户提问可能只是最后一个内容块，还可能被重复发送。插件会：

- 逐内容块剥离 `<system-reminder>` / `<environment_details>` 等内部提醒；
- 去掉末尾「CRITICAL: Respond with TEXT ONLY …」这类给别的模型看的工具指令块；
- 从 `User: … / Assistant: …` 转录里取最后一条用户发言作为当前问题；
- 合并重复的同一段提问，只保留一份；
- 把庞大的系统提示压成一句「直接作答、不要提及内部指令」的说明。

这样 Agent 的内部指令不会变成课程 AI 的「问题」，回答才会切题。

**回答清理**：课程 AI 的每条回答结尾都会多出一个单独的 `3`（与内容无关的固定噪音），插件会在流式与非流式输出里去掉它。

上游请求为 `POST https://ai-course-assistant-api.zhihuishu.com/api/v4/ai-assistant/chatHome?userId=0`，请求体字段与智慧树网页版一致（`data_info`、`relation_id_list` 为双重序列化 JSON 字符串，`conversationId` 为随机 20 位字母数字）。SSE 响应按 `event:` 分事件读取：`TEXT` 增量拼接，`FULL_TEXT` 在已收到 `TEXT` 时跳过避免重复，`event: END` 提前结束；单次 60 秒超时，失败最多重试 3 次（登录/权限/参数类错误不重试）。

## 错误处理

统一返回 OpenAI 风格 `{"error":{"message","type","code"}}` 和合理 HTTP 状态码：

| 场景 | HTTP | code |
| --- | --- | --- |
| 未登录 / 登录过期（含上游 401） | 401（带 `X-Magpie-Sign-In: expired`） | `sign_in_required` |
| 当前账号无该课程权限 | 403 | `course_forbidden` |
| 未知模型 / 课程不存在 | 404 | `model_not_found` |
| 账号没有可用课程 | 400 | `no_course` |
| 上游 60 秒超时（重试后仍失败） | 504 | `upstream_timeout` |
| 上游拒绝请求（HTTP 400，如上下文过长） | 400 | `upstream_rejected` |
| 上游空返回 / 非 SSE 报错 / 无法识别 | 502 | `empty_response` / `upstream_error` 等 |
| 请求参数错误 | 400 | `invalid_request` |

登录过期时，在 Magpie 里重新对「智慧树网页版 AI」登录（浏览器登录或粘贴新的 Cookie）即可。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `MAGPIE_ZHS_BROWSER` / `ZHS_BROWSER_PATH` | 指定浏览器 exe（默认自动查找 Chrome / Edge / Chromium 等） |
| `ZHS_COURSE_ID` | 默认课程 ID 或名称关键字 |
| `ZHS_COURSE_NAME` | 手动指定课程时的显示名 |
| `ZHS_COURSE_REQUIRE_MAP=1` | 强制调用 `get-course-mapUid` |
| `ZHS_MAX_PROMPT_CHARS` | 拼接后 `query` 的最大字符数（默认 8000，建议不超过 12000） |

## 已知限制

- 仅支持文本对话：上游不支持工具调用（`tool_call: false`）与图片输入（消息里的图片会以 `[图片]` 占位）。
- 上游是课程 AI（答疑风格），不是通用大模型；超长上下文或多轮历史效果取决于课程 AI 自身。
- 课程列表来自知到共享课程接口 `queryShareCourseInfo`；如果账号只有智慧树平台课导致列表为空，可用 `ZHS_COURSE_ID` 手动指定课程 ID。
- Magpie 对尚未登录的插件 Provider 不展示模型，登录成功后模型会自动出现，无需再次重启 Magpie。

## 更新

```bash
magpie plugin update
```

## 开发与测试

```bash
git clone https://github.com/qwmn131313/zhihuishu-zhidao-ai-proxy.git
cd zhihuishu-zhidao-ai-proxy
node --test
```

本地修改后可以在 Magpie 中重新加载，或用本地目录安装测试：

```bash
magpie plugin add "$(pwd)"
```

测试覆盖：AES 加密向量、Cookie 罐与脱敏、课程列表解析与选课、上游请求体、OpenAI messages → query、SSE 解析与重试、OpenAI 流式/非流式响应、错误映射、登录与反代端到端（模拟上游）等。

## 维护者发布到 npm

首次发布：

```bash
npm login
npm test
npm publish --access public
```

发布新版本：

```bash
# 修改 package.json 的 version，例如 0.1.0 -> 0.1.1
npm test
git add .
git commit -m "release: v0.1.1"
git tag v0.1.1
git push && git push --tags
npm publish --access public
```

发布后用户即可通过 `magpie plugin add magpie-zhs-web` 安装。

## 许可证

[MIT](./LICENSE)
