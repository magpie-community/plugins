# magpie-page-agent-purge

一个 magpie 页面插件：在 magpie 窗口里加一个 **agent-purge 控制台** 标签页，把
`npx agent-purge web` 的 Web 控制台原样显示出来。

这个插件只做 agent-purge 运行界面的展示和启停：不修改 agent-purge 的程序、数据、
设置，也不改变 agent-purge 的任何行为；agent-purge 仍是原来的工具。

仓库：<https://github.com/dongge2003/magpie-page-agent-purge> ·
下载：<https://github.com/dongge2003/magpie-page-agent-purge/releases/latest>

## 页面上的状态

控制台页面左下角有一条状态条，显示 agent-purge：

- **是否安装**：已安装 / 未安装（扫描 PATH 上的 agent-purge 和 `npm root -g`）；
  没装全局包但 PATH 上有 `npx` 时显示「未安装（可用 npx）」。这一项只在未运行时显示
- **是否正在运行**：正在运行 / 未运行（探测 `127.0.0.1:7788` 的 `/api/instance`）
- **是否 npx 启动**：正在运行的进程是通过 npx 启动的，会显示「通过 npx 启动」；
  不是的话不显示，只说「正在运行」
- **当前版本**：`v0.2.44` 这样的版本号

状态条每 3 秒静默刷新一次（`GET /__agent_purge_status`）。
agent-purge 未运行时，页面显示一张同样带这三项状态的状态卡片。

## 页面上的启动 / 停止

状态条和状态卡片上各有一个按钮：未运行时是 **启动**，运行时是 **停止**。
点「启动」会用本机安装好的 agent-purge 起它的 web 控制台
（`agent-purge web --no-open --port <upstreamPort>`，不另开桌面窗口），几秒后页面自动进入控制台；
没有全局安装时自动改用 `npx --yes agent-purge web --no-open --port <upstreamPort>`
（第一次会先下载）。npx 这条不用 cmd.exe 外壳：用 node 直接跑 npm 的
`npx-cli.js`，并用 `--require lib/npx-hide.cjs` 给 npx 内部的 spawn 补 `windowsHide`，
所以不会弹终端窗口。
点「停止」会调 agent-purge 自己的 `/api/exit` 让它退出，页面回到状态卡片。
**不用手动在终端敲命令。**

启动 / 停止走插件本地服务的 `POST /__agent_purge_control`（`{"action":"start"|"stop"}`）。
如果本机既没安装 agent-purge 也没有 npx，状态卡片显示「未安装」且启动按钮禁用。

## 随 magpie 启动自启动

Options 里的 `autoStart: true` 打开后，每次 magpie 启动（插件宿主加载本插件时）都会
自动把 agent-purge 控制台拉起来，不用再点「启动」。默认 `false`。

```sh
magpie plugin options magpie-page-agent-purge '{"autoStart":true}'
```

也可以在 Plugins → Installed → agent-purge 控制台 → Options 里写。它调用的是和页面
「启动」同一套启动（全局包优先，没有时用 npx）；已经有一个在跑时
不会再起第二个（`resolveUpstream` 先探到就不启动）。

## 用法

