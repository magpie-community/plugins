# Magpie × 叠号 · Muse 视频号池

把**本机 Muse 号池网关**接进 [magpie](https://usemagpie.ai/docs/plugins)，作为其他 agent 的**视频生成模型**。装好之后，magpie 管理的每个 agent（Codex、Claude Code、OpenCode……）都能选到 `muse-video-pool/muse-video` 这个视频模型；magpie 自己的 `/v1/videos`、模型列表（`?kind=video`）和 `generate_video` 工具也都能用它。

## 它是怎么分工的

magpie 插件运行在 magpie 的 Bun 插件宿主里，只能声明 provider、登录方式和每个请求的 `fetch`，**拿不到叠号里每个账号的 WebView 登录态**。所以整条链路拆成两半：

```
其他 agent ──► magpie 网关 (127.0.0.1:3425)
                  │  本插件：provider 声明 + 请求转发/翻译
                  ▼
            本机号池网关 (默认 127.0.0.1:1412/v1)
                  │  叠号侧服务：账号槽位、轮询、冷却、换号
                  ▼
            叠号里的多个 Muse 账号
```

- **号池在叠号侧**：账号隔离、轮询、额度耗尽换号、冷却，都由本机号池网关负责。本插件不登录 muse.ai、不读 Cookie、不保存任何 Muse 账号凭据。
- **magpie 侧再叠一层**：在 magpie 里登录多次（不同网关地址/不同 key）就是多个账号，magpie 自己做故障转移和用量统计。
- 插件额外把**聊天形状的请求翻译成视频任务**：只会发 chat completions 的 agent 选中这个模型、发一句话（可带参考图），插件会建视频任务、等它完成，再把成片地址作为助手消息返回。

## 长视频分段协调

单个账号可能只能生成 30 秒。请求更长时（`seconds` 字段或提示词里写“90秒”），插件会按每个账号的单段上限切段、并行派给不同账号，每段带统一协调要求（同一角色、风格、叙事承接），全部就绪后让号池桥剪辑拼接，agent 拿到拼好的完整视频和分段清单。用量卡片按账号显示单段上限、额度和空闲状态，还有「号池状态/刷新账号」按钮；号池忙碌度会上报给 magpie 路由。更多优化点见 [docs/optimizations.md](docs/optimizations.md)。

失败与断线现状：某段失败或中途断线时，先看用量卡片与分段清单确认停在哪一段；当前版本未承诺失败段自动换账号重试、断线后按原任务续查，遇到失败请保留分段清单后重新派活，不要反复连点派活。

## 自己选号池账号（和叠号分组）

在 magpie 供应商页登录插件时就能选账号：插件加载时先自动识别本机叠号，桥在运行的话直接弹出下拉选择——全部已加入账号、每个叠号分组、每个单个账号，或者自定义组合；桥没开时登录不出现任何填写栏，直接下一步，默认用全部已加入号池的账号；用量卡片会提示先运行桥版、开桥、勾账号再刷新。分组用的是叠号里现成的群聊分组，在叠号里增减成员即可，不用改 magpie 配置。选择会随请求发给号池网关（`x-muse-pool-accounts` / `x-muse-pool-groups` 头和建任务的 `pool_accounts` / `pool_groups`），不同 agent 用不同登录就能各选各的子集。选了不存在的账号或分组，用量卡片会直接报名字。也可以用环境变量 `MUSE_VIDEO_POOL_ACCOUNTS="小号一,@视频组"`。

## 和叠号接通（不用复制 token）

叠号侧桥开启时会在叠号自己的数据目录写一个配对文件 `magpie-bridge.json`（端口+token）。插件和叠号在同一台电脑上，加载时自动读它，所以接通顺序只有：打开带桥的叠号（便携版，不覆盖原版安装）→ 设置里打开 Magpie 桥开关、勾选进号池的账号 → 回 magpie 供应商页登录插件，下拉选账号或分组，保存。地址和 token 都不用手填，登录页也没有这些输入框；配对文件读不到时退回自动探测端口。

## 自动识别本机叠号

没填网关地址时，插件会自动探本机叠号：先探叠号 Magpie 桥（`127.0.0.1:19733/magpie/health`，命中就直接用它，地址都不用填），再探浏览器桥（17865）和本地 MCP（19732）确认叠号是否在运行。只探到后两者时，用量卡片会提示去叠号设置里打开 Magpie 桥。叠号侧桥的设计（自动给每个 Muse 账号建 `magpie-muse` 旁聊、任务自动分配到空闲账号）见 [docs/diehao-magpie-bridge.md](docs/diehao-magpie-bridge.md)。

## 本机号池网关需要提供什么

任意 OpenAI 兼容网关即可，接口约定：

| 接口 | 说明 |
| --- | --- |
| `POST {base}/videos` | 建视频任务，返回 `{ "id": "...", "status": "queued" }`。请求体含 `model`、`prompt`，可选 `input_reference`（首帧图）、`seconds`、`size` |
| `GET {base}/videos/{id}` | 查任务，`status` 为 `completed` 时可带 `url` |
| `GET {base}/videos/{id}/content` | 成片字节（任务没给 `url` 时插件用这个地址） |
| `GET {base}/models` | `{ "data": [{ "id": "muse-video" }] }`，id 含 `video` 的会被列为视频模型 |

网关建任务路径插件会自动试 `POST /v1/videos` 与 `POST /v1/videos/generations`，登录时不用选。

## 安装

1. **下载桥**：不用手动下载：在 magpie 供应商卡片点「一键安装并启动桥」，插件自动从桥仓库 [Release v0.2.0](https://github.com/aswwabop/multi-agent-account-manager-magpie/releases/tag/v0.2.0) 下载对应系统桥包、解压到叠号目录 `magpie-bridge`（找不到叠号目录则装到用户数据目录）并启动；已有桥则直接启动。桥仓库：[aswwabop/multi-agent-account-manager-magpie](https://github.com/aswwabop/multi-agent-account-manager-magpie)。
2. **在 magpie 装插件**：在 magpie 插件页搜索本插件安装，或用命令行 `magpie plugin add <本仓库地址或本地文件夹>`，然后 `magpie plugin login muse-video-pool`。
3. **选叠号目录安装桥**：登录不用填目录，在供应商卡片点「一键安装并启动桥」即可，插件自动下载解压启动；也可点「选择叠号目录并安装桥」用文件管理器选根目录。桥装进 `magpie-bridge` 子文件夹并带标记清单，只新增这一个文件夹、不改叠号原有文件。卸载：先关桥版退出桥，在 magpie 供应商卡片点「卸载桥」整夹删除叠号目录下的 `magpie-bridge` 子文件夹，再在 magpie 移除/停用插件，最后删下载解压的发行包；重新运行原版即可恢复原样。不要手动逐个删叠号原有文件。
4. **开桥勾账号**：关掉原版叠号，运行 `magpie-bridge` 文件夹里的桥版程序（与原版共用数据、不用重登，两者不要同时开；macOS 未签名需右键选「打开」），在设置里打开 Magpie 桥开关，勾选要加入号池的 Muse 账号并填单段秒数。建议先只勾一个小号试。
5. **选账号保存**：回 magpie 插件登录，下拉选账号或叠号分组保存，地址与 token 由插件自动配对，不用复制。其他 agent 选 `Magpie × 叠号 · Muse 视频号池 / muse-video` 即可派活；也可直接调 magpie 网关：

```powershell
curl http://127.0.0.1:3425/v1/models?kind=video -H "Authorization: Bearer magpie-test"
curl http://127.0.0.1:3425/v1/videos -H "Authorization: Bearer magpie-test" `
  -H "Content-Type: application/json" `
  -d '{"model":"muse-video-pool/muse-video","prompt":"a lighthouse at dusk, waves"}'
```

### 第一次试跑

真机状态：Windows 真机短视频尚未实测验证，请按顺序试，不要一上来派长视频。第一步空跑自检：开桥勾一个小号，回 magpie 保存后看用量卡片账号与状态正常、网关连通，再派活。第二步单账号短视频：只勾一个小号派一条短视频，确认成片能回 agent 页面，再逐步加账号与时长。

## 配置

登录没有密钥栏，只选账号/分组，网关地址与建任务路径都自动识别（旧登录保存的地址继续兼容）。高级用户可用插件选项或环境变量覆盖默认值：

```powershell
magpie plugin options magpie-muse-video-pool '{"baseUrl":"http://127.0.0.1:1412/v1","videoPath":"videos","waitMs":180000}'
$env:MUSE_VIDEO_POOL_BASE_URL = "http://127.0.0.1:1412/v1"
$env:MUSE_VIDEO_POOL_VIDEO_PATH = "videos"   # 或 videos/generations
$env:MUSE_VIDEO_POOL_WAIT_MS = "180000"      # 聊天翻译时最长等成片的时间
```

## 开发与测试

```powershell
npm test   # node --test，含 mock 号池网关端到端测试（开发附录：scripts/mock-pool.mjs 仅供本地调试，不是正式安装路径）
```

改完插件后，在 magpie 应用里把插件关掉再打开即可加载新代码；命令行每次都会重新加载文件夹里的版本。

## 说明

- 网关没启动时登录也能保存，用量卡片会直接写明网关连不上，不会假装正常。
- 每个账号并发上限 2（`magpie.maxConcurrency`），真正的账号级并发由号池网关控制。
- 请确认这种用法符合 Muse 的服务条款；账号被限流或封禁的风险由使用者承担。
