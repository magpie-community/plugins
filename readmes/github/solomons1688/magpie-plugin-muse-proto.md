# magpie-plugin-muse-proto

把 Muse.ai 通过**纯协议引擎**接入 Magpie 的整合插件。

安装后不需要再手动克隆、启动或维护一个独立后端：插件会在首次启动时下载固定版本的后端源码，自动准备 Python 环境并在本机回环地址启动服务。对用户来说，只需在 Magpie 里安装这一个插件并登录一次。

- Provider：`muse-proto`
- 对话：`muse-proto/muse-spark`
- 图片：`muse-proto/muse-image`
- 视频：`muse-proto/muse-video`
- 工具：`generate_image`、`image_status`、`generate_video`、`video_status`
- 本地 OpenAI 兼容 API：默认 `http://127.0.0.1:18610/v1`

> 这是非官方社区项目，与 Muse.ai、Magpie 官方均无关联。它通过网页账号会话和逆向协议工作，存在账号风控、协议变更失效等风险，请自行评估并遵守服务条款。

## 它解决什么

以前要把纯协议 Muse 接进 Magpie，通常要分两部分：

```text
朋友版 muse2api_bat 后端  +  Magpie 适配插件
```

现在改成一个插件托管整个过程：

```text
Magpie 安装本插件
        ↓
自动下载并启动朋友版纯协议后端
        ↓
在 Magpie 登录 Muse（浏览器自动抓 Cookie，或远程粘贴 Cookie）
        ↓
对话、生图、生视频都可用
        ↓
后端同时提供 /v1，可供其他支持 OpenAI 接口的软件使用
```