1. 从 GitHub 安装：

   ```sh
   magpie plugin add github:dongge2003/magpie-page-agent-purge
   ```

   也可以先 `git clone https://github.com/dongge2003/magpie-page-agent-purge.git`，
   再 `magpie plugin add ./magpie-page-agent-purge`；或者下载
   [Release](https://github.com/dongge2003/magpie-page-agent-purge/releases/latest) 里的 zip
   解压，在 magpie 窗口里 Plugins → Add a plugin 选那个文件夹。装好后在侧栏的
   Plugins 分组里点 **agent-purge 控制台**。

2. 可选 Options（`magpie plugin options magpie-page-agent-purge '{"autoStart":true}'`，
   或在 Plugins → Installed 的 Options 里改）：

   | 字段 | 默认 | 用途 |
   | --- | --- | --- |
   | `port` | `7797` | 插件自己的本地转发服务端口（`magpie.page.service` 用同一个值） |
   | `upstreamPort` | `7788` | agent-purge 控制台的端口；它跑在别的端口时改这里 |
   | `autoStart` | `false` | `true`：随 magpie 启动自动拉起 agent-purge 控制台（不用点「启动」） |

3. 打开侧栏的 **agent-purge 控制台**：未运行时点页面的「启动」按钮，就会起
   `agent-purge web --no-open`（默认端口 7788）；不用手动敲命令。不想用按钮也可以自己
   `npx agent-purge web --no-open`，页面会自动发现并显示控制台。

## 为什么有本地转发服务

magpie 的插件页面跑在 `sandbox="allow-scripts"` 的 iframe 里，原样的 agent-purge
控制台页面进不去：

- 它的 CSP 带 `frame-ancestors 'none'`，拒绝被嵌入；
- 沙箱里的 origin 是 `null`，它的 `/api` 请求要过 CORS；
- 沙箱 iframe 里 `<script type="module">` 不加载；
- 沙箱没有 allow-forms / allow-modals：`submit` 事件不触发，`window.confirm` 返回 false。

所以宿主这一侧（`index.mjs`）起一个只监听 `127.0.0.1` 的转发服务
（`lib/proxy.mjs`，默认端口 7797），页面里的 `page/boot.js` 只是一个带路页，
把自己导航过去。转发服务只转 agent-purge 的界面，并做这几处沙箱适配：

- 去掉阻止嵌入的响应头，加上 CORS 响应头；
- 把它的 ES module 入口合成一个经典脚本（`/app.js`）；
- 把根绝对路径改成相对路径，`magpie web` 的 `/_magpie/service/` 前缀下也能用；
- 加一小份 `page/sandbox-compat.js`：
  - `window.confirm` 改成恒为 `true`（沙箱禁了原生对话框，否则删除 / 停用等确认会静默取消）；
  - 把 submit 按钮的点击转成一次合成的 `submit` 事件，交给界面原有的 submit 处理器。

## 文件

| 文件 | 作用 |
| --- | --- |
| `package.json` | magpie 清单：`magpie.page`、`magpie.page.service`、`magpie.options` |
| `LICENSE` | MIT 许可证 |
| `index.mjs` | magpie 插件宿主入口（OpenCode v1 `server` 形状），调用 `startProxyServer` |
| `lib/proxy.mjs` | 127.0.0.1:7797 的本地转发服务 + 沙箱适配 |
| `lib/npx-hide.cjs` | node `--require` 预加载：给 npx 内部的 spawn 补 `windowsHide`，隐藏终端窗口 |
| `page/index.html` | magpie 侧栏里的那个页面（带路页） |
| `page/boot.js` | 等 `magpie.ready`，读 `magpie.service` / `options.port` 后 `location.replace` |
| `page/sandbox-compat.js` | 沙箱兼容补丁（见上） |
| `page/status.js` | 状态条/状态卡片的状态刷新 + 启动/停止按钮 |
| `page/icon.svg` | 页面标签图标（agent-purge 的 logo） |

## 已知限制

- 沙箱禁原生对话框，`window.confirm` 被替换成恒 `true`；在页面里点删除、停用一类的
  确认按钮会直接执行，请留意。
- 页面里 `target="_blank"` 的外链（如 Release 页）在沙箱里打不开新窗口。
- 点「退出程序」会让 agent-purge 服务退出（它自己的行为）；之后的页面会显示状态卡片，
  点「启动」即可再起来。
- 只在 Windows 上实测（Chrome / WebView2 的 Chromium）；macOS / Linux 的 WebKit
  窗口未实机验证。

## 验证过的事

- `node --check` 检查所有 JS 文件通过；生成的经典 bundle 也通过 `node --check`。
- 用真实 agent-purge 0.2.44 的控制台（127.0.0.1:7788），在
  `<iframe sandbox="allow-scripts">` 的同等沙箱里经 127.0.0.1:7797 打开：
  界面显示「已连接」并加载到人设、接管范围等数据，点「人设库」标签能切换页面。
- 沙箱兼容：`window.confirm` 返回 true；点击 submit 按钮能触发 `submit` 事件。
- 用带 `/_magpie/plugin/<token>/_magpie/service/` 前缀的 `magpie web` 路径布局模拟验证，同样通过。
- 停掉 agent-purge 后页面显示带「已安装 / 未运行 / v0.2.44」的状态卡片（503），
  重启后自动恢复 200。
- 状态：安装检测读到 `0.2.44`；运行中时控制台页面左下角状态条显示「已安装 · 正在运行 · v0.2.44」，
  未运行时状态卡片显示「已安装 / 未运行 / v0.2.44」；`/__agent_purge_status` 的 JSON 与之一致。
- 启停：在页面上点「启动」（`POST /__agent_purge_control {"action":"start"}`）会拉起
  `agent-purge web --no-open --port 7788`，随后状态变 running:true 并自动进入控制台；
  点「停止」后 /api/instance 不再应答、回到状态卡片；直接清掉所有命令行的步骤不需要。
- 自启动：`magpie plugin options magpie-page-agent-purge '{"autoStart":true}'` 后，
  插件宿主随 magpie 重新加载时自动拉起 agent-purge（`/__agent_purge_status` 返回
  `autoStart:true, running:true`）；`autoStart:false` 时不启动。
- npx 兜底：`npm uninstall -g agent-purge` 后 `/__agent_purge_status` 返回
  `installed:false, npx:true`，状态显示「未安装（可用 npx）」「启动」按钮仍可用；
  点「启动」/ autoStart 会用 `npx --yes agent-purge web --no-open --port 7788` 拉起
  （`running:true, runningVersion:"0.2.44"`）。
- npx 窗口：改成 `node --require npx-hide.cjs npx-cli.js …` 后，启动过程中
  `Get-Process WindowsTerminal` 为空（之前 npx 经 cmd.exe 会多一个终端窗口）。
- 用隔离的 magpie 配置（临时 `XDG_CONFIG_HOME`）执行 `magpie plugin add` 成功，
  显示为 `page  agent-purge (runs a local service that can read local files...)`。

## 许可证

[MIT](./LICENSE)
