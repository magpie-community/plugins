# magpie-remote-sessions

在 magpie 里通过 SSH 查看远程机器上的 agent 会话，并把选中的会话同步到本机。

P1 已实现：

- 设备管理、按主机指纹重连、Linux/macOS 与 Windows 主机下的 WSL 探测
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

要求：本地 Node 18+（开发时用 Node 26）；远程 Linux/macOS 有 `python3`；Windows 原生探测尚未实现，Windows 主机请配置 WSL 发行版并在该发行版内安装 `python3`。

## 使用

1. 添加设备：填 host、端口、用户名，选择密码 / 私钥 / SSH Agent。可先点“测试连接”，用当前表单值验证 SSH 连通性，不保存设备。
2. 保存后自动连接，首次连接采用 TOFU，记录 SSH host key 的 SHA-256 指纹。
3. 点“探测会话”读取远程 agent 会话；表格按工作目录分组，可折叠，支持按 agent 筛选、搜索、多选；点会话行查看详情。
4. 地址变化时编辑设备地址重新连接；指纹不匹配会阻断，并在弹窗里确认后才能信任新指纹。
5. 同一设备可以保存多个地址；重连时按顺序尝试，成功地址会被记为当前地址。
6. 选中会话后：
   - **完全同步**：只允许同 agent，把会话数据复制到本机对应 agent；可设置本地工作目录、路径映射和冲突策略。
   - **接续同步**：可跨 agent，读取远端会话内容，生成一份接续总结 Markdown，写到本地目标工作目录。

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

例如远端是 zcode、本地目标是 opencode：

```text
<targetWorkdir>/.zcode/continue-session/办公室-Windows/2026-12-12-会话同步插件开发-ab12cd34.md
```

这份文档由用户自己提交给本地 agent，插件不会自动注入上下文。接续总结默认用规则骨架；启用 AI 时由 AI 填充受约束 JSON，再由固定渲染器写入同一套章节。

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
lib/ssh.mjs           ssh2 连接、指纹、多地址重连、执行、SFTP
lib/detect.mjs        Linux/Windows/WSL 检测
lib/probe.mjs         远程 probe 调度与解析
lib/transfer.mjs      远端导出、会话下载、transcript 读取
lib/import.mjs        本地导入与路径改写（opencode/kimi/dsh/omp）
lib/continue.mjs      接续总结生成与落盘
lib/bili.mjs          billion-context 探测结果解析与 folded view 读取
lib/ai.mjs            AI 模型列表、结构化总结与校验
lib/sync.mjs          同步请求校验与批量编排
probe/probe.py        远程执行的 Python 探测脚本
probe/transfer.py     远程导出/transcript Python 脚本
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
- `GET /api/ai/models`：代理 magpie `/v1/models`，返回模型 id、上下文、最大输出；不返回 key
- `PUT /api/ai/settings`：保存 `{model, aiEnabled, autoRecommend}`
- `GET /api/magpie/agents`：magpie 实际接入/启用的 agent，含平台、WSL、版本；30 秒缓存
- `POST /api/connection/test`（body 同设备创建；不保存，返回指纹/OS/hostname）
- `GET|POST /api/devices`
- `PATCH|DELETE /api/devices/:id`
- `POST /api/devices/:id/connect`
- `POST /api/devices/:id/probe`
- `GET /api/devices/:id/sessions`
- `GET /api/devices/:id/sessions/:agent/:sessionId/transcript`：远端会话详情
- `POST /api/devices/:id/trust`（body `{fingerprint}`）
- `POST /api/devices/:id/sync`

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
    "model": "auto/deepseek-v4.1-flash"
  }
}
```

- `mode=complete`：`targetAgent` 忽略，按每条会话自己的 agent 导入；zcode 返回失败。
- `mode=continue`：必须给 `targetAgent`（界面提交实际 agent 的显示名，便于写进接续文档）；`targetAgentId` 是唯一实例 id，可选；`targetWorkdir` 是接续文档的输出根目录。
- `handoffMode=auto`：有 `previousDoc` 时 Delta，否则 Full；也可显式 `full`/`delta`。
- `useAI=true` 且选了模型时走 AI；模型不可用、超时、JSON/证据校验失败时回退规则版。
- 路径映射只有一个源工作目录时，自动映射就是目标工作目录本身；多个源目录时追加各自的 basename，避免互相覆盖。
- `options.syncFiles=true` 目前只返回 warning，P1.1 再实现。
- 返回 `{ok:true, results:[{agent,id,status,target,message}], warnings:[]}`；单条失败不影响其他会话。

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
- Windows 原生 agent 数据目录未解析；WSL 通过 `wsl.exe -d <distro> -- python3 -` 探测。

## 开发

```bash
MAGPIE_REMOTE_SESSIONS_HOME=/tmp/mrs-dev PORT=3417 node server.mjs
npm test                 # 单元测试
```

打开 `http://127.0.0.1:3417/` 可直接使用独立页面；从 magpie 打开时由 `page/index.html` 启动器导航过去。