本插件不包含后端源码。首次运行时会从 GitHub 下载 [`qianhu111/muse2api_bat`](https://github.com/qianhu111/muse2api_bat) 的固定提交（`9c78cb9...`，基于 [`lichao199208/muse2api`](https://github.com/lichao199208/muse2api)），并补上视频文件下载路由。

## 安装

要求：

- 较新的 Magpie（支持第三方 GitHub 插件和插件工具）
- 运行 Magpie 的机器能访问 GitHub 与 PyPI
- 支持自动寻找系统 Python 3.10+；没有 Python 时会自动下载便携版 `uv` 来准备环境

在 Magpie 的插件页添加以下 GitHub 地址：

```text
https://github.com/solomons1688/magpie-plugin-muse-proto
```

或使用命令行：

```bash
magpie plugin add github:solomons1688/magpie-plugin-muse-proto
```

安装后稍等片刻。首次启动会在后台下载后端并安装依赖，可能需要 1～3 分钟；日志位于：

```text
<Magpie 配置目录>/muse-proto/logs/gateway.log
<Magpie 配置目录>/muse-proto/logs/bootstrap.log
```

## 登录 Muse

> 如果你是在自己电脑上通过浏览器访问局域网/Docker/NAS 里的 Magpie，请**直接使用方式二：粘贴 Muse Cookie**。方式一打开的是 Magpie 服务器上的 `127.0.0.1` 登录页，远程访问时无法在你的电脑上打开。

进入 **供应商 → Muse Proto → 登录**，有两种方式。

### 方式一（仅本机桌面）：浏览器自动抓 Cookie

选择 **仅本机桌面：打开本机登录窗口（远程 Magpie 不可用）**。

1. 插件会在 Magpie 所在机器打开一个独立的 Muse 登录窗口；
2. 输入邮箱并接收验证码，正常登录 muse.ai；
3. 插件自动抓取 `muse.ai` Cookie 并写入本地账号池；
4. 登录成功后窗口自动关闭。

这种模式适合 Windows/macOS 本机运行 Magpie，或带桌面浏览器的 Linux。

### 方式二（远程/无桌面 Magpie 推荐）：粘贴 Muse Cookie

如果你的 Magpie 跑在 NAS、Docker、Linux 服务器里，服务器通常没有可用浏览器。请选择 **粘贴 Muse Cookie（远程 Magpie 推荐）**。

1. 在自己的电脑上用 Chrome/Edge 打开 `https://muse.ai/` 并完成登录；
2. 按 `F12` 打开开发者工具 → `Network`；
3. 刷新页面，点一个发往 `muse.ai` 的请求；
4. 在 `Request Headers` 里找到 `Cookie`，复制完整内容；
5. 粘贴到 Magpie 的 Cookie 登录框。

输入可以是：

- 完整 Cookie 请求头：`hatch_sess=...; hatch_vml=...`
- JSON 对象：`{"hatch_sess":"..."}`
- 浏览器 Cookie 扩展导出的 JSON 数组

只要包含 `hatch_sess` 即可被后端接受。**Cookie 等同于登录凭证，只应粘贴到你自己信任的本地 Magpie 中。**

点击登录后插件会立即保存并返回，随后第一次发起对话时自动校验 Cookie、租用工作区并开始处理请求；这一步在首次可能需要几十秒，属于正常现象，不需要重复粘贴。重复登录同一账号时，插件会根据 `hatch_sess` 识别并更新已有账号，不会不断创建重复账号。

## 使用

登录成功后刷新或打开供应商页面，应能看到：

- `Muse Spark`：对话
- `Muse Image`：图像模型
- `Muse Video`：视频模型

说明：`Muse Spark` 是 Muse 的对话/代理模型，不是图片或视频生成接口的替代品。标准 API 里要可靠地生成视频请用 `muse-video` 调用 `/v1/videos`，再按任务 ID 查询并下载；生成图片请用 `muse-image` 调用 `/v1/images/generations`。如果通过 `Muse Spark` 对话时它自行触发图片/视频生成，插件会等待后续异步消息并把成品链接附在对话结果里，但不同客户端是否渲染该链接取决于客户端自身。

同时在工具里会注册：

- `generate_image`：提交图片任务，返回 `task_id`
- `image_status`：轮询图片任务，完成后返回图片 URL
- `generate_video`：提交视频任务，返回 `task_id`
- `video_status`：单次查询视频任务，完成后返回视频 URL

视频生成通常需要几十秒到数分钟，请用同一 `task_id` 再次调用 `video_status`。

## 给其他软件使用

插件启动的后端本身就是一个 OpenAI 兼容服务，默认地址：

```text
http://127.0.0.1:18610/v1
```

API Key、后台密码和实际端口在状态文件中（权限 0600）：

```text
<Magpie 配置目录>/muse-proto/state.json
```

Windows 默认是 `%APPDATA%\magpie\muse-proto\state.json` 或 Magpie 配置目录下的 `muse-proto\state.json`；Linux/Docker 通常在 `/config/magpie/muse-proto/state.json`，以 Magpie 实际配置目录为准。

示例：

```bash
# 模型列表
curl http://127.0.0.1:18610/v1/models \
  -H "Authorization: Bearer <state.json 里的 apiKey>"

# 对话
curl http://127.0.0.1:18610/v1/chat/completions \
  -H "Authorization: Bearer <apiKey>" -H "Content-Type: application/json" \
  -d '{"model":"muse-spark","messages":[{"role":"user","content":"你好"}]}'

# 图片
curl http://127.0.0.1:18610/v1/images/generations \
  -H "Authorization: Bearer <apiKey>" -H "Content-Type: application/json" \
  -d '{"model":"muse-image","prompt":"a blue cat"}'

# 视频任务
curl http://127.0.0.1:18610/v1/videos \
  -H "Authorization: Bearer <apiKey>" -H "Content-Type: application/json" \
  -d '{"model":"muse-video","prompt":"ocean waves at sunset"}'
```

后端只监听 `127.0.0.1`，默认不暴露到局域网。需要其他设备访问时，请通过 Magpie 已有的网关/反向代理访问，或自行增加认证与 TLS，不要把管理接口直接暴露到公网。

远程调用时请注意媒体返回方式（插件 `v0.1.19+`）：

- 图片：`POST /v1/images/generations` / `/v1/images/edits` 固定返回内联 `data[0].b64_json`（以及 `mime_type`），不要再依赖 `http://127.0.0.1:18610/...` 的 URL。
- 视频：先用 `POST /v1/videos`（模型 `muse-video`）拿任务 ID，再轮询 `GET /v1/videos/{id}`，完成后带同一个 `Authorization` 请求 `GET /v1/videos/{id}/content` 下载 MP4；Magpie 网关会把文件转发给远程客户端。
- `muse-spark` 对话里自行触发的图片/视频附件链接仍指向插件后端回环地址，不能作为远程交付方式；请使用上面的标准图片/视频接口。不要在聊天里内联大段 base64 图片，Cherry Studio 的回复循环检测会误判并中止回复。

管理台地址同样是 `http://127.0.0.1:18610/`，用户名 `admin`，密码在 `state.json` 的 `adminPassword`。

## 本插件对后端做的修补

1. **对话修复**：不再把整段 OpenAI 历史拼成带 `assistant:` 标签的纯文本发给 Muse；只发送最新的用户消息（以及可选的 system 指令），避免重复污染。同时聊天流会等待 Muse 的后续异步消息并在超时内流式返回。
2. **串图修复**：只接受属于当前请求 `node_id` 的媒体事件。
3. **视频等待 600 秒**：图片仍在完成后等待 12 秒，避免视频异步成品被提前判失败。
4. **纯 HTTP 查额度**：默认协议模式下不依赖 Chromium 读周额度。
5. **补 `python-multipart`**：保证图生图 multipart 上传可用。
6. **新增视频下载端点**：
   - `GET /v1/videos/{id}/content`
   - `GET /v1/videos/generations/{id}/content`

其中串图、视频等待、纯 HTTP 查额度和 multipart 来自朋友版 `muse2api_bat` 的固定提交，对话修复和视频下载端点由本插件在启动前注入。所有修补只作用于插件数据目录中的副本，不修改原始 GitHub 仓库。

## 插件选项

在 Magpie 的插件选项里可以调整：

| 选项 | 默认 | 说明 |
|---|---|---|
| `port` | `18610` | 本地后端端口；被占用时改这里 |
| `pythonPath` | 空 | 指定 Python 解释器；留空自动寻找 |
| `autoStart` | `true` | 插件加载时自动启动后端 |
| `keepAlive` | `true` | 每 30 秒巡检，异常时尝试重新拉起 |
| `backendRepo` | `qianhu111/muse2api_bat` | 后端仓库 |
| `backendRef` | `9c78cb98...` | 固定后端提交，避免上游变动 |

环境变量 `MUSE_PROTO_DATA_DIR` 可覆盖插件数据目录，主要用于测试。

## 安全与风险

- 本插件只做 Cookie 登录和账号池导入，**不会启用**自动注册、补号、卡池或 checkout；启动后端时强制 `CHECKOUT_ENABLED=false`、`SIGNUP_DAILY_ENABLED=false`。
- Cookie、`state.json`、SQLite 数据库和媒体文件都保存在 Magpie 配置目录下，请勿提交到 Git 或分享给他人。
- 媒体接口为了本地客户端可直接下载，在回环地址上关闭了额外鉴权；因此不要把 `18610` 端口暴露到不可信网络。
- Muse.ai 改版可能导致纯协议失效；届时需要更新后端的固定提交或适配代码。
- 本插件不会绕过 Muse 的账号额度或平台限制。

## 开发与测试

```bash
bun test test/unit.test.mjs test/tools.test.mjs
```

完整真实安装测试（会联网下载后端并创建 Python 虚拟环境）：

```powershell
$env:MUSE_PROTO_RUN_INTEGRATION = "1"
bun test test/integration.test.mjs --timeout 900000
```

## 致谢

- [`qianhu111/muse2api_bat`](https://github.com/qianhu111/muse2api_bat)：纯协议后端与修复
- [`lichao199208/muse2api`](https://github.com/lichao199208/muse2api)：后端原始项目
- [`teddyztd/magpie-plugin-muse2api`](https://github.com/teddyztd/magpie-plugin-muse2api)：Magpie 图片/视频工具约定与部分实现思路（MIT）
- [`JohnWangggg/magpie-muse-web`](https://github.com/JohnWangggg/magpie-muse-web)：浏览器登录和 CDP 思路（MIT）