# 百度搭子 DuMate · Magpie / OpenCode 供应商插件

把 **百度搭子（DuMate，qianfan 桌面版）** 接入 Magpie 与 OpenCode 1.x 的供应商插件：复用本机
登录态或浏览器 Cookie，直连 DuMate 官方网关，把账号里的个人模型与图片生成暴露成 OpenAI 兼容的
`dumate/*` 模型。**聊天与生图都不启动本地客户端**，纯直连网关。

- provider id：`dumate`（与社区版 `magpie-dumate` 相同，安装时可复用已登录的账号）。
- 适配：**Magpie** 与 **OpenCode 1.x**（同一套 OpenCode v1 插件钩子）。

## 功能

- **直连网关**：`cookies → /api/dumate/app/token/get → Bearer token → gateway`，聊天走
  `https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions`，不依赖本机客户端进程。
- **多账号互不影响（本版修复）**：每个账号绑定 `bceAccountId/bceUserId`，桌面 cookie 只有在
  **身份一致**时才刷新；切换或新增账号不会再覆盖、顶掉另一个账号。
- **真实模型清单**：登录后按账号从网关 `GET /v1/models` 拉取该账号**实际可调用**的模型（上下文/输出
  上限、输入模态、工具/推理信息）；同时在 `~/.config/magpie/magpie-dumate/models.snapshot.json`
  保存桌面目录快照，网络/接口失败时回退。
- **图片生成（纯直连，无需客户端）**：把 `dumate-image2.2 / 2.1 / 1.2` 接成 Magpie 图片模型，走
  DuMate 网关的异步 submit + poll（`/gateway/v2/tools/dumate/image_generate_v3/async`），用账号令牌即可
  出图，无需打开百度搭子（见下）。
- **余额卡片**：`usage` 显示剩余/总积分与最近到期积分包。
- **每日签到**：`checkin` 自动领取每日登录积分（Settings → Usage → Plugins 打开签到开关）。
- **三种以上登录方式** + 多账号选择（见下）。

## 安装

```powershell
# 若之前装过社区版 github:R227BOUT/magpie-dumate，先在 Magpie「插件 → 已安装」里关掉它，
# 避免两个插件都注册 provider id=dumate。
magpie plugin add "E:\aiwork\插件\github\DuMate"
```

重启 Magpie 后，在 Providers 里选择 **百度搭子 DuMate** 登录。provider id 保持 `dumate`，
因此 `plugin-auth.json` 里已存的账号（含之前登录成功的）会直接出现在账号列表，无需重登。

## 登录方式

1. **桌面端登录态（当前账号）**：只读 `auth.json + .cookie-key`，复用百度搭子客户端当前登录的
   账号，不写任何文件。
2. **选择已登录的另一个账号**：填显示名或 `bceUserId`，插件按 `accountProfiles[]` 匹配并复用
   该账号的 cookie——不用在客户端来回切换即可添加多账号。
3. **百度账号浏览器登录（无需安装百度搭子）**：打开 `login.bce.baidu.com` 登录后，从 DevTools →
   Network 复制请求头里的 `Cookie` 整行（关键 Cookie 是 httpOnly，`document.cookie` 拿不到）。
4. **手动粘贴 Cookie 字符串**：同上，直接粘 `name=value; name2=value2`（需含 `bce-sessionid`）。

### 多账号说明

- 每个账号独立保存 cookie 与令牌缓存，互不覆盖。**新增/切换账号不会让已登录账号失效**。
- 要用「桌面端」方式并存多个账号，建议用**方式 2**（填显示名）或对每个号用**浏览器/手动 Cookie**
  添加（会话各自独立）。「方式 1」始终反映客户端**当前**账号。
- 若客户端账号已过期（浏览器登录页 / “登录凭证已过期”），该账号需重新登录；本机曾出现的
  两个过期账号即属此类。

## 模型

- **聊天**：登录后按账号从网关 `/v1/models` 实时拉取（如 `model-text`、`deepseek-v41-flash`、
  `kimi-k3`、`qwen3.8-max`、`glm-53` 等，含支持图片/视频输入的模型）。网络失败时回退到桌面目录/内置快照。
- **图片**：`dumate-image2.2`（默认）、`dumate-image2.1`、`dumate-image1.2`（均为文生图；可带参考图 URL）。

