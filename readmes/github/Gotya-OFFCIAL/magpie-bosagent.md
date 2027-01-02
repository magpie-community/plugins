# magpie-bosagent

[![npm](https://img.shields.io/npm/v/magpie-bosagent.svg)](https://www.npmjs.com/package/magpie-bosagent)
[![ci](https://github.com/Gotya-OFFCIAL/magpie-bosagent/actions/workflows/ci.yml/badge.svg)](https://github.com/Gotya-OFFCIAL/magpie-bosagent/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

在 **Magpie** 里同时登录 **BosAgent 国内版**（`bos-agent-api.bosagent.cn`）与 **BosAgent 海外版**（`bos-agent-api.bosagent.ai`）两个账号，不需要安装或运行 BosAgent 客户端，并支持每日自动签到。

> 非官方社区插件（unofficial），与 BosAgent 官方无关。GitHub：<https://github.com/Gotya-OFFCIAL/magpie-bosagent> ｜ npm：`magpie-bosagent` ｜ 在 Magpie「插件 → 发现」里搜 `bosagent` 即可找到。

一个插件包，提供两个 Magpie 供应商：

| Provider id | 版本 | API |
|---|---|---|
| `bosagent-cn` | BosAgent 国内版 | `https://bos-agent-api.bosagent.cn/official/v1` |
| `bosagent-global` | BosAgent 海外版 | `https://bos-agent-api.bosagent.ai/official/v1` |

两个版本各用一套独立凭据、独立账号槽位（`plugin-auth.json` 里的 `bosagent-cn` / `bosagent-global`），互不覆盖——所以 Magpie 可以**同时**持有国内外两个账号（这也是官方客户端做不到的：两个安装包同时只能装一个）。

## 能做什么

| 功能 | 说明 |
|---|---|
| 双账号同时在线 | 两个 provider 各自登录、各自计费，`magpie accounts` / `magpie quota` 里各占一行 |
| 聊天 | `/official/v1/chat/completions`（OpenAI 兼容，流式/非流式均可），模型实时读取 `/official/v1/models` |
| 额度卡片 | 积分余额、连签天数、5 小时 / 7 天请求点数窗口（`magpie quota` 可见） |
| 每日自动签到 | Magpie 的插件签到钩子 `auth.checkin`：每天（默认 09:00）逐账号 `POST /user/growth/checkin`，已签则返回 `done`，否则 `claimed` 并带回积分与连签天数（已实测领取成功，见下文） |
| 不装 BosAgent | 凭据存在 Magpie 自己的 `plugin-auth.json`，BosAgent 可卸载；请求由插件在本地用设备私钥实时签名 |

## 安装

当前直接从 GitHub 安装（仓库代码即产物，无需构建）：

```sh
cd G:/AI/Magpie
./magpie.com plugin add github:Gotya-OFFCIAL/magpie-bosagent
```

也可以在 Magpie 界面：**插件 → 发现 → 非官方插件 · GitHub**，搜 `bosagent` / `magpie-bosagent` 点安装（仓库已打 `magpie-plugin` topic，几分钟内会出现在列表里，署名 Gotya-OFFCIAL，并标注 magpie 不审阅）。

> npm 包名 `magpie-bosagent` 已准备好（`npm pack` 校验通过、CI 通过），但尚未发布到 npm；发布后可直接 `./magpie.com plugin add magpie-bosagent` 并从 npm 更新。本地开发时仍可用 `./magpie.com plugin add --yes "G:/AI/Agent/WorkBuddy Space/2026-12-31-22-22-19/magpie-plugin-bosagent"`。

装好后 `magpie plugin list` 里应出现：

```
github:Gotya-OFFCIAL/magpie-bosagent (magpie-bosagent 1.0.2)  on
  bosagent-cn (BosAgent 国内版, 6 models)  signed in as ...
  bosagent-global (BosAgent 海外版, 2 models)  signed in as ...
```

以后同步更新（重新拉取 GitHub 最新代码）：

```sh
./magpie.com plugin update
```

改了代码后的同步流程：`git commit && git push`，然后运行上面的更新（或重装一次：`./magpie.com plugin rm github:Gotya-OFFCIAL/magpie-bosagent && ./magpie.com plugin add github:Gotya-OFFCIAL/magpie-bosagent`）。

## 登录两个账号

每个 provider 都有几种登录方式，任选其一：

### 方式 0：网页扫码登录（1.1.0 新增，完全不用装 BosAgent）

不装桌面客户端，在浏览器里扫一次码直接拿到凭据。工具在 [`tools/web-login/`](tools/web-login/)（内含官方安装包里的
`bos_sdk.dll` / `bos_sdk_global.dll`，以 ctypes 无界面驱动官方 SDK，电脑侧授权由 SDK 签名完成）：

```powershell
cd <仓库>\tools\web-login
pip install qrcode pillow        # 首次
python server.py cn              # 国内版：http://127.0.0.1:13358/
python server.py global          # 海外版：http://127.0.0.1:13359/
```

浏览器显示二维码 + 6 位码 → 手机对应版本的 BosAgent App 扫码/输码并确认 → 电脑自动授权 →
凭据写入 `bosagent-creds-cn.json` / `bosagent-creds-global.json`，粘贴进下面的方式 2 即可。
两个版本各扫一次，两个账号就都进 Magpie 了。详细说明与协议流程见 [tools/web-login/README.md](tools/web-login/README.md)。

### 方式 1：从本机 BosAgent 导入（一键）

本机装过对应版本的 BosAgent 并登录过即可（不需要它正在运行）：

```powershell
cd G:\AI\Magpie
"1" | .\magpie.com plugin login bosagent-cn        # 从本机 BosAgent 国内版 导入
"1" | .\magpie.com plugin login bosagent-global    # 从本机 BosAgent 海外版 导入
```

它读取 `%APPDATA%\BosAgent-cn\host\bos-sdk\meta.db`（或 `BosAgent-global\...`）里的会话，校验一次后把凭据存进 Magpie。之后 BosAgent 可卸载/删掉，账号仍留在 Magpie。

可选环境变量 `BOSAGENT_SDK_DB_CN` / `BOSAGENT_SDK_DB_GLOBAL` 指定自定义 `meta.db` 路径。

### 方式 2：粘贴凭据 JSON（没装过 BosAgent 的机器 / 迁移到另一台电脑）

```powershell
.\magpie.com plugin login bosagent-global
# 选 2. 粘贴 BosAgent 海外版 凭据 JSON
# 粘贴：{"userId":"…","deviceId":"…","privateKeyPem":"-----BEGIN PRIVATE KEY-----\n…","pcBindingId":"…"}
```

凭据可以从另一台已登录的机器导出：

```powershell
cd G:\AI\Magpie\bun
.\bun.exe run "G:\AI\Agent\WorkBuddy Space\2026-12-31-22-22-19\magpie-plugin-bosagent\tools\export-creds.mjs" global
# cn 同理，或省略参数同时导出两个版本
```

### 登录后确认

```powershell
.\magpie.com plugin list
.\magpie.com accounts          # 或 --json
.\magpie.com quota
```

## 自动签到

**界面在哪**：Magpie → **供应商** → 点开 **BosAgent 国内版 / BosAgent 海外版** → 展开 **高级** → **签到** 分组：

- 第一行「BosAgent 国内版 · 每日自动签到」切到 **开启**（本机已开启）；同组还有「所有供应商的签到时间 09:00」「此供应商的签到时间（跟随所有供应商）」「参与『全部签到』」和 **立即签到**。
- 若打开供应商弹窗时「高级」里只有「路由 / 备用」而看不到「签到」：这是 Magpie 前端的显示缓存——插件签到栏的 DOM 要等设置页渲染或数据刷新之后才建立。**点一次右上角齿轮（设置）再关掉、点顶部刷新按钮，或重启 Magpie**，重新打开该供应商弹窗就会出现（海外版同理）。

后台开关在 `~/.config/magpie/settings.json` 的 `pluginCheckins`（本机已代为开启）：

   ```json
   "pluginCheckins": { "bosagent-cn": true, "bosagent-global": true }
   ```

2. 每天到 `checkinAt`（当前 `09:00`）时，Magpie 会对每个开启的账号调用插件的 `auth.checkin`：
   - 先 `GET /user/growth/overview`，今日已签（`state.checked_in_today` / `checkin_progress.today_checked`）→ `done`，`credit` 取 `expected_base_amount + expected_bonus_amount`（例：`+20` / `+100`），`streak` 取 `streak_days`；
   - 否则 `POST /user/growth/checkin` `{}` → `claimed`，返回 `credit`（`total_amount`）、`streak`（`streak_day`），并再读一次 overview 刷新积分；
   - 接口报“不符合条件” → `ineligible`；401/403 → `failed` 且 `signIn: "expired"`；网络错误 → `failed` 并带原因。
3. 签到以 **UTC 00:00** 换日（北京时间 08:00），接口 `POST /user/growth/checkin` 幂等（已签会返回当日既有记录）。`until` 返回下一个 UTC 零点，告诉 Magpie 什么时候再来。
   - 北京 00:00–08:00 之间触发时，服务端仍算“昨天”：插件会返回 `done`（不重复计账），等到 UTC 换日（08:00）后的那次调用才会真正 `claimed`。
   - 若 `POST` 返回的 `business_date` 还是昨天（恰好在换日瞬间调用），插件按 `done` 处理，不会把昨天的记录算成今天的领取。
4. 想立刻签到：Magpie 设置 → 用量/插件 里该账号的 **立即签到** 按钮（等价于调用同一个 `checkin` 钩子），或直接用附带的脚本：

   ```powershell
   cd G:\AI\Magpie\bun
   .\bun.exe run "G:\AI\Agent\WorkBuddy Space\2026-12-31-22-22-19\magpie-plugin-bosagent\tools\checkin.mjs"        # cn / global 都跑
   .\bun.exe run "G:\AI\Agent\WorkBuddy Space\2026-12-31-22-22-19\magpie-plugin-bosagent\tools\checkin.mjs" cn     # 只跑国内版
   ```

   输出形如 `bosagent-cn: {"outcome":"done","credit":20,"streak":1,"message":"今日已签到 +20 积分（连续第 1 天，当前积分 10619.03）","until":"2027-01-01T00:00:00.000Z"}`。

已实测（2026-12-31 UTC）：两账号签到奖励均已入账（国内 `+20` 积分、海外 `+100` 积分，`event.reason = "daily checkin"`），Magpie 日志记录 `plugin check-in: 18257777977 · 国内版: done` / `zhengfreeman@gmail.com · 海外版: done`，记录写在 `~/.config/magpie/plugin-checkin.json`。

## 在 Magpie 里用 BosAgent 模型

登录后模型会出现在 Magpie 的模型列表里：

- 国内版：`bosagent-cn/DeepSeek-V4.1-Flash`、`bosagent-cn/GLM-5.3-Flash`、`bosagent-cn/gpt-6-luna`、`bosagent-cn/gpt-6.2-astra`、`bosagent-cn/gpt-6.2-sol`、`bosagent-cn/gpt-6.3-astra`
- 海外版：`bosagent-global/DeepSeek-V4.1-Flash`、`bosagent-global/GLM-5.3-Flash`

模型列表每次登录后都会从 `/official/v1/models` 实时刷新（上限、倍率随账号实际返回更新）。各模型选项（2027-01-01 按官方 `/official/v1/models` 与真实聊天接口逐项核对）：

| 模型（两区相同） | 上下文 | 最大输出 | 推理档位（`reasoning_effort`） | 默认档位 | 图片输入 | 倍率 `multiplier` |
|---|---|---|---|---|---|---|
| DeepSeek-V4.1-Flash | 524,287 | 524,288 | low / high / xhigh / max | high | 支持 | 1× |
| GLM-5.3-Flash | 524,287 | 524,288 | low / medium / high | medium | 支持 | 1× |
| gpt-6-luna（仅国内） | 1,058,575 | 32,768 | low / medium / high / xhigh / max | high | 支持 | 1.71× |
| gpt-6.2-astra（仅国内） | 1,058,575 | 32,768 | low / medium / high / xhigh / max | high | 支持 | 51.23× |
| gpt-6.2-sol（仅国内） | 1,058,575 | 32,768 | **无**（非推理模型，传 `reasoning_effort` 返回 400 `INVALID_MODEL_PARAMETER`） | — | 支持 | 13.71× |
| gpt-6.3-astra（仅国内） | 1,058,575 | 32,768 | low / medium / high / xhigh / max | high | 支持 | 51.23× |

- 这些模型都是 `reasoning_required: true`，官方客户端同样不提供 `off`/`none` 档位；不要给它们传 `none` / `minimal` / `ultra`（实测均返回 400 `INVALID_MODEL_PARAMETER`）。
- 不传 `reasoning_effort` 时服务端按 `default_reasoning_effort` 处理（如 DeepSeek 仍会思考）。
- `/official/v1/models` 没有模态字段，图片输入是逐个用真实 `image_url` 请求验证的（8 个模型全部能把纯色图认成 “Red”；国内/海外版 GLM、国内 DeepSeek 及 gpt-6 全系已测）。
- 中国大陆区 `gpt-6.2-astra` / `gpt-6.3-astra` 偶发上游 `429 UPSTREAM_RATE_LIMITED`（官方上游限流，与插件无关）。
- `gpt-6.2-sol` 的 ID 与 models.dev 上的 OpenAI 推理模型同名，Magpie 会从 models.dev 给它补上 `low..max` 档位（`magpie model efforts` 里会注明 “the model's own from models.dev”）。插件在转发聊天请求时会按真实模型列表**剥离 `reasoning_effort`**（签名用的是剥离后的 body），所以即使 Magpie 给这个模型配了档位，请求也不会 400；想让界面也不显示档位可执行 `magpie model efforts bosagent-cn/gpt-6.2-sol off`。
- Magpie 的 provider 里只有**勾选（ticked）**的模型才会出现在模型列表和网关 `/v1/models` 里；若提示 “is not one of the models ticked …”，用 `magpie provider models bosagent-cn +GLM-5.3-Flash` 勾选（本机已把国内 6 个、海外 2 个全部勾上）。

## 工作原理

BosAgent 的接口没有传统 token，而是 **设备密钥签名**（`ecc_p256_v2`）：

1. 账号在 BosAgent 客户端登录时，本机生成一对 ECDSA **P-256** 设备密钥，私钥存在本地 `meta.db`（`auth_private_key`），公钥随账号登记。
2. 每个请求都带这些头：`x-auth-type: ecc_p256_v2`、`x-user-id`、`x-device-id`、`x-timestamp`、`x-sign`、`bos-nonce` 等。
3. `x-sign` = 用设备私钥对下面这段文本做 SHA-256 ECDSA 签名（`ieee-p1363` 原始 r‖s，base64url 无填充）：

   ```
   BOS-AUTH-V2
   <user_id>
   <device_id>
   <unix 秒>
   <METHOD>
   <path?query（query 参数按名、值排序）>
   <body 的 sha256 小写 hex；无 body 为 e3b0c442…b855>
   ```

   签名格式已用真实抓包逐条离线验签通过（49/49）。

4. 聊天 `POST /official/v1/chat/completions` 另需 `Idempotency-Key: <uuid>`，返回 OpenAI 兼容 JSON / SSE（含 `reasoning_content`）。
5. 签到 `POST /user/growth/checkin` 带 `{}` 即可（幂等：已签会返回当日既有记录），`GET /user/growth/overview` 给出 `state.checked_in_today`、`checkin_progress`（连签天/档位）与 `balance.windows`（5h/7d 窗口）。

插件把私钥只保存在本机 `%USERPROFILE%\.config\magpie\plugin-auth.json`（随 Magpie 的登录存储），不会上传到任何第三方；所有请求由插件在本地签名后直连官方 API。

## 文件

```
magpie-bosagent/
├─ package.json           # npm 包定义 + magpie 元数据（name / summary / icon）
├─ opencode.mjs           # OpenCode 1.x / Magpie 插件宿主加载的入口（只导出插件函数）
├─ index.mjs              # 全部实现：签名、登录、聊天 fetch、模型、额度、签到
├─ tools/export-creds.mjs # 从本机 BosAgent meta.db 导出凭据 JSON（迁移用）
├─ tools/checkin.mjs      # 用 Magpie 里已登录的账号立刻跑一次签到钩子
├─ test/signing.test.mjs  # 单元测试（npm test）
├─ .github/workflows/     # ci.yml（测试）、publish.yml（打 v* tag 发 npm + Release）
├─ CHANGELOG.md
├─ LICENSE                # MIT
└─ README.md
```

## 开发与发布

```sh
npm test             # node --test test/signing.test.mjs，14 个用例
npm pack --dry-run   # 查看将发布到 npm 的文件
```

发布流程（维护者）：改 `package.json` 版本号 + 补 `CHANGELOG.md` → 提交 → `git tag vX.Y.Z && git push origin main --tags` → GitHub Actions 的 `publish.yml` 校验 tag 与版本一致后 `npm publish --provenance` 并创建 Release。首次发布需要在 npmjs.com 为该仓库配置 Trusted Publisher（或给仓库加 `NPM_TOKEN` secret）。

## 已知限制

- **~~未实现"手机扫码绑定新账号"~~（1.1.0 起通过 tools/web-login 解决）**。BosAgent 桌面端的登录是 `/pc/binding/*` 扫码/6 位码绑定流程：手机 App 确认绑定请求后，还需要"电脑授权"（`/pc/binding/confirm`）——这一步 SDK 会用在建轮时生成的 pc_binding 密钥对签名，纯 HTTP 复现会得到 `400 Invalid request parameters`，所以插件本体保持纯 JS，扫码绑定由 [`tools/web-login/`](tools/web-login/) 内嵌官方 `bos_sdk.dll`（ctypes）完成：扫码 → 自动授权 → 导出凭据 JSON → 方式 2 粘贴。插件运行时（聊天/签到/额度）依旧不需要任何 DLL。
- 凭据与这台电脑的设备绑定（`deviceId` / `pcBindingId`），换机器需要重新导入或导出全部字段。
- 签到依赖账号处于“已绑定电脑且有效”状态；若官方解绑/封禁，接口返回 401，需重新登录导入。
- 签到日按 UTC（北京 08:00 换日），Magpie 的“今天”按本地日期，两者在北京 00:00–08:00 之间会错开：此时手动签到只会得到 `done`，真正的当日领取发生在 08:00 UTC 换日之后（每日 09:00 的自动签到不受影响）。
- 海外版 `DeepSeek-V4.1-Flash` 在测试时返回过 `202 pending`（`operation_id`，`/official/v1/operations/<id>` 一直 pending），属官方服务端排队/限流；国内版同模型正常，GLM 两区正常。
- 仅供管理你自己的账号使用；自动化签到与多账号同时在线可能与 BosAgent 用户协议存在冲突，风险自负。
