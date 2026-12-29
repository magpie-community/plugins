# Magpie 额度续跑

`magpie-quota-resume` 是一个 Magpie 插件。它观察指定 Codex 账号的 5 小时额度，在额度耗尽并到达重置时间后，经 Magpie 网关发送一次续跑请求。

## 工作方式

1. 默认关闭。只有启用监控后才会在额度耗尽时安排续跑。
2. 通过 `GET /v1/magpie/quotas?kept=1` 读取 Magpie 保存的额度。
3. 已用比例达到阈值且拿到未来的重置时间后，安排“重置时间 + 等待秒数”。
4. 到期后尝试刷新额度，再向 `POST /v1/responses` 发送请求，并用 `X-Magpie-Account` 锁定所选账号。
5. 请求成功返回 `id` 后，把它保存为下一次的 `previous_response_id`。同一个重置周期只自动发送一次。
6. 429、网络拒绝和 5xx 按配置重试；401、403、400 等确定性错误会停止。超时等无法判断请求是否已到达网关的情况会锁定，要求用户确认后才能再次启用。

插件只发送 Responses API 请求，不附加工具，也不会接管已经运行的 Codex CLI、IDE 或 Magpie 会话。要让模型延续同一条上下文，需要配置 `previous_response_id`，或者把必要上下文写进续跑提示。它不能代替编码代理执行文件修改。

## 安装

公开 GitHub 仓库可以直接安装：

```sh
magpie plugin add github:nbiwx/magpie-quota-resume
```

在 Magpie 页面中，也可以在“插件 -> 发现 -> 添加插件”里填写：

```text
github:nbiwx/magpie-quota-resume
```

本地目录可以由 Magpie 就地加载：

```sh
magpie plugin add /absolute/path/to/magpie-quota-resume
```

如果要移动安装包，先把它解压到一个长期保留的目录，再安装解压后的 `package` 目录：

```sh
mkdir magpie-quota-resume
tar -xzf magpie-quota-resume-0.1.0.tgz -C magpie-quota-resume
magpie plugin add /absolute/path/to/magpie-quota-resume/package
```

本地插件采用就地加载，请保留这个目录。在 Docker 中运行时，把包解压到容器可持久访问的位置，再在容器内执行对应的安装命令。不要直接把 `.tgz` 传给 `magpie plugin add`；部分 Magpie 版本会把它当作 JavaScript 模块加载。

## 首次配置

1. 打开 Magpie 的“额度续跑”页面。
2. 选择 Codex 账号和模型。
3. 填写续跑提示。已有 Responses API 上下文时填写 `previous_response_id`，否则先用一段包含任务背景的提示。
4. 先点“试发一次”验证账号、模型和提示确实可用。试发会真实消耗一次额度。
5. 再启用自动续跑。自动续跑只在观察到 5 小时额度耗尽后生效，额度充足时不会发送。

凭据仍由 Magpie 管理。插件不读取 Codex 登录文件，也不需要 OpenAI API key。

## 数据与选项

默认数据目录：

| 环境 | 目录 |
| --- | --- |
| Magpie Docker | `/config/state/magpie-quota-resume` |
| Linux | `$XDG_STATE_HOME/magpie-quota-resume`，未设置时为 `~/.local/state/magpie-quota-resume` |
| macOS | 同上 |
| Windows | `%LOCALAPPDATA%\magpie-quota-resume` |

可以用 `QUOTA_RESUME_DATA_DIR` 覆盖。状态文件包含续跑提示、上一响应 ID 和最后一次输出预览，以 `0600` 保存。

插件只有一个 Magpie 选项：`port`，默认 `18420`，只绑定 `127.0.0.1`。修改示例：

```sh
magpie plugin options magpie-quota-resume '{"port": 18421}'
```

## 安全约束

- 自动续跑默认关闭，启用和试发按钮都需要二次点击。
- 服务只监听回环地址，校验回环 Host、随机页面令牌和请求来源。
- 请求发送前写入“发送中”状态。进程在请求途中退出后，重启不会自动重发。
- 每个额度周期使用稳定的幂等键；响应 ID 和输出预览只保存在本地状态中。
- 日志不记录提示正文、响应正文或凭据。
- 请求设置 `tools: []`，并设置最大输出 token，避免插件触发工具执行或无限输出。

## 开发

```sh
npm test
npm run check
```

测试使用模拟 Magpie 网关，不会访问真实账号。
