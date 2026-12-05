# Zenshi · Magpie 供应商插件

版本 `0.1.1` · 供应商 ID `zenshi-forum` · 站点 [zenshi.cc.cd](https://zenshi.cc.cd/)

这是解压即用、无 npm 运行依赖的 Magpie 供应商插件，使用 Magpie 原生的供应商登录、用量卡片、账户动作和每日签到调度。Zenshi 同时兼容 OpenAI 与 Anthropic 协议；本插件采用 OpenAI-compatible Chat Completions，由 Magpie 将 Codex Responses 请求转换为 Chat 请求。GitHub 仓库带有 `magpie-plugin` 标记，会出现在 Magpie 的 **Plugins → Discover → Unofficial**；也可以直接安装 `github:SI0NIS/magpie-zenshi-forum`。

| 登录方式          | 能力                                                                      |
| ----------------- | ------------------------------------------------------------------------- |
| 网页会话 Cookie   | 实时余额、订阅剩余、今日用量、账户累计调用、签到、公开 Key 状态与累计消耗 |
| Zenshi 邮箱与密码 | 在 Docker 内直接建立网页会话；不支持二次验证或邮箱验证账户                |
| 仅 API Key        | 模型发现与 Chat Completions 推理；每把 Key 单独添加为 Magpie 账户         |

网页会话和 API Key 是两条独立凭据通道。网页控制台只返回掩码后的 `maskedKey`，完整 Key 仅创建时显示一次，因此插件不会尝试从网页会话伪造或恢复完整 Key。余额、用量和签到使用网页会话；模型调用使用另行导入的 API Key。

## 1. 安装

在 Magpie 的 **Plugins → Discover → Unofficial** 搜索 `Zenshi` 并点击安装。等价命令行：

```sh
magpie plugin add github:SI0NIS/magpie-zenshi-forum
```

Docker 部署可直接在容器内安装：

```sh
docker exec magpie magpie plugin add github:SI0NIS/magpie-zenshi-forum
```

已安装旧版时，在 Magpie 的「插件 → 已安装」中对 Zenshi 点「更新」，再刷新模型列表；已有 API Key 账户继续走主站，无需重新登录。只有要切换备用入口时，才需要重新登录该 Key 账户并选择入口。

也可以下载 [GitHub Release](https://github.com/SI0NIS/magpie-zenshi-forum/releases) 中的 ZIP，解压后将 `magpie-zenshi-forum` 放入 Magpie 的持久配置卷。先核对容器名和挂载：

```sh
docker inspect --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' magpie
docker exec magpie mkdir -p /config/local-plugins
docker cp ./magpie-zenshi-forum magpie:/config/local-plugins/
docker exec magpie magpie plugin add /config/local-plugins/magpie-zenshi-forum
docker exec magpie magpie plugin
```

如果容器名不是 `magpie`，替换命令中的名称。也可把目录直接放进宿主机绑定卷对应的 `local-plugins/` 下；不需要重建镜像。不要把插件目录只放在容器临时层，否则容器重建后会丢失。

## 2. 登录网页账户并连接 API 账户

推荐先在浏览器完成网页登录：

1. 用自己的浏览器打开 [Zenshi 登录页](https://zenshi.cc.cd/login?next=/forum/api-keys) 并登录。
2. 打开 [API 密钥工作台](https://zenshi.cc.cd/forum/api-keys)。如果页面提示“连接 Zenshi API 账户”，先在网页点击“连接账户”，让论坛账户与 API 余额账户同步。
3. 打开开发者工具 → Application → Cookies → `https://zenshi.cc.cd`，复制 HttpOnly Cookie `zenshi_session` 的值。也可以复制完整 Cookie 请求头或常见 Cookie 导出 JSON；插件只保留 `zenshi_session`。
4. 在隐藏输入框中粘贴。不要粘贴 `sk-...` API Key；那应使用第三种登录方式。

```sh
docker exec -it magpie magpie plugin login zenshi-forum 1
```

Cookie 会被 Magpie 保存到原生 `plugin-auth.json`。不要发送给他人、写入 Compose/环境变量或保留在公开剪贴板历史中。会话过期后重新完成网页登录并导入。

## 3. 在 Docker 内直接密码登录

如果账户没有二次验证且不需要邮箱验证，可使用 Magpie 原生的隐藏密码输入：

```sh
docker exec -it magpie magpie plugin login zenshi-forum 2
```

插件向 Zenshi 提交邮箱、密码和空的 Turnstile 字段，与当前网页普通登录表单一致。若 Zenshi 返回二次验证、邮箱验证、人机验证或限流，插件会停止，并提示改用网页 Cookie。密码不会写入命令、环境变量或插件安装包。

## 4. 添加 API Key 账户

在 [Zenshi API 密钥工作台](https://zenshi.cc.cd/forum/api-keys) 创建或查看 Key。完整 Key 只显示一次，请立即复制保存。

```sh
docker exec -it magpie magpie plugin login zenshi-forum 3
```

先选接入入口，再在隐藏提示中输入 Key。通常选 `https://zenshi.cc.cd/v1`；若主站持续超时或返回 502，可选 [Zenshi 文档](https://zenshi.cc.cd/forum/api-docs)列出的官方中国移动备用入口 `https://zenshi-h8pm.go.altare.global/v1`。该账户的查模型和推理均使用所选入口，插件不会自行把 Key 转到另一入口。每把 Key 可作为独立的 Magpie 账户添加，并分别命名、启停和设置路由。

推荐账户结构：

```text
Zenshi-5               网页会话账户：余额、用量、签到、Key 状态
Zenshi-5 · desktop     API Key 账户：模型调用
Zenshi-5 · backup      API Key 账户：模型调用与备用路由
```

账户名由 Magpie 管理。Key 的新增、禁用和吊销在 Zenshi 网页完成；插件不自动创建、吊销或轮换站点的 Key，也不会为了重试同一个生成请求而换 Key。

## 5. 查看余额、用量与启用签到

在 Magpie 的 **Settings → Usage** 找到 Zenshi 卡片。网页会话账户会请求：

- `GET /api/forum/platform/account`：余额、累计消耗、累计调用、公开 Key 状态。
- `GET /api/forum/platform/usage?period=today`：北京时间今日请求数、输入/输出 Token 和实扣。
- 卡片动作：近 7 天、近 30 天、Key 累计消耗、打开 API Key 管理页。

只读 CLI 示例（`Zenshi-5` 是示例账户名，以 Magpie 实际列出的名称为准）：

```sh
docker exec magpie magpie accounts zenshi-forum
docker exec magpie magpie quota refresh zenshi-forum
docker exec magpie magpie quota action zenshi-forum/Zenshi-5 week
docker exec magpie magpie quota action zenshi-forum/Zenshi-5 key-list
```

自动签到默认关闭。需要时在 Magpie 的 Zenshi 供应商或 Usage 页面打开签到，再让 Magpie 用内置调度执行。插件在写入前会：

1. 确认网页会话和已连接的 API 账户。
2. 读取 `GET /api/forum/daily-checkin`。
3. 只有在 `claimed=false`、`pending=false`、`rewardCents>0` 时才提交 `POST /api/forum/daily-checkin`。
4. 提交后用 GET 回读；结果不明时本周期不重发。
5. 在配置卷中为每个账户、每个北京时间自然日保留一个空的原子防重文件。

不要在多个设备上同时手动签到。站点要求人机验证时，插件不会尝试绕过，请到 Zenshi 网页完成。

## 6. 模型和协议

- 模型发现：对所选入口发 `GET /v1/models`，用 `Authorization: Bearer <key>` 读取该 Key 的实际模型清单。遇到网络超时或临时网关错误，只在同一入口重试一次；401、403、429、重定向和格式错误不会重试或切换入口。
- 推理：对同一入口发 `POST /v1/chat/completions`。
- 流式：原样转发 `text/event-stream`，响应不会携带上游 `Set-Cookie`。
- 安全：拒绝非 Zenshi 源、非 Chat Completions 路径、GET、非法 JSON 和未列出模型；不转发请求方 Cookie/Authorization。
- 失败：401、429、5xx 和重定向都不在同一生成请求上重试或切换 Key。

如果 Magpie 或 Codex 的模型目录缓存尚未刷新，先刷新模型或重新读取供应商模型列表。网页会话账户不能用于模型推理；必须在 Magpie 中另加至少一个 API Key 账户。[模型广场](https://zenshi.cc.cd/forum/models)展示的是公开/订阅模型池，并不代表某把 Key 有权调用的模型，因此不会作为 Key 目录的兜底。

## 7. 安全与数据位置

- 凭据由 Magpie 原生 `plugin-auth.json` 保存，官方容器通常在 `/config/magpie/`。备份配置卷时，该文件也应被视为敏感数据。
- 插件只接受并保留 `zenshi_session`，其他 Cookie 会被丢弃。
- 登录、查询和签到错误只返回固定中文消息，不回显网页 Cookie、密码或上游原始响应。
- 推理请求使用对应 API Key 账户的 Key；网页 Cookie 不会发送给 `/v1/chat/completions`。
- 签到防重文件位于配置目录的 `zenshi-forum/checkin-attempts/`，文件名是账户与重置周期的 SHA-256，不保存 Cookie。

## 8. 常见问题

| 现象                          | 处理                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 网页登录成功但没有模型        | 网页会话不能推理；用第三种登录方式添加 API Key 账户                                                                  |
| 反复提示模型列表超时或 502    | 更新到 `0.1.1` 并刷新模型；若主站仍不可用，重新登录该 Key 账户并选择官方备用入口                                     |
| 提示论坛账户尚未连接 API 账户 | 打开 `/forum/api-keys`，在网页点击“连接账户”                                                                         |
| 密码登录被拒绝                | 账户可能启用二次验证、邮箱验证、Turnstile 或限流；改用网页 Cookie                                                    |
| Cookie 已失效                 | 重新在浏览器登录并导入新的 `zenshi_session`                                                                          |
| Key 在网站上不可用            | 检查 Key 状态是否为 `active`，再重新添加；`exhausted`、`expired`、`disabled` 不会被视为可用                          |
| 签到显示需要人机验证          | 到 Zenshi 网页完成；插件不会绕过                                                                                     |
| 要停用插件                    | 先关闭 Zenshi 签到，再执行 `magpie plugin off /config/local-plugins/magpie-zenshi-forum`；停用插件不等于撤销站点凭据 |

## 验证

截至 2026-12-05：

- 31 项离线测试通过，覆盖 Cookie 登录、余额/用量、模型发现、暂时性 502 重试、取消、官方备用入口选择、Chat/SSE、签到防重和文件导入。
- 使用 Magpie `v0.1.5380`（提交 `b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547`）的真实 Bun 插件宿主与模拟 Zenshi 服务完成联调。
- 未使用真实账户执行生产登录、余额读取、推理或签到；生产验收仍需在用户控制的 Magpie Docker 与真实 Zenshi 账户中完成。

```sh
npm test
node scripts/verify-magpie-host.js /absolute/path/to/bun /absolute/path/to/magpie/internal/plugin/host.js
```

## 协议与参考

- [Zenshi API 文档](https://zenshi.cc.cd/forum/api-docs)：OpenAI / Anthropic 兼容协议和统一 Base URL。
- [协议研究记录](docs/browser-login-research.md)：本次从网页前端核对到的登录、账户、用量和签到字段。
- [Magpie 插件参考](https://github.com/yetone/magpie/blob/b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547/docs/reference.md)：登录提示、卡片动作、供应商配置与 Docker 安装。
- [Magpie 供应商生命周期](https://github.com/yetone/magpie/blob/b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547/docs/subsystems/provider-plugins.md)：续期、用量、缓存和每日签到。
