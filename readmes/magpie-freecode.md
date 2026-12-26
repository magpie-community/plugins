# magpie-freecode

**FreeCode**（freecode.sh 桌面端）托管的免费模型，接入 [magpie](https://usemagpie.ai) / OpenCode 的供应商插件。进程内直连上游 Anthropic Messages 协议——不需要本地网关、不需要 Go 二进制、没有任何运行时依赖。

> Unofficial 社区插件，与 freecode.sh 官方无关。协议层移植自 [2951461586/FreeCode2API](https://github.com/2951461586/FreeCode2API) 的 magpie-plugin 参考实现（MIT，见 NOTICE），机器指纹与上游 Go 网关逐字节对齐。

## 能力

| 能力 | 说明 |
| --- | --- |
| 登录 | ① 设备码登录（浏览器确认一次）；② 粘贴桌面端明文凭据（`fcv3:` 记录，Windows 加密凭据不支持） |
| 认证 | OAuth device flow + **DPoP 自证**（RFC 9449，ES256/P-256，WebCrypto 原生）+ 机器指纹（只认 strong） |
| 设备身份 | 每账号独立设备盐 → 派生独立指纹/安装号（上游按设备限流，多账号不会被同一个桶限死） |
| 自愈 | 401 自动刷新重试（refresh token 一次性轮换、按账号加锁）；403 `device_verification_required` 自动登记设备重试 |
| 模型 | 实时目录 `/api/workspace/funded-models`，兜底 `free`（DeepSeek 4.1 Flash）/ `gemini-neon` / `muse-ember` / `gpt-astra` / `ergo` |
| 额度 | usage 卡片（今日窗口）+ 每日模型凭证签到（`auth.checkin`，ergo 等需要） |
| 会话亲和 | 同一会话固定上游 conversation id（吃前缀缓存，每条新会话上游多计 ~700 token） |
| 协议 | 上游是 Anthropic Messages，magpie 原生翻译，Claude Code / Codex / Gemini CLI / OpenCode 都能用 |

## 安装

```bash
magpie plugin add magpie-freecode          # npm（发布后）
magpie plugin add github:aqiu817/magpie-freecode   # 或 GitHub
magpie plugin add ./magpie-freecode        # 或本地文件夹
```

app 内：Plugins → Add a plugin。

## 登录

```bash
magpie plugin login freecode
```

选「设备码登录」：浏览器会打开 freecode.sh 的确认页（代码已带在链接里），确认后插件自动完成兑换。也可以在 app 登录列表里选「粘贴桌面端凭据」，把桌面端 `%LOCALAPPDATA%\freecode\session.json` 里的明文 `fcv3:` 记录整段贴进来。

同一账号在桌面端和插件各自登记一条设备记录，互不影响。

## 验证

```bash
magpie provider test freecode    # 端到端打一次上游
magpie quota                     # 看额度卡片
```

## 上游 409 `client_update_required` 怎么办

上游强更客户端版本时（free-pi 同款门），在插件 options 里免改码覆盖：

```json
{ "freecode": { "options": { "clientVersion": "0.1.0-rc.2038" } } }
```

版本号来源：桌面端最新版的 `resources/app/package.json`（rc 渠道看 `releases.freecode.sh/native/desktop/channels/rc.json`）。

## 已知边界

- **Windows 桌面端凭据已加密**（DPAPI/safeStorage，`protectedSessionToken` 非空）：粘贴路线解不开，请用设备码登录；非 Windows 或旧版明文记录可以贴。
- 指纹探测读不到 MachineGuid 时 quality 退化 `medium`，推理会被 403 拒——正常 Windows 都有，Linux 容器注意 `/etc/machine-id`。
- 客户端版本是常量 `lib/constants.mjs` 的 `CLIENT_VERSION`，上游发新版后需要跟进（或用上面的 options 覆盖）。
- `x-freecode-conversation-created-at` 的时间表按 sessionID 存在插件进程内存里（4096 条上限），重启后首条消息会新建会话。

## 开发

```bash
node --test test/*.test.mjs    # 19 个用例：协议层 8（vendored，含假上游全链路）+ 插件层 11
```

协议细节（DPoP 构造、指纹算法、错误码矩阵）见上游仓库 `docs/protocol.md`；本插件的协议层与 Go 网关同语义，测试用同一指纹常量交叉锁定。

## License

Apache-2.0（本插件）；vendored 协议层 MIT（Copyright (c) 2026 2951461586，见 NOTICE）。
