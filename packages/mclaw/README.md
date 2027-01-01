# MClaw（中国移动云）

把中国移动云 **MClaw**（移动云盘 App 内的智能体，`ai.yun.139.com`）作为一个 OpenAI 兼容供应商接进 [magpie](https://usemagpie.ai) 与 OpenCode：一次浏览器登录同时拿到 **chat**（llm 开放接口）、**模型**（账号实际可用清单与积分倍率）与**用量**（aitokens 池）。装好后所有 agent（Claude Code、Codex、openclaw 等）都能通过 magpie 用 `mclaw/<model>` 访问 MClaw 的模型，并享受 magpie 的用量统计与故障切换。

> 非官方插件，风险自负。本包与中国移动或 magpie 官方无隶属关系。接口协议 2026-11-04 从移动云盘 App 13.2.5 抓包逆向，平台未公开，随时可能变化或失效；本插件不绕过验证码、限流或任何平台限制。登录凭证只存 magpie 的 `plugin-auth.json`（600），插件目录不落任何凭证。

## 安装

```bash
magpie plugin add @magpie-community/opencode-mclaw-auth
magpie plugin login mclaw
```

（从源码跑：`git clone https://github.com/joey-41/opencode-mclaw-auth.git MClaw && magpie plugin add ./MClaw`）

## 登录

**登录前提**：浏览器登录由插件自己启动一个**有界面的 Chromium 内核浏览器窗口**（CDP `--remote-debugging-pipe` 驱动，收登录态），所以要求：

- 本机安装了 **Google Chrome / Microsoft Edge / Chromium / Brave / Thorium** 之一（macOS 上 Safari 不行：它不支持插件用的独立 `--user-data-dir` profile，也没有 CDP）；使用 `MCLAW_BROWSER_CDP` 时改用远端 Chromium，不需要本机浏览器；
- magpie 运行在**有图形界面的本地会话**里。远程服务器、SSH、容器、纯 headless 环境弹不出窗口——Linux 上未设置 `DISPLAY` / `WAYLAND_DISPLAY` 时插件会在选登录方式时直接报明原因。使用 `MCLAW_BROWSER_CDP` 时登录发生在远端，不受本机图形界面限制。

浏览器装在非标准位置（或上述自动探测没找到）时，用 `MCLAW_CHROME_PATH` 指定可执行文件或所在目录，例如 macOS：

```bash
MCLAW_CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" magpie plugin login mclaw
```

`MCLAW_CHROME_PATH` 会先校验存在/可执行，路径写错会明确报「指向的浏览器不存在或不可执行」，不会混成「找不到 Chrome」。Windows 上还会先看系统默认浏览器（便携版 Chrome++ 也行），并为 Chrome++ 补上 `--portable`，避免它重启浏览器后丢掉调试连接。**没有可用的浏览器或没有图形界面时，无法完成本机浏览器登录**；容器或远程部署可改用下文的 `MCLAW_BROWSER_CDP`。

### 远端 Chromium（`MCLAW_BROWSER_CDP`）

把 `MCLAW_BROWSER_CDP` 设为已开启远程调试的 Chromium 地址（`http://host:9222`、`https://…`、`ws://…` 或 `wss://…`，不能内嵌用户名密码），新登录就改在远端浏览器里完成：

```bash
MCLAW_BROWSER_CDP=http://127.0.0.1:9222 magpie plugin login mclaw
```

- 登录标签页开在该浏览器里的**本账号独占 BrowserContext**，默认上下文不读也不写；不启动本机浏览器，不需要本机图形界面，也不在本机创建 profile。账号的 `metadata` 只记上下文 id 与掩码手机号，登录票仍在宿主 auth 的 `access`，chat key 按需向服务端换取。
- 远端 Chromium 重启后，浏览器上下文会消失。续期用该账号已保存的登录票重建上下文；只有新票的手机号与保存的票、账号登记的手机号都一致，并且服务端 `apikey/get` 确认票据有效后，才把新上下文 id 写回账号。身份或服务端校验失败时丢弃本次新建的上下文并保留旧账号数据，其他账号的上下文不受影响。
- CDP 账号始终绑定 CDP：撤掉 `MCLAW_BROWSER_CDP` 后它不会回退到本机 profile，需要恢复原地址或重新登录。未设置该变量的账号仍走原有的本机浏览器登录与续期。
- CDP 端口等同于浏览器控制权，只应监听回环地址或经 SSH 隧道访问，不要暴露到公网。

---

浏览器登录，一次登录凭证全自动，**没有要填的账号输入**：选「浏览器登录」→ 若本机装了 **2 个及以上** Chromium 内核浏览器且未设 `MCLAW_CHROME_PATH`，会先弹一个「**用哪个浏览器打开登录窗口？**」选择框（第一项「自动选择」用默认配置与浏览器自动检测，其余列出本机可执行的 Chrome / Edge / Chromium / Brave / Thorium；选中的具体浏览器记进账号 metadata，之后的续期沿用它，不设则照旧自动探测）→ 插件弹出一个**专用浏览器窗口**（每次登录一个全新 profile，不影响日常浏览器）→ 在窗口里登录移动云 `yun.139.com`（网页支持验证码、密码、扫码等多种方式，任选）→ 插件自动收走 `authorization` Cookie（= `pc:` 票，30 天期），其余全自动：llm chat key（`na-…`）与模型倍率表自动取回，openclawId 与账号实际模型清单自动发现，vip 会话由换票链自动维持（`toSourceId 001005`，与 App vip 会员中心同渠道；进程内复用，24h 期，失败 30 分钟冷却），用量窗口（含「重置于」与逐条明细）自动接上；账号显示名 = 掩码手机号（票里解出）。**票到期前 3 天自动续期**：headless 复开该账号自己的 profile（目录存在账号 metadata 里，多账号互不串票，续期时会校验收割到的票属于本账号），网页会话自己刷新后重新收割，票换了顺手刷新 key。取消登录、登录失败或超时都会立即关掉 Chrome 并清掉当次的 profile 目录。已知限制：**重新登录同一账号会生成一个新 profile，旧目录会留在** `mclaw-browser-profiles/` 下（内含不再被任何账号引用的历史登录态，可手动删除）。

### External Chromium

Set `MCLAW_BROWSER_CDP=http://127.0.0.1:9222` in the host environment. Use a dedicated browser with a loopback port or SSH tunnel. The plugin opens a separate context for each account and leaves the default profile alone. It stores the ticket in `access` and fetches the chat key on demand.

After a restart, renewal restores the saved ticket before opening the cloud page. The full phone number must match the saved ticket and `apikey/get` must accept the session. A failed replacement is discarded. Removing the setting never sends a CDP account to a local browser. Existing local accounts retain their own profiles.

## 模型

登录后模型目录与倍率**自动发现**（agent/list + config/get），无需硬编码 ID；下表是未登录时的静态目录。

| 模型 ID（`mclaw/…`） | 名称 | 倍率 | 备注 |
|---|---|---|---|
| `blian_qwen38_flash` | Qwen3.8-Flash | 0.18 | 推理；并行工具调用实测 8/8 |
| `blian_qwen38_max` | Qwen3.8-Max | 1.5 | 推理 |
| `huoshan_glm_5_3` | GLM-5.3 | 3.5 | 推理 |
| `moma_glm_5_2` | GLM-5.2 | 8.9 | 推理；登录后以账号实际目录为准 |
| `blian_qwen37_plus` | Qwen3.7-Plus | 1.5 | 推理 |
| `blian_qwen36_plus` | Qwen3.6-Plus | 1.0 | |
| `blian_qwen35_plus` | Qwen3.5-Plus | 0.6 | 多模态 |
| `blian_deepseek_v4_pro` | DeepSeek-V4-Pro | 2.5 | 推理 |
| `vlm_huoshan_2_0_lite_thinking_vision` | Seed-2.0-Lite | 1.0 | 推理+视觉 |
| `vlm_huoshan_2_0_mini_thinking_vision` | Seed-2.0-Mini | 0.3 | 推理+视觉 |
| `huoshan_deepseek_v4_1_flash` | DeepSeek-V4.1-Flash | 未知 | 计费表未列出 |

`rate` 是 App 的 tokenRatio 计费倍率（如 flash 0.18×），不是美元价格。Qwen、DeepSeek 和 GLM-5.3 的上下文参考贡献者在 MClaw 的实测结果（约 984K–1.05M）。GLM-5.2 的 1M 和 Seed-2.0 的 262,144 是参考值，尚无 MClaw 精确上限。目录以外的模型默认 200K，输出预算为 32K，实际能提交的输入以上游判定为准。

## 用量

aitokens 池窗口：总量、已用、剩余与「重置于」。重置于来自消耗明细里的权威 `endTime`（当前周期终点）；vip 会话由插件自动维持（SSO 换票链，`toSourceId 001005`），没有可用会话时不显示重置时间——上游不给周期起止，插件不用别的账号的周期猜。上游报「无效的ApiKey」时插件转成明确的登录失效（401），重新登录即可。

额度耗尽时，上游可能返回 HTTP 200 的 SSE 而不是 HTTP 错误。0.5.6 起，插件将明确的耗尽状态或错误信封转成 `502 quota_exhausted`，保留登录态，供宿主故障切换使用。普通回答里提到“额度已用尽”不会触发切换。检查仅覆盖回答开始前的前 64 KiB / 16 个 SSE 事件；正文、推理或工具调用开始后继续原样透传，不能再改变 HTTP 状态。

## Options

```bash
magpie plugin options mclaw '{"base": "https://ai.yun.139.com/api/llm/102001"}'
```

环境变量（浏览器登录相关）：`MCLAW_CHROME_PATH`（Chrome / Edge / Chromium / Brave / Thorium 可执行文件或所在目录，默认按平台探测；设置后会校验存在/可执行）、`MCLAW_BROWSER_PROFILE`（登录 profile 目录的根，每个账号用其下的独立子目录，默认 `~/.config/magpie/mclaw-browser-profiles/`）、`MCLAW_BROWSER_CDP`（远端 Chromium 的 CDP 地址；设置后新登录与 CDP 账号续期都走远端隔离上下文）。登录前提见上文「登录」。

## 许可证

MIT
