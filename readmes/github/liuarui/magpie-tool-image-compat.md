# Magpie 纯图片工具结果兼容插件

版本：1.0.0。类型：Gateway Middleware（网关中间件）。无第三方运行时依赖；JavaScript 由 Magpie 自带的中间件引擎执行。GitHub 仓库安装由 Magpie 管理，无需手动运行 npm install。

用于缓解 OpenCode Go 拒绝 Responses 纯图片工具结果的格式问题，典型报错为：

```text
OpenCode Go: Validation failed: input/119/output: must be string;
input/119/output: must be array; input/119/output: must match a schema in anyOf
```

## 修改范围

插件在请求发往上游之前执行，不依赖错误正文匹配或失败后的重试。

仅处理输入协议为 Responses 的请求，并检查 `input[]` 中 `function_call_output` / `custom_tool_call_output` 的 `output` 数组。仅当数组恰好包含一张 `input_image`，且其余元素全部是空白 `input_text` 时，前插：

```json
{"type":"input_text","text":"Image attached."}
```

原图片、call_id、扩展字段、模型、工具声明、路由、密钥和其他内容均不主动修改；已带非空文字、包含多张图片、文件或未知类型的结果不改。所有历史匹配项一起处理，重复执行不会重复添加文字。无匹配时返回 undefined，让 Magpie 保持原始请求字节；有修改时 Magpie 会重新序列化 JSON。

插件不读取文件或环境变量，不执行网络请求，不记录请求或图片，不修改聊天存档。它作用于经过这台网关的所有匹配 Responses 请求，不只某一个模型或分组。

## 在 Magpie 插件页安装（推荐）

打开**需要处理请求的那台远端 Magpie** 的插件管理页，在手动安装入口输入：

```text
github:liuarui/magpie-tool-image-compat
```

点击安装，确认插件已启用并识别为 middleware。安装后无需再手动上传 JS 文件，也不需要登录新的模型账号。

仓库通过 GitHub Topic `magpie-plugin` 参与社区目录发现；等待目录收录及客户端缓存刷新后，可搜索 `magpie-tool-image-compat` 或 `Tool Image Compatibility` 安装。如果暂时没有搜索结果，手动输入上面的仓库安装串即可，无需等待收录，也无需发布 npm。

**本地和远端的插件配置不会因为网关转发而自动同步。** 如果当前插件页属于本机 Magpie，在这里安装只会装到本机；要装到远端，请使用远端的插件管理界面或下面的远端命令行。

## 远端命令行安装（GitHub）

在远端、以运行 gateway 的同一个用户及配置环境执行：

```sh
magpie plugin add github:liuarui/magpie-tool-image-compat
magpie plugin on github:liuarui/magpie-tool-image-compat
magpie plugin list
```

Docker 官方镜像可在容器内执行，替换实际容器名：

```sh
docker exec magpie-container /magpie plugin add github:liuarui/magpie-tool-image-compat
docker exec magpie-container /magpie plugin on github:liuarui/magpie-tool-image-compat
docker exec magpie-container /magpie plugin list
```

仓库安装需要远端可访问 GitHub 及 Magpie 所需的安装运行时下载源；安装运行时由 Magpie 管理。若运行环境无法联网，可改用下方单文件安装。

## 远端单文件安装（离线备选）

只需上传 `tool-image-compat.middleware.js`。建议把文件放在 Magpie 服务用户可读的持久目录，下面命令中的路径按实际上传位置调整：

```sh
magpie plugin add /opt/magpie-plugins/tool-image-compat.middleware.js
magpie plugin on /opt/magpie-plugins/tool-image-compat.middleware.js
magpie plugin list
```

必须使用运行远端 gateway 的同一个用户、配置目录和环境执行命令，尤其注意服务的 HOME、XDG_CONFIG_HOME 或 portable 配置。不要误在另一用户的空配置目录注册。

**注册不会复制插件文件。安装后不要移动或删除文件，也不要放在 /tmp。** 不需要改 provider 或 API key，不需要安装 OpenCode 登录插件。Magpie 正常会在后续请求中热加载（约 1 秒内）；不要为了安装它重启生产服务。

Magpie v0.1.4064 和 v0.1.6067 的源码均具备本插件所需的 onRequest / 单文件中间件 API。远端若不识别该类型，先检查版本与中间件支持；这不代表所有更早版本都兼容。

