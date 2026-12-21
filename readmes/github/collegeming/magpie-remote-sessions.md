# magpie-remote-sessions

在 magpie 里查看本机和远程机器上的 agent 会话，并把选中的会话同步到本机，或生成接续文档交给其他 agent。

P1 已实现：

- 设备管理、按主机指纹重连、Linux/macOS 与 Windows 主机下的 WSL 探测
- **本机设备**：自动列出运行 magpie 的这台机器上的 agent 会话，无需 SSH；可直接查看详情和生成接续文档
- opencode / zcode / kimi / dsh / omp 会话列表与批量选择
- **完全同步**：同 agent 无损复制，支持 opencode / kimi / dsh / omp（zcode 留到 P2）
- **接续同步**：跨 agent 生成接续总结 Markdown，用户手动交给本地 agent 继续
- **可选 AI 归纳**：magpie 本地 `/v1` 网关优先，独立 OpenAI-compatible 兜底；模型由用户选择
- 接续文档支持 Full（首次完整总结）和 Delta（多设备往返只总结本段），带 `chain_state` 和 `covered_until`
- 目标 agent 读取 magpie 实际接入列表，显示平台/WSL/版本；同名 Windows/WSL 实例分开
- 路径映射：远程工作目录改写到本地目录，Windows/Linux 分隔符按目标平台处理
- 会话列表按工作目录分组，可折叠；更新时间显示到分钟
- 点击会话行查看远端会话详情：消息、时间、工具调用、附件路径、展开全部

文件同步（把远端工作目录的源码/文档一起复制到本地）规划在 P1.1，界面里暂时禁用。

## 安装

```bash
magpie plugin add github:collegeming/magpie-remote-sessions
```

或从源码目录安装：

```bash
cd /path/to/magpie-remote-sessions
npm install
magpie plugin add /path/to/magpie-remote-sessions
```

然后在 magpie 侧边栏的 Plugins 分组里打开 **Remote Sessions**。修改代码后重启 magpie 或重新加载插件。插件页面的服务监听 `127.0.0.1:3417`，可用插件设置里的 `servicePort` 覆盖。

要求：本地 Node 18+（开发时用 Node 26）；运行插件的主机和远程 Linux/macOS 都需要 Python 3（用于探测和读取 transcript）；Windows 远程主机请配置 WSL 发行版并在该发行版内安装 `python3`。本机探测在 Windows 上优先使用 `py -3` / `python`，读取 Windows 侧的 opencode/zcode/kimi/dsh/omp；WSL 里的 agent 会话请添加为 SSH 设备或由本机探测在 WSL 内运行时读取。

## 使用

0. 打开页面会自动出现“本机”设备并自动探测一次；会话列表、搜索筛选、详情查看与远端设备相同。本机设备只支持“接续同步”（生成 Markdown），不提供“完全同步”。
1. 添加设备：填 host、端口、用户名，选择密码 / 私钥 / SSH Agent。可先点“测试连接”，用当前表单值验证 SSH 连通性，不保存设备。
2. 保存后自动连接，首次连接采用 TOFU，记录 SSH host key 的 SHA-256 指纹。
3. 点“探测会话”读取远程 agent 会话；表格按工作目录分组，可折叠，支持按 agent 筛选、搜索、多选；点会话行查看详情。
4. 地址变化时编辑设备地址重新连接；指纹不匹配会阻断，并在弹窗里确认后才能信任新指纹。
5. 同一设备可以保存多个地址；重连时按顺序尝试，成功地址会被记为当前地址。
6. 选中会话后：
   - **完全同步**：只允许同 agent，把会话数据复制到本机对应 agent；可设置本地工作目录、路径映射和冲突策略。
   - **接续同步**：可跨 agent，读取远端或本机会话内容，生成一份接续总结 Markdown，写到本地目标工作目录。本机生成的文档写到 `<targetWorkdir>/.<sourceAgent>/continue-session/本机/<日期>-<标题>-<短ID>.md`，由用户自己交给目标 agent。

本机接续同步多一个“输出位置”选项：

- **使用源会话的工作目录（默认）**：目标目录取会话原本的项目目录，路径映射自动变成同目录映射。适合在同一项目里新开 agent 会话，或把任务交给另一个 agent 继续。
- **指定目标工作目录**：手动填写目标目录，用于把接续文档放到另一个项目。
- 只有本机设备、且选中会话都属于同一个源工作目录时才提供该选项；多个不同源目录时只能手动指定目标目录。

