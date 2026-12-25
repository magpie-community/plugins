# magpie-plugin-du

Baidu OneAPI 的 magpie 插件 provider（`baidu-oneapi`）。每个请求带上 ducc 或 ducx 签发的 token 和 `comate_custom_header`；也可以选 `generate-*`，由 `scripts/du-generate-auth` 直接向鉴权服务取，不需要装客户端。

## 安装和登录

按场景整理的详细使用步骤与排障手册见 [docs/USAGE.md](docs/USAGE.md)。

```sh
magpie plugin add github:elonnzhang/magpie-plugin-du   # 或本地目录；固定版本加 #<ref>
# magpie plugin login baidu-oneapi                         # 选计费源，或「额度查询」
```

> 去 供应商 -> 新增供应商 -> Baidu OneAPI

![Baidu OneAPI 登录计费源选择](docs/image.png)

模型写作 `baidu-oneapi/<model>`，例如 `baidu-oneapi/Opus 5.5`。

| 选项 | 怎么取 header | 需要什么 |
| --- | --- | --- |
| `ducc`、`ducx` | 运行对应客户端 | 客户端已登录、能用 |
| `generate-ducc`、`generate-ducx`、`generate-dush`、`generate-dupi` | `scripts/du-generate-auth` 向鉴权服务取，计费记为对应的 agent | `~/.comate/login-user` 下的登录态；macOS/Linux 需要 `bash`、`curl`、`jq`，Windows 使用随插件提供的 Node.js 版本；插件目录里 `cp .env.example .env` 后填好 |
| 其他源（`dush`、`hermes`、`duoc` 等） | 用 ducc 签（签不了用 ducx），只把 `source` 改成所选的源 | 同 ducc/ducx |
| 额度查询 | 用来显示今日、本周和各客户端的用量，以及模型状态页上各模型的倍率。取 cookie：先从运行中的 ego lite 导入（未启动时不拉起；需已登录 OneAPI 并打开 cookie 读取开关），导入不了再打开浏览器走统一认证 | `ego-browser` 能运行，或 Chrome、Edge、Brave、Chromium |

借用 header 的规则（哪些源能借、`untrusted` 和来源为空的不算）见 `docs/SOURCES.md`。

## 账号

- 每个计费源登录一次就是一个账号，名字是 `<用户名> - <源>`；再登录同一个源只替换它自己。
- 续期时会核对用户名。按模型跨源时，只复用同一用户名的签名。无法确认用户名时会按回退策略处理。
- 「首选」决定 magpie 优先选哪个账号。要固定计费源，请先关闭模型规则，再只启用目标账号。
- 本月额度按 header 里的用户名查，不用登录额度查询；用量明细和倍率用额度查询的 cookie 读（所有账号共用）；没有 cookie 时插件会自动试一次从 ego lite 导入。
  额度只显示在「首选」账号上。

## 按模型设置计费源

在 magpie 的 **设置 → 插件 → Baidu OneAPI · 模型计费源**（或在顶部 **插件** 页点击 Options，或运行 `magpie plugin options magpie-plugin-du '<json>'`）中可以按模型指定计费源，默认规则为 Claude 系列（`Claude*`、`Opus*`、`Fable*`）走 `ducc`，GPT 系列（`gpt-*`）走 `ducx`，DeepSeek 系列（`deepseek-*`）走 `dush`，其余模型走当前账号的源。

- 面板保存 `modelSourceRules` 有序数组。精确模型名优先，通配符 `*` 按数组顺序匹配，均忽略大小写。`source` 设为 `""` 或 `null` 可沿用当前账号，`"modelSourceRules": []` 可关闭所有规则。仍支持旧版 `modelSources` 对象，详见 [使用说明](docs/USAGE.md)。
- 命中可借用源（`dush`、`duoc`、`dupi`、`hermes` 等）时直接复用当前账号签名并改写 `source`；命中另一个强校验源（如当前为 `ducc` 账号、模型指定 `ducx`）时，自动调用对应签名方并缓存到数据目录的 `signer-creds.json`。
- 目标签名方不可用或外部凭证重签后仍遇到 401 时，默认回退到当前账号。设置 `"modelSourceFallback": "error"` 可改为返回 503。外部源返回 403 时保留上游响应。
- 同一面板也提供 **ego lite 导入 Cookie**（`"egoLiteImport"`）：默认 `"running"`（仅 ego lite 已运行时导入，不自动拉起），可切为 `"launch"`（允许自动拉起）或 `"off"`（关闭 ego lite 导入）。

