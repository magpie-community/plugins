# dsh-cuckoo

![dsh-cuckoo](docs/assets/banner.jpg)

[中文](README.md) | [English](README.en.md)

把 capy 的免费模型接进 DSH（DeepSeek Harness），并在 DSH 里提供一整套管理页：账号登录、出口检测、模型目录、Cuko API 网关。

## 这是什么

DSH 通过 LlmAdapter 认识 provider。这个插件注册了两类 provider：

- `cuckoo`：capy 直连，把所有 capy 账号的免费模型聚在一处；同时它也作为兼容路由保留。
- `capy-<别名>`：每个 capy 账号一条独立路由，模型选择器里能直接看出是哪个账号在供货。

另外，页面上添加的每个 Cuko API v1 网关也会各自成为一条 provider，路由名为 `cuko-<网关id>`。

模型 id 统一是 `cukoo/<别名>/<模型>`，例如：

    cukoo/wangyongpengaliyuncom/deepseek/deepseek-v4.1-flash-ads

## 功能

- 多 capy 账号：一个账号一个别名，各自独立 provider，互不影响。
- 宿主登录：临时 Chrome 配置 + CDP 抓取会话，登录完自动清理，不依赖 DSH 桌面壳。
- 思考强度：按模型声明 low / high / max 档位，DSH 里可选，选择结果随每轮请求以 `model.reasoningMode` 发给 capy。
- 上下文用量：把 provider 报的整段 prompt 用量喂给 DSH 的 token-meter，界面上的上下文占用环因此有分子；模型声明的容量提供分母。
- Cuko API 网关：任何实现 `GET /v1/models` 与 `POST /v1/responses`（SSE）的服务都能挂进来，只发增量输入，续接靠对方返回的 `providerSessionId`。
- Magpie 插件：管理页「Magpie 插件」可浏览 / 安装 magpie 社区的「订阅」provider 插件（反代）。插件自带登录、模型和请求转发，模型路由为 `cuckoo-magpie-<providerId>`（多账号加后缀）。
- 热重载：改 `lib/` 下的代码不需要重启 DSH，插件自己重建并重建注册。

## 安装

插件装在 DSH 的 profile 里，不走全局安装。先启动一次 DSH 让它生成 profile（桌面板默认是 ~/.dsh/profiles/desktop），然后：

    pnpm add dsh-cuckoo@0.0.3 --dir "$env:USERPROFILE\.dsh\profiles\desktop"

再把 dsh-cuckoo 加进该 profile 的 package.json 里的 dsh.profile.bundles 数组：

    "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-cuckoo"]

重启 DSH，新建会话那一行就会出现入口按钮。

也可以直接在 DSH 的 Plugins 页面里搜索安装，它内部做的就是这两步。

注意：npm install -g dsh-cuckoo 不生效，DSH 只从 profile 的 node_modules 解析插件。

## 配置与数据

运行数据全部落在 `DSH_CUCKOO_DATA` 指定的目录，默认是 `~/.dsh/cuckoo`，仓库里不写任何运行时文件：

    accounts.json   账号、组织、设备
    jams.json       会话与 capy jam 的绑定
    settings.json   网关、代理、提示词覆盖、容量覆盖、思考档位
    build/          热重载的构建产物
    magpie/         Magpie 插件：plugins/（pnpm 安装）、auth.json、state.json、pnpm-store/

## 管理页

新建会话那一行有个入口按钮，点开是全屏管理页，包含：账号列表与登录、出口 IP 检测、模型目录与容量、Cuko 网关增删与拉取模型、代理设置。

## Magpie 插件

管理页左侧「Magpie 插件」：订阅市场来自 magpie-community/plugins 的 registry.json，只列带 provider 的「订阅」插件（反代）。已安装列表可启停、卸载，展开是插件提供的 provider、账号与登录按钮（API Key / OAuth，多账号）。

- 插件装到 `~/.dsh/cuckoo/magpie/plugins`，用 DSH 自带运行时的 pnpm 安装；数据目录 `~/.dsh/cuckoo/magpie/`。
- 加载器是独立 Node 子进程（`lib/magpie/loader-host.js`），按 OpenCode 1.x 插件约定调用 auth / provider.models / loader.fetch；不依赖 magpie 本体，也不读写 magpie 的数据。
- 每个账号注册一条路由 `cuckoo-magpie-<providerId>`，模型 id 用插件原生的 id；支持 Anthropic Messages / OpenAI Chat Completions / OpenAI Responses 三种线协议（按模型的 npm 分派）。
- provider 展示名直接使用插件 `config.provider[id].name`（`lib/magpie/display-name.js` 仅做「插件 name → 回退 provider id」通用回退），不做任何按 provider id 写死的内置展示名映射或 locale 翻译；插件原始 `name` 与 provider id 不变。
- 只做 provider 反代：不支持 magpie 的 middleware / tools / page / agent 插件；usage / checkin / options 留到之后。

## 开发

    npm run build:client      # 重新生成 client/client.js

`lib/` 下的改动由插件自己的 watcher 接管：重建到数据目录、换一代实例，先释放旧一代再装新的。注意入口本身（`lib/index.js`、`lib/hotload.js`）的改动仍需重启一次。

## 许可证

本项目使用 GNU Affero General Public License v3.0（AGPL-3.0）。

- 完整协议全文：[LICENSE](LICENSE)
- 官方说明：https://www.gnu.org/licenses/agpl-3.0.html

要点：你可以自由使用、修改、分发；但如果你把它作为网络服务提供给他人使用，必须向使用者提供对应源码，且衍生作品同样以 AGPL-3.0 发布。

## 交流

| 微信群 | QQ 群：250383183 |
| --- | --- |
| ![微信群](docs/assets/wechat-group.jpg) | ![QQ 群](docs/assets/qq-group.jpg) |