## 完全同步

只支持同 agent，避免跨 agent 数据库结构不兼容。当前支持：

| 远程 agent | 方式 | 状态 |
|---|---|---|
| opencode | 行级复制 `session_v2`、`session_message`、`project` | 已在隔离库验证，`session list` 可见 |
| kimi | 复制会话目录，改写 `state.json` 与 `wire.jsonl` 路径 | 单元测试通过，真实远端未联调 |
| dsh | 复制会话目录，解压 zstd、改写 JSONL 路径 | 单元测试通过，真实远端未联调 |
| omp | 复制会话 JSONL，改写路径 | 单元测试通过，真实远端未联调 |
| zcode | 行级复制 `session/message/part` | P2，暂不支持 |

opencode 导入使用 opencode 自己的 project id 规则 `sha1("directory:" + 绝对路径)`，导入前用 `VACUUM INTO` 备份本地库，再在事务内写入。导入后需要重启正在运行的 opencode server 才能看到新会话。

## 接续同步

任意 agent → 任意 agent。读取远端 transcript，先生成规则版固定骨架；启用 AI 时，AI 只返回结构化 JSON，由固定渲染器写入同一套章节；AI 失败或校验不通过时整份回退规则版。

接续文档分两种模式：

- **Full**：首次交接，总结整个会话。
- **Delta**：接力链已有上一份文档时，只总结当前 session 这一段；从上一份文档继承 `chain_state`，不重复旧内容。
- 同一 session 恢复后继续交接时，按上一份文档的 `covered_until` 过滤已总结消息。

生成：

```text
<targetWorkdir>/.<sourceAgent>/continue-session/<deviceName>/<YYYY-MM-DD>-<标题>-<短ID>.md
```

本机接续生成的文档额外带第 10 节“查阅原始会话数据（本机）”，给出该 agent 原始会话的存储位置和只读查询方式，接续 agent 对摘要有疑问时可以直接核对原始消息、工具调用和附件：

| Agent | 原始存储 | 说明 |
|---|---|---|
| opencode | `~/.local/share/opencode/opencode.db` | `session_v2`、`session_message`（`data` 是完整 JSON） |
| zcode | `~/.zcode/cli/db/db.sqlite` | `session`、`message`、`part` |
| kimi | `~/.kimi-code/sessions/<slug>/session_<id>/` | `state.json` + `agents/main/wire.jsonl` |
| dsh | `~/.dsh/sessions/<slug>/<id>/session.v*.jsonl[.zstd]` | 首行 header，后续逐行事件 |
| omp | `~/.omp/agent/sessions/<cwd>/<时间>_<id>.jsonl` | 首行 header，后续逐行消息 |

远程设备的接续文档不包含这一节，因为接续 agent 拿不到那台机器的本地路径。

例如远端是 zcode、本地目标是 opencode：

```text
<targetWorkdir>/.zcode/continue-session/办公室-Windows/2026-12-12-会话同步插件开发-ab12cd34.md
```

这份文档由用户自己提交给本地 agent，插件不会自动注入上下文。接续总结默认用规则骨架；启用 AI 时由 AI 填充受约束 JSON，再由固定渲染器写入同一套章节。

### AI 多轮补查

AI 归纳不是一次性总结。首轮 AI 拿到的是按预算裁剪的证据；如果它认为某个结论只能标“声称完成”、命令或路径前后矛盾、或用户目标与后文对不上，可以在 `lookups` 里提出补查：

- 按关键字检索完整会话（不只看裁剪后的证据），命中位置前后各截一段回填；
- 按消息 id 或 `t:<时间戳>` 区间取一段完整消息。

插件在完整会话里找到命中后，把原文作为新一轮证据回给 AI，AI 再修订结构化 JSON；循环轮数由界面“AI 补查轮数”控制，默认 2 轮、最多 4 轮，每轮最多 3 条查询。补查记录（命中了几条、没命中）写进文档第 9 节“原始会话索引”，便于交接方知道 AI 看过哪些片段。

补查只读会话，不会执行命令或读项目文件；补查内容同样受证据预算限制，超出时先丢弃最早的补查结果。轮数越多越慢、越贵，会话证据已经充分时 AI 会返回空 `lookups` 直接结束。

