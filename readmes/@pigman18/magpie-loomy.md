# 讯飞 Loomy · magpie 供应商插件

把**讯飞 Loomy**的模型接进 [magpie](https://usemagpie.ai) 的供应商插件。不用粘贴 API key，用网页登录即可使用。

非官方插件，与讯飞公司无关。许可与第三方署名见 [LICENSE](./LICENSE)、[NOTICE.md](./NOTICE.md)。

> **不再需要安装 Loomy 桌面客户端。** 0.3.2 起由插件用纯 JS 复现 `loomy-native.node` 的 `traceparent` 签名 mark；`X-Loomy-Device-ID` 由插件自动生成并持久化；`X-Loomy-Device-Token` 也会持久化并自动续期。只有 `scripts/verify-mark-native.mjs` 做 native 对拍时才需要本机客户端。

## 在 magpie 里安装

<p>
  <a href="https://usemagpie.ai/p/@pigman18/magpie-loomy">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://usemagpie.ai/img/add-to-magpie-light.svg">
      <img src="https://usemagpie.ai/img/add-to-magpie.svg" alt="Add to magpie" width="176" height="40">
    </picture>
  </a>
</p>

点击上面的按钮会打开 magpie 的插件页并弹出 `@pigman18/magpie-loomy` 的详情，确认后点「安装」即可（链接本身不会自动安装）。

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 填入 npm 包名 `@pigman18/magpie-loomy`，或 GitHub 仓库地址 `https://github.com/pigman18/magpie-loomy`
3. 装好后到 **设置 → 供应商**，启用 **讯飞 Loomy**
4. 在该供应商下点 **添加账号**，选择 **网页登录（隔离浏览器，自动完成）**
5. 在模型列表里选一个 `loomy/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add @pigman18/magpie-loomy
magpie plugin login loomy
magpie provider on loomy
```

如果是从本机源码安装，也可以在 magpie 里选择本地目录或填本地路径；更新后重新执行一次 `magpie plugin add` 覆盖即可。

### 登录方式

| 登录方式 | 说明 |
|---|---|
| **网页登录（隔离浏览器，自动完成）** | 插件自己起一次性隔离 Chromium（temp profile，不碰日常浏览器 Cookie），打开 `https://loomy.xunfei.cn/auth/desktop/authorize?request_id=…`；支持微信扫码或手机验证码登录；页面自动完成腾讯 TDID 设备证据后，插件通过 CDP 捕获 `loomy-desktop://auth/callback?code=…&state=…&request_id=…` 回调，自动换取网站会话 `loomy_web_session`、设备令牌 `X-Loomy-Device-Token` 与 model session |

- 网页登录与设备证据续期需要本机有 Chromium 内核浏览器（Chrome / Edge / 360 / QQ 浏览器等，Windows 优先找 Edge / Chrome）。
- 网站会话存在本机 `plugin-auth.json` 的账号 metadata 里（等同账号会话，注意保管）。
- 设备令牌约 28 分钟过期；插件把它持久化到 `~/.config/magpie/loomy-device-token.json`，并提前续期。
- 短信验证码登录入口已移除（可在网页登录页里使用手机验证码）。
- 同一时间只用一个账号（`maxAccounts: 1`），并发 2。

## 提供的模型

模型列表里以 `loomy/` 开头，请求里的 `model` 是模型 id：

- `deepseek-v4.1-flash-1214` — DeepSeek V4.1 Flash 1214（默认）
- `spark-x2.6` — Spark X2.6
- `Hy4-Flash` — Hy4 Flash
- `GLM-5.3-Flash` — GLM 5.3 Flash
- `qwen3.8-flash` — Qwen 3.8 Flash
- `auto` — 显示为「自动」，服务端按任务动态路由
- `doubao-seedream-5.5` / `doubao-seedream-5-lite` / `Hy-Image-3.5-preview` — 图片输出模型
- `seedance-2-0-fast` / `seedance-2-0` / `seedance-2-5` — 视频输出模型

> [!IMPORTANT]
> **模型目录与能力**
>
> - 未登录时使用静态模型表（2026-12-23 实测 Loomy 2.0.2 客户端目录）；登录后 `provider.models` 会从 `GET /api/v1/models` 拉实时目录覆盖/补齐。
> - `auto` 没有固定模型，实际落点由服务端动态路由。
> - 实际可用模型与能力以登录后的实时目录为准。

### 图片输入

- 对话模型中原生支持图片输入：`deepseek-v4.1-flash-1214`、`Hy4-Flash`、`GLM-5.3-Flash`、`qwen3.8-flash`、`auto`；图像/视频模型按其多模态定义使用。
- `spark-x2.6` 静态表未声明图片输入。
- 插件只做图片输入格式归一，不自动调用其他视觉模型做桥接。
- **不要经过代理访问 Loomy**：插件加载时会把 `loomyad.xunfei.cn` / `loomy.xunfei.cn` / `account.xfinfr.com` 等域名追加到 `NO_PROXY` / `no_proxy`。实测（2026-12-23）：同一请求经代理出口发往 `loomyad` 时，上游会把 `deepseek-v4.1-flash-1214` 静默降级到纯文本模型（图片被忽略：`prompt_tokens` 62、答非所问），账号本身不被风控；直连正常识别图片（`prompt_tokens` 241、答对图中数字）。如果运行环境强制全局代理（不是按进程环境变量），需要手动给 Loomy 域名走直连。

## 请求签名与设备令牌

- **纯 JS mark**：`src/loomy/mark-algo.mjs` 复现 `loomy-native.node` 的 `mark(minute, method, path, digest, b, sessionHash)`（2026-12-29 反汇编 `loomy-native.node` 2.0.2；与 native 随机向量 40/40 对拍一致，实发请求 200）。
- **设备号**：`X-Loomy-Device-ID` 由插件生成 `desktop-<uuid>` 并持久化到 `~/.config/magpie/loomy-device-id`；首次若存在旧 `~/.loomy/device-id` 则沿用（可用 `LOOMY_DEVICE_ID` 覆盖）。
- **设备令牌**：`X-Loomy-Device-Token` 持久化到 `~/.config/magpie/loomy-device-token.json`（按网站会话哈希分账号存储）。剩余不足 5 分钟时先用旧令牌发请求，同时在后台用网站会话 + 无头 Edge/Chrome 打开 `auth/desktop/device-evidence` 页面续期；只有剩余不足 30 秒或已过期才同步等待续期。
- **请求形状**：`X-Loomy-Client: loomy-desktop/2.0.2`、`X-Loomy-Kernel: pi/1.4.0`、`ChatId / TurnId / MsgId / X-Loomy-Request-Id`、`X-Loomy-Device-Token`、`X-Loomy-Risk-Authorized: true`、`traceparent = 00-<32hex>-<8hex 随机><8hex 纯 JS mark>-01`，并使用响应 `Date` 头校准分钟。
- 设备令牌缺失或续期失败时，模型请求返回 **503** 并提示重新网页登录。
- `src/loomy/client.mjs`、`memory.mjs`、`mark-helper.cjs` 仅保留作 native 基线对拍（`scripts/verify-mark-native.mjs`），运行时不再调用。

## 积分与每日签到

- **积分（usage）**：读取 `GET /api/workspace/auth/points-summary`（`Authorization: Bearer` + `token` 头，无需网站会话 Cookie）。返回 `permanent`（永久积分）与 `daily`（每日赠送积分）；未签到时显示「今日未签到（剩余/上限）」，已签到时按 `amount - daily` 计算已用。
- **每日签到（checkin）**：通过 magpie 的 `auth.checkin` 钩子：
  - 先读 `points-summary` 的 `dailyCheckIn`；
  - `status=available` 时调用 `POST /api/workspace/points/daily-check-in`，body `{"businessDate":"YYYY-MM-DD"}`；
  - 成功返回 `claimed`（带 `credit`），已签到返回 `done`；
  - 遇到人机验证（`FREE_REWARD_VERIFICATION_REQUIRED`）返回 `failed` 并提示到客户端或官网签到，不伪造成功；
  - 旧接口 `loomyad /api/v1/points/first-login` 已失效，插件不再调用。
- 在 magpie 的 **设置 → 用量 → 插件** 中开启该账号的签到后，magpie 会每天调用一次。额度查询与签到时也会顺带预热设备令牌（不阻塞钩子返回）。

## 常见问题

**需要安装 Loomy 客户端吗？**
不需要。运行时纯 JS，不再读取客户端安装目录或进程内存；只有 `scripts/verify-mark-native.mjs` 对拍需要本机客户端。网页登录和设备令牌续期需要本机有 Chromium 内核浏览器。

**为什么图片没有识别 / 模型被降级？**
检查是否走了代理。插件加载时会把 Loomy 域名加入 `NO_PROXY`；如果运行环境强制全局代理，需要手动给 Loomy 域名走直连。

**设备令牌过期 / 续期失败怎么办？**
插件会自动缓存并提前续期；令牌缺失或续期失败时请求返回 503，重新网页登录即可。

**登录时提示找不到浏览器？**
安装 Chrome / Edge 等 Chromium 内核浏览器后重试。

**每日签到失败 / 需要人机验证？**
遇到 `FREE_REWARD_VERIFICATION_REQUIRED` 需要到 Loomy 客户端或官网手动签到。

## 开发 / 测试

```bash
node --test tests/*.test.mjs
node scripts/smoke.mjs                       # 已登录账号 → 模型请求 → 积分查询（消耗 1 积分）
node scripts/smoke.mjs --prompt "只回复 OK" --model deepseek-v4.1-flash-1214
node scripts/token-timing.mjs                # 设备令牌冷/热耗时探针
node scripts/verify-mark-native.mjs [--count 16]  # 纯 JS mark 与本地 loomy-native.node 对拍
```

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `LOOMY_DEVICE_ID` | 自动生成 / 持久化 | 强制指定 `X-Loomy-Device-ID`（调试 / 测试用） |
| `LOOMY_DEVICE_ID_FILE` | `~/.config/magpie/loomy-device-id` | 设备号缓存文件路径 |
| `LOOMY_DEVICE_TOKEN_FILE` | `~/.config/magpie/loomy-device-token.json` | 设备令牌缓存文件路径 |
| `LOOMY_POINTS_BASE_URL` | `https://loomyad.xunfei.cn` | 模型 / 积分网关 |
| `LOOMY_WORKSPACE_BASE_URL` | `https://loomy.xunfei.cn` | 工作区域名 |
| `LOOMY_XFYUN_BASE_URL` | `https://account.xfinfr.com` | 账号域（官方插件同款） |
| `LOOMY_EXE` / `LOOMY_NATIVE_MODULE` | 自动查找 | 仅 `scripts/verify-mark-native.mjs` 对拍基线使用 |

## 参考源

| 来源 | 用在哪 |
|---|---|
| [@magpie-community/opencode-loomy-auth](https://github.com/magpie-community/plugins/tree/main/packages/loomy)（MIT） | 模型目录、积分/签到、请求体适配、错误映射与 README 结构参考 |
| [pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)（MIT） | 插件结构、隔离浏览器登录（`openIsolatedLogin`）、`auth.methods` 与 README 结构参考 |
| 其他第三方声明 | 见 [NOTICE.md](./NOTICE.md) |

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

## 已知边界

- 运行时是 Node/Bun 脚本；网页登录与设备证据续期需要本机有 Chromium 内核浏览器（Windows 优先找 Edge / Chrome）。
- 画图（`/images/generations`）沿用官方插件的请求体透传并按客户端形状签名，但**未实测**。
- 如果 Loomy 客户端更新了 `loomy-native.node` 的 mark 常量，`scripts/verify-mark-native.mjs` 会检查出不一致，需要重新提取。
- **未验证**：隔离浏览器 + CDP 自动捕获回调的路径待一次真实登录验证（`completeWebLogin` 的换取流程有单元测试覆盖）。
- 当前只支持单账号（`maxAccounts: 1`），并发 2。

## 许可

MIT。详见 [LICENSE](./LICENSE)。