## 脚本

- `./scripts/du-env <token|header|pair|refresh> [ducc|ducx|dush]`：给其他客户端取凭证（需要 `jq`；
  Node.js 版是 `./scripts/du-env.node`，Windows 用 `node scripts/du-env.mjs`）。缓存在客户端主目录下的 `.cache/du-env/credentials.<来源>.json`，
  `DU_ENV_HEADER_TTL`（秒，`0` 为每次重取）可缩短复用时间。
- `bun run models:diff`：对比 `lib/models.mjs` 和网关的模型列表、models.dev，打印要手工改的行。
  网关新增模型时用它生成新行。

## 排查

| 现象 | 处理 |
| --- | --- |
| Codex 报 `x-codex-routing-hint` 编码错误并回退到 HTTPS | 用 `magpie models codex` 中的英文 ID，例如 `baidu-oneapi/gpt-6.3-astra-low-risk`。旧会话仍使用中文 ID 时，重启 Codex 后重新选模型 |
| magpie 返回 403：`is not one of the models ticked for Baidu OneAPI` | magpie 只转发勾选了的模型，在 Baidu OneAPI 的模型列表里勾选它 |
| 403 `Collaborative subagents are not allowed` | 当前 API key 所属分组未开放协作子代理。提供请求 ID 和时间给 OneAPI 管理员核对分组权限，无需提供密钥 |
| 网关返回 503：「当前分组 default 下模型 … 暂无可用渠道」 | 你的分组没有这个模型，换一个 |
| 返回 401 且带 `X-Magpie-Sign-In: expired` | header 过期，又签不出新的。确认客户端还能用，再登录一次这个计费源 |

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `MAGPIE_DUCC_PATH` / `MAGPIE_DUCX_PATH` | 客户端可执行文件（支持 `~/` 和 PATH 上的名字）；不设时找 PATH，再找 Comate 的安装位置 |
| `MAGPIE_GENERATE_AUTH_PATH` | `generate-*` 的签发脚本。Windows 默认用 `scripts/du-generate-auth.mjs`，macOS/Linux 默认用 `scripts/du-generate-auth` |
| `BAIDU_CC_USERNAME` / `BAIDU_CC_SERVER_ENV` / `DU_VERSION` | 传给 `du-generate-auth`：多个登录态时指定用户、`test` 用测试环境、服务端返回 426 时覆盖客户端版本 |
| `DU_ENV_FILE` | `du-generate-auth` 读的 `.env`，默认插件目录下的 `.env` |
| `MAGPIE_ONEAPI_HOME` | 客户端运行时的 HOME；magpie 在沙箱 HOME 下运行时设成真正的 HOME |
| `MAGPIE_ONEAPI_BASE` | 网关地址，默认 `https://oneapi-comate.baidu-int.com/v1` |
| `MAGPIE_ONEAPI_BROWSER` | 额度查询登录用的浏览器，不设时按平台找（macOS 先找 ego lite）Chrome、Edge、Brave、Chromium |
| `MAGPIE_ONEAPI_EGO` | 导入 cookie 用的 `ego-browser`，不设时找 PATH，再找 `~/.local/bin`；设成不存在的路径就不用 ego lite |
| `MAGPIE_ONEAPI_DATA_DIR` | 额度 Cookie 和外部签名缓存目录，默认 `~/.config/magpie/plugin/baidu-oneapi` |

## 限制

- 没有 `cost`，Usage 里价格为 0。`lib/models.mjs` 的上限是厂商规格，网关可能给得更少；
  `variants` 未验证 magpie 会传成网关认的思考参数。
- 已有内置或自定义的 `baidu-oneapi` 时，插件的 id 会变成 `baidu-oneapi-plugin`，引用它的 agent 配置要迁移。
- 快速取凭证依赖客户端 launcher 未公开的行为（不行时退回调用一次模型的完整运行）。
- Windows 和 GUI 登录流程未验证。

## 测试

```sh
bun test
```

只用假客户端、假脚本、假浏览器和本地 HTTP 服务，不运行真实客户端，也不访问网络。README 里写到的路径、
环境变量和常量由 `test/repo.test.mjs` 核对，环境变量表要列全插件读的每一个。
