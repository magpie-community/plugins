# MonkeyCode Plus 与百智云 · magpie 插件

一个插件接入三家模型服务：

| 供应商 id | 站点 | 登录入口 |
|---|---|---|
| `monkeycode` | MonkeyCode 国内站 | 用百智云账号开通（SSO 复用） |
| `monkeycodeintl` | MonkeyCode 国际站 | API Key / 账号密码 / 本机客户端导入 / 浏览器登录 |
| `baizhi` | 百智云 BaiZhiCloud | 本机客户端导入 / 浏览器登录 |

三家账号和计费各自独立。百智云登录成功后，插件会在后台用同一份身份自动开出国内站账号，不必再点第二次。

## 特性

- **三家供应商独立**：账号、登录态、额度互不覆盖；国内站与百智云共享身份，但余额与模型目录仍各管各的。
- **登录后自动开国内站**：百智云本机导入或浏览器登录完成后，后台走一次 SSO 开通并写入 magpie 账号库；不阻塞百智云登录，失败只记一行日志。按 uid 去重、写完回读对账；账号库读不出来时不写入。
- **网关签名**：MonkeyCode 请求携带 `X-OhMyAgent-Signature`；插件改写请求体（补 system、限制 max_tokens、移除网关不认的 `output_config` 等）后重新计算签名。
- **目录跟随账号**：登录后按平台目录动态刷新，缓存按 Key 隔离，TTL 6 小时；原子写主文件并保留 last-good 副本，刷新失败沿用旧快照，不会把列表清空。
- **百智云精选表**：对外展示 22 条精选模型（每个厂商系列留最新/旗舰且上下文最大的一款）；30 条旧模型降为 legacy，不进列表，仅作请求别名、回显归一和能力查表。设 `MAGPIE_BAIZHI_SHOW_ALL=1` 可看远端全量，嵌入类始终排除。
- **清晰的模型名**：显示名只写模型本身，不带额度/积分后缀；价格贵贱交给倍率徽章（平台每百万 token 积分价 ÷ 200）。
- **上下文与能力**：满 1,000,000 统一写 1M；不足 1M 保留真实值并加 K 值 tag；平台未提供且模型库查不到时不编造上下文，思考档位与图片能力按平台值声明。
- **响应归一与 SSE**：把已知的旧 id / 平台原值 / 已知别名回声改写为公开模型 id，未知值原样透传；SSE 跨 chunk 保留行结构和 `[DONE]`，OpenAI 通道缺 `[DONE]` 自动补齐；`reasoning_content` 与 `reasoning` 双写。
- **错误分类**：把登录失效、额度不足、签名/风控、模型不存在、限流分开处理；401 登录类带 `X-Magpie-Sign-In: expired`；余额不足/账号未激活被包装成 400 时改判 402 并保持账号；429 保留 `Retry-After`；响应头超时 60 秒，SSE 空闲超时 300 秒。
- **百智云账号冷却**：429 按 `Retry-After`（默认 60 秒）；403 风控从 30 秒起翻倍、封顶 10 分钟；余额不足/账号未激活 10 分钟；冷却期间本地直接返回错误，成功请求清零。按凭据哈希隔离，只在当前进程内生效。
- **额度与积分如实显示**：每日额度、订阅档位、积分余额各一条读数；百智云卡片显示当前档位、每日积分、可用积分与今日消耗；可用积分 ≤ 1 时按 `used: 100` 沉底并进入本地冷却。
- **多账号轮换**：勾几个账号就排几个号，前一个用完自动换下一个。
- **签到与领积分默认关闭**：关闭时不发任何请求；开启后按账号幂等执行。

## 登录

### 百智云：本机导入 / 浏览器登录

- **从本机客户端导入**：装过 MonkeyCode 桌面客户端并登录过百智云时，读取桌面端登录态，一两秒完成，不弹窗口。
- **浏览器登录**：打开窗口由你自己选登录方式（微信扫码 / 支付宝 / 抖音 / GitHub / 观猹 / 账号密码）；插件只负责等登录完成、读取会话并换网关 Key。窗口里最初只有匿名会话，换不到 Key 就会继续等。
- 浏览器登录依次可选填两格邀请码：百智云 `invite_code`、国内站 `inviter_id`；本机导入没有输入框，沿用已保存的国内站邀请码。

### 国内站：跟着百智云自动开通

百智云登录成功后，插件用同一份会话在后台走平台 SSO，把国内站账号写进账号库。

- **不阻塞**：SSO 需要 5~90 秒（会启动一次无头浏览器），在后台跑；百智云登录结果当场返回，自动开通失败只少一张国内站卡。
- **同一身份只有一张卡**：按账号 uid 原位更新；新身份用确定性键 `monkeycode#<sha8>`，重复登录幂等。
- **写完回读**：写后重新读取账号库对账，对不上按未写入处理。
- **两种情况不写**：账号库不可读，或拿不到账号身份。
- **不做启动扫库**：安装或启动时不会主动补开历史账号。