## 图片生成（纯直连，无需客户端）

Magpie 的图片模型是标准 OpenAI `/images/generations` 请求。插件不转发到那个（对 DuMate 无效的）
接口，而是改走 DuMate 网关的异步生图代理：

- 提交：`POST https://dumate-svc.baidu.com/gateway/v2/tools/dumate/image_generate_v3/async`
  （`image_generate_v2` / `image_generate` 分别对应 2.1 / 1.2），body `{query, model, quality, resolution,
  aspectRatio | size, maxImagesNum}`，返回 `{code:"0", task_id}`。
- 轮询：`GET 同一 URL?task_id=<id>`，`status: running → success`，成功时 `imageUrls[0]` 为图片 URL。
- 网关用**账号令牌**（`/api/dumate/app/token/get`）鉴权，并在服务端注入千帆凭据——所以**不需要打开
  百度搭子客户端**。实测（2026-12-03）`dumate-image2.2` 提交→轮询约 30 秒成功出图，返回公开 PNG URL。

在 Magpie 的 Drawers / `generate_image` 里选 `dumate/dumate-image2.2` 即可文生图；Magpie 传 `size` 时按
像素尺寸出图，否则用 `resolution`(1K/2K/4K) + `aspectRatio`(默认 2K / 1:1)。如需关闭生图，`enableImage:false`
（或 `DUMATE_ENABLE_IMAGE=0`）。

## 用量与签到

```bash
magpie quota dumate --json
```

- 余额来自 `points/quota_overview` + `loginBonusInfo`，显示剩余/总积分与最近到期积分包。
- 签到读取 `loginBonusInfo`，未领则 `POST points/loginBonus`，按积分差额回填 `claimed`；
  已领返回 `done`。登录失效返回 `signIn=expired`，Magpie 会提示重新登录。

## OpenCode 1.x

入口分离：Magpie 走 `exports["./server"]` → `index.mjs`；OpenCode 1.x 走 `main` / `exports["."]`
→ `opencode.mjs`（再导出同名插件 `DuMatePlugin`）。两者行为一致；`usage`/`checkin` 是 Magpie
专属钩子，OpenCode 会忽略。

## 目录结构

```
index.mjs            插件入口（config / auth / provider.models / chat.headers）
opencode.mjs         OpenCode 1.x 入口（re-export）
lib/config.mjs       常量（网关、UA、图片模型）
lib/cookies.mjs      auth.json / .cookie-key 解密、cookie 解析与拼装
lib/console.mjs      console API、网关令牌缓存
lib/account.mjs      多账号身份绑定、refresh 守卫、每账号 cookie 快照
lib/models.mjs       模型：实时 /v1/models + 桌面目录导入 + 快照/兜底
lib/images.mjs       直连图片生成（网关异步 submit + poll，无需客户端）
lib/reasoning.mjs    推理档位归一
lib/paths.mjs        跨平台数据目录与当前账号 opencode.json 定位
test/                单元测试
```

## 开发

```bash
node --test test/core.test.mjs   # 或 node run-tests.mjs
```

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 找不到本机登录态 | 先登录百度搭子客户端，或改用浏览器 / 手动 Cookie 方式 |
| 账号提示已失效 / 401 | 重新登录该账号（桌面端重新登录后重试，或浏览器 Cookie 方式） |
| 两个账号只剩一个能用 | 用「方式 2 / 浏览器 / 手动」分别添加；本版已修复跨账号覆盖 |
| 图片 400 `prompt is required` | `generate_image` 需带 prompt；本插件图片接口要求非空 prompt |
| 生图较慢（约 30s） | 正常：网关是异步 submit+poll，出图前会一直显示进行中 |
| 生图失败 / 超时 / `invalid_model` | 多为登录态失效或账号无生图额度；重新登录后重试，详见「图片生成」 |
| 模型列表为空或偏少 | 网关 `/v1/models` 失败时回退桌面快照；确认账号已登录、网络可达 |
| 聊天 `DuMate 仅允许请求官方聊天/图像接口` | 仅转发官方网关路径，属安全限制 |

## 免责声明

非官方插件，与百度无隶属关系；接口未公开、可能变化。细节见 [NOTICE.md](NOTICE.md)。License: MIT。