### 委托本地 Agent CLI 生成（质量优先）

除了内置 AI 调用，接续同步还可以把整份接续文档的生成与完善委托给本地 Agent CLI（当前支持 Kimi Code、omp）。界面“总结方式”默认选“委托本地 Agent CLI”，也可以切回“AI 模型直连”。

工作目录固定为 `<DATA_DIR>/handoff-workspace/`（默认 `~/.magpie-remote-sessions/handoff-workspace/`）：

```text
handoff-workspace/
  README.md          目录说明
  AGENTS.md          委托 Agent 必须遵守的接续文档规范（结构、证据、只读查库、多轮自检）
  runs/<runId>/
    task.md          本次任务（源会话、目标目录、路径映射）
    rule-draft.md    规则版骨架
    messages.jsonl   会话消息（每行一条 JSON）
    source.md        原始会话存储位置与只读查询方式（本机会话才有）
    previous.md      上一份接续文档（增量模式）
    handoff.md       Agent 写出的最终文档
```

Agent 的 cwd 是工作目录根，会自动读到 `AGENTS.md`；提示词只要求它读任务文件并把最终文档写入 `runs/<runId>/handoff.md`。插件随后校验输出（front matter、章节 0–9 齐全，本机会话缺少第 10 节时自动补回），再写到目标路径；委托失败会回退 AI 模型（已开启时）或规则版，并在结果里标为降级。

**Agent 可以直接查原始会话数据**：本机会话会生成 `source.md`，给出该 agent 的原始 SQLite / 会话文件路径和只读查询 SQL（如 zcode 的 `C:\Users\colle\.zcode\cli\db\db.sqlite`），Agent 在规范要求下先读原始库核对关键结论，再成稿与自检。实测本机 zcode 会话时，Kimi Code 只读查询了 `session`/`message`/`part`，纠正了骨架里“工具调用 0 条”的遗漏并在第 9 节写下补查记录。远程会话本地拿不到原始库，只能使用导出的 `messages.jsonl`。

**远程会话优先委托远端 CLI**：接续远程设备上的会话时，插件先通过 SSH 检测远端是否有可用的 `kimi` / `omp`：

1. 远端有 → 在远端 `~/.magpie-remote-sessions/handoff-workspace/runs/<id>/` 创建工作目录（上传 `README.md`、`AGENTS.md`、任务与消息），由**远端机器上的 CLI** 生成，它可以直接只读查询那台机器上的原始会话数据库/文件；运行完只取回 `handoff.md`。结果里 `agentLocation=remote`。
2. 远端没有可用 CLI → 回退到**本地 CLI**，此时只能看导出的 `messages.jsonl`（无法直读远端原始库），结果里 `agentLocation=local` 并有警告。
3. 委托失败 → 回退 AI 模型（开启时）或规则版，标降级。

这样既保住“Agent 直查底层会话”的质量优势，也不要求每台远程机器都装 CLI。远端脚本按平台生成：Linux/WSL 用 `sh` 登录环境并探测 PATH；Windows 用 PowerShell 运行。

### 本机设备包含 WSL 中的 agent 会话

Windows 宿主上的“本机”除了 Windows 侧 agent，还会像 magpie 本体一样识别 WSL 里的 agent：

- 枚举 `wsl.exe -l -q` 的发行版（跳过 docker-desktop），在每个发行版内执行 `wsl.exe -d <distro> -- python3 -` 跑同一份 `probe.py`（脚本经 stdin 传入，避免 wsl.exe 引号问题）。
- 读到的会话并入“本机”，带上 `wsl: <发行版>` 标记；Agent 卡片/设备计数自动合并（如 Kimi Code、omp 会显示 WSL Arch 里的会话）；会话行标题旁有 `WSL Arch` 标签，工作目录仍是 WSL 内的 `/home/...`。
- 对 WSL 会话读取 transcript、bili、以及接续同步时的命令执行，会自动走 `wsl.exe -d <发行版> -- sh -c` / `python3 -`（`localExecApi({wslDistro})`），不会拿 Linux 路径给 Windows Python。
- 委托 Agent 时如果会话来自 WSL、且选的是同一发行版里的 CLI（如 `omp:wsl:Arch`），`source.md` 里的 `/home/...` 原始路径可直接只读查询。
- 实测 Windows 宿主：`opencode:wsl:Arch 1391`、`zcode:wsl:Arch 11`、`kimi:wsl:Arch 77`、`dsh:wsl:Arch 94`、`omp:wsl:Arch 1`、`opencode:wsl:Ubuntu 3472` 成功并入。

