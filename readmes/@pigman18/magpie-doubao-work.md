# 豆包工作 Doubao Work · magpie 供应商插件

豆包工作（Doubao Work）的 magpie / OpenCode 供应商插件，纯 HTTP 实现 DoubaoWork 2.42.x 客户端抓包协议。

- 请求参数/头/Cookie 形状对照 2026-12-24 DoubaoWork 2.42.9 抓包
- `/chat/completion` 自动生成 `msToken` 与 `a_bogus` 签名（纯 JS 实现，无外部依赖，不启动客户端）
- 实时模型目录：`/alice/slot/mode_model/menu`（上下文窗口取 `context_length_config.option_list` 最大档，如 1m，并在请求 `model_config.memory_profile_key` 传该 key）
- OpenAI 兼容 `/v1/chat/completions`：流式、`tool_calls`（提示词传输，由调用方执行工具）、`reasoning_content`、图片输入（prepare_upload → ApplyImageUpload → TOS → CommitImageUpload）
- 额度与每日签到状态：`quota/summary`、`campaign/v3/detail`
- 默认请求结束删除服务端会话，不在豆包客户端侧边栏留下记录
- 豆包域名自动加入 `NO_PROXY`，避免 magpie 宿主代理出口 IP 与登录不一致
- 插件图标与本机豆包工作客户端一致（取自 `%LOCALAPPDATA%\DoubaoWork\Application\icon.ico` 的 256×256 PNG 条目，源文件 `assets/icon.png`）

## 在 magpie 里安装

<p>
  <a href="https://usemagpie.ai/p/@pigman18/magpie-doubao-work">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://usemagpie.ai/img/add-to-magpie-light.svg">
      <img src="https://usemagpie.ai/img/add-to-magpie.svg" alt="Add to magpie" width="176" height="40">
    </picture>
  </a>
</p>

点击上面的按钮会打开 magpie 的插件页并弹出 `@pigman18/magpie-doubao-work` 的详情，确认后点「安装」即可（链接本身不会自动安装）。

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 填入 npm 包名 `@pigman18/magpie-doubao-work`，或 GitHub 仓库地址 `https://github.com/pigman18/magpie-doubao-work`
3. 装好后到 **设置 → 供应商**，启用 **豆包工作 Doubao Work**
4. 在该供应商下点 **添加账号**，用手机验证码登录或粘贴豆包 Cookie
5. 在模型列表里选一个 `doubao/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add @pigman18/magpie-doubao-work
magpie plugin login doubao
magpie provider on doubao
```

如果是从本机源码安装，也可以在 magpie 里选择本地目录或填本地路径；更新后重新执行一次 `magpie plugin add` 覆盖即可。

```sh
magpie plugin add "/path/to/magpie-doubao-work"
```

## 登录

- **手机验证码登录（短信）**：插件纯 HTTP 调 `/passport/web/send_code/` 与 `/passport/web/sms_login/`，自动带 ttwid / passport_csrf_token / odin_tt Cookie 与 a_bogus 签名，支持多子账号二次提交，请求带 passport SDK 的 sign/qs/x-tt-passport-aid-sign 签名；登录成功后用 ES256 DPoP 调 `/passport/anonymity_user/biz_auth/` 补齐 `user_token` Cookie。
- **粘贴豆包 Cookie**：浏览器登录 doubao.com 后复制 Cookie（需包含 `sessionid` 或 `sessionid_ss`）。

## 本机客户端调用脚本（CDP，2026-12-31 实测）

豆包工作客户端没有 ACP 入口，但自带 Chromium，可以带 `--remote-debugging-port=9333 --remote-allow-origins=*` 启动后用 CDP 驱动（思路同 magpie-marvis 的 `marvis-client-run.mjs`）：

