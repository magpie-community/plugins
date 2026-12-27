# Magpie Remote Browser Login · 远端浏览器登录

面向**没有浏览器的 Docker 版 Magpie** 的非官方登录插件。Magpie Web 打开的 localhost 登录链接指向操作电脑，而登录页实际在容器里。这个插件让你在远端 Chrome 或 Camofox 中完成授权，结果仍由 Magpie 的原有登录流程处理，容器不用安装浏览器。

## 使用

1. 在运行 Magpie 的环境里执行 `magpie plugin add magpie-remote-browser-login`。
2. 从侧栏进入「远端登录」，选择并配置 Camofox 或 Chrome。插件使用回环服务连接已有浏览器，不会在容器里启动一个。
3. 在 Magpie Web 的渠道卡片发起登录，保留等待授权的页面。把链接粘到「远端登录」，在远端浏览器完成授权后回到 Magpie 检查结果。

也可以用 `magpie plugin add <tgz 的绝对路径>` 安装离线包（若客户端只支持目录，解压后选择 package 目录）。本地 HTTP 桥接会转发表单和请求正文，请只使用可信渠道和独占浏览器。

### 选浏览器

直接在「远端登录」页选择 Camofox 或 Chrome，以及是否接管 Magpie 浏览器入口。保存后下次开页立刻使用所选浏览器，已经打开的页仍用原浏览器关闭。插件选项作为第一次启动的默认值；页面保存的选项优先。接管默认开启，但仍要求 Docker 已设置 BROWSER。停服务入口不在页面内；如需停服，在 Magpie 的插件管理中停用。

页面偏好只保存浏览器类型和开关，不保存 URL 或凭证。默认保留在同一容器的插件临时状态目录；要跨容器重建保留，可设置 MAGPIE_BROWSER_STATE_DIR 指向由 Magpie 运行用户拥有的私有持久目录（Linux 权限 0700）。

- **保留 Camofox**：选项 `browser=camofox`（默认），沿用 `api`、`userId` 和 `MAGPIE_CAMOFOX_KEY`。
- **改用 Chrome**：选项 `browser=chrome`，`chromeApi` 写 Magpie 容器内可访问的回环地址（默认 `http://127.0.0.1:9222`）。Chrome 主机上启动独占配置，例：`chrome --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir=<专用于-magpie-的目录>`。要看到手动登录界面，不加 headless。不要用日常 Chrome 配置，也不要对 LAN 或公网开放调试端口。
- **容器和浏览器跨主机**：现有插件端口的回环反向转发可沿用。另将浏览器主机的本地 Chrome 端口通过认证隧道转到 **Magpie 容器自己的** `127.0.0.1:9222`。示例从 Magpie 网络命名空间运行：`ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:9222:127.0.0.1:9222 -R 127.0.0.1:38476:127.0.0.1:38476 user@browser-host`。本机桌面、RDP 或 VNC 均可看远端 Chrome，插件不控制桌面输入。
- **更新**：先停用旧页面插件再启用新插件，避免争用 38476。旧 `/open`、`/claim`、`/close`、令牌头和健康标识继续兼容；新插件不覆盖旧插件，也不更改 OAuth 回调。

### Magpie CLI 自动打开（默认开启）

页面里的「接管 Magpie 浏览器入口」默认开启（对应 `autoOpen=true`）。在 **Magpie 所在容器**中准备 Node 20+，把包内的 `magpie-browser.mjs` 放在稳定位置，例如 `/opt/magpie-browser/magpie-browser.mjs`；给文件可执行权限，并设置 Magpie 进程环境 `BROWSER=/opt/magpie-browser/magpie-browser.mjs`。用 npm 安装到 PATH 时，也可以设置 `BROWSER=magpie-remote-browser`。如果插件用了非默认端口，另设 `MAGPIE_BROWSER_LOGIN_PORT`。

Magpie 通用的打开浏览器流程会调用适配器，适配器只访问容器内的回环桥接，再由桥接打开配置好的 Chrome 或 Camofox。配置变更后重新加载插件宿主；如有多个宿主，请一并重载并确认它们使用同一份配置。

- 关闭 `autoOpen` 后，自动请求不会打开任何浏览器；插件里的手动打开及独立续期接口照常。如果想恢复原来的系统默认浏览器，移除进程的 `BROWSER` 设置。
- `--no-open` 仍然只显示链接；桌面/Web 原生界面自行打开、厂商工具绕过 Magpie 自己打开的情况，不在此适配器覆盖范围内。
- 适配器不打印授权 URL；打开窗口不代表授权成功，也不替代原渠道回调。保持回环桥接和浏览器控制端口仅对可信机器可达。

