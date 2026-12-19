# Zenshi · Magpie 供应商插件

版本 `0.1.6` · 供应商 ID `zenshi-forum` · 站点 [zenshi.cc.cd](https://zenshi.cc.cd/)

这是解压即用、无 npm 运行依赖的 Magpie 供应商插件，使用 Magpie 原生的供应商登录、用量卡片、账户动作和每日签到调度。除模型、余额、用量与签到外，`0.1.6` 还可按网页会话账户每日发布一条基于公开 RSS 的中文 AI 资讯（正文至少 100 个汉字；正文和配图都不显示媒体署名、来源名称、原文链接或自动化声明）和程序生成的资讯卡片 PNG，并继续抽取当日免费点数宝箱。多个已启用账户会跨账户占用当天已选资讯，优先发布不同内容。Zenshi 同时兼容 OpenAI 与 Anthropic 协议；本插件采用 OpenAI-compatible Chat Completions，由 Magpie 将 Codex Responses 请求转换为 Chat 请求。GitHub 仓库带有 `magpie-plugin` 标记，会出现在 Magpie 的 **Plugins → Discover → Unofficial**；也可以直接安装 `github:SI0NIS/magpie-zenshi-forum`。

| 登录方式                     | 能力                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| API Key + 网页会话（推荐）   | 同一账户同时用于模型发现、Chat 推理、余额、用量、自动续期、每日签到及 AI 资讯/宝箱自动化   |
| 网页会话 Cookie              | 实时余额、订阅剩余、今日用量、签到、公开 Key 状态，也可单独启用 AI 资讯与宝箱自动化；不含模型推理 |
| Zenshi 邮箱与密码            | 在 Docker 内直接建立网页会话；不支持二次验证或邮箱验证账户；不含模型推理                    |
| 仅 API Key                   | 模型发现与 Chat Completions 推理；每把 Key 单独添加为 Magpie 账户；不能读取余额或自动签到   |

网页控制台只返回掩码后的 `maskedKey`，完整 Key 仅创建时显示一次，因此插件不会尝试从网页会话伪造或恢复完整 Key。推荐的联合登录要求你输入同一账户的 Cookie 与 API Key；插件会验证二者归属，然后保存为一个既可用 Key 推理、又能用网页会话签到和读取余额的 Magpie 账户。

## 1. 安装

在 Magpie 的 **Plugins → Discover → Unofficial** 搜索 `Zenshi` 并点击安装。等价命令行：

```sh
magpie plugin add github:SI0NIS/magpie-zenshi-forum
```

Docker 部署可直接在容器内安装：

```sh
docker exec magpie magpie plugin add github:SI0NIS/magpie-zenshi-forum
```

已安装旧版时，在 Magpie 的「插件 → 已安装」中对 Zenshi 点「更新」，再刷新模型列表。`0.1.1` 及更早版本中的网页会话账户没有 API Key，旧版“仅 API Key”账户没有网页 Cookie，因此都不能单独完成“推理 + 自动签到”；升级后请用第 4 种方式重新登录一次，形成联合账户。原有纯 API Key 仍可作为备用路由保留。`0.1.6` 的每日 AI 任务对每个账户默认关闭，升级不会自动开始发帖或抽箱。

也可以下载 [GitHub Release](https://github.com/SI0NIS/magpie-zenshi-forum/releases) 中的 ZIP，解压后将 `magpie-zenshi-forum` 放入 Magpie 的持久配置卷。先核对容器名和挂载：

```sh
docker inspect --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' magpie
docker exec magpie mkdir -p /config/local-plugins
docker cp ./magpie-zenshi-forum magpie:/config/local-plugins/
docker exec magpie magpie plugin add /config/local-plugins/magpie-zenshi-forum
docker exec magpie magpie plugin
```

如果容器名不是 `magpie`，替换命令中的名称。也可把目录直接放进宿主机绑定卷对应的 `local-plugins/` 下；不需要重建镜像。不要把插件目录只放在容器临时层，否则容器重建后会丢失。

## 2. 推荐：API Key + 网页会话联合登录

这是让一个 Magpie 账户同时具备推理、余额、用量、自动续期和自动签到的主路径。

1. 用自己的浏览器打开 [Zenshi 登录页](https://zenshi.cc.cd/login?next=/forum/api-keys) 并登录。
2. 打开 [API 密钥工作台](https://zenshi.cc.cd/forum/api-keys)。如果页面提示“连接 Zenshi API 账户”，先在网页点击“连接账户”。
3. 确认该账户有一把可用 Key。完整 Key 只显示一次；页面只显示掩码时，需要在网页创建或重新保存一把 Key。
4. 在开发者工具 → Application → Cookies → `https://zenshi.cc.cd` 中复制 HttpOnly Cookie `zenshi_session`。完整 Cookie 请求头、单个值或常见 Cookie 导出 JSON 都可接受；插件只保留这一项。
5. 执行联合登录：

```sh
docker exec -it magpie magpie plugin login zenshi-forum 4
```

依次粘贴 Cookie、选择主站或官方备用网关，再输入这个网页账户自己的 API Key。插件会调用网页会话、账户资料和 `/v1/models` 验证；Cookie 与 Key 不属于同一账户、Key 已停用或模型清单为空时，本次登录会失败且不会保存联合凭据。

如果 Magpie 已存在同一 Zenshi 账户的网页会话，新建的联合登录会复用并替换该账户，而不是再复制一份。推荐账户结构：

```text
Zenshi-5             联合账户：模型、余额、用量、续期、自动签到
Zenshi-5 · backup    可选纯 API Key：额外模型或备用路由，不参与签到
```

账户名由 Magpie 管理。Key 的新增、禁用和吊销在 Zenshi 网页完成；插件不会自动创建、吊销或轮换站点 Key，也不会为了重试同一个生成请求而换 Key。

## 3. 仅登录网页会话

只需要余额、用量和签到，或暂时没有完整 API Key 时，可导入网页 Cookie：

```sh
docker exec -it magpie magpie plugin login zenshi-forum 1
```

该账户不能进行模型推理。之后拿到 Key 时，可再执行第 4 种联合登录，Magpie 会复用同一网页账户。

## 4. 在 Docker 内直接密码登录

如果账户没有二次验证且不需要邮箱验证，可使用 Magpie 原生的隐藏密码输入：

```sh
docker exec -it magpie magpie plugin login zenshi-forum 2
```

插件向 Zenshi 提交邮箱、密码和空的 Turnstile 字段，与当前网页普通登录表单一致。若 Zenshi 返回二次验证、邮箱验证、人机验证或限流，插件会停止，并提示改用网页 Cookie。密码不会写入命令、环境变量或插件安装包。此方式只建立网页会话；需要推理时仍应执行联合登录。

## 5. 仅添加 API Key 账户

只需要模型调用时可使用：

```sh
docker exec -it magpie magpie plugin login zenshi-forum 3
```

先选接入入口，再在隐藏提示中输入 Key。通常选主站；若主站持续超时或返回 502，可选 [Zenshi 文档](https://zenshi.cc.cd/forum/api-docs)列出的官方中国移动备用入口。该账户的查模型和推理均使用所选入口，插件不会自行把 Key 转到另一入口。纯 API Key 账户不能读取余额、不能自动续期网页会话，也不能自动签到；如需这些能力，请改用联合登录。

## 6. 查看余额、用量与启用签到

在 Magpie 的 **Settings → Usage** 找到 Zenshi 卡片。联合账户和网页会话账户会请求：

- `GET /api/forum/platform/account`：余额、累计消耗、累计调用、公开 Key 状态。
- `GET /api/forum/platform/usage?period=today`：北京时间今日请求数、输入/输出 Token 和实扣。
- 卡片动作：近 7 天与 30 天用量、Key 累计消耗、本账户每日 AI 任务开关、打开 API Key 管理页。

常用 CLI 示例（`Zenshi-5` 是示例账户名，以 Magpie 实际列出的名称为准）。前三项只读，最后一项会切换本账户每日任务开关：

```sh
docker exec magpie magpie accounts zenshi-forum
docker exec magpie magpie quota refresh zenshi-forum
docker exec magpie magpie quota action zenshi-forum/Zenshi-5 usage-summary
docker exec magpie magpie quota action zenshi-forum/Zenshi-5 key-list
docker exec magpie magpie quota action zenshi-forum/Zenshi-5 daily-automation
```

自动签到默认关闭。需要时在 Magpie 的 Zenshi 供应商或 Usage 页面打开签到，再让 Magpie 用内置调度执行。纯 API Key 账户不能签到；请选择联合账户。插件在写入前会：

1. 确认网页会话和已连接的 API 账户。
2. 读取 `GET /api/forum/daily-checkin`。
3. 只有在 `claimed=false`、`pending=false`、`rewardCents>0` 时才提交 `POST /api/forum/daily-checkin`。
4. 提交后用 GET 回读；结果不明时本周期不重发。
5. 在配置卷中为每个账户、每个北京时间自然日保留一个空的原子防重文件。

不要在多个设备上同时手动签到。站点要求人机验证时，插件不会尝试绕过，请到 Zenshi 网页完成。

## 7. 每日 AI 资讯与免费点数宝箱

每日自动化默认关闭，并且开关按 Zenshi 账户独立保存。先让 Magpie 的 Zenshi 每日签到保持开启，再在 Usage 卡片执行「启用本账户每日 AI 任务」：

```sh
docker exec magpie magpie quota action zenshi-forum/Zenshi-5 daily-automation
```

启用后，Magpie 每次执行该账户的 Zenshi 每日签到调度时，会按以下顺序进行：

1. 先完成签到；无论宝箱活动是否开放，都可通过 `GET /api/forum/raffle` 读取当日论坛任务与免费机会。
2. 若今日还没有“带图长帖”记录，从 IT之家、36氪、OpenAI、Google AI、Hugging Face 的公开 RSS 中选择最近 72 小时内、可验证发布日期且与 AI 相关的资讯。
3. 从摘要中移除媒体署名、来源栏、原文 URL 和自动订阅说明，再生成 1200×630 的原创资讯卡片 PNG，不使用来源网站原图；对外正文与配图均不显示来源信息，并保证至少 100 个汉字。
4. 上传配图后发布到论坛 `feed` 动态区。`APPROVED` 视为发布成功，`PENDING` 视为已提交审核；两者都不会在同一天重复发帖。
5. 读取实时剩余机会，只调用 `POST /api/forum/raffle/draw`。插件不购买机会、不发送邀请，也不在多个账户之间复用同一篇内容。
6. 每次抽箱后都重新读取战报。请求超时或回复丢失时，先比较 `totalDraws` 和 `recentDraws`，确认机会确实被消耗后才继续；未确认时立即停手，之后随下一次签到调度继续核对。

单个账户每天最多发布一条自动资讯。单次抽箱运行最多处理 20 个免费机会；若还有剩余，会在后续调度继续。若帖子进入审核，当前已获得的登录/首帖机会仍会先抽取；审核通过后出现的新机会也会继续处理。

自动任务状态位于配置卷的 `zenshi-forum/daily-activity/`：

- `.enabled`：该账户是否显式启用自动化。
- `*-YYYY-MM-DD-post.json`：发帖阶段、帖子 ID、内容哈希和完成状态。
- `*-YYYY-MM-DD-draw.json`：抽箱基线、已确认结果、点数与待核对请求。
- `.last-news.json`：上一日使用的资讯 URL，用于跨日排除重复内容。
- `news-claims/`：按北京时间日期和资讯 URL 哈希保存的占用记录，避免多个已启用账户同一天发布相同资讯。

文件名只含账户名的 SHA-256，不保存 Cookie、API Key 或密码。关闭动作只会阻止本账户后续自动执行，不会删除已有帖子或站点凭据。

## 8. 模型和协议

- 模型发现：对所选入口发 `GET /v1/models`，用 `Authorization: Bearer <key>` 读取该 Key 的实际模型清单。遇到网络超时或临时网关错误，只在同一入口重试一次；401、403、429、重定向和格式错误不会重试或切换入口。
- 推理：对同一入口发 `POST /v1/chat/completions`。
- 流式：原样转发 `text/event-stream`，响应不会携带上游 `Set-Cookie`。
- 安全：拒绝非 Zenshi 源、非 Chat Completions 路径、GET、非法 JSON 和未列出模型；不转发请求方 Cookie/Authorization。
- 失败：401、429、5xx 和重定向都不在同一生成请求上重试或切换 Key。

如果 Magpie 或 Codex 的模型目录缓存尚未刷新，先刷新模型或重新读取供应商模型列表。联合账户直接使用其保存的 API Key 发现模型；纯网页会话账户没有模型。若联合账户仍显示 0 个模型，请检查 Key 是否属于当前账户、是否可用，以及所选网关是否可达。[模型广场](https://zenshi.cc.cd/forum/models)展示的是公开/订阅模型池，并不代表某把 Key 有权调用的模型，因此不会作为 Key 目录的兜底。

## 9. 安全与数据位置

- 凭据由 Magpie 原生 `plugin-auth.json` 保存，官方容器通常在 `/config/magpie/`。备份配置卷时，该文件也应被视为敏感数据。
- 插件只接受并保留 `zenshi_session`，其他 Cookie 会被丢弃。
- 登录、查询和签到错误只返回固定中文消息，不回显网页 Cookie、密码或上游原始响应。
- 联合账户在 `plugin-auth.json` 中同时保存网页 Cookie、API Key 和网关元数据；续期只替换 Cookie，不丢失 Key。
- 推理请求使用联合账户或纯 API Key 账户保存的 Key；网页 Cookie 不会发送给 `/v1/chat/completions`。
- 签到防重文件位于配置目录的 `zenshi-forum/checkin-attempts/`，文件名是账户与重置周期的 SHA-256，不保存 Cookie。
- 每日资讯和宝箱日志位于 `zenshi-forum/daily-activity/`，同样只使用账户 SHA-256；日志只保留公开资讯元数据和论坛任务状态。
- 网络资讯只读取代码内固定的五个公开 RSS 地址；不会接受用户传入 URL，不下载来源原图，也不把 Cookie 或 API Key 发送给新闻源。

## 10. 常见问题

| 现象                          | 处理                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 网页登录成功但没有模型        | 纯网页会话不能推理；升级到 `0.1.6` 后用第 4 种方式联合登录                                                            |
| 纯 API Key 不能自动签到       | 纯 Key 没有网页 Cookie；用第 4 种方式把同一账户的 Cookie 和 Key 联合登录                                              |
| 反复提示模型列表超时或 502    | 更新到 `0.1.6` 并刷新模型；若主站仍不可用，重新联合登录并选择官方备用入口                                             |
| 提示论坛账户尚未连接 API 账户 | 打开 `/forum/api-keys`，在网页点击“连接账户”                                                                         |
| 密码登录被拒绝                | 账户可能启用二次验证、邮箱验证、Turnstile 或限流；改用网页 Cookie                                                    |
| Cookie 已失效                 | 重新在浏览器登录并导入新的 `zenshi_session`                                                                          |
| Key 在网站上不可用            | 检查 Key 状态是否为 `active`，再重新添加；`exhausted`、`expired`、`disabled` 不会被视为可用                          |
| 签到显示需要人机验证          | 到 Zenshi 网页完成；插件不会绕过                                                                                     |
| 每日任务显示已开启但没有发帖  | Magpie 的 Zenshi 每日签到开关也必须打开；之后等待下一次 30 分钟调度，或执行一次签到测试                         |
| 帖子显示“已提交审核”          | 这是成功提交，不是失败；审核通过前不会重复发帖，已有免费机会仍可抽取                                             |
| 自动抽箱提示等待战报          | 上一次 POST 的结果未知。插件会等待回读，确认前不会重发同一请求                                                     |
| 某天没有发布新帖              | 最近 72 小时内没有可验证日期且与 AI 相关的内容时，插件会停止而不是编造“今日”新闻                                 |
| 帖子已发但长帖任务未完成      | 插件保证至少 100 个汉字的带图公开帖；站点若调整“长帖”判定，插件不会重复刷帖，请以论坛实时任务说明为准             |
| 要停用插件                    | 先关闭 Zenshi 签到，再执行 `magpie plugin off /config/local-plugins/magpie-zenshi-forum`；停用插件不等于撤销站点凭据 |

## 验证

截至 2026-12-07：

- 45 项离线测试通过，覆盖联合与独立登录、余额/用量、模型发现、暂时性 502 重试、取消、官方备用入口选择、Chat/SSE、签到防重、资讯筛选与配图、来源信息隐藏、跨账户/并发/跨日去重及文件导入。
- 使用 Magpie `v0.1.5380`（提交 `b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547`）的真实 Bun 插件宿主与模拟 Zenshi 服务完成联调，包括同一账户复用、联合账户推理/签到、每账户显式开启后的带图发帖与全部免费抽箱，以及 Cookie 轮换后 Key 与网关保留。
- 脚本中的真实宿主测试使用模拟 Zenshi 服务；生产验收需在用户控制的 Magpie Docker 与真实 Zenshi 账户中完成。

```sh
npm test
node scripts/verify-magpie-host.js /absolute/path/to/bun /absolute/path/to/magpie/internal/plugin/host.js
```

## 协议与参考

- [Zenshi API 文档](https://zenshi.cc.cd/forum/api-docs)：OpenAI / Anthropic 兼容协议和统一 Base URL。
- [协议研究记录](docs/browser-login-research.md)：本次从网页前端核对到的登录、账户、用量和签到字段。
- [Magpie 插件参考](https://github.com/yetone/magpie/blob/b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547/docs/reference.md)：登录提示、卡片动作、供应商配置与 Docker 安装。
- [Magpie 供应商生命周期](https://github.com/yetone/magpie/blob/b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547/docs/subsystems/provider-plugins.md)：续期、用量、缓存和每日签到。