### DSH 会话标题与子会话

- DSH 会话标题优先取 `session/title`，其次 `subagent/descriptor` 的 `label`，再取第一条真实用户消息（跳过 runtime context / system-reminder / 时间戳提示），最后才回退 `agentPreset`（此前全部退化成 `standard`）。
- DSH header 的 `parentSession` 也识别为 `parentId`，子 agent 会话默认归入“含子会话”。

### API 令牌持久化

`api-token` 保存在数据目录（0600）。插件宿主重启后令牌不变，已打开的页面不会因为旧 `x-mrs-token` 失效而全部 401（“页面令牌无效，请重新打开插件页面”）；升级到该版本后首次重启需重新加载一次页面。

### 子会话过滤

会话列表默认隐藏子 agent / 侧边会话，避免大量子会话淹没主列表：

- zcode 按 `session.task_type` 区分：`subagent_child`、`selection_side_chat` 默认隐藏；`interactive`、`fork`（用户会话）保留。
- 其他 agent（opencode / kimi / dsh / omp）没有 `taskType` 时，有 `parentId` 即视为子会话。
- 列表右上角勾选“含子会话（N）”可临时显示全部；设备卡片、agent 卡片与会话计数默认按顶层会话统计。
- 旧缓存里没有 `taskType` 的 zcode 会话需要点一次“探测会话”刷新后才会按新规则区分 fork 与子会话。
- zcode / opencode 的会话都存于同一个 SQLite 数据库，没有可信的单会话体积；`size` 返回 0，列表“大小”列显示 `—`（旧缓存里的 5.4MB 是此前用“数据库文件大小 ÷ 会话数”估算的错误值）。

### 后台同步任务与进度

接续/完全同步现在是**后台任务**，不再卡在弹窗里等：

- 点击“开始同步”只提交请求并关闭向导，页面右侧弹出“后台任务”面板；收起面板即可继续浏览其他设备/会话，任务继续运行。
- 顶栏“后台任务”和侧栏“同步任务”显示运行中数量，完成后 toast 提示，并可查看结果详情。
- 每个会话显示处理步骤：准备接续文档 → 尝试 bili 压缩上下文 → 读取会话消息 → 生成规则骨架 → 委托本地/远端 Agent 生成（长时间步骤显示“已等待 N 秒”）→ 校验输出 → 写入接续文档；失败时停在出错步骤。
- 后台接口：`POST /api/jobs`（`{deviceId, request}`，`request` 与 `/api/devices/:id/sync` 相同）、`GET /api/jobs`、`GET /api/jobs/:id`；前端每秒轮询。任务记录保存在内存，插件宿主重启后清空。
- 原同步接口 `POST /api/devices/:id/sync` 保留，供脚本/测试同步调用。

CLI 调用方式（已实测 kimi / omp）：

| Agent | 非交互调用 | 说明 |
|---|---|---|
| Kimi Code | `kimi -p "<prompt>"`（cwd=工作目录，可选 `-m <model>`） | `--auto` 不能与 `-p` 组合；`-p` 下可正常读写文件 |
| omp | `omp -p "<prompt>" --no-session --auto-approve`（可选 `--model`） | 已实测读写文件；`--no-session` 避免污染会话列表 |
| opencode | `opencode run --auto --format json "<message>"` | 未接入 |
| dsh | `dsh --profile headless --permission-mode workspace-write "<task>"` | 未接入 |
| zcode | 桌面应用，无 CLI | 不支持委托 |

可用 Agent 列表由 `GET /api/handoff/agents` 返回（`kimi --version` / `omp --version` 探测）；超时由 `MRS_AGENT_TIMEOUT` 控制，默认 30 分钟。

**委托 Agent 列表复用 magpie 数据**：`GET /api/handoff/agents` 先读 magpie 的 agent 列表（`/api/state` + `/api/agents/cli`），筛出 `kimi` / `omp` 类型条目（含 magpie 识别的 WSL 实例，如 `kimi:wsl:Arch`、`omp:wsl:Arch`），再用本地探测确认 CLI 是否真的可执行并补版本；magpie 没列出的本地/WSL 探测结果也会追加。