| 脚本 | 作用 |
| --- | --- |
| `scripts/doubao-client-run.mjs` | 驱动客户端：点「新工作任务」→ 输入 → 回车 → 监听 `/chat/completion`（SSE）取回复，DOM 兜底；`--capture` 时起 mitmdump 并重启客户端走代理 |
| `scripts/start-doubao-proxy.ps1` | 停旧进程，用 CDP 端口（`-Normal` 无代理 / 缺省带 `--proxy-server`）重启 DoubaoWork.exe |
| `scripts/doubao-capture-addon.py` | mitmdump addon：只记 `*.doubao.com`，SSE 边收边转同时缓存（不 stream 会断流） |
| `scripts/doubao-capture-parse.mjs` | 解析 `_doubao_capture/requests.jsonl`：接口清单、`/chat/completion` 的 SSE 事件 / block_type / 回复 |
| `scripts/verify-chat.mjs` | 直调插件模块发一条聊天，并抓上游 `/chat/completion` 的 `option.model_config`（验证模型选择与 `memory_profile_key` 档位；`--key` / `--system` / `--tools` / `--verbose`） |

```sh
node scripts/doubao-client-run.mjs "请只回复 pong"
node scripts/doubao-client-run.mjs --capture "帮我看一下剪映客户端的安装状态"
node scripts/doubao-capture-parse.mjs --chat --last 1
```

实测要点（代码见 `src/doubao/blocks.mjs`、`src/doubao/tool-local.mjs`）：

