# Penguin Go for Magpie

将 [Penguin Go](https://go.penguin.ooo) 接入 Magpie / Agent2API 的供应商插件，供应商 ID 为 `penguin-go`，npm 包名为 `magpie-plugin-penguin-go`。

插件把宿主发送的 OpenAI Chat Completions 请求转换为 Penguin Go 的 MMSP 请求，并将回复还原为流式 SSE 或普通 JSON。账号、模型选择和客户端接入由宿主管理。

- [npm 包](https://www.npmjs.com/package/magpie-plugin-penguin-go)
- [源码与问题反馈](https://github.com/YisRime/magpie-plugin-penguin-go)
- [开发与配置](docs/DEVELOPMENT.md)
- [维护与发布](docs/RELEASING.md)
- [版本记录](CHANGELOG.md)

## 功能

| 能力 | 说明 |
| --- | --- |
| 对话与工具调用 | 支持文本、模型允许的图片输入、思考内容、并行工具调用及工具结果回传 |
| 响应格式 | 支持 OpenAI Chat Completions 流式与非流式响应，保留上游错误状态及可用的错误代码 |
| 模型目录 | 登录后从 Penguin Go 查询当前账号可用的对话模型，补充已知模型的上下文、视觉与推理档位 |
| 登录方式 | 浏览器登录、网页 Cookie、API Key 三种方式 |
| 余额 | 有网页会话时显示通用余额、Google 专用额度和今日签到状态 |
| 每日签到 | 通过宿主调用签到钩子，按北京时间计算下一次签到时间 |
| 会话续期 | 有可用的认证中心会话或邮箱状态时尝试续期；失效且无法恢复时需要重新登录 |
| 协议兼容 | 转换 Gemini 工具参数 Schema，在同一进程内保留部分模型多轮思考与工具调用需要的签名信息 |

插件没有第三方运行时依赖。宿主负责加载插件及提供 OpenAI 兼容模型适配器。

## 安装

### 从 Magpie 安装

1. 打开 **插件**，搜索 `magpie-plugin-penguin-go`，核对 npm 包名和本仓库地址后安装。
2. 搜索尚未更新时，在添加插件的位置直接填入 `magpie-plugin-penguin-go`。
3. 启用插件，在 **Penguin Go** 供应商下添加账号，选择下文的一种登录方式。

也可以使用 Magpie 命令行：

```bash
magpie plugin add magpie-plugin-penguin-go
magpie plugin login penguin-go
```

若需固定版本，使用 `magpie-plugin-penguin-go@1.0.0`。固定版本不会随普通的新版本提示自动变化，更新操作以宿主的设置为准。

安装入口的具体文字可能随 Magpie / Agent2API 版本变化。使用旧版宿主时，请确认它支持本插件使用的认证、用量和签到钩子；OpenCode 本身会忽略 Magpie 扩展的用量、续期和签到钩子。

### 从 GitHub 或本地安装

GitHub 安装地址：

```text
github:YisRime/magpie-plugin-penguin-go#v1.0.0
```

开发时可以添加仓库目录；离线分发可以在仓库内执行 `npm pack`，将生成的 `.tgz` 文件交给宿主安装。例如 `1.0.0` 的文件名是：

```text
magpie-plugin-penguin-go-1.0.0.tgz
```

支持本地包地址的安装框可填写 `file:D:/Downloads/magpie-plugin-penguin-go-1.0.0.tgz`。不要把账号配置或登录信息一起打包。

## 登录

| 方式 | 对话与模型列表 | 余额与签到 | 适合场景 |
| --- | --- | --- | --- |
| 浏览器登录 | 支持 | 支持 | 本机有图形界面和 Chrome / Edge 等兼容浏览器 |
| 网页 Cookie | 支持 | 支持 | 已在网页登录，或宿主无法启动浏览器 |
| API Key | 支持 | 不支持 | 服务器、无图形界面环境，或只需要对话 |

### 浏览器登录

选择 **Penguin Go 浏览器登录**，在自动打开的独立窗口中完成登录。插件检测到 Penguin Go 会话后，会读取或创建可用的 API Key、保存账号，并关闭该窗口。等待登录的时间上限为 5 分钟，宿主也可能提前取消登录。

浏览器选择顺序：

1. 环境变量 `PENGUIN_GO_BROWSER` 指定的可执行文件。
2. 系统常见安装位置中的 Chrome，然后是 Edge。
3. macOS / Linux 上的 Chromium 常见路径。

通常无需手动设置。浏览器装在自定义目录时，可以在启动宿主前设置 `PENGUIN_GO_BROWSER` 为浏览器可执行文件的完整路径，然后重启宿主。

该流程需要通过本地浏览器调试接口读取会话，因此会创建独立配置目录和窗口；系统默认浏览器设置不会改变上述检测顺序，也不会直接复用你平常浏览器的登录状态。正常结束或取消时会尝试关闭本次启动的进程并清理临时配置目录。

Magpie 使用自己的插件运行时。若自行通过 Node.js 加载插件，浏览器登录还要求运行时提供全局 `WebSocket`，建议使用 Node.js 24；包声明的 Node.js 20 下限不代表所有版本都默认提供这项浏览器能力。

### 网页 Cookie 登录

1. 在浏览器访问 `https://go.penguin.ooo` 并登录。
2. 打开开发者工具的 **Network / 网络** 面板，刷新页面，选择发往该站点的已登录请求。
3. 复制请求头里的完整 `Cookie` 值，填入插件的 Cookie 输入框。
4. API Key 可以留空，插件会尝试读取已有密钥或创建一个专用密钥；也可以自行填写。

输入支持整段 Cookie、带 `Cookie:` 前缀的请求头文本，以及包含 `cookie` 或 `session` 字符串字段的 JSON。JSON 字段里也应填写完整的 Cookie 请求头值。

Cookie 具有账号访问权限，仅填写到本机宿主的登录框。Cookie 失效且没有可用的恢复信息时，需要重新登录并复制新的 Cookie。

### API Key 登录

在 Penguin Go 面板创建或复制 API Key，选择插件的 **API Key** 登录方式并粘贴密钥。插件会通过模型接口验证它是否可用。

仅 API Key 登录不包含网页会话，无法读取面板余额或执行每日签到。这时用量区域会显示相应提示，需要这些功能时请改用浏览器或 Cookie 登录。

## 使用

登录后，在宿主的模型列表中选择 `penguin-go/<模型 ID>`。模型是否可用、是否支持图片或推理档位，以当前账号查询到的列表和上游实际能力为准。

Magpie 命令行可以检查账号与模型，并发送一个小请求验证连通性：

```bash
magpie plugin
magpie provider test penguin-go
magpie quota
```

`provider test` 会向上游发送请求，可能消耗账号额度。

余额卡片区分通用余额与 Google 专用额度。仅有 Google 额度时，通用余额为零不会据此阻止 Gemini 模型；Google 额度也不意味着其他模型可用。签到是否自动调度由宿主决定，插件提供查询和执行签到的接口。

浏览器或 Cookie 登录时，还会尝试确认上游面板提供的活动奖励；是否有活动、能否领取、实际奖励均由 Penguin Go 决定。插件不承诺固定赠送额度。

## 更新

在 Magpie 的已安装插件中检查并安装更新；是否自动更新由该插件的自动更新开关决定。命令行可使用：

```bash
magpie plugin update
```

更新后查看账号与模型状态。若提示网页会话过期，重新登录即可；重新安装插件通常无法修复已过期的上游会话。

## 常见问题

### 搜索不到插件

先按完整 npm 包名 `magpie-plugin-penguin-go` 添加。npm 搜索索引与 Magpie 的缓存更新可能有延迟，包可以直接安装并不意味着已经出现在搜索结果中。

npm 搜索与 GitHub 发现列表是不同入口。GitHub 发现列表要求公开的非 fork 仓库、根目录的 `package.json` 和 `magpie-plugin` topic；单独发布到 npm 不会自动满足 GitHub 列表的条件。参见 [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins#publish)。

### 没有检测到浏览器，或登录窗口直接关闭

检查 Chrome / Edge 是否安装在当前机器上，确认宿主运行的用户具有图形桌面权限。自定义安装位置可通过 `PENGUIN_GO_BROWSER` 指定。远程服务器建议使用 Cookie 或 API Key 登录。

如果出现 `WebSocket is not defined`，请更新宿主运行时；自行运行时使用 Node.js 24。取消、关窗或超过等待时间后，重新发起登录。

### 登录成功但余额或签到不可用

先确认采用的不是仅 API Key 登录。然后检查网页会话是否过期，必要时重新登录。插件只有在保存了可用的认证中心会话，或能够重新访问原邮箱时，才可能自动恢复登录；普通邮箱地址本身不足以保证自动续期。

### 工具调用报 Schema 错误

Gemini 工具参数会进行兼容转换，但外部 `$ref`、缺失引用和循环引用仍会被明确拒绝并返回 HTTP 400。优先检查客户端生成的工具定义；模型只支持的 Schema 子集也可能随上游变化。

### 网络、代理或 HTTP/2 连接异常

先检查宿主与 `go.penguin.ooo` 的连通性及代理设置。插件支持持久 HTTP/2 连接，并会在部分传输失败时回退到宿主 `fetch`；需要排查或明确使用宿主请求路径时，可将插件选项设为 `{"http2": false}`。具体设置方法见 [开发与配置](docs/DEVELOPMENT.md)。

## 支持范围

- 插件实现的是 Chat Completions 与 MMSP 的转换。其他 API 的客户端应由宿主完成适配。
- 模型列表、价格、额度、活动、认证流程和服务可用性由 Penguin Go 提供。
- 登录界面目前不提供临时邮箱自动注册入口；相关内部模块用于已有账号的兼容与恢复逻辑。
- 默认登录与续期不附带邀请码。只有显式配置 `inviteCode` 时，相关登录流程才会传入该值。

提交问题时，请提供宿主版本、插件版本、登录方式和已去除敏感信息的错误内容；不要附带 Cookie、API Key、认证中心会话或邮箱凭据。

## 开发与许可

开发环境、目录结构、插件选项和测试方法见 [开发与配置](docs/DEVELOPMENT.md)，自动发布与失败处理见 [维护与发布](docs/RELEASING.md)。

本项目使用 [MIT License](LICENSE)。
