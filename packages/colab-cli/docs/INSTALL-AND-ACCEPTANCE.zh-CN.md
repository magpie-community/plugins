# 正式版安装、插件发现与多账号验收

核查日期：2026-11-23。Windows 兼容修复 commit：`4007a39`。本机 Magpie：`0.1.4682`。该 commit 的基线为 83/83；本次增加 Windows → WSL 桥接、OAuth2 profile 与 CU 选择策略，最新结果见 [VALIDATION.md](VALIDATION.md)。

## 先区分两层兼容性

Windows 原生 Magpie 已完成本地安装、工具注册、两个合成账号 CU 上报、临时 gateway 状态查询和本地 mock 子进程验证。

Google 官方 Colab CLI 运行在 Linux/macOS。WSL Ubuntu 中的 `0.7.4` 入口通常位于 `~/.local/bin/colab`；Windows Magpie 通过本插件的 `wsl` 模式调用它。无需在 WSL 安装第二份 Magpie，也不依赖其他外部 Colab MCP。

真实 `wsl.exe` 已用临时 Linux fake CLI 验证目录隔离、CU 查询、最高余额选择、零余额跳过与 429 切换。Google 登录、真实账号余额和远端计算没有在本次开发中执行。不要将 `colabExecutable` 简单设为 `wsl.exe`，也不要把 Windows profile 路径写进 WSL 配置。

## 一、Plugins 搜索框实际搜索什么

本结论来自与本机一致的 `v0.1.4682` 源码和官方文档；未对正式运行中的 GUI 发起请求、修改配置或读取其认证数据。

| 入口 | 实际来源和规则 | 本地仓库是否会自动出现 |
|---|---|---|
| Plugins 搜索 | `/api/plugins/search?q=...` 调用 npm 搜索：`<query> opencode`，并搜索 `keywords:pi-package <query>` | 不会扫描磁盘 |
| OpenCode 搜索结果 | 包名/keywords 合起来须包含 `opencode`，且包含 `auth`、`plugin`、`provider` 至少一个；每个 npm 查询取 30 条 | 本项目 keywords 已符合；还需要发布和 npm 索引收录 |
| 社区推荐目录 | `magpie-community/plugins` 的 `registry.json`，本地有内置/缓存副本，正常至多六小时获取一次 | 必须由目录维护者合入条目 |
| Discover 中的 GitHub 非官方插件 | GitHub `magpie-plugin` topic 的公开仓库，要求仓库根目录有可加载的 `package.json` 和入口 | 仅在本地或私有仓库中不会出现 |
| Add a plugin / 选择插件文件夹 | 直接接收本地目录、文件、npm spec 或 Git spec；与搜索不同 | 可立即安装本地路径 |

GitHub 非官方目录在此版本优先读取 `usemagpie.ai/api/plugins/tagged`，再读社区 `dist/tagged.json`，都失败才直接搜索 GitHub。生成目录约每半小时更新，客户端另有十分钟缓存；不能承诺添加 topic 后十分钟内必定出现。GitHub 搜索会排除 fork 和 archived 仓库，且会检查真正可加载的入口。

支持自定义来源，但不必为本地安装配置它们：

- `magpie plugin registry <http(s)-url>` 或 Discover 的 npm registry 设置：更换 npm 兼容注册表。注册表不支持搜索时会尝试公共 npm 搜索。
- `MAGPIE_PLUGIN_MARKET=<url>`：替换社区目录；`off` 使用内置目录。
- `MAGPIE_PLUGIN_CATALOG=<url>`：优先使用指定的 GitHub 非官方聚合目录；`off` 改用 GitHub。它不等于注册本地文件夹。
- 这些配置应在独立宿主中测试。本任务没有修改正式 Magpie 的这些设置。

本次直接向公共 npm 请求 `magpie-colab-cli-plugin` 得到 HTTP 404，搜索结果没有这个包；读取社区 `registry.json` 也没有 Colab 条目。本地 Git commit 不会自动发布或索引。

## 二、怎样让别人搜索到

### 方案 A：发布独立 npm 包

1. 确认 npm 包名使用权、许可证和实际 Colab CLI 兼容范围，补充真实的 `repository`、`homepage`、`bugs`；不虚构仓库 URL。
2. 保留现有 `opencode`、`opencode-plugin`、`magpie-plugin` keywords、`main`/`exports` 和双语说明。
3. 完成发布验收后，由获授权的发布者执行 npm 发布。本任务没有登录 npm、发布包或读取 npm 凭据。
4. 等 npm 搜索收录后，在 Plugins 输入包名或 `colab`。结果仍受 npm 排序、搜索条数、网络和镜像索引影响。
5. 发布后的直接安装命令为 `magpie plugin add npm:magpie-colab-cli-plugin`。当前尚不能用它代替本地路径安装。

