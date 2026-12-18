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
| `generate-ducc`、`generate-ducx`、`generate-dush`、`generate-dupi` | `scripts/du-generate-auth` 向鉴权服务取，计费记为对应的 agent | `~/.comate/login-user` 下的登录态；`bash`、`curl`、`jq`；插件目录里 `cp .env.example .env` 后填好 |
| 其他源（`dush`、`hermes`、`duoc` 等） | 用 ducc 签（签不了用 ducx），只把 `source` 改成所选的源 | 同 ducc/ducx |
| 额度查询 | 用来显示今日、本周和各客户端的用量，以及模型状态页上各模型的倍率。取 cookie：先从 ego lite 导入（它已登录 OneAPI，并打开了 cookie 读取开关），导入不了再打开浏览器走统一认证 | `ego-browser` 能运行，或 Chrome、Edge、Brave、Chromium |

借用 header 的规则（哪些源能借、`untrusted` 和来源为空的不算）见 `docs/SOURCES.md`。

## 账号

- 每个计费源登录一次就是一个账号，名字是 `<用户名> - <源>`；再登录同一个源只替换它自己。
- 账号之间不共享 header，也不互相兜底：某个账号签不了就拒绝它的请求，magpie 换下一个账号。
- 要固定用哪个源：在 magpie 里把它设为「首选」，或停用别的账号。
- 本月额度按 header 里的用户名查，不用登录额度查询；用量明细和倍率用额度查询的 cookie 读（所有账号共用）；没有 cookie 时插件会自动试一次从 ego lite 导入。
  额度只显示在「首选」账号上。

## 脚本

- `./scripts/du-env <token|header|pair|refresh> [ducc|ducx|dush]`：给其他客户端取凭证（需要 `jq`；
  Node.js 版是 `./scripts/du-env.node`）。缓存在 `~/.cache/du-env/credentials.<来源>.json`，
  `DU_ENV_HEADER_TTL`（秒，`0` 为每次重取）可缩短复用时间。
- `bun run models:diff`：对比 `lib/models.mjs` 和网关的模型列表、models.dev，打印要手工改的行。
  网关新增模型时用它生成新行。

## 排查

| 现象 | 处理 |
| --- | --- |
| magpie 返回 403：`is not one of the models ticked for Baidu OneAPI` | magpie 只转发勾选了的模型，在 Baidu OneAPI 的模型列表里勾选它 |
| 网关返回 503：「当前分组 default 下模型 … 暂无可用渠道」 | 你的分组没有这个模型，换一个 |
| 返回 401 且带 `X-Magpie-Sign-In: expired` | header 过期，又签不出新的。确认客户端还能用，再登录一次这个计费源 |

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `MAGPIE_DUCC_PATH` / `MAGPIE_DUCX_PATH` | 客户端可执行文件（支持 `~/` 和 PATH 上的名字）；不设时找 PATH，再找 Comate 的安装位置 |
| `MAGPIE_GENERATE_AUTH_PATH` | `generate-*` 运行的脚本，默认插件目录下的 `scripts/du-generate-auth` |
| `BAIDU_CC_USERNAME` / `BAIDU_CC_SERVER_ENV` / `DU_VERSION` | 传给 `du-generate-auth`：多个登录态时指定用户、`test` 用测试环境、服务端返回 426 时覆盖客户端版本 |
| `DU_ENV_FILE` | `du-generate-auth` 读的 `.env`，默认插件目录下的 `.env` |
| `MAGPIE_ONEAPI_HOME` | 客户端运行时的 HOME；magpie 在沙箱 HOME 下运行时设成真正的 HOME |
| `MAGPIE_ONEAPI_BASE` | 网关地址，默认 `https://oneapi-comate.baidu-int.com/v1` |
| `MAGPIE_ONEAPI_BROWSER` | 额度查询登录用的浏览器，不设时按平台找（macOS 先找 ego lite）Chrome、Edge、Brave、Chromium |
| `MAGPIE_ONEAPI_EGO` | 导入 cookie 用的 `ego-browser`，不设时找 PATH，再找 `~/.local/bin`；设成不存在的路径就不用 ego lite |
| `MAGPIE_ONEAPI_DATA_DIR` | 插件存数据（额度 cookie）的目录，默认 `~/.config/magpie/plugin/baidu-oneapi` |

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