**支持 WSL 中的 CLI（Windows 宿主）**：Windows 上除了本机 PATH，还会枚举 WSL 发行版（复用 magpie 给出的发行版名 + `wsl.exe -l -q`），在发行版内探测 `kimi` / `omp`。委托 WSL 中的 CLI 时会：
- 把工作目录与运行脚本通过 `/mnt/<盘符>/...` 交给 `wsl.exe -d <发行版> -- sh <run-wsl.sh>`；
- 把 `source.md` 里的 Windows 路径自动转成 `/mnt/c/...`，让 WSL 里的 Agent 也能只读查 Windows 侧原始会话数据库（如 zcode 的 `C:\Users\colle\.zcode\cli\db\db.sqlite`）；
- 下拉框显示 `Kimi Code · WSL Arch 2.10.1` 这类标签，未检测到命令的实例置灰。

**路径与工作目录规则（Windows 宿主）**：

| 对象 | 位置 | 谁写入 | 路径处理 |
|---|---|---|---|
| 接续专用工作目录 `handoff-workspace` | Windows `DATA_DIR`（如 `C:\Users\colle\.magpie-remote-sessions\handoff-workspace`） | 宿主机写入 `AGENTS.md`/任务文件；WSL Agent 写 `runs/<id>/handoff.md` | WSL Agent 通过 `/mnt/<盘符>/...` 访问同一目录；`run-wsl.sh` 内 `cd` 到 `/mnt/c/...`，输出文件由宿主机从 Windows 路径读回并校验 |
| 源/目标工作目录、路径映射 | Windows 路径（如 `E:\...\cusnet`） | 宿主机计算并最终写入接续文档 | `task.md` 末尾自动附“WSL 路径对照”（Windows → `/mnt/<盘符>/...`）；WSL Agent 只写工作目录里的 `handoff.md`，最终文档由宿主机写到目标目录，所以目标路径无需 WSL 直接写 |
| 原始会话存储 `source.md` / 第 10 节 | Windows 路径（如 `C:\Users\colle\.zcode\cli\db\db.sqlite`） | 规则骨架与 `source.md` 保留 Windows 路径 | 第 10 节额外列出“WSL 中访问同一路径”（`/mnt/c/...`）；`source.md` 附 WSL 路径对照和 SQLite WAL 提示 |
| 远程 WSL 会话（SSH 到 WSL 设备） | 远端 POSIX 路径（`/home/...`） | 远端 Agent 写远端工作目录 | 不涉及 Windows/WSL 转换：Agent 运行在会话所在机器上，路径本来就是 POSIX |
| 远程 WSL 会话回退本地 CLI | 宿主 Windows | 本地 Agent 只拿到 `messages.jsonl`，不生成 `source.md` | 不会把 POSIX 路径当 Windows 路径读取；仅有路径映射文字说明 |

实测（Windows 宿主 Node + WSL Arch 的 `omp:wsl:Arch`，本机 zcode 会话）：工作目录自动转到 `/mnt/c/Users/.../AppData/Local/Temp/...`，WSL Agent 只读查询了 `/mnt/c/Users/colle/.zcode/cli/db/db.sqlite`（遇到 WAL 下 `-readonly` 报 disk I/O error，改用 `?immutable=1`），生成章节 0–10 完整的文档并由宿主读回。`omp:wsl:Arch` 这次约 217 秒。

## 压缩上下文探测

探测远端时，`probe/probe.py` 同时检测压缩上下文工具，不执行它们的命令：

- `bili`：查找 PATH 中的 `bili`、`~/.local/bin/bili`、`~/.local/bili-shim/bili.cmd`，以及 WSL 下 `/mnt/c/Users/*` 的 bili 入口和 `billion-context/sessions` 数据目录。
- `DCP`：查找 opencode 的 `storage/plugin/dcp` 状态目录（WSL 原生路径和 `/mnt/c/Users/*`）。
- 探测结果保存在设备的 `compression` 字段，页面的设备标题和 zcode/opencode agent 卡片会显示 `bili` / `DCP` 标记。