独立 npm 包不要求先向 Magpie 仓库提交 PR，也不会自动获得社区审核标记。

### 方案 B：进入社区目录，或发布 GitHub 非官方插件

进入维护者管理的目录，需要向 `magpie-community/plugins` 提交 `registry.json` 条目的 PR。独立发布的包不自行设置 `community: true`；获社区接纳、合入和分发是另一件事。若贡献源码到社区 monorepo，按其当前包命名/发布流程执行，不自行占用 `@magpie-community` scope。

不发布 npm 也可以：将完整可加载源码提交到公开 GitHub 仓库，在仓库 About 中添加 `magpie-plugin` topic，等待非官方目录收录。此时支持 `magpie plugin add github:OWNER/REPO#COMMIT` 直接安装；`OWNER/REPO#COMMIT` 必须替换为真实仓库和提交。

## 三、发布前在本机正式版直接安装

用户在正常 PowerShell 中自行执行的一步命令：

```powershell
magpie plugin add "C:\path\to\magpie-colab-cli-plugin"
```

UI 路径为 **Plugins → Add a plugin → 输入上述绝对目录或选择插件文件夹 → 安装**。搜索框里搜不到不影响这个入口。目录按原位置加载，应保留仓库和 `src`，不要只复制 `index.mjs`。

安装后在 **Plugins → Installed → Colab CLI Accounts → Options** 配置账号列表。也可使用 `magpie plugin options <同一绝对路径> <JSON>`；Windows PowerShell 5.1 的原生命令 JSON 引号处理较易出错，优先使用 UI 的 Options 编辑器或 Node `spawnSync` 参数数组。

原生 Windows mock 配置的目录使用 `C:\\ColabProfiles\\research-a` 这样的 JSON 路径。真实 WSL CLI 请使用下一节的 `wsl` 配置与 Linux 路径。保持 `allowExecution: false`。保存后若运行中的宿主尚未重新加载，在 Installed 中关闭再开启这个插件。它是计算工具插件，模型列表为空，不会出现可选 Colab 聊天模型。

本任务仅提供上述正式安装操作，未替用户执行该命令、修改正式 options 或重启正式宿主。

原生 Windows 可无 Google 凭据复现已完成的验收：

```powershell
Set-Location "C:\path\to\magpie-colab-cli-plugin"
npm run test:magpie
node --test --test-name-pattern="full plugin flow" test/plugin.test.mjs
```

第一条测试脚本使用真实本机 Magpie 和 fake Colab，隔离配置并验证双账号各 25 CU、gateway 总计 50 CU。第二条运行完整插件 hook/假子进程测试：`mock-empty` 为零 CU、`mock-quota` 在执行时返回 429、`mock-healthy` 成功；断言尝试列表为 `["mock-quota","mock-healthy"]`，最后账号为 `mock-healthy`。后者验证插件切换逻辑，不冒充真实 Google 429，也不修改正式插件配置。

## 四、Windows 正式版 → WSL：录入多个账号并开启 CU 路由

下面的登录步骤供用户自行执行，会访问 Google；本次开发没有运行它们。现有普通 HOME 下的 `~/.config/colab-cli/token.json` 保持原样，不复制、不覆盖，也不在账号间切换共享文件。所有新 profile 使用新目录。

### 1. 在正式版插件 Options 填入 WSL 配置

可直接参考 [examples/options.wsl.json](../examples/options.wsl.json)。本机示例如下；其他机器应替换发行版、用户、CLI 路径和 profilesRoot：

```json
{
  "wsl": {
    "distribution": "Ubuntu",
    "user": "your-wsl-user",
    "executable": "/home/your-wsl-user/.local/bin/colab",
    "profilesRoot": "/home/your-wsl-user/.local/share/magpie-colab/accounts"
  },
  "colabAuth": "oauth2",
  "routing": "highest-cu",
  "allowExecution": false,
  "accounts": [
    { "id": "research-a" },
    { "id": "research-b" },
    { "id": "research-c" }
  ],
  "minComputeUnits": 1,
  "probeTimeoutMs": 15000,
  "pollConcurrency": 2
}
```

`wsl.user` 可省略，届时使用该发行版默认用户；显式填写可避免更改默认用户后读错 profile。`home` 可省略，自动取 `profilesRoot/<id>`；若手动填写，必须是该根目录下的 Linux 绝对路径，账号之间不得相同或嵌套。不接受 `/mnt` 挂载盘、Windows 路径、符号链接目录、非私有权限或 profile 包含实际 WSL HOME 的情况。配置 `wsl` 后不要再填写 `colabExecutable`。