### 国内站：手动「用百智云账号开通」

用于已有百智云账号补开，或自动开通失败后重试。按以下顺序寻找已有登录态，前面可用就不往后走：

1. magpie 里已登录且还没开国内站的百智云账号（不开窗口，一次开一个）；
2. 本机桌面客户端里的百智云登录态（不开窗口）；
3. 本机持久登录态（上次登录留下的配置，静默复用）；
4. 打开百智云控制台登录一次，登录态留在本机供下次使用。

这一步可填国内站 `inviter_id` 邀请码。

### 国际站：四条入口

`API Key`、`账号密码登录`、`从本机客户端导入`、`浏览器登录`。国际站不接百智云 SSO，也不接邀请码。

### 老凭据继续可用

过去用 API Key 存的 `{type:"api", key}` 记录仍然能解析（`{"access_token":…,"signing_secret":…}`、`oma_…:密钥`、裸 token 三种写法），推理不受影响。

## 邀请

百智云与国内站各有一个 `invite_preferred`「首选账号作为邀请源」开关（默认关；国际站没有）。

- **关闭（默认）：自动滚动邀请**
  - 百智云取最后注册账号自己的 8 位邀请码（`GET /api/v1/user/invite-code` 的 `data.invite_code`），取不到就不带，登录照常。
  - 该账号没有国内站账号时，国内站 `inviter_id` 向前找能唯一精确匹配的已开通账号。
  - 已有账号时不提问，登录直接走。
- **开启：首选账号作为邀请源**
  - 登录时顶部出现选择框：最后注册的账号（自动）/ 各账号 / 手动输入，选完会记住。
  - 首选模式严格使用所选账号；映射不到国内站账号就留空，不会换成别的号。
  - 选「手动输入邀请码」才出现文本输入框。
- **首次使用（没有任何百智云账号）**：两站各自手动输入兜底，`invite_code` 与 `inviter_id` 互相独立。
- **边界**：两套码不互通；分别存 `~/.cache/magpie/baizhi-invite.json` / `monkeycode-invite.json`，首选账号存在 `baizhi-invite-source.json`；只在首次注册/首次开通时生效；自己邀请自己会跳过；留空、`0`、`1` 沿用已保存的码，填别的会替换并记住；国际站不参与。

## 模型与目录

- **动态目录**：MonkeyCode 国内站/国际站按平台目录与账号档位过滤，只列该账号有权限且可用的模型；档位未知时保守过滤，过滤结果为空才回退原目录。百智云在带凭据的 `provider.models` 中按该 Key 的远端目录缓存过滤内置精选表（22 条）；未登录的 `config` 钩子只能看到静态表。
- **档位与积分**：平台用 `monkeycode-basic/…`、`monkeycode-pro/…`、`monkeycode-ultra/…` 区分权限，超出当前账号档位的条目不进列表；设 `MAGPIE_MONKEYCODE_SHOW_ALL_TIERS=1` 可看全量并标「需 Pro 档」。同一模型既有档位条目又有积分条目时默认只留档位那条，设 `MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS=1` 两条都显示。
- **每日额度与积分**：两者是同一账号的两条读数，不是独立额度池；有日额度的账号用完额度后仍按同一条模型扣积分（账号级开关默认开启）。基础用户没有每日赠送额度，卡片如实显示「平台未发放」。
- **响应回声**：2xx JSON/SSE 中已知的回声归一为公开模型 id，未知值透传；真实换模型仍会暴露。
- **百智云建议目录**：DeepSeek / GLM / Kimi / Qwen / MiniMax / MiMo / Doubao / Grok / GPT / 混元 各留最新与旗舰款。真实目录以平台返回为准。

### 环境变量

| 变量 | 说明 |
|---|---|
| `MAGPIE_MONKEYCODE_CACHE_DIR` | 模型目录缓存目录（默认 `~/.cache/magpie`） |
| `MAGPIE_MONKEYCODE_CONTEXT_FLOOR` | 1M 上下文窗口下限（只抬不压） |
| `MAGPIE_MONKEYCODE_PROBE` | 刷新目录时逐条探测网关（默认开，设 `0` 关闭） |
| `MAGPIE_MONKEYCODE_SHOW_ALL_TIERS` | 设 `1` 列出 pro / ultra 条目并标注 |
| `MAGPIE_MONKEYCODE_HIDE_UNLISTED` | 设 `1` 隐藏平台标 `is_hidden` 的条目 |
| `MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS` | 设 `1` 同时显示档位条目与积分条目 |
| `MAGPIE_BAIZHI_SHOW_ALL` | 设 `1` 列出百智云远端全量目录（嵌入类除外） |
| `MAGPIE_MONKEYCODE_HEADER_TIMEOUT_MS` | 响应头超时（默认 60000） |
| `MAGPIE_MONKEYCODE_SSE_IDLE_TIMEOUT_MS` | SSE 空闲超时（默认 300000） |
| `MAGPIE_MONKEYCODE_RETRY_AFTER_CAP_MS` | `Retry-After` 等待上限（默认 10000） |
| `MAGPIE_PLUGIN_DISABLE_BROWSER` | 设 `1` 禁用浏览器相关流程 |