### 自动续期怎么接

普通 OAuth refresh token 续期继续走 Magpie/渠道原实现，无需开浏览器。有些续期器会取得新的网页授权 URL，再等待原渠道刷新结果；只替换它的“打开页”步骤：

1. 续期器生成本次唯一请求 ID（例如 UUID）并把登录 URL 从标准输入交给 `node renew-client.mjs open <request-id>`，也可直接 import `renewBrowser`。可用 `MAGPIE_BROWSER_LOGIN_PORT` 指定不同的本地端口。不要把授权 URL、授权码或密钥写进命令行和日志。
2. 结果 `browser_opened`（HTTP 202）**只代表标签打开**。同一请求 ID 重试不会重复开页；与手动流程互斥。续期器继续按现有规则等待渠道回调、核对续期结果。登录会话失效或遇到 MFA、验证码、同意页时保留人工操作，不报告续期成功。
3. 确认回调完成或任务终止后，在 finally 中调用 `node renew-client.mjs close <同一个-request-id>`。如果浏览器服务或插件重启，先重新核对渠道结果，不复用旧授权请求。若供应商回调是另一回环端口，仍须保留该端口的转发。

插件不实现厂商授权协议、不调度续期、不提取浏览器的密码、会话或凭证，也不提供通用远控接口。对接续期器前，先用模拟渠道验证一次完整流程。

### Windows 访问 Docker 中的 Magpie Web

1. 页面优先使用 Magpie 网页桥接提供的 `magpie.service`。本机桌面模式才回退到回环服务。远程访问请使用提供该转发的 Magpie 版本，勿把 38476 直接暴露到公网。
2. 在插件选项中填写从 Magpie 容器可访问的 Camofox API 地址。可复用现有隧道或 HTTPS 服务，插件不会读取自动续期程序的配置；续期器通过上面的接口接入。还需要让 Camofox 虚拟机的 `127.0.0.1:38476` 转发到 Magpie 容器的同一端口，供远端浏览器领取登录链接。两个方向需要分别可达。
3. 在 Magpie 原生渠道卡片点登录，保留原流程等待授权。需要远端浏览器时，复制完整链接到「远端登录」并点打开。Camofox 领取两分钟内有效的一次性票据后自动跳转。通过 VNC 核对渠道并手动登录，再回 Magpie 检查授权结果。留空只打开插件页面。远端浏览器可以看到登录内容并保留会话。插件不拦截原生浏览器，不操作 VNC，不替代厂商原生续期和授权回调。
4. 回到插件点「关闭标签页」即可继续使用服务。如需停服，请在 Magpie 的插件管理中停用。API 超时或未返回有效 tabId 时，请在远端浏览器检查并关闭残留标签。

如尚无转发，可从 Magpie 所在网络命名空间执行 `ssh -N -o ExitOnForwardFailure=yes -R 127.0.0.1:38476:127.0.0.1:38476 -L 127.0.0.1:9377:127.0.0.1:9377 user@host`。示例假设远端浏览器与 SSH 服务共享网络命名空间，API 监听 9377。若供应商使用本地 OAuth 回调，需另行转发回调端口。

## 本地登录页

从 0.1.6 起，粘贴 `http://127.0.0.1:51632/login?state=...` 或对应的 localhost 地址后，远端浏览器自动进入 `http://127.0.0.1:38476/p/51632/login?state=...`。插件在 Magpie 容器内访问 127.0.0.1:51632。现有 38476 隧道可复用，无需单独转发此登录页端口。路径、查询参数和片段保留。无需手动拼接反代地址。

反代只允许已领取票据的浏览器访问本次指定的端口，最长 15 分钟，调用关闭标签页接口、停服或宿主切换后失效。浏览器须允许 Cookie。支持 GET、HEAD、同源 POST、同端口重定向和 HTTPS 跳转。根路径表单和资源依赖同源 Referer。反代页面与插件共用浏览器来源，请勿在共享环境中使用。渠道设置的 Cookie 仅在插件内存中短暂保留，浏览器只收到反代会话标识。依赖 JavaScript 直接读取渠道 Cookie 的页面可能无法工作。