插件用 `wsl.exe --distribution ... --user ... --exec` 调度，设置独立 HOME、XDG、gcloud 目录与 `--config <profile>/.config/colab-cli/sessions.json`。0.7.4 未提供 `COLAB_CLI_*` 存储覆盖变量，不能靠虚构这些变量隔离。目录准备使用固定脚本和独立参数，CLI 的命令与代码不会拼进 shell。

### 2. 用户在 WSL 为各 profile 分别登录

在 PowerShell 打开指定用户的 WSL：

```powershell
wsl.exe -d Ubuntu -u your-wsl-user
```

然后在这个 WSL shell 定义隔离调用函数。`id` 必须是上面三个 profile 名称之一：

```sh
profiles_root=/home/your-wsl-user/.local/share/magpie-colab/accounts
colab_bin=/home/your-wsl-user/.local/bin/colab
profile_colab() {
  case "$1" in research-a|research-b|research-c) ;; *) return 1 ;; esac
  profile_home="$profiles_root/$1"
  shift
  (umask 077; mkdir -p -- "$profile_home/.config/colab-cli" \
    "$profile_home/.config/gcloud" "$profile_home/.config/gcloud-runtime" \
    "$profile_home/.cache" "$profile_home/.local/share")
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$profile_home" \
    XDG_CONFIG_HOME="$profile_home/.config" \
    XDG_CACHE_HOME="$profile_home/.cache" \
    XDG_DATA_HOME="$profile_home/.local/share" \
    CLOUDSDK_CONFIG="$profile_home/.config/gcloud-runtime" \
    GOOGLE_APPLICATION_CREDENTIALS="$profile_home/.config/gcloud/application_default_credentials.json" \
    LANG=C.UTF-8 LC_ALL=C.UTF-8 NO_COLOR=1 TERM=dumb \
    "$colab_bin" --auth oauth2 \
    --config "$profile_home/.config/colab-cli/sessions.json" "$@"
}
profile_colab research-a usage
profile_colab research-b usage
profile_colab research-c usage
```

每次由用户自行打开官方 CLI 输出的 Google 授权地址，在 Google 页面选择对应账号，并把授权码只输入当前 CLI。首次 `usage` 完成 OAuth2 登录和余额查询，不创建计算实例；后续由官方 CLI 自动刷新该 profile 的登录。不要把授权码、Token 或凭证内容发给助手、放入 options 或提交 Git。若目录已存在，先确认它是新 profile 的专用目录；本示例不会修正已有目录权限，插件遇到权限不安全会拒绝使用。

**需要独立 ADC 时**：将 Options 的 `colabAuth` 改为 `"adc"`，在 WSL 对每个 profile 使用独立 `CLOUDSDK_CONFIG` 执行下列用户操作；要求另行安装 Linux `gcloud`，`gcloud_bin` 应是实际绝对路径：

```sh
gcloud_bin=$(command -v gcloud)
for id in research-a research-b research-c; do
  profile_home="$profiles_root/$id"
  (umask 077; mkdir -p -- "$profile_home/.config/gcloud")
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$profile_home" \
    XDG_CONFIG_HOME="$profile_home/.config" \
    CLOUDSDK_CONFIG="$profile_home/.config/gcloud" \
    "$gcloud_bin" auth application-default login \
      --scopes=openid,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory
done
```

ADC 运行时显式凭证路径与 `.config/gcloud-runtime` 分离，防止凭证缺失后回退到机器级凭证。OAuth2 与 ADC 是二选一的认证策略；只改变 `colabAuth` 不会转换已有凭证。

### 3. 在 Windows Magpie 注册别名并查看所有账号 CU

返回 PowerShell，先确保正式版插件已保存上述 Options 并完成重载。逐次注册不含秘密的 profile ID：

```powershell
magpie plugin login colab-cli
# 输入 research-a
magpie plugin login colab-cli
# 输入 research-b
magpie plugin login colab-cli
# 输入 research-c
magpie quota colab-cli --json
magpie tool magpie-colab-cli-plugin_status --refresh true --json
```

`plugin login` 只注册名称，不登录 Google。工具会路由 Options 中的所有 profile；注册别名用于 Magpie 用量卡片。账号发现不能关闭，`MAGPIE_NO_ACCOUNTS=1` 会隐藏用量卡片。`status` 的 `accounts[].id/balance/status` 可检查每个账号；用量卡片读取 `windows[].balance`、`unit: "CU"` 与 `display`。状态工具 JSON 可能封装在 MCP `content[].text` 内。

