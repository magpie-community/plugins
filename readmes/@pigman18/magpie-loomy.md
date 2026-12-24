# 讯飞 Loomy · magpie 供应商插件

把**讯飞 Loomy**（Loomy 桌面客户端）接进 [magpie](https://usemagpie.ai) / OpenCode。

> 非官方插件，与讯飞无关。许可与第三方署名见 [LICENSE](./LICENSE)、[NOTICE.md](./NOTICE.md)。

---

## 前置要求（重要）

**本机必须安装 Loomy 桌面客户端（Windows x64，2.0.x）**（`loomy-native.node` 签名与 `~/.loomy/device-id` 来自安装目录）。
登录推荐用「**网页登录（隔离浏览器，自动完成）**」，此时**不需要 Loomy 客户端进程在运行**；若用「从本机 Loomy 客户端导入 / 手动粘贴 session」，则模型请求仍需要客户端在运行以提供 `X-Loomy-Device-Token`。短信验证码登录入口已移除。

> 网页登录流程：插件自己起一个**一次性隔离浏览器**（temp profile，参考 magpie-marvis 的 `openIsolatedLogin`，不碰日常浏览器 Cookie），打开 `https://loomy.xunfei.cn/auth/desktop/authorize?request_id=…`；用户在里面微信扫码或手机验证码登录并勾选协议（含设备风险识别授权，页面会自动跑腾讯 TDID 设备证据）；插件通过 CDP 捕获登录接口响应里的 `loomy-desktop://auth/callback?code=…&state=…&request_id=…`，自动换出网站会话 `loomy_web_session`、设备令牌 `X-Loomy-Device-Token` 与 model session（**无需复制/粘贴令牌**）。网站会话存在本机 `plugin-auth.json` 的账号 metadata 里（等同账号会话，注意保管）。
> 设备令牌约 28 分钟过期，过期时插件会用网站会话 + 本机无头 Edge/Chrome（`--headless=new`，没有则回落默认浏览器）打开 `auth/desktop/device-evidence` 页面自动续期（实测约 4–6 秒）。

以下为客户端导入/短信登录方式的要求：**本机必须安装并运行 Loomy 桌面客户端**，并在客户端里登录。

- 插件从客户端安装目录加载 `resources/native/win32-x64/loomy-native.node`，用 Loomy 自带的 Electron 运行时
  （`ELECTRON_RUN_AS_NODE=1 Loomy.exe`）为每个模型请求计算 `traceparent` 的 native mark。
- 插件从**正在运行的 Loomy 主进程内存**读取：
  - 当前的 model session（`POST /api/workspace/auth/model-session` 的返回值）
  - `X-Loomy-Device-Token`（设备证据 / TDID 令牌，客户端约 20~25 分钟自动续期一次）
- `~/.loomy/device-id` 里的 `X-Loomy-Device-ID`。
- 客户端缺失 / 没运行时，模型请求返回 **503** 并说明原因；配置里的静态模型表仍可正常显示。
- 自定义安装路径：设置环境变量 `LOOMY_EXE` 指向 `Loomy.exe`（或 `LOOMY_NATIVE_MODULE` 指向 `loomy-native.node`）。

> 为什么不能纯 HTTP 直连：社区插件（只带 `X-Loomy-Client/Kernel/TurnId/Device-ID`）实测会被风控，
> 该账号在客户端里的所有模型都会被路由到 spark 系文本模型；Loomy 2.0.2 客户端请求还带
> `X-Loomy-Device-Token` / `X-Loomy-Risk-Authorized: true`，并由 `loomy-native.node` 对 `traceparent` span 做 mark。
> 本插件复刻客户端完整请求形状，这些凭据与签名都来自本机客户端。

---

## 特性

- **复用官方插件逻辑**（`@magpie-community/opencode-loomy-auth`，MIT）：
  - 短信验证码登录 / 手动粘贴 session（账号域 HMAC-SHA1 签名）
  - 模型目录（`/api/v1/models`，实时更新；未登录时用静态表）
  - 双积分钱包 + 每日签到（`GET /api/workspace/auth/points-summary` + `POST /api/workspace/points/daily-check-in`，Bearer+token 头即可）
  - 请求体适配：`reasoning_effort` 折叠、`max_tokens → max_completion_tokens`、`store:false`、
    老 DeepSeek 的 `<image_base64>` 图片标记、错误码映射（业务码 / 登录失效 / 内容过长）
- **发包改为客户端形状**：
  - `X-Loomy-Client: loomy-desktop/<客户端版本>`、`X-Loomy-Kernel: pi/1.4.0`
  - `ChatId / TurnId / MsgId / X-Loomy-Request-Id`
  - `X-Loomy-Device-ID`、`X-Loomy-Device-Token`、`X-Loomy-Risk-Authorized: true`
  - `traceparent = 00-<32hex>-<8hex 随机><8hex native mark>-01`，并使用响应 `Date` 头校准分钟（同客户端 `observe()`）
- **模型**：`deepseek-v4.1-flash-1214`（默认）、`spark-x2.6`、`Hy4-Flash`、`GLM-5.3-Flash`、`qwen3.8-flash`、`auto`、
  图片/视频模型（`doubao-seedream-*`、`Hy-Image-3.5-preview`、`seedance-*`）
- **登录方式**：网页登录（默认浏览器，自动完成，推荐，无需运行客户端）、从本机 Loomy 客户端导入、手动粘贴 session
- 同一时间只用 1 个账号（`maxAccounts: 1`），并发 2

---

## 安装

```sh
magpie plugin add @pigman18/magpie-loomy
# 或从 GitHub 安装：magpie plugin add github:pigman18/magpie-loomy
```

登录：在 magpie 里选择 **从本机 Loomy 客户端导入**（需先打开并登录 Loomy 客户端）；也可用短信验证码或手动粘贴 session ——
但模型请求始终需要本机 Loomy 客户端在运行（提供设备令牌与原生签名）。

---

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `LOOMY_EXE` | 自动查找 | Loomy.exe 路径（设了就只用它） |
| `LOOMY_NATIVE_MODULE` | 客户端 resources 下 | `loomy-native.node` 路径 |
| `LOOMY_POINTS_BASE_URL` | `https://loomyad.xunfei.cn` | 模型/积分网关 |
| `LOOMY_WORKSPACE_BASE_URL` | `https://loomy.xunfei.cn` | 工作区域名 |
| `LOOMY_XFYUN_BASE_URL` | `https://account.xfinfr.com` | 短信登录账号域（官方插件同款） |

---

## 实测脚本

```
node scripts/smoke.mjs            # 从本机客户端导入 → 模型请求 → 积分查询（消耗 1 积分）
node scripts/smoke.mjs --prompt "只回复 OK" --model deepseek-v4.1-flash-1214
```

## 测试

```
node --test tests/*.test.mjs
```

## 已知边界

- 只在 Windows 上可用（依赖进程内存扫描 + Loomy 的 Windows 安装）。
- **不要经过代理访问 Loomy**：插件加载时会把 `loomyad.xunfei.cn` / `loomy.xunfei.cn` / `account.xfinfr.com` 等域名追加到
  `NO_PROXY`/`no_proxy`。实测（2026-12-23）：同一个请求经代理出口（43.133.0.199）发往 loomyad 时，上游会把
  `deepseek-v4.1-flash-1214` 静默降级到纯文本模型（图片被忽略：prompt_tokens 62、答非所问），账号本身不被风控；
  直连（本地出口）正常识别图片（prompt_tokens 241、答对图中数字）。如果你的运行环境强制全局代理（不是按进程环境变量），
  需要手动给 Loomy 域名走直连。
- 画图（`/images/generations`）沿用官方插件的请求体透传并按客户端形状签名，但**未实测**（客户端画图流程未抓包验证）。
- Loomy 客户端升级后 `loomy-native.node` 的 `hasMark(appVersion)` 可能变化；插件按 `resources/loomy-build.json` 的版本号传入。
- 内存扫描只读、不写不注入；需要与 Loomy 同一 Windows 用户。
- 客户端导入/短信/手动粘贴账号的设备令牌从客户端内存取（缓存 2 分钟），客户端未打开/未完成设备校验时会返回 503；网页登录账号则走浏览器设备证据续期。
- **未验证**：隔离浏览器 + CDP 自动捕获回调的路径待一次真实登录验证（手动复制令牌的换取流程已实测）。
