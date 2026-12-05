# Hiyo Free · Magpie 供应商插件

版本 `0.1.3` · 供应商 ID `hiyo-free` · 站点 [free.hiyo.top](https://free.hiyo.top/)

这是解压即用、无 npm 运行依赖的 Magpie 供应商插件，使用 Magpie 原生的插件登录、用量卡片和签到调度。模型发现和 Responses 请求会携带公开的 Codex CLI 客户端标识，以通过 Hiyo 对主流 Coding 客户端的识别。GitHub 仓库带有 `magpie-plugin` 标记，会出现在 Magpie 的 **Plugins → Discover → Unofficial**；也可以直接安装 `github:SI0NIS/magpie-hiyo-free`。已用 Magpie `v0.1.5380` 的 Bun 插件宿主进行离线集成验证；建议用该版本或更新版本。

| 登录方式                 | 能力                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| 网页会话（Docker / Web） | 只需 Refresh Token；自动获取账户、有效期、可用 Key 数、Key ID、余额、今日及近 7 日用量、逐 Key 用量、自动签到、模型发现和 Responses 转发 |
| 仅 API Key               | 模型发现和转发；可多次添加为独立的 Magpie 账号。无账户余额、账户用量和签到权限                           |

## 1. 安装

在 Magpie 的 **Plugins → Discover → Unofficial** 搜索 `Hiyo Free` 并点击安装。等价命令行：

```sh
magpie plugin add github:SI0NIS/magpie-hiyo-free
```

Docker 部署可解压 ZIP 后安装到容器：

把 ZIP 上传到 Docker 宿主机并解压。先检查容器名和 `/config` 的持久卷；示例假设容器名是 `magpie`，如有不同请替换。请在解压后的 `magpie-hiyo-free` 目录旁运行命令：

```sh
docker inspect --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' magpie
docker exec magpie mkdir -p /config/local-plugins
docker cp ./magpie-hiyo-free magpie:/config/local-plugins/
docker exec magpie magpie plugin add /config/local-plugins/magpie-hiyo-free
docker exec magpie magpie plugin
```

也可直接把解压后的目录放到 `/config` 对应的宿主机绑定目录下的 `local-plugins/`。不需要重建镜像，不要把包放在容器临时层。首次使用 Magpie 插件时，Magpie 可能需要下载 Bun；从容器访问 `free.hiyo.top` 需要正常的 DNS、HTTPS 和符合站点规则的网络出口。

## 2. 在 Docker 登录 Hiyo

1. 在自己的浏览器开独立隐私窗口，到 [Hiyo 登录页](https://free.hiyo.top/login) 正常用 GitHub 或 Linux.do 登录。须在网页自行同意适用条款、完成可能出现的人机验证和其他授权步骤。
2. 在该隐私窗口打开开发者工具 → 应用（Application）→ 本地存储（Local Storage）→ `https://free.hiyo.top`，复制 `refresh_token` 的**值**。关闭该隐私会话的窗口，**不要在网页点“退出登录”**，否则站点可能撤销待导入的会话。
3. 运行下方命令，在隐藏输入框粘贴 Token。也可从受信任的 Magpie Web 界面打开“添加供应商 → 来自插件 → Hiyo Free → 从已登录的 Hiyo 网页导入”。网页会话过期时，Hiyo 用量卡片会显示“打开 Hiyo 登录页”，方便重新登录后再导入。
4. 插件会交换并保存续期会话，随后自动读取账户 ID、会话有效期和 `/keys` 中启用且未过期的 Key 数量及数字 ID。无需另填 `sk-…`，也不会把控制台派生的 Key 单独写入文件。

```sh
docker exec -it magpie magpie plugin login hiyo-free 1
```

不需要把 Token 写进命令、Compose 或环境变量，也不要发送给别人、贴进聊天或保留在剪贴板历史里。登录框兼容裸值、只含 `refresh_token` 的小型 JSON/文本导出，以及把小型 JSON 再编码成字符串的本地存储导出；插件只使用 `refresh_token`，不会使用导出里的 Access Token。插件会向 Hiyo 换取新会话，之后由 Magpie 跟踪并续期。不要在两个容器或浏览器里共用同一个 Refresh Token。会话失效时重新登录并导入；同一个 Hiyo 用户会更新原来的 Magpie 会话，而不是另开一个相同账户。

### 为什么不能直接从已打开的网页免操作导入

Magpie 可以打开网页并等待标准的第三方授权回调，但这要求站点明确授权 Magpie 及其 `redirect_uri`。截至 `0.1.2` 核对时，Hiyo 的公开登录页只说明了 GitHub 或 Linux.do 登录到 Hiyo 网站，两个标准 OAuth/OpenID 发现地址返回的是 Hiyo 网页而不是授权服务器元数据；没有找到可确认的第三方授权或设备码流程。GitHub/Linux.do 登录成功只代表浏览器已登录 Hiyo，不会自动给容器内的 Magpie 发放凭据。

直接读取宿主机 Chrome 的 Cookie 或 Local Storage 需要浏览器扩展或调试接口权限，而且会让插件接触该站点的其他会话数据，因此本插件不采用这种做法。当前最安全的免 API Key 方式仍是隐藏输入一次 `refresh_token`，随后账户、有效期和可用 Key 全部自动读取。若 Hiyo 后续发布正式的 OAuth/设备授权协议，可再升级为真正的一键登录。

只需要推理，或不希望给容器控制台权限时，用独立 API Key 模式；重复一次命令可加另一把不同的 Key：

```sh
docker exec -it magpie magpie plugin login hiyo-free 2
```

## 3. 查看余额、管理 Keys 和启用签到

- **余额与用量**：Magpie 的“用量”页找到 Hiyo Free 卡片。刷新卡片时请求 Hiyo 余额和北京时间当天用量；Magpie 自身可能保留读数，例如 CLI 刷新限频约 30 秒。卡片按钮可查近 7 天或各已选 Key 的今日请求数和实扣金额。逐笔明细、任意日期范围和其它站点筛选请从卡片打开 [Hiyo 用量页](https://free.hiyo.top/usage)。
- **多 Key**：网页会话模式自动读取 `/keys`，排除停用、额度耗尽和已过期 Key，并从上到下选用最多 6 把用于路由；用量卡片显示共有多少把可用、其中多少把已确认可路由。Key 增删或状态变化会在约 45 秒缓存期后自动生效，无需重新登录。API Key 模式下可在 Magpie 的账户列表分别添加、命名、开关和调整路由；避免同时把同一把 Key 放进两种模式。Key 的创建、改名、禁用和撤销在 Hiyo 的 [API Keys](https://free.hiyo.top/keys) 页面完成。插件不修改站点 Key，也不会为了重试同一个生成请求而轮换 Key；限流时请按站点规则处理。
- **自动签到**：完成网页会话登录后，打开 Magpie 设置中的 `Hiyo Free · 每日签到` 开关（默认关闭），容器保持运行。Magpie 使用内置调度；不需要另设 Cron 或 Codex 自动化。插件只在 Hiyo 返回当日可领且未领取、并且确认没有人机验证要求时才发送签到，提交后回读状态。单个配置卷为每账户每个重置周期保留一个空的防重文件；即使结果未知，也不再提交，须到 Hiyo 网页核对。Hiyo 的站点接口同时处理每日与额外奖励：不要在两个设备上同时手动签到；本插件不主动领取额外奖励，也不处理验证码。

只读的 CLI 检查（`Hiyo-123` 只是示例账户名，以 Magpie 列出的名字为准）：

```sh
docker exec magpie magpie accounts hiyo-free
docker exec magpie magpie quota refresh hiyo-free
docker exec magpie magpie quota action hiyo-free/Hiyo-123 week
docker exec magpie magpie quota action hiyo-free/Hiyo-123 key-usage
```

### 常见问题

- **提示“当前客户端不支持”**：升级到 `0.1.3` 或更新版本，再在 Magpie 刷新模型并新增一次会话；本版本会对 Hiyo 的 `/v1/models` 和 `/v1/responses` 发送成对的 `User-Agent: codex_cli_rs/…`、`originator: codex_cli_rs` 与 `version` 请求头。
- **已登录但没有模型**：先确认站点账号、数字 ID、Key 启用状态和绑定分组，再在 Magpie 重新读取模型。若 Hiyo 的控制台无法返回完整 Key，先使用“仅 API Key”；余额/签到仍需要可用的网页会话。推理上游仅接 `/v1/responses`（含流式），不承诺其他原生协议或额外端点。
- **看到“会话已失效”**：从 Hiyo 用量卡片点“打开 Hiyo 登录页”，重新登录后导入；若 Hiyo 更改登录或刷新协议，网页可以继续使用，但插件可能需要更新。
- **要关闭本插件**：先关 `Hiyo Free · 每日签到`，再执行 `docker exec magpie magpie plugin off /config/local-plugins/magpie-hiyo-free`。停用插件并不等于撤销 Hiyo 凭据。若容器不再可信，在 Hiyo 网页撤销相关登录会话和 API Keys。
- **数据位置**：凭据使用 Magpie 原生的 `plugin-auth.json`（官方容器通常在 `/config/magpie/`），请把它和配置卷的备份视为敏感数据。控制台模式不把派生的 Key 明文另存到文件；Key 模式会由 Magpie 保存输入的 Key。凭据不会写入本安装包或本插件的签到防重文件。

## 验证与参考

截至 2026-12-05：核对了 Hiyo 公共文档、当前网页客户端调用、公开 Codex 客户端兼容标识与未鉴权响应；通过 27 项离线测试，以及 Magpie `v0.1.5380`（`b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547`）真实 Bun 宿主与模拟 Hiyo 的集成测试。站点登录、余额和签到的真实联调仍需以实际容器与账户返回为准。

```sh
npm test
node scripts/verify-magpie-host.js /absolute/path/to/bun /absolute/path/to/magpie/internal/plugin/host.js
```

- [Hiyo API 文档](https://free.hiyo.top/docs)：推理使用 API Key，账户控制台使用独立的 Bearer 会话。
- [Hiyo 浏览器登录调研](docs/browser-login-research.md)：说明为什么不读取已打开网页的 Cookie/localStorage，以及何时可改为一键授权。
- [Magpie 插件与容器参考](https://github.com/yetone/magpie/blob/b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547/docs/reference.md)：本地安装、隐藏登录提示、Docker 数据卷。
- [Magpie 供应商生命周期](https://github.com/yetone/magpie/blob/b5a9a75eb31cc59f7b3ba42a8fd943481c8ef547/docs/subsystems/provider-plugins.md)：登录刷新、余额、卡片动作和每日签到。
- [Sub2API](https://github.com/Wei-Shaw/sub2api) 及 [Hiyo 签到的公开兼容性记录](https://github.com/qixing-jk/all-api-hub/blob/b586a36f560151076eeff5dab125b8e6b3761ab6/.scratch/hiyo-checkin/spec.md)：辅助核对账户和签到协议；站点实际返回优先。