反代不改写第三方 HTTPS 门户的 redirect_uri，也不拦截浏览器直接访问其他端口的绝对链接。独立 OAuth 回调端口仍可能需要额外转发。需要手动粘贴授权码的渠道按原流程操作。

## 启停和端口冲突

日常登录结束请用 **仅关闭标签页**（`POST /close`），下次直接打开即可。`POST /stop` 会主动停服，此后需在 Magpie 中关闭再启用插件。停服不会触发自动重启。

从 0.1.5 起，`server()` 启动后台监听任务后立即返回。同一进程每个端口只有一个任务。遇到 `EADDRINUSE` 时，其他宿主持续退避重试，间隔从约 80 毫秒增加到约 1 秒。不会终止占用者或改用其他端口。原宿主被回收后，只要还有运行该版本的宿主存活，就会尝试接管。所有宿主都退出后需要重新启用插件。加载成功不代表端口已就绪，可用 `HEAD /health` 检查 204 和 `X-Magpie-Page-Service: magpie-camofox-login/1:38476`（端口按配置调整）。

同一组宿主应使用相同配置、系统用户及可写的共享临时目录。`/stop` 会在该目录的 `magpie-camofox-login-<用户标识>` 子目录中原子更新按端口区分的停服标记，使所有旧任务退出。标记只含随机值，不保存密钥、授权链接或浏览器数据。临时目录隔离时，停服信号无法跨宿主同步。升级前请先停止旧版服务。

切换宿主后，令牌、未领取的票据和标签页记录不会继承。请刷新页面并按需重新打开链接，已有标签页请通过 VNC 手动检查。插件不会在接管时自动新建标签页。

## 脚本调用

在 Magpie 所在的可信容器内运行以下 Node.js 示例。每次调用先获取当前令牌，无需手工复制，也不要写入日志。网页按钮会自动带上令牌。

```js
async function loginAction(action, link = '') {
  const origin = 'http://127.0.0.1:38476'
  if (!['open', 'close', 'stop'].includes(action)) throw Error('未知操作')
  const page = await fetch(origin + '/', {redirect: 'error'})
  const token = (await page.text()).match(/data-token="([^"]+)"/)?.[1]
  if (!page.ok || !token) throw Error('未获取到页面令牌，请检查插件是否启用')
  const response = await fetch(origin + '/' + action, {
    method: 'POST', redirect: 'error',
    headers: {Origin: origin, 'X-Magpie-Camofox-Token': token},
    body: link
  })
  const message = await response.text()
  if (!response.ok) throw Error(response.status + ' ' + message)
  return message
}

// 打开后用 VNC 登录。完成后单独调用 await loginAction('close')。
console.log(await loginAction('open', 'http://127.0.0.1:51632/login'))
```

## 接口

插件选项 port 默认 38476，api 默认 http://127.0.0.1:9377，可改 HTTPS 服务根地址，userId 默认 magpie。可通过 Magpie 进程环境 MAGPIE_CAMOFOX_KEY 提供 Bearer 密钥。

- GET /mount 返回 url、port、open。外部脚本可读取 url 并自行 POST /tabs，此时由脚本负责删标签。
- POST /open 接收纯文本 HTTPS 链接、主机严格为 `127.0.0.1` 或 `localhost` 的 HTTP 链接，或空正文。链接不能带用户名或密码。POST /close 仅关闭标签页，POST /stop 关闭并停服。
- 插件管理接口的 POST 须携带 `X-Magpie-Camofox-Token`，值来自 GET / 返回的 HTML 中的 `data-token`，每次启动更新。HTML 不开放跨域读取。本地脚本还须发送严格匹配的 Origin，如 http://127.0.0.1:38476。Magpie 沙箱的字面量 `Origin: null` 仅在令牌正确时通过。反代表单另用 HttpOnly 会话 Cookie 和严格匹配的回环 Origin 校验，不向渠道传递插件令牌。
- 同机进程可以自行设置请求头，因此只在可信环境运行，勿向公网或共享主机暴露转发端口。

Node 20+ 运行 `npm test`。浏览器测试运行 `npm ci`、`npx playwright install chromium webkit`、`npm run test:browser`，使用模拟 API 和转发服务。

## 图标来源

侧栏使用 [Magpie 内置图标](https://github.com/yetone/magpie/blob/baf6f86d6fd034b033d1076f09a5b2130369e168/internal/gui/assets/icons/favicon.svg)，保留 [上游 MIT 许可](page/MAGPIE-ICON-LICENSE.txt)。本项目不是 Magpie 官方插件。