`routing: "highest-cu"` 优先选取新鲜余额最高且未冷却、余额大于 `minComputeUnits` 的账号；余额相同时轮换。执行成功会使该账号余量缓存失效，下次重新查询。其他账号读数受 `pollIntervalMs` 缓存时长限制；设为 `0` 可每次查询所有非冷却账号，代价是更多 usage 请求。`round-robin` 在合格账号中轮询，`sticky` 保留上次成功账号。它们属于本插件计算工具路由，不会改 Magpie 的聊天模型路由。

`availableComputeUnits` 仅计新鲜、健康且超过保留阈值的余额。`totalKnownComputeUnits` 还包含冷却/过期记录。未知余额不当成可用余额。真实 Google 查询可能仍受账号权限影响；WSL 桥接不会消除服务端 403。

### 4. 验证均衡、零 CU 和 429，之后再开启真实执行

无需 Google 的可复现验收（PowerShell）：

```powershell
Set-Location "C:\path\to\magpie-colab-cli-plugin"
$env:MAGPIE_TEST_WSL = "Ubuntu"
npm test
npm run check
npm run test:magpie
```

`npm test` 的 WSL 用例使用临时 Linux fake CLI：`empty=0 CU` 被跳过，`quota=90 CU` 优先但返回 429，然后切换到 `healthy=50 CU`，断言 `attempts: ["quota","healthy"]`，并验证 stdin、工作目录、权限及符号链接拒绝。路由单元测试另覆盖余额改变后的重新选择、余额并列轮换与三种策略。`test:magpie` 使用本机正式版二进制，在临时 Windows 配置中安装插件、注册两个合成 profile，并通过实际 `wsl.exe` 查询临时 Linux fake CLI；结束后只清理这些测试目录及 gateway。

上述环境变量仅影响测试，不改变正式版 Magpie 配置。不设置它时真实 WSL 集成用例会跳过。不要为了验收而耗尽真实 CU 或主动制造 Google 429。

需要真实任务时，用户先在每个隔离 profile 中准备好**相同本地会话名称**的已有运行时；所有 session 管理命令均使用该 profile 的 HOME 和同一个 `--config`，OAuth2 用户可复用 `profile_colab <id> <command>`。插件不会创建运行时、合并账号 CU、迁移文件或内存。用户批准使用既有会话后，将 `allowExecution` 改成 `true`，重载插件，再提交幂等轻量代码：

```powershell
magpie tool magpie-colab-cli-plugin_execute --session prepared-session --code "print(1 + 1)" --replaySafe true --json
magpie tool magpie-colab-cli-plugin_status --json
```

预检时零 CU、未知余额或冷却账号不会收到代码。提交后遇到 429/配额不足、认证或临时错误，只有 `replaySafe: true` 才尝试下个合格账号；否则停止以避免重复执行。冷却受 `Retry-After` 与上限约束，强制刷新不绕过冷却，恢复后重新参与所选路由。普通 Python 错误和本机安装错误不自动重放。

冷却和事件在单个宿主进程内存中，重启会重置。`magpie quota` 的新 CLI 宿主不共享 gateway 状态，验收切换应读取同一 gateway 的 `status`。取消或超时不证明远端代码未运行；Linux `timeout` 只约束本地 CLI 进程，不能承诺取消远端计算。

## 核查依据

- [Magpie 官方插件文档](https://usemagpie.ai/docs/plugins)：安装、发布和列表约定。
- [v0.1.4682 GUI 插件路由](https://github.com/yetone/magpie/blob/v0.1.4682/internal/gui/plugins.go)：搜索、目录、文件夹选择、添加与 options。
- [v0.1.4682 market.go](https://github.com/yetone/magpie/blob/v0.1.4682/internal/plugin/market.go)：npm 查询/过滤、六小时目录缓存、`MAGPIE_PLUGIN_MARKET`。
- [v0.1.4682 github.go](https://github.com/yetone/magpie/blob/v0.1.4682/internal/plugin/github.go) 和 [catalog.go](https://github.com/yetone/magpie/blob/v0.1.4682/internal/plugin/catalog.go)：GitHub topic 与预生成目录。
- [v0.1.4682 registry.go](https://github.com/yetone/magpie/blob/v0.1.4682/internal/plugin/registry.go)：npm registry 设置和回退。
- [社区 registry 与提交规则](https://github.com/magpie-community/plugins#the-market)。
- [Google 官方 Colab CLI README](https://github.com/googlecolab/google-colab-cli)：平台支持、安装方式、ADC scopes 与 CLI 命令。
- [gcloud ADC 登录文档](https://cloud.google.com/sdk/gcloud/reference/auth/application-default/login)。
- 本仓库 `index.mjs`、`src/colab.mjs`、`src/router.mjs`、`test/plugin.test.mjs` 和 `scripts/magpie-smoke.mjs`：实际工具接口与 mock 验收。