- **SSE 必须边收边转**：mitmproxy 默认把 SSE 缓冲到结束才转发，实测客户端 15s 收不到数据就 `CANCEL` 重试（抓包实测 20 次 / 4 分钟，后期稳定 15s 一次，任务卡死）；addon 在 `responseheaders` 里设 `flow.response.stream` 回调后正常。
- **`/chat/completion` 可能被客户端 `ERR_ABORTED`**：任务改走 `/alice/office/tool_local/*` 本机 Agent 命令通道（`msg/ack` 拿命令/工具调用 → 本地执行 → `upload_command_result` / `upload_tool_call_result(_v2)` 回传 → `msg/complete`）。任务完成信号是 `msg/ack` 里的 `body.agent_finished`（command 6004，status 2）。
- **SSE block_type**：10000 正文、10019 `file_operation_block`（工具/文件操作，写文件带 diff）、10040 思考标题、10091 耗时块；10019 以 `file_operation` 事件输出并拼成 `[summary]` + ```diff 文本块。
- **SSE 结束判定**：`SSE_REPLY_END` 的 end_type 1/2 几秒内到；3 在插件没有 tool_local msg/ack 循环时要等 ~59s 才来（拖过 magpie 60s 超时）——所以以 end_type 2 为准结束。
- `_doubao_capture/` 里的抓包含 Cookie / 设备号 / 账号信息，只留本地，已加 `.gitignore`。

## 请求参数来源（2026-12-31 实测 DoubaoWork 2.43.7）

`src/doubao/client-env.mjs` 离线读客户端文件，读不到的用接口响应或本地生成：

| 参数 | 来源 |
| --- | --- |
| `device_id` / `tea_uuid` / `fp` | `%LOCALAPPDATA%\DoubaoWork\User Data\Local State` → `aha.device.device_id`（如 3542006272126288） |
| `iid`（账号/菜单等接口） | 同上 → `aha.device.install_id`（如 3542006272130384） |
| `pc_version` / `doubao_pc_version` / UA 版本 | `Application\app\manifest.json` → `version`（2.43.7） |
| `chromium_version` | `Application\app\<版本>.manifest` 文件名（147.0.7727.149.manifest） |
| `tz_name` | 系统时区（`Intl.DateTimeFormat().resolvedOptions().timeZone`） |
| `web_id` / `ttwid` / `bot_id` / `region` / `sys_region` / `campaign_group` | `/alice/user/launch` 响应（`config.web_id`、`config.ttwid`、`assistant_bot_id`、`country`、`ug_campaign_info`） |
| `msToken` / `a_bogus` / `web_tab_id` / `x-flow-trace` | 本地生成（`abogus.mjs` 签名 / `randomUUID` / 随机 hex） |
| `aid` `real_aid` `channel` `pkg_type` `version_code` `runtime_version` `client_platform` `samantha_web` 等 | 常量，客户端 JS 里也是写死的（20800 / 3.52.1 / release_version / win / pc_client …） |

> 注：客户端 `/chat/completion` URL 里的 `web_id` 来自它 Local Storage 的 tea 缓存（`__tea_cache_tokens_1044603`，如 7708362211920823843），与 launch 返回的 `config.web_id`（7708362829824476710）不同；插件用 launch 的 `web_id`，实测可正常调用。

设备号实测（2026-12-31 ~ 2027-01-01）：

- `device_register` 的 `device_id` 由机器指纹决定（请求里的 `pc_uuid` / `pc_serial` 来自机器硬件，不是 Local State）：同一指纹带 `device_id=0` 注册仍返回原 device_id `3542006272126288`；换成随机新指纹才签发新 device_id `542486137686844`（`new_user:1`）。
- 新 device_id 调 `/chat/completion` 返回 SSE `STREAM_ERROR` 710022004 `semantic_reasoning`（插件侧和客户端侧都测过：客户端把 Local State 的 `device_id` 改成 0 后，请求带 `device_id=0&fp=verify_0`，同样 429）。
- 用 frida 在内存里改客户端设备指纹（`scripts/frida-device-fingerprint.py`：hook `deviceregister_shared.dll` +0xb500 的注册 JSON 与 +0x1fcdc 的 URL 拼接）：客户端注册拿到新 device_id `261011201090475`（`new_user:1`）并写回 Local State；客户端用这个新设备发消息（`device_id` / `tea_uuid` / `fp` 均为新号）同样回 SSE 710022004 `semantic_reasoning`。→ 新设备被拒是服务端策略，不是插件请求的问题。
- 只改注册 body 不改 URL 的 `pc_uuid`/`pc_serial` 时服务端回 `device_id=0` / `install_id=0`。
- 触发 710022004 后客户端会在聊天 webview 内加载字节验证中心页面：`https://rmc.bytedance.com/verifycenter/captcha/v2` → `lf-rc1.yhgfb-cn-static.com/.../rmc-captcha/1.0.0.1152/index.html`（2027-01-01 00:13:47 日志实测），即错误提示说的「完成验证」。
- 2027-01-01 实测：新设备 `261011201090475` 被 710022004 拦下后，在客户端里完成验证（`verify.zijieapi.com` `/captcha/get` mode `semantic_reasoning` → `/captcha/verify` 返回 `{"code":200,"message":"验证通过"}`），之后同一新设备发消息成功（正常 SSE 回复，`device_id` 仍是新号；客户端还自动重发了之前失败的那条）。验证 iframe 的 URL 带 `fp=verify_261011201090475`；验证前后 cookie 没有新增字段。
- 验证通过后，不带客户端、直接用插件（`DoubaoSession` 传 `deviceId=261011201090475` / `installId=261011201094571`）调 chat 也成功返回 `pong`（200，2 次成功；首次 60s 超时后重试成功）——新设备过完一次验证，插件就能直接用它。
- 新设备注册后 `/alice/dispatch/all_devices_v2` 的设备列表里已出现该 `device_id` 且 `authorized:true`，所以「设备授权」不是被拒的原因。
- `device_register` 之后客户端还调 `api-normal.doubao.com/service/2/app_alert_check/`（dll 的 device_active）：原设备返回 `data.is_activated=1`，新设备返回无 `data`（含义未确认）。

## 设备注册流程（插件可自动走的步骤）

`src/doubao/device-register.mjs` 纯 JS 复刻了 `deviceregister_shared.dll` 的注册封装（KDF + AES-128-CBC + gzip，测试见 `tests/device-register.test.mjs`）：