**完全同步仍然只读 agent 原生存储**。bili/DCP 是派生数据，不能用于无损迁移。

**接续同步**在远端为 zcode 且检测到 bili 时，先查 `bili sessions ls --json` 按会话 id 预匹配，再调用 `bili export <uuid>` 读取 folded view、中间的 handoff 摘要和压缩块摘要，并在 front matter 写入 `context_source: bili` 和 `context_coverage_json`。bili 列表中没有该会话、导出失败或输出为空时，会记录警告并回退 zcode 原始 transcript。

bili 的 `lastUpdated` 落后于 zcode 会话 `timeUpdated` 超过 60 秒时，插件会再读原生 transcript，按消息时间补上 bili 之后的新消息，并在 coverage 中记录 `freshness.tailMessages`。DCP 目前只探测，不导出。

## AI 环境变量

插件默认使用 magpie 本地网关（`http://127.0.0.1:3425/v1`）；跨主机时读取 `MAGPIE_GATEWAY_KEY` 或 `~/.config/magpie/wsl-key`。也可以用独立 OpenAI-compatible 服务：

- `MRS_AI_BASE_URL`、`MRS_AI_API_KEY`、`MRS_AI_MODEL`：覆盖网关、密钥和模型。
- `MRS_AI_TIMEOUT`：单次模型调用超时，默认 120000ms；大会话实测建议 300000ms。
- `MRS_MAP_BUDGET_CHARS`：参与 map-reduce 的上下文字符预算，默认 480000，最小 120000。

## 数据与安全

- 设备配置：`~/.magpie-remote-sessions/devices.json`
- 本机探测缓存：`~/.magpie-remote-sessions/local-device.json`（只存探测结果与会话索引，不复制会话正文）
- 密码/私钥口令：`~/.magpie-remote-sessions/credentials.json`（目录 0700，文件 0600）
- 插件宿主以当前用户权限运行，能读本机文件、发起网络连接。只安装你信任的插件。
- 私钥路径保存在设备配置里，私钥内容不会复制。
- API 只绑定 `127.0.0.1`；每次启动生成随机 API token，页面从 HTML 的 `mrs-token` meta 读取，并在 `x-mrs-token` 头里携带。没有 token 的请求返回 401。
- 因为 magpie 沙箱 iframe 是 opaque origin，服务保留 `Access-Control-Allow-Origin: *`；安全边界由 token 和仅回环监听承担，不要在其他网页里泄露 token。
- 服务返回的 HTML 带 `frame-ancestors * wails:`，以适配 magpie 桌面窗口的 `wails://localhost`。

## 目录

```text
index.mjs             magpie 页面服务入口
server.mjs            本地 HTTP 服务与 API
lib/devices.mjs       设备/凭据存储、指纹信任
lib/local.mjs         本机设备、Python 探测/transcript/本地执行器
lib/ssh.mjs           ssh2 连接、指纹、多地址重连、执行、SFTP
lib/detect.mjs        Linux/Windows/WSL 检测
lib/probe.mjs         远程 probe 调度与解析
lib/transfer.mjs      远端导出、会话下载、transcript 读取
lib/import.mjs        本地导入与路径改写（opencode/kimi/dsh/omp）
lib/continue.mjs      接续总结生成与落盘
lib/bili.mjs          billion-context 探测结果解析与 folded view 读取
lib/ai.mjs            AI 模型列表、结构化总结与校验
lib/sync.mjs          同步请求校验与批量编排
probe/probe.py        本机/远程执行的 Python 探测脚本
probe/transfer.py     本机/远程导出/transcript Python 脚本
page/index.html       magpie iframe 启动器（导航到本地服务）
page/app.html         实际界面
page/app.js           界面逻辑（含同步向导）
page/style.css        样式
```

## API（P1）

所有 `/api/*` 需要 `x-mrs-token`；`GET /healthz` 不需要，仅用于判断同一插件服务是否已就绪。

- `GET /healthz`（返回 `name`、`version`）

