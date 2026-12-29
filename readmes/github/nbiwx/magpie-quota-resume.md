# Magpie 额度续跑

选择一个本机 Codex 主会话，在 5 小时额度恢复后，向该会话发送一次续跑指令。默认关闭。

## 工作方式

1. 默认关闭。只有启用监控后才会在额度耗尽时安排续跑。
2. 通过 `GET /v1/magpie/quotas?kept=1` 读取 Magpie 保存的额度。
3. 已用比例达到阈值且拿到未来的重置时间后，安排“重置时间 + 等待秒数”。
4. 到期后尝试刷新额度。只有读数时间已到重置时间且用量低于阈值，才向 `POST /v1/responses` 发送请求，并用 `X-Magpie-Account` 锁定所选账号。读数缺失或过旧时按重试间隔复查。
5. 请求成功返回 `id` 后，把它保存为下一次的 `previous_response_id`。同一个重置周期只自动发送一次。
6. 429、网络拒绝和 5xx 按配置重试；401、403、400 等确定性错误会停止。超时等无法判断请求是否已到达网关的情况会锁定，要求用户确认后才能再次启用。

以上网关发送流程适用于高级 API 模式。原生会话模式通过本机 Codex CLI 在原目录执行 `codex exec --sandbox workspace-write resume --json <线程 UUID> -`，会消耗额度并可修改项目文件。喜鹊选中的账号仅用于监控，请自行确认本机 CLI 使用同一账号。会话标题和目录用于本地选择，配置会保存线程 ID 和目录。

## 在喜鹊内更新

通过 GitHub 默认分支安装后，在「插件 → 已安装」启用「额度续跑」，点击「全部更新」或在插件详情开启「自动更新」。喜鹊按分支最新提交检查更新，GitHub 查询有十分钟缓存。更新后在页面核对版本和绑定的任务。

固定到提交的安装来源不会跟随主分支。本地文件夹来源需要更新该目录内容后关闭再开启插件。不要删除本地状态目录。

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
tar -xzf magpie-quota-resume-0.2.2.tgz -C magpie-quota-resume
magpie plugin add /absolute/path/to/magpie-quota-resume/package
```

本地插件采用就地加载，请保留这个目录。在 Docker 中运行时，把包解压到容器可持久访问的位置，再在容器内执行对应的安装命令。不要直接把 `.tgz` 传给 `magpie plugin add`；部分 Magpie 版本会把它当作 JavaScript 模块加载。

## 首次配置

1. 打开 Magpie 的“额度续跑”页面。
2. 选择监控账号，点击「立即检查」。预计耗尽时间按本窗口已用比例和读数时间线性估算，缺少开始时间时用重置时间倒推五小时。用量速度变化会影响预测。
3. 点击「读取会话」，按标题、时间、目录选择一项。插件结合喜鹊 sessions 和本机 Codex 记录筛选主会话。喜鹊服务需要能访问同一用户的 Codex 数据目录、CLI 和项目。
4. 保存后启用并二次确认。监控期间显示有条件的最早时间。达到阈值且所选会话有额度中断记录时才排期。若日志缺少错误记录，只有确定该任务已因额度停止时才勾选手动确认并启用。
5. 重置后需有新读数确认恢复。任务有新活动会取消本次执行。成功一轮后停止。保持喜鹊服务运行。

高级 API 模式需要模型及已有的 `previous_response_id`，试发会消耗额度。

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

插件只有一个 Magpie 选项：`port`，默认 `18421`，只绑定 `127.0.0.1`。修改示例：

```sh
magpie plugin options magpie-quota-resume '{"port": 18422}'
```

## 安全约束

0.1.3 支持喜鹊沙盒的 `Origin: null` 预检。只有插件服务的 API 路径允许该来源读取响应，每个业务请求仍须提供页面令牌。账号通过宿主网关 `/v1/magpie/accounts?provider=codex&models=1` 获取，老版本缺少模型字段时回退到 `/v1/models`。模型读取失败时可单独刷新账号。选择账号、模型后点击「立即检查」会在未启用时保存配置并读取额度。

- 自动续跑默认关闭，启用和试发按钮都需要二次点击。
- 服务只监听回环地址，校验回环 Host、随机页面令牌和请求来源。
- 请求发送前写入“发送中”状态。进程在请求途中退出后，重启不会自动重发。
- 每个额度周期使用稳定的幂等键；响应 ID 和输出预览只保存在本地状态中。
- 日志不记录提示正文、响应正文或凭据。
- API 模式设置 `tools: []` 和最大输出 token。原生模式使用本机 Codex 工具和工作区写入沙盒。

## 开发

```sh
npm test
npm run check
```

测试使用模拟 Magpie 网关，不会访问真实账号。