1. `newFingerprint()` 生成设备指纹（`pc_uuid` / `pc_serial` / `mc`）。
2. `registerDevice({ fingerprint })`（或 `session.registerNewDevice()`）POST `device_register` → `{ deviceId, installId, deviceToken, newUser }`；`bindingFromSession()` 会带上 `deviceId` / `installId`。
   binding 和客户端都没有 `device_id` 时 `session.ready()` 会自动走这一步；短信登录（`sendSmsCode`）也先 `device_register` 拿签发的 `deviceId`/`installId` 再发验证码；请求结束后 loader 用 `client.auth.set`（OpenCode 插件接口）把新 `deviceId` / `installId` 回写 magpie 的 `plugin-auth.json`（`saveDeviceToAuth`）。
3. 用这个 `deviceId` 正常发 `/chat/completion`。
4. 新设备第一次会被 `710022004 semantic_reasoning` 拦下 → 错误信息已提示：在豆包工作客户端里发一条消息，按弹出的验证中心完成验证（唯一人工步骤）。
5. 验证通过后同一 `deviceId` 直接重试即可（无需重新注册），插件可脱离客户端继续用这个设备。

## 本地 magpie 实测（2027-01-02）

前提：插件以本地路径安装（`magpie plugin list` → `C:\code\magpie-doubao-work` on），provider `doubao`，账号 `豪猪不是猪 · 短信登录`，deviceId `1703570475092523`。

- 模型目录：magpie 网关 `/v1/models` 与 `plugin-providers.json` 里 `doubao/*` 共 23 个模型（静态表 22 个 + 实时菜单里的 `auto_tier_auto`）；其中 12 个带 1m 选项的模型 `context_length = 1000000`，其余为 300000 / 256000。
- `magpie provider test doubao` → `✓ chat 4113 ms · person-qwen3-8-flash`。
- 经 magpie 网关（`POST http://127.0.0.1:3425/v1/chat/completions`，`model: doubao/person-deepseek-v4-1-flash-261017`）连发 4 次「请只回复 pong」，4 次都返回 `pong`（插件日志 `流式完成 ... model=person-deepseek-v4-1-flash-261017 耗时 25~31 秒`）。
- `node scripts/verify-chat.mjs` 直调插件抓到上游请求 `model_config = {"model_item_key":"person-deepseek-v4-1-flash-261017","model_extra_params":{"memory_profile":"300k_230","total_window_size":"300000"},"memory_profile_key":"1m","reasoning_effort":5}`，返回过 `200 pong`。
- 实测中观察到的两个现象（不是插件参数错误）：
  - `710022004 semantic_reasoning` 间歇性出现：同一账号 / 设备直调偶发 429，经网关调用 4 次均成功；magpie 日志（2027-01-01）同样 429 与成功交替。
  - DeepSeek V4.1 Flash 首 token 慢（25~64 秒）：直调有两次在插件 60 秒连接超时内没等到响应头（502），经网关调用未触发。
- 未验证：真正超过 30 万 token 的长上下文请求没有发过（只验证了模型目录、请求参数 `memory_profile_key=1m` 和短消息返回）。

## 测试

```sh
node --test tests/*.test.mjs
node scripts/check.mjs
```

## 发布

参考 magpie-marvis 的发布配置：

- **版本发布**：GitHub Actions 手动触发 `.github/workflows/release.yml`（Actions → Release → Run workflow，选 patch / minor / major）——跑测试与 `scripts/check.mjs` → bump `package.json` 版本并补 `CHANGELOG.md` → 提交推送 → 打 tag → 创建 GitHub Release → `npm publish --provenance --access public`（需要仓库 secret `NPM_TOKEN`）。
- **push / PR**：`.github/workflows/test.yml` 自动跑 `node --test` 与 `node scripts/check.mjs`。
- **npm 包名**：`@pigman18/magpie-doubao-work`（`npm run publish:npm` 本地发布，需先 `npm login`）。
- **magpie 插件市场索引**：仓库打上 GitHub topic `magpie-plugin` 后，magpie 会读取仓库 `package.json` 的 `name`，向 npm 查同名包并核对 `repository`，在插件页「Unofficial, on GitHub」里列出。
