# Live Output

A wall of every conversation that is producing output **right now**, in [magpie](https://usemagpie.ai). One window per conversation, showing the newest text as it is written: the assistant's answer, the model's thinking, or the tool it is running. By default only the last 300 characters, following the newest line.

把此刻正在输出内容的对话排成一面墙，一个对话一个窗口，实时显示最新的具体输出：正文、思考过程，或正在运行的工具。默认只留最后 300 个字，自动跟随最新内容。

![Light](https://raw.githubusercontent.com/magpie-community/plugins/main/packages/live-output/docs/light.png)

![Dark](https://raw.githubusercontent.com/magpie-community/plugins/main/packages/live-output/docs/dark.png)

## 安装

```sh
magpie plugin add @magpie-community/page-live-output
```

装好后侧边栏 Plugins 下出现 **Live Output**（实时输出）标签页。页面语言跟随 magpie（zh / zh-TW / en / ja），主题跟随 magpie 的亮色 / 暗色。

没有别的依赖，也不需要配置：插件直接读本机 OpenCode 服务自己的事件流。

## 它显示什么

每个正在输出的对话一张卡片：

- **标题** — 对话名；下面一行是所在文件夹、模型、agent。
- **正文** — 最新的具体文字。三种内容分色显示：
  - 正文（普通文字）— agent 正在写给用户的回答；
  - 思考（紫色，左侧细线）— 模型的推理过程；
  - 工具（琥珀色，等宽字体）— 正在运行的命令、读写的文件、搜索的词，形如 `shell · bun test`。
- **底部** — 当前状态（输出中 / 思考中 / 运行工具 / 已完成 / 出错）、这一轮总字数、距今多久。

卡片按内容高低自适应，不为了对齐而撑高；进行中的对话按开始时间固定排序，不会因为谁多打了一个字就换位置。

### 只留最后 300 个字

一个对话写了几千字时，整段贴出来既看不清也不是重点。默认只显示**整轮输出**的最后 300 个字符，从最新往回取，所以最新的一行永远在。顶部滑块可以在 100–1200 字之间随时调整，设置立刻生效并记住。

被截断时，最上面一行以 `…` 开头，表示上面还有内容。

### 自动跟随

卡片自动滚到最新一行。用鼠标滚轮往上翻，它就不再拽你回去——你可以停下来读；滚回底部，跟随自动恢复。也可以点右上角的暂停按钮，让整面墙停在当前画面。

## 数据从哪来

直接读本机 OpenCode 服务的两个接口，不读数据库、不写数据库、不联网：

- `GET /api/event` — OpenCode 自己的实时事件流。每一个 `session.text.delta`、`session.reasoning.delta` 都带着刚写出来的那几个字符，工具调用也是一个个事件。这就是卡片上能实时看到文字的原因。
- `GET /api/session?limit=N` — 对话列表：标题、文件夹、模型，以及 `time.busy` / `time.idle`，用来判断一个对话是正在工作还是已经结束。

一个刚开始输出、但在这之前就已经进行到一半的对话，会从它最后一条消息里补上已有内容，所以窗口不会空着等下一个字。

## 数据与安全

- 本地服务只监听 `127.0.0.1`（默认端口 **3499**，可用插件选项 `port` 改）。每次启动生成随机口令，注入首页，`/api/*` 全部要求带口令；同时校验 `Host` 与 `Origin`（防 DNS 重绑定），响应按沙箱框架给 CORS 与 CSP。
- 页面本身在 magpie 里是 `sandbox="allow-scripts"` 的不透明源，CSP 是 `connect-src 'none'`，所以它只能跳转到本地服务，由服务提供真正的界面。
- OpenCode 的密码从服务文件读（`~/.local/state/opencode/service.json`，旧版在 `~/.config/opencode/service.json`），只用于向本机 OpenCode 认证，不写进任何文件、不发给页面。
- **不落盘**：插件不保存任何对话内容，内存里只留每个对话最近的几千字用于显示。除了本机 OpenCode，不发起任何对外连接，也不上报遥测。

## 边界

- **只显示正在输出的对话**。已结束的对话会留一小会儿（默认 90 秒）方便看最后一眼，然后消失。这里不是历史记录页——历史请用 OpenCode 自己。
- **需要 OpenCode 在运行**。没有服务文件、或服务已退出时，页面显示提示并继续重试，不会假装有内容。
- **只有文字**。图片、文件附件、按钮之类不在这里显示；工具调用只显示成一行，不显示完整输入输出。
- **卡片数量上限**（默认 24）——同时有几十个对话在跑时，只显示最近活跃的那些，保证页面不卡。

## 开发

```sh
cd packages/live-output
bun test                 # 41 个测试，用 test/fake-service.mjs 代替真实 OpenCode
node server.mjs          # 不开 magpie，直接看界面：http://127.0.0.1:3499/
```

测试把 `OPENCODE_URL` / `OPENCODE_PASSWORD` 指向假服务，所以不会读你真实的对话，也不会联网。

```
index.mjs             magpie 的宿主入口：启动本地服务
server.mjs            本地 HTTP 服务：静态界面 + /api/* + SSE
lib/opencode.mjs      读 OpenCode 的会话列表与事件流
lib/tracker.mjs       每个对话的当前状态与最新文字
lib/paths.mjs         服务文件与数据目录的位置
lib/util.mjs          字符截断、口令比对、MIME 等小工具
page/                 magpie 里显示的启动页，跳到本地服务
app/                  界面（无构建步骤，原生 JS）
```

MIT © Sam5440