- `GET /api/health`（含 `platform`、`dataDir`）
- `GET /api/ai/status`：AI 开关、已选模型、来源
- `GET /api/handoff/agents`：委托 Agent 可用性（kimi / omp 版本）与工作目录路径
- `POST /api/jobs`：创建后台同步任务（body：`{deviceId, request}`），立即返回任务
- `GET /api/jobs`、`GET /api/jobs/:id`：后台任务列表与进度
- `GET /api/ai/models`：代理 magpie `/v1/models`，返回模型 id、上下文、最大输出；不返回 key
- `PUT /api/ai/settings`：保存 `{model, aiEnabled, autoRecommend}`
- `GET /api/magpie/agents`：magpie 实际接入/启用的 agent，含平台、WSL、版本；30 秒缓存
- `POST /api/connection/test`（body 同设备创建；不保存，返回指纹/OS/hostname）
- `GET|POST /api/devices`：`GET` 第一项固定为本机设备 `{id:"local", local:true, ...}`；本机设备不能编辑、删除或信任指纹
- `PATCH|DELETE /api/devices/:id`（本机返回 400）
- `POST /api/devices/:id/connect`（本机直接返回在线设备）
- `POST /api/devices/:id/probe`（本机执行探测）
- `GET /api/devices/:id/sessions`（本机返回缓存的探测结果）
- `GET /api/devices/:id/sessions/:agent/:sessionId/transcript`：远端或本机会话详情
- `POST /api/devices/:id/trust`（body `{fingerprint}`）
- `POST /api/devices/:id/sync`（本机只允许 `mode=continue`，`mode=complete` 返回 400）

同步请求：

```json
{
  "mode": "complete",
  "sessions": [{ "agent": "opencode", "id": "ses_..." }],
  "targetWorkdir": "/home/colle/proj",
  "targetAgent": "OpenCode · WSL Arch 2.5.1",
  "targetAgentId": "opencode:wsl:Arch",
  "pathMap": [{ "from": "/remote/proj", "to": "/home/colle/proj" }],
  "options": {
    "conflict": "skip",
    "syncFiles": false,
    "chainId": "",
    "previousDoc": "",
    "handoffMode": "auto",
    "useAI": true,
    "model": "auto/deepseek-v4.1-flash",
    "reviewRounds": 2,
    "summarizer": "agent",
    "agentCli": "kimi",
    "agentModel": ""
  }
}
```

- `mode=complete`：`targetAgent` 忽略，按每条会话自己的 agent 导入；zcode 返回失败。
- `mode=continue`：必须给 `targetAgent`（界面提交实际 agent 的显示名，便于写进接续文档）；`targetAgentId` 是唯一实例 id，可选；`targetWorkdir` 是接续文档的输出根目录。
- `handoffMode=auto`：有 `previousDoc` 时 Delta，否则 Full；也可显式 `full`/`delta`。
- `useAI=true` 且选了模型时走 AI；模型不可用、超时、JSON/证据校验失败时回退规则版。
- `options.reviewRounds`：AI 多轮补查轮数，0–4，默认 2；0 表示一次总结。
- `options.summarizer`：`gateway`（默认，AI 模型直连）或 `agent`（委托本地 Agent CLI）；`agentCli` 为 `kimi` 或 `omp`；`agentModel` 可选，留空用 Agent 默认模型。
- 路径映射只有一个源工作目录时，自动映射就是目标工作目录本身；多个源目录时追加各自的 basename，避免互相覆盖。
- `options.syncFiles=true` 目前只返回 warning，P1.1 再实现。
- 返回 `{ok:true, results:[{agent,id,status,target,message,aiUsed,degraded,summarizer,agentCli,agentRunDir,review}], warnings:[]}`；单条失败不影响其他会话。`review` 为 `{rounds,lookups}`，表示实际补查了几轮、几条查询；委托 Agent 时 `agentRunDir` 指向本次工作目录。

指纹变化时 connect/probe/sync 返回 `409 {code:"host_key_changed", oldFingerprint, newFingerprint}`。

## 已知限制