## Docker 单文件安装示例

官方镜像通常将 `/config` 作为持久配置卷。宿主机和容器内路径不同，注册时必须使用容器内路径。将 `magpie-container` 换成实际容器名；若镜像中的命令不是 `/magpie`，按实际路径调整：

```sh
docker exec magpie-container mkdir -p /config/custom-plugins
docker cp ./tool-image-compat.middleware.js magpie-container:/config/custom-plugins/tool-image-compat.middleware.js
docker exec magpie-container /magpie plugin add /config/custom-plugins/tool-image-compat.middleware.js
docker exec magpie-container /magpie plugin on /config/custom-plugins/tool-image-compat.middleware.js
docker exec magpie-container /magpie plugin list
```

确认该 `/config` 实际已挂载持久卷，并确认执行用户、文件权限和配置环境与 gateway 进程一致。安装只需上述单个 JS 文件，不必上传整个测试目录。

## 验收与回滚

1. 在远端插件列表确认该插件已启用、识别为 middleware，且没有加载错误。若该版本提供总的 JS middleware 开关，也应保持开启。
2. 回到原 Codex 会话，沿原来的“本机 Magpie → 远端 Magpie → OpenCode Go”路径重试；历史里的匹配工具结果会在发出时处理，不必删聊天。
3. 若仍有相同 400，先确认请求确实经过安装插件的 gateway、输入协议为 Responses、插件无失败计数；也可能不是本插件对应的格式问题，不要据此删图片或关隐私脱敏。

GitHub 仓库安装可在插件页关闭或移除，也可执行：

```sh
magpie plugin off github:liuarui/magpie-tool-image-compat
magpie plugin rm github:liuarui/magpie-tool-image-compat
```

单文件安装使用注册时相同的绝对路径关闭或移除：

```sh
magpie plugin off /opt/magpie-plugins/tool-image-compat.middleware.js
magpie plugin rm /opt/magpie-plugins/tool-image-compat.middleware.js
```

Docker 内的回滚应使用容器内 `/config/custom-plugins/...` 路径和 `/magpie` 命令。

## 边界

- 不保证修复所有 `input/N/output` 错误：错误类型相似不等于实际数据形状相同。
- 不为不支持图片的模型增加视觉能力，也不修复 null/对象 output、所有数组均被拒绝或其他 schema 问题。
- 仅处理已经以 Responses 进入网关的请求。本插件不处理 Anthropic、Chat 或 Gemini 输入稍后被 Magpie 翻译成 Responses 才产生的纯图片结果。
- 不覆盖绕过该网关的客户端、Magpie 自身不走 agent middleware 的内部请求，或插件之后又被其他组件重写出的新问题。
- Middleware 引擎加载失败、超时或抛错时，Magpie 通常保留原请求继续发送，因此安装成功不等于真实请求一定已修复。

## 本地回归测试

仅运行测试需要 Node.js 18+，无需安装依赖：

```sh
node --test tests/middleware.test.mjs
```

用例覆盖两种工具结果、空白文字、已有文字、多图片、文件与未知类型、异常输入、历史批量处理、幂等性、原对象不变和无关字段保留。

## 交付验证

- Node.js v20.20.2：45 项回归测试全部通过。
- 已安装的 Magpie v0.1.6067：实际中间件引擎识别并加载 `onRequest`。
- 使用该 Magpie 可执行文件、隔离的临时配置和本地模拟上游：24 项 HTTP 用例全部通过，覆盖转发请求头、流式与非流式响应、图片及历史保留、每次请求仅一次上游调用。
- 同一个隔离网关中，未启用插件时模拟上游返回对应 schema 400；启用后通过；热禁用后恢复原来的 400，无需重启。

这些验证不调用真实模型，不使用真实账号或生产配置，也不代表已经验证你的远端实例或 OpenCode Go 真实上游。模拟上游只复现本插件针对的数据形状限制。

可选：在测试环境用你自己的 Magpie 可执行文件重复集成验证；此命令会创建临时配置、启动临时网关和本地模拟上游，然后清理：

```sh
node tests/magpie-e2e.mjs /absolute/path/to/magpie
```

参考：[Magpie 中间件文档](https://usemagpie.ai/docs/plugins#middleware)、[上游问题 #9361](https://github.com/yetone/magpie/issues/9361)。