## 额度、积分与签到

- 每日额度（计费 token）、订阅档位（Basic / Pro / Ultra）、积分余额分别读取；查不到时如实显示未知。
- **网页会话 401 不等于推理失效**：额度/积分/签到使用网页会话 Cookie；401 表示该 Cookie 过期或被注销，推理走独立网关 Key，通常不受影响；重新登录刷新网页会话即可，不要删除推理 Key。
- **签到默认关闭**：关闭时宿主调用 `checkin` 直接返回 `{ outcome: "inactive" }`，不发请求。开启后在插件选项勾选 `auto_checkin`（或设环境变量）。
  - MonkeyCode 两站：解开平台的 PoW 验证题后签到，同账号并发只跑一条链，当天签过就不再发写请求。
  - 百智云：对应「每日领积分 +100」，默认走 HTTP 领取链（先读钱包，已领取则零写请求）；`auto_browser_claim` 用无头 Chromium 跑控制台；点选验证码默认返回 `captcha`，显式打开 `captcha_solve` 才交给 magpie 的识图模型（走本机 127.0.0.1:3426 shim）。
  - 百智云每日积分按北京时间零点过期。

### 插件选项

| 选项 | 作用 | 默认 |
|---|---|---|
| `invite_preferred` | 首选账号作为邀请源（国内站 / 百智云） | 关 |
| `auto_checkin` | 自动签到（三站） | 关 |
| `auto_browser_claim` | 百智云用无头浏览器领每日积分 | 关 |
| `captcha_solve` | 百智云点选图片验证码（识图模型 + 真实点击） | 关 |

环境变量可覆盖：`MAGPIE_MONKEYCODE_AUTO_CHECKIN=1` / `MAGPIE_BAIZHI_AUTO_CHECKIN=1` / `MAGPIE_BAIZHI_BROWSER_CLAIM=1` / `MAGPIE_BAIZHI_CAPTCHA_SOLVE=1`；显式 `0` 优先于选项。

## 安装与自检

```bash
magpie plugin add github:Johorion/magpie-monkeycode-plus
```

确认安装：

```bash
magpie plugin list
# magpie-monkeycode-plus  on
#   monkeycode (MonkeyCode 猴子编程)
#   monkeycodeintl (MonkeyCode 国际版)
#   baizhi (百智云 BaiZhiCloud)
```

更新插件：重新执行 `magpie plugin add github:Johorion/magpie-monkeycode-plus`，或在 magpie 里执行 `magpie plugin update`。

本地自检（只读脚本只访问本机 3426 shim，不发外部请求）：

```bash
node --test                    # 离线单测
node scripts/check.mjs         # 插件形状与契约自检
node scripts/check-error-codes.mjs .   # 错误出口检查
node scripts/doctor.mjs        # 入口加载、目录缓存、凭据形状、网关可达性
node scripts/probe-live.mjs    # 经 3426 发一次最小请求，校验响应 model 回声
```

## 常见问题

**国内站为什么没有 API Key / 账号密码登录？** 国内站只走百智云 SSO 身份；历史 API Key 账号仍可用，要换号就在百智云卡片换号后重新开通。

**百智云登录成功但国内站卡片还没出现？** 自动开通在后台执行，可能还在跑（SSO 需几十秒）；刷新列表，仍没有就点国内站卡片的「用百智云账号开通」手动补一次。

**自动开通用哪个邀请码？** 用已保存的国内站邀请码（`monkeycode-invite.json`）；浏览器登录时可在第二格修改，本机导入沿用已保存的值。百智云 `invite_code` 只影响百智云注册，两者不会混用。

**提示已经有这个账号？** 按 uid 去重：同一个百智云账号只对应一个国内站账号，再次开通只更新凭据；要加新号请先在百智云卡片换号登录。

**模型列表少了条目？** 档位不够的条目默认不列；同模型有档位与积分两条时默认只留档位那条。分别设 `MAGPIE_MONKEYCODE_SHOW_ALL_TIERS=1`、`MAGPIE_MONKEYCODE_SHOW_CREDIT_TWINS=1` 可看全量。

**额度条显示「剩余额度未知」？** 平台接口读取失败或登录态失效；推理不受影响，刷新或重新登录网页会话后恢复。

**「从本机客户端导入」没读到登录态？** 桌面客户端要先登录成功把会话写在本机；桌面端选择国内站/国际站二选一，站别不一致时插件会提示。

## 许可

MIT，见 [LICENSE](./LICENSE)。更新记录见 [CHANGELOG.md](./CHANGELOG.md)。