- 插件宿主重启时，旧宿主可能短暂占着 `3417`。新服务会先复用已就绪的同名服务，否则每 2 秒重试，最多约 80 秒；超过后仍被其他程序占用时，页面才会显示连接被拒绝。
- 真实 SSH、真实 Windows/WSL 环境尚未做端到端验证；目前用 mock SSH 服务端和本地 probe/transfer 测试覆盖协议与解析。
- `/api/magpie/agents` 优先读 magpie `/api/state` 与 `/api/agents/cli`；读不到时回退缓存或本地扫描。真实 magpie 运行中的 state 结构尚未联调。
- 会话详情通过远端 transcript 接口读取；真实 SSH 下的详情读取尚未联调，目前用本地样本和假 sshApi 测试。
- 添加设备弹窗已在 `sandbox="allow-scripts"` iframe 中做过完整 E2E：字段联动、测试连接成功/失败、保存后自动连接、取消；不再依赖 form submit（magpie 沙箱没有 `allow-forms`）。
- opencode 完全同步已在隔离库验证；kimi/dsh/omp 的导入有单元测试，但还没有真实远端联调。
- zcode 完全同步未实现（P2）。
- 接续同步读取 bili folded view 时，超大会话（实测最大约 2.2MB / 45–55 万 tokens）可能超过模型上下文。当前默认把参与 map 的上下文压到 48 万字符（`MRS_MAP_BUDGET_CHARS`，保留开头 45% 和结尾 55%，中间标注省略），再按 12 万字符一段做 map-reduce。实测该 2.38MB 会话切成 5 段、共 6 次调用（5 map + 1 reduce），约 9 分钟，prompt 约 22.7 万；默认预算会省略中间约 1.43MB，最终合并仍按 12 万字符裁剪分段摘要。
- bili 只通过官方 `bili export` 读取，不直接访问其 SQLite；导出会冷加载 bili 会话，耗时较长。
- DCP 目前只探测，不作为接续上下文来源；DCP 状态不能脱离 opencode DB 单独还原。
- AI 归纳已接入 magpie 本地 `/v1` 网关，真实网关的 `/v1/models` 和 `/v1/chat/completions` 已实测；AI 输出会做证据/命令/文件/完成状态校验，校验失败或超时会回退规则版。真实 2.38MB bili 大会话已跑通 5 段 map + 1 次 reduce，生成完整交接文档。
- AI 总结仍不能保证语义完全正确；`claimed` 只代表助手声称，交接后仍需在目标端检查文件和运行验证命令。
- 交接正文不附完整 AI 质量报告。证据粒度、丢弃命令/文件、未知证据 id 等内部诊断保留在同步结果 `warnings` 中；正文只在“风险”里保留复核提示和覆盖范围提示。
- 文件同步未实现（P1.1）；跳板机、系统钥匙串、代理转发未实现。
- 远程机器没有 `python3` 时探测/导出失败，不会退回 shell 解析。
- 远程 Windows 原生 agent 数据目录未解析；WSL 通过 `wsl.exe -d <distro> -- python3 -` 探测。
- 本机探测依赖运行插件主机上的 Python 3；Windows 侧的 WSL agent 会话不会自动并入本机列表（请添加为 SSH 设备，或在 WSL 内运行插件/探测）。本机接续同步已在 WSL 真实数据上验证 dsh transcript 和规则接续；本机 zcode+bili 与 AI 接续仍需在 Windows 插件宿主上实测。

## 开发

```bash
MAGPIE_REMOTE_SESSIONS_HOME=/tmp/mrs-dev PORT=3417 node server.mjs
npm test                 # 单元测试
```

打开 `http://127.0.0.1:3417/` 可直接使用独立页面；从 magpie 打开时由 `page/index.html` 启动器导航过去。

## 已知限制（委托 Agent）

- 委托 Agent 当前只支持 Kimi Code / omp（本机或 Windows 宿主下的 WSL 实例）；opencode、dsh 调用方式已调研但未接入，zcode 无 CLI。WSL 委托链路的路径转换与脚本已实现并单测覆盖，但尚未在 Windows 宿主上做真实 WSL 端到端联调。
- 远程会话优先委托远端 CLI 直读远端数据库；远端没有可用 CLI 时回退本地 CLI（只能看 `messages.jsonl`）。远端执行路径（PowerShell 脚本、SFTP 上传/下载）已在单测模拟，尚未做真实 SSH 端到端联调。
- 委托 Agent 每次运行约 1–2 分钟，超时默认 30 分钟；失败会回退 AI 模型或规则版并标为降级。
- 后台任务记录只在内存中，插件宿主重启后会清空；任务进行中重启服务不会续跑。
- Windows 上 `bili sessions ls --json` / `bili export` 冷启动实测约 85 秒起，已将超时放宽到 5 分钟；zcode+bili 的接续任务可能先花约 2–3 分钟读 bili。
