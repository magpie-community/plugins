# Croli 免费路由 Croli Free：自动发现、多账号独立聊天、免费额度用完即停、积分余额、每日签到与首次对话奖励（macOS / Windows）

**解决的问题：Croli 插件自动发现失败、换号后账号被覆盖、退出账号后积分 401、网页授权账号只能看余额不能聊天、免费额度用完后自动扣积分余额、每天要手动去任务中心签到和领首次对话奖励。优势：不用手填地址和 Key；网页登录复刻 Croli 桌面端的 OAuth 参数与 UA，登录后自动复用/注册本机设备，macOS / Windows 多账号各自签名聊天、不串号；每日免费额度用完即在本地拦截，不动积分余额；签到和每日首次对话奖励一眼看到。**

> **安装**：`magpie plugin add magpie-croli-free` · [`magpie://plugin?name=magpie-croli-free`](magpie://plugin?name=magpie-croli-free)
>
> 想装 GitHub 上的最新代码：`magpie plugin add github:quinn929/magpie-croli-free`

[Magpie](https://usemagpie.ai/) 供应商插件：自动发现 Croli 免费本机路由，也可以用网页授权单独登录任意 Croli 账号。macOS 上会优先复用 Croli 桌面端已经注册在本机的设备钥匙；账号没有桌面设备钥匙时，会自动注册一把只属于该账号的插件设备钥匙，为每个账号建立独立签名聊天路由，把 **GPT-6.1 Sol、Claude Opus 5.5、GPT-5.6 Sol、Claude Sonnet 5.5、DeepSeek V4.1 Flash** 放到模型选择列表前面。

独立维护版本，基于 [GYSoaring/magpie-croli-local](https://github.com/GYSoaring/magpie-croli-local) 的 MIT 代码继续开发。插件不把设备路由、设备私钥或 API Key 写进仓库。

## 界面

![Croli 免费路由 Croli Free 的账号卡片：每个 Croli 账号独立显示积分余额与今日免费额度](https://github.com/user-attachments/assets/e841461d-a577-493f-8ef7-4c5aff7f9664)

截图里的两个 Croli 账号各占一张卡片，余额和今日免费额度分开显示；换号后重新“自动发现本机 Croli”，旧卡片会保留而不是被覆盖（截图中账号名已打码）。

## 0.6.2：只使用每日免费额度

Croli 客户端在“今日免费额度”用完后，会自动改扣账号的积分余额。0.6.2 增加了一个默认开启的插件选项：

- **只使用每日免费额度**：每次聊天前读取当前账号的免费额度；额度为 0、账号没有免费额度，或者额度查询失败时，插件直接返回 429，不把请求发给 Croli 上游，因此不会切到积分余额。
- **每个账号独立判断**：A 账号还有免费额度，不代表 B 账号也能用；没有免费额度的账号会被单独拦住。
- **不会静默扣余额**：被拦住时会显示“只使用每日免费额度的保护已拦截本次请求”，并说明如何在 Magpie 的插件选项里关闭这个保护。
- **明确退出方式**：确实要使用积分余额时，在 Magpie 的插件选项里关闭“只使用每日免费额度”。关闭后恢复原有的 Croli 计费行为。

这是插件在请求前做的本地硬保护，不是 Croli 服务端的“只用免费额度”开关；因此额度查询失败时默认拒绝，而不是冒险扣余额。

## 0.6.0：每日首次对话奖励

0.6.0 在每日签到之外，补上 Croli 的 `daily-first-chat` 任务：

- **自动领取**：Magpie 每日调用 `auth.checkin` 时，插件先完成签到，再为每个账号读取任务中心；如果今天的 `daily-first-chat` 还没领取，就按 Croli 桌面任务中心的事件协议上报 `agent_turn_completed`，并回读 `autoGrantedCredits` 和任务状态。
- **每个账号独立**：每个 Croli 账号用自己的 JWT、自己的 `eventId` 和自己的任务 `periodKey`；A 账号领取不会影响 B 账号，也不会拿 A 的令牌给 B 领取。
- **防重复**：任务已经是 `claimed`/`completed` 时直接返回“今日已领取”，不会再次上报事件。
- **可关闭**：Magpie 插件选项里关闭“自动领取每日首次对话”后，只保留原有的每日签到；账号卡片仍保留“领首次对话”手动按钮。
- **链路说明**：真实调用 `/v1/chat/completions` 不会推进这个任务；Croli 任务中心使用的是 `POST /credits/v1/ops/events` 的 `agent_turn_completed` 事件。插件按这个客户端协议上报，不伪造聊天内容。
- 401/403 仍只刷新当前账号的令牌；失败不会影响同一轮签到结果。

## 0.4.0：签到与自动签到

0.4.0 在 0.3.0 的多账号云端聊天基础上，补上了 Croli 的每日签到：

- **自动签到**：Magpie 每个北京日为每个已登录的 Croli 账号调用一次 `auth.checkin`。在 Magpie 的插件/供应商设置里打开这个供应商的“每日签到”即可；插件会先读任务中心，只有今天还没签才提交。
- **手动签到**：账号用量卡片上会出现“立即签到”按钮；已经签过会显示“今日已签到”，不会重复领取。
- **签到链路**：`GET https://ds.croli.net/credits/v1/ops/home` 找到 `daily-checkin` 任务，再 `POST /credits/v1/ops/checkin {taskId}`；响应里的 `creditsAwarded`、`alreadyCheckedIn`、`streak` 会映射成 Magpie 的签到结果。
- **多账号隔离**：每个账号用自己的网页登录 JWT；401/403 会先尝试 refresh token，续期失败才提示重新授权，不会拿另一个账号的令牌去签。
- **结果可读**：区分 `claimed` 签到成功、`done` 今日已签到、`ineligible` 不能参加、`inactive` 活动未开放、`captcha` 需要验证码、`failed` 稍后重试。
- 签到成功后清掉该账号的积分缓存，下一次读取用量会看到新余额。

## 0.3.0 做了什么

Croli 没有公开的“账号级云端聊天 API”。0.3.0 不是去调一个不存在的公开接口，而是复刻 Croli 桌面端从登录到设备注册的完整链路：

- OAuth 参数与 Croli 0.0.21 一致：公开客户端 `znV4SkcUsY1AektQ`、scope `profile email offline_access`、PKCE S256、loopback `127.0.0.1:<port>/callback`。
- 登录页之后的 token 交换、userinfo、积分、relay search 和设备注册请求，使用与 Croli 桌面端一致的 Croli UA，而不是 `magpie-croli-free/<version>` 或 Node/undici 的默认 UA。
- 登录后按桌面端协议调用 `POST /relay/api/device/challenge` 和 `POST /relay/api/device/register`，签名串为 `croli-device-register\n<challenge>\n<machineHash>`。
- macOS 上优先从钥匙串读取 Croli 桌面端同一把设备私钥（service `croli`，account `secret:free-device-key`），不额外占设备位。
- 如果这个账号没有桌面设备钥匙，或桌面设备已被 Croli 拒绝，插件会为这个 Croli `uid` 注册一把独立的 P-256 插件设备钥匙；每个账号各一把，避免多个账号被 `device_account_limit` 绑死。
- 每个 Croli 账号用自己的网页登录 JWT，通过签名请求换取**这个账号自己的** `csk`，不与其他账号共用。
- 聊天请求直连 `https://ds.croli.net/v1`，按 Croli 桌面客户端的签名串和请求头发出。

因此，同一个账号在桌面端登录过时，效果接近“在同一台已注册设备上切换账号”；没有桌面钥匙的账号则表现为“同一台电脑上新增一台 Magpie 插件设备”。两种方式都使用该账号自己的 JWT 换自己的 `csk`，不会把 A 账号的请求偷偷发给 B 账号。旧的本机路由仍然优先使用；本机路由失效时，自动回退到该账号自己的云端签名路由。

## 功能

- 自动寻找本机可用的 Croli 本地接口
- 导入 Magpie 中已有的 Croli 本地供应商
- 支持手动粘贴本地接口地址和 API Key
- **网页授权登录任意 Croli 账号**：macOS 优先复用桌面端设备钥匙；没有桌面钥匙时自动注册插件设备，账号在 Croli 桌面端退出后，仍能独立聊天和查积分
- **隔离浏览器授权**：添加第二个及以后的 Croli 账号时，用独立 Chrome profile 打开授权页，不共用同一个 Clerk 登录会话，避免两个账号互相顶掉
- **真正的多账号聊天**：每个账号按自己的 JWT 换自己的 `csk`，互不串号
- **Windows / Linux 也能云端聊天**：没有 macOS 钥匙串时自动走插件设备注册，不需要手填设备私钥
- **本机路由失效自动回退**：`ECONNREFUSED`、旧端口、旧路由不会再让账号“没有模型”
- 按 Croli 账号的 JWT `sub` 生成独立 Magpie 账号；桌面导入和网页授权用同一个身份，重复授权只更新原卡片
- 在账号卡片显示 Croli 积分余额与今日免费额度
- **只使用每日免费额度**（默认开启）：免费额度用完、账号没有免费额度或额度查询失败时直接拒绝聊天，不消耗积分余额
- **每日签到与自动签到**：按 `daily-checkin` 任务提交 `taskId`，回读连续签到天数；每个账号独立签到
- **每日首次对话奖励**：按 `daily-first-chat` 任务上报 `agent_turn_completed`，自动领取 200 积分；每个账号独立、已领取自动跳过
- **账号卡片操作按钮**：支持 Magpie 卡片操作时显示“立即签到”和“领首次对话”，已领取再点也不会重复领取
- 动态读取 `/models`
- 登录、账户、设备注册和聊天请求都使用 Croli 桌面端 UA；不转发 Node/undici 的 `Accept`、`Accept-Language`、`sec-fetch-*`、`x-stainless-*`
- API Key、设备私钥只保存在内存或本机配置中，不写入仓库和日志
- 本机发现和手动导入仍然只允许 `localhost`、`127.0.0.1` 和 `::1`

## 要求

- Magpie 已启用社区插件
- 本机路由：Croli 桌面客户端已启动并登录，本地兼容接口正在运行
- macOS 云端聊天：Croli 桌面端登录过该账号时优先复用钥匙串里的 `croli` / `secret:free-device-key`；没有这把钥匙也能自动注册插件设备
- 只查积分：不需要 Croli 桌面端登录该账号，网页授权即可
- Windows：本机路由、网页授权查积分、云端多账号聊天都可用；云端首次使用会自动注册插件设备（见下文“Windows”）

常见本地地址形态：

```text
http://127.0.0.1:<端口>/r/<当前路由>/v1
```

`<当前路由>` 和 API Key 可能随 Croli 重启变化。插件会在每次请求前重新检查，不依赖固定仓库配置。

## 安装

npm 上的最新版包含每日签到、自动签到和每日首次对话奖励。推荐按包名安装：

```bash
magpie plugin add magpie-croli-free
```

也可以直接打开 Magpie 的插件详情页：

```text
magpie://plugin?name=magpie-croli-free
```

如果 npm 索引还没刷新，或想直接装仓库当前代码：

```bash
magpie plugin add github:quinn929/magpie-croli-free
```

GitHub 上打了 `magpie-plugin` topic 的仓库也会出现在「非官方插件 · GitHub」，但这一栏按 Star 排序；刚发布的仓库可能排在很后面，用上面的包名或链接最稳。

## 使用

1. 启动 Croli。
2. 在 Magpie 中添加 `Croli 免费路由 Croli Free`。
3. 选择“自动发现本机 Croli”。
4. 第一个账号用“登录 Croli 账号（网页授权）”；添加第二个及以后的账号，用“登录另一个 Croli 账号（隔离窗口）”。
5. 如果自动发现不到，选择“手动导入本地地址和 Key”。
6. 默认保持“只使用每日免费额度”开启；这样免费额度耗尽后 Magpie 会直接拒绝请求，不会自动扣积分余额。
7. 要自动签到和领取首次对话奖励，在 Magpie 的插件/供应商设置里打开该供应商的“每日签到”，并保持“自动领取每日首次对话”开启；只想手动操作时，点账号卡片上的“立即签到”或“领首次对话”。

每个 Croli 登录账号会用自己的 JWT `sub` 作为 Magpie 的稳定身份，账号名来自 Croli 的账户资料接口（通常是邮箱）。切换到另一个 Croli 账号后再次点“自动发现本机 Croli”，Magpie 会新增第二个账号，而不是替换第一个。旧账号仍保留；在 macOS / Windows 上，旧账号可以直接走它自己的云端签名路由，不需要把 Croli 桌面端切回去。

手动导入支持以下格式：

```text
http://127.0.0.1:50596/r/.../v1 | <API Key>
```

也可以分两行粘贴地址和 Key，或粘贴：

```json
{
  "baseURL": "http://127.0.0.1:50596/r/.../v1",
  "apiKey": "<API Key>"
}
```

## 网页授权登录（多账号 / 已退出账号）

“登录 Croli 账号（网页授权）”会打开 Croli 的官方登录页，登录后在授权页点 **Allow**，浏览器会回调本机临时端口，插件用授权码换取该账号自己的令牌。

同一浏览器里的 Clerk 会话只有一个当前账号。已经登录了一个 Croli 账号后，再添加另一个账号必须用“登录另一个 Croli 账号（隔离窗口）”：插件会启动一个独立的 Chrome profile，让新账号拥有自己的 cookie 会话。否则在普通窗口里切换账号，会把前一个账号的网页授权会话顶掉，表现为“一个账号能用，另一个显示网页授权已失效”。

- 每个账号按 Clerk 的 `sub` 区分，同一个账号重复授权只会更新原卡片，不会多出一张。
- 余额、今日免费额度由该账号自己的令牌查询，和 Croli 桌面端当前登录的是谁无关。
- OAuth 请求使用与 Croli 桌面端一致的 `client_id`、`scope`、PKCE S256 和 loopback callback；token、userinfo、积分和设备注册请求使用 Croli 桌面端 UA。
- 登录后先尝试复用桌面端设备；如果该账号没有桌面设备或桌面设备被拒绝，自动注册一把只属于该账号的插件设备，再换该账号自己的 `csk`。
- macOS 上，即使 Croli 桌面端当前登录的是另一个账号，也不会串号。
- 本机路由可用时优先走本机路由；本机路由失效时自动回退到该账号自己的云端签名路由。
- 令牌过期时 Magpie 会用 refresh token 自动续期；如果授权被撤销但 Croli 桌面端当前登录的是同一个 uid，会先自动改用桌面端回环接口查询；只有两边都失效时才提示重新做一次网页授权。

登录页由系统默认浏览器打开，所以页面本身看到的是浏览器 UA；授权码换 token 之后的 Croli API 请求全部使用 Croli 桌面端 UA。这是不内置一整个 Electron 浏览器时能做到的等价程度。

这也是“账号退出后积分接口 HTTP 401”的根治方式：不用再让 Croli 桌面端停在那个账号上。

## 云端签名是怎么对齐 Croli 的

0.3.0 按 Croli 桌面客户端的协议复刻了登录与设备请求：

- 登录：`client_id=znV4SkcUsY1AektQ`、`scope=profile email offline_access`、PKCE S256、`redirect_uri=http://127.0.0.1:<port>/callback`，与 Croli 0.0.21 的实际参数一致。
- UA：`Mozilla/5.0 (...) AppleWebKit/537.36 ... Croli/0.0.21 Chrome/152.0.7977.54 Electron/44.0.0 Safari/537.36`，并按 macOS / Windows / Linux 切换系统段；可用 `CROLI_USER_AGENT` 覆盖。
- 设备注册：`POST /relay/api/device/challenge`、`POST /relay/api/device/register`，签名串 `croli-device-register\n<challenge>\n<machineHash>`。
- 设备身份：P-256 EC 私钥；`deviceId = sha256(未压缩公钥点)`。
- 请求签名：ECDSA P-256 / SHA-256 / DER / base64url。
- 签名串：`METHOD\nPATH\nTIMESTAMP\nNONCE\nsha256(body)\nsha256(csk)`。
- 签名头：`x-croli-device-id`、`x-croli-timestamp`、`x-croli-nonce`、`x-croli-signature`。
- 聊天网关请求只保留：`authorization`、`content-type`、`accept-encoding: gzip, deflate, br` 和四个 `x-croli-*` 签名头，并显式设置 Croli 桌面端 UA；不转发 Node/undici 的 `Accept`、`Accept-Language`、`sec-fetch-*`、`x-stainless-*`。
- 使用 Node 的 `https` 直连，而不是 `fetch` 的 undici 默认头；响应按 `gzip` / `deflate` / `br` 流式解压。

这不是 Croli 官方承诺的公开 API，而是“以 Croli 已注册设备的名义发请求”。Croli 升级协议时可能失效；届时插件会把上游的 `x-croli-device-auth` 原因码和可读错误显示出来，而不是静默失败。

TLS 指纹目前不是 Croli 的拦截项，已在本机用真实账号实测通过。如果未来 Croli 开始校验 TLS ClientHello，需要再加本机 TLS 转发；0.3.0 没有把 Python 或外部代理作为运行依赖。

## Windows

Windows 上本机路由、自动发现、网页授权查积分、云端多账号聊天都可以用。云端聊天首次会为每个 Croli 账号自动注册一把插件设备钥匙，默认保存在 `%APPDATA%\magpie\croli-free-device.json`，不需要手填 `CROLI_DEVICE_KEY`。

如果你确实要从另一台机器复用 Croli 桌面端同一把设备钥匙，仍可用 `CROLI_DEVICE_KEY`（PKCS#8，base64 或 PEM）或 `CROLI_DEVICE_KEY_FILE` 覆盖。设备私钥等同于 Croli 设备凭据，不要提交到仓库、不要发到聊天里。

## 自动发现来源

插件按顺序检查：

1. Magpie 已保存的账户
2. 当前进程中的 `OPENAI_BASE_URL`、`CROLI_FREE_RESOURCE_ENDPOINT` 等环境变量
3. 正在运行的 Croli Agent 进程环境（macOS 用 `ps eww -ax`，Linux 读 `/proc/<pid>/environ`；读取 `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` 与对应 token）
4. Magpie `providers.json` 中已有的本地 `/r/.../v1` 供应商
5. Croli 数据目录中的近期日志
6. Bun 环境下的 Croli SQLite 配置

每个本机候选都会先请求 `/models` 验证。验证失败的项目会被忽略；如果该账号有网页登录令牌，会继续尝试云端签名路由：先复用桌面设备，失败后自动注册插件设备。

## 模型

供应商会优先显示 Croli `/models` 返回的模型，并隐藏不支持 OpenAI 兼容聊天接口的条目（例如图像模型 `bytedance-seed/seedream-5-5`）。`gpt-5.6-luna` 在当前上游可能返回 HTTP 500，因此默认隐藏；可在插件选项中打开“显示不稳定模型”。

## 安全

- 仓库不含任何设备路由、设备私钥或 API Key。
- 自动发现和手动导入只接受回环地址。
- 为了区分账号和查询积分，插件会读取本机 `auth.json` 中的 Croli 账户 JWT，并保存在 Magpie 的账户存储中；该 JWT 只发送给 Croli 官方账户接口（`clerk.croli.net`、`ds.croli.net`）。
- 网页授权拿到的 access / refresh token 也只保存在 Magpie 的账户存储中，只发给 `clerk.croli.net` 和 `ds.croli.net`，不会写进仓库或日志。
- 当 Croli 桌面端与当前卡片是同一个 uid 时，插件会从本机 Croli 进程参数读取它已经使用的回环 API 临时令牌，只用于本机 `desktop_auth_status` 和 `credits_get_balance`；令牌不落盘、不发往网络、不写日志。
- macOS 桌面设备私钥只从钥匙串读入内存，用于给 `api.croli.net` 和 `ds.croli.net` 的请求签名；不会写进 Magpie 账户存储、不会进入聊天请求、不会打印到日志。
- 没有桌面设备钥匙时，插件会为每个 Croli `uid` 生成一把独立的 P-256 设备私钥，保存在本机 `croli-free-device.json`（POSIX 权限 `0600`；Windows 位于当前用户配置目录）。该文件不含 JWT 或 `csk`。
- 云端路由只允许 `https://*.croli.net`，避免把 `csk` 发到其他主机。

详见 [SECURITY.md](./SECURITY.md)。

## 常见问题

### 为什么某个账号显示“该账号已退出 Croli 登录，积分暂时查不到”？

积分余额是用该账号自己的 Croli 登录令牌（JWT）向官方接口查询的。账号在 Croli 里退出登录、或切到另一个账号后，Croli 会吊销这个令牌，连续期也会被拒绝，所以查询只能拿到 HTTP 401。

处理方式：对这个账号点一次“登录 Croli 账号（网页授权）”；如果还要保留其他账号，请用“登录另一个 Croli 账号（隔离窗口）”，不要复用已经登录别的 Croli 账号的普通浏览器窗口。0.1.0 会把 401 原样显示成“积分查询失败：Croli 积分接口 HTTP 401”，0.1.1 起改为友好提示，0.2.0 起可以用网页授权恢复余额。

另外，Clerk 的 refresh token 是一次性轮换的。0.6.2 起，插件会在进程间串行续期同一个 uid，并在另一个 Magpie 进程已经刷新成功时直接复用新的恢复文件，避免把有效的账号误报成网页授权失效。若 Croli 桌面端当前登录的正好也是这个 uid，插件会优先通过桌面端的回环接口查额度；只有桌面端不是这个账号、网页令牌也确实被吊销时，才需要重新做网页授权。重新授权后用量缓存会立即按新令牌失效，不会再被上一分钟的旧错误挡住。

### 网页授权后，聊天到底用哪个账号？

0.3.0 起，用的是**你点网页授权时登录的那个账号**。插件用该账号自己的 JWT 换它自己的 `csk`；优先复用桌面端同一把设备钥匙，没有桌面钥匙时自动注册该账号自己的插件设备，不会借用当前 Croli 桌面端登录账号的 Key。

只有在网页登录令牌失效、Croli 拒绝设备注册/签名，或上游网络不可达时才会报错。报错会说明是登录令牌、设备数量上限、设备签名还是网络问题。

### 这是 Croli 官方 API 吗？

不是。Croli 没有公开账号级云端聊天 API；0.3.0 复刻的是 Croli 桌面客户端已经使用的 OAuth 参数、设备注册与签名协议。它现在能工作，但 Croli 升级协议后可能需要跟着更新。

### 同一个账号重复授权会多出一张卡片吗？

不会。Magpie 用 `accountId`（这里通常是邮箱）加 `uid`（Croli 的 Clerk `sub`）判断是不是同一个账号；两项都相同就替换原卡片。

### 为什么云端聊天偶尔第一次很慢？

上游免费池可能冷启动或排队。插件会把上游的 SSE `: PING` 心跳和错误原因透传；如果是账号/设备问题，会明确显示 `x-croli-device-auth` 原因码，而不是只显示 `ECONNREFUSED`。

### 自动签到和首次对话奖励什么时候跑？

Magpie 每个北京日对每个已登录账号调用一次 `auth.checkin`，前提是你在 Magpie 的插件/供应商设置里打开了“每日签到”。插件不会自己在后台起定时器；关掉 Magpie 就不会跑。当天已经签过的账号会直接返回“今日已签到”，不会重复领取。首次对话奖励默认跟随这次调用一起执行；在插件选项里关闭“自动领取每日首次对话”即可只签到。

### 为什么免费额度用完后 Magpie 直接报 429？

这是 0.6.2 默认开启的“只使用每日免费额度”保护。Croli 客户端在免费额度用完后会自动改扣积分余额；插件在每次聊天前检查当前账号的免费额度，额度为 0、账号没有免费额度或额度查询失败时直接拒绝，避免在不知情的情况下消耗余额。

如果这个账号确实要用积分余额，可以在 Magpie 的插件选项里关闭“只使用每日免费额度”；关闭后恢复 Croli 原来的计费行为。账号没有免费额度时，保持开启会一直拦到这个账号获得新的免费额度为止。

### 签到或首次对话奖励会用错账号吗？

不会。签到、首次对话奖励和聊天一样在 Magpie 的账号作用域里运行，用这张卡片自己的 Croli JWT。A 账号不会拿 B 账号的令牌；某个账号的令牌失效时，只会尝试刷新它自己的 refresh token。首次对话事件还会为每个账号生成独立的 `eventId`，服务端按账号和任务周期分别处理。

## 开发

```powershell
npm test
npm run check
```

发布流程见 [docs/RELEASING.md](./docs/RELEASING.md)。

## 声明

这是社区维护的非官方插件，与 Croli 或 Magpie 官方无隶属关系。项目基于 GYSoaring 的 `magpie-croli-local`（MIT）继续开发，保留原作者版权与 NOTICE attribution。插件图标为本项目原创 SVG，仅用于标识兼容对象；Croli 品牌权利归原权利人所有。
