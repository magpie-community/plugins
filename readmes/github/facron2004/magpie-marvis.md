# 腾讯 Marvis TENCENT · magpie 供应商插件

**把腾讯 Marvis（应用宝 AI 助手）的 models 接进 [magpie](https://usemagpie.ai) / OpenCode —— 直接用可读模型名（如 `Deepseek V4.1 Flash 1214`、`Hy 4.1 Flash`），不用 API key，用 QQ 或微信登录。**

```
多款模型    Deepseek V4.1 Flash Auto 自动路由 + DeepSeek / 混元 / 视觉系列
1M 上下文   七条主力（两条视觉是 32k）
1000 万/天  一个号的计费 token；缓存免费、输入输出五折 ≈ 实际 2000 万–5000 万
免 API key  QQ / 微信授权即用，登录态存在 ~/.config/magpie/plugin-auth.json
```

> 非官方插件。Marvis 是腾讯的产品，这里只是把它自己的模型网关接到 magpie 上，与腾讯无关。

## 功能

- **免 key 登录** —— QQ / 微信 扫码授权，也能直接从本机 Marvis 客户端导入
- **可读模型名** —— 模型列表直接用可读模型名（如 `Hy 4.1 Flash`、`Deepseek V4.1 Flash 1214`），不带 `marvis-` 前缀；上游槽位照旧按真实 id 路由
- **思考三挡** —— `reasoning_effort` 支持 low / high / max，`reasoning_content` 原样透出
- **工具调用 + 识图** —— 自适应双通道：`/v1/chat/completions` 开放时走官方模板文本桥接（保留你选的原生 DeepSeek / 混元槽位与长上下文）；该入口被上游收紧封禁（`4100406`）时，**同一请求内自动切到 `/v1/messages` 原生 `tools` 内部槽通道**（不折文本工具目录、原生 `tool_calls`、原生识图、带缓存），通道恢复后自动切回。原生通道内置稳定器：①上游流式参数分片偶发丢块（`apply_patch` 缺 `input`、少闭括号等）时聚合校验 `JSON` 与 `required` 字段并自动转非流式补发完整参数（正文 `content` 照常实时流式）；②上游把 `<tool_call>` 标签碎片当正文返回时，在插件侧直接截留或本地还原成真实 `tool_calls`，还原不了或为空白时自动非流式换槽补问，**绝不让 Magpie `textcalls` 把标签吞成空响应导致 DSH `EMPTY_RESPONSE`**，也不给客户端发半截 JSON。文本桥接侧兼容 `<tool_call>`/`<toolcall>`、`<parameter>`、DSML 多 `<invoke>` 拆分、裸 `<invoke>`、`[Tool Call: …]`、严格裸参数 JSON，并自动拆 `arguments` 套娃、清洗历史坏参数
- **反代稳定性（双通道互切 + 原生槽次备 + 上下文溢出压缩）** —— 原生内部槽优先 `qwen-memory-compression-int8`（~256k 上下文、无思考空耗、支持识图与缓存），故障自动换 `observation-compress-model`；严格归一上游参数雷区（合并多条 `system`/`developer`、剔 `developer`、`required` 转 `auto` 防重复调用死循环、出口原生重复 `tool_calls` 去重）；文本桥接保留空回复/过早截断/坏工具块/`should_compress` 重问与正文示例零宽保护；`ECONNRESET` 自动换新 uskey 快重试 1 次；会话超出当前通道窗口时回标准 `context_length_exceeded` 让 DSH 自动压缩上下文（不冷却账号），两通道同时被上游拒时回明确说明的 `upstream_policy`（非密钥失效、不冷却账号、路由组可切换）
- **system 提示词可用** —— 调用方的 system / developer 文本原样保留并折进首条 user 的 `[System Instructions]` 块（`system` 字段本身留给上游白名单要求的官方 `read_file` 模板原文）
- **额度条准确** —— 读 `/v3/marvis_get_wallet` 的四个字段，空号就显示空
- **多账号** —— 每个账号独立额度，额度耗尽按路由策略切号；同一客户端设备只保留一个有效登录态（见下方登录说明）
- **可换上游** —— `MARVIS_UPSTREAM_BASE_URL` 可指向本机网关或中转

## 模型

**Marvis 系列模型** —— 显示名直接用可读模型名；登录后跟随平台目录上下架。

| 显示名 | 定位 | 上下文 | 工具 | 识图 |
|---|---|---|---|---|
| `Deepseek V4.1 Flash Auto` | 自动路由（推荐） | 1M | ✓ | ✓ |
| `Deepseek V4.1 Flash 1214` | 专业均衡 | 1M | ✓ | ✓ |
| `Deepseek V4.1 Flash 1017` | 轻快 | 1M | ✓ | ✓ |
| `Deepseek V4.1 Flash H20` | 旗舰深度 | 1M | ✓ | ✓ |
| `Deepseek V4 Flash` | 基础轻量 | 1M | ✓ | ✓ |
| `Hy 4` | 旗舰通用 | 1M | ✓ | ✓ |
| `Hy 4.1 Flash` | 极速 | 1M | ✓ | ✓ |
| `Hunyuan Vision 2.0` | 视觉 | 32k | ✗ | ✓ |
| `Qwen3 Vision` | 视觉轻量 | 32k | ✓ | ✓ |

三条要知道的：

- **`Deepseek V4.1 Flash Auto` 是服务端自动路由** —— 按任务难度自动选择模型；要固定档位就选具体的模型条目
- **显示名不是上游 id** —— 发出去的 `model` 仍是上游槽位名；旧显示名（含 0.3.15/0.3.16 的 `marvis-*` 与 0.3.14 的 `marvis-auto` / `marvis-ultra` 等纯代号）升级后仍会自动归一成对应槽位，老路由不受影响；另有 `Deepseek V4.1 Flash 261017`（稳定备用）、`Deepseek V4 Flash 260731` / `Hy 3`（兼容旧槽位）等条目
- **优先选固定档位** —— 想要稳定输出就选 `Deepseek V4.1 Flash H20` / `Deepseek V4.1 Flash 1214` / `Hy 4` 等显式条目，不依赖自动路由的账号快照

> 全量目录以 `magpie plugin list` 为准；模型随平台上下架，这里只列当前实测在的。

## 额度

一个号每天 **1000 万计费 token**。计费 = 缓存读取 ×0 + （未命中输入 + 输出）×0.5，所以实际能跑 2000 万～5000 万 token，缓存命中越多越省。耗尽后上游回 **403**，换个号或等刷新即可，不是封号。

## 安装

在 magpie 的 **插件 → 发现** 搜 **腾讯 Marvis**，点安装；然后在 **供应商 → 添加 → 腾讯 Marvis** 选一种登录方式：

| 方式 | 什么时候用 |
|---|---|
| QQ 登录 / 微信登录 | 常规。会开一个**独立**浏览器窗口（不碰你日常浏览器），授权完自己关掉 |
| 从本机 Marvis 导入 | 已装 Marvis 客户端并登录过（仅 Windows） |
| QQ / 微信登录（粘贴回调地址） | magpie 跑在没有浏览器、没有显示的机器上（NAS、容器、WSL） |

登录态存在 `~/.config/magpie/plugin-auth.json`，多账号就是同一个文件里的多个条目。

**设备要求（2027-01-02 实测）**：模型网关只接受**官方 Marvis 客户端真机设备**的身份（guid 与客户端 qimei36 成对）；插件虚拟设备即使在线注册了 qimei36 配对也会被 4100404 拒绝。因此：

- 本机装了并登录过官方 Marvis 客户端时，QQ / 微信 / 手动粘贴登录会自动改用**客户端真机设备**（与「从本机 Marvis 导入」同一套身份）；同一设备只保留一个有效登录态，用插件登录**另一个账号**会顶掉旧号 / 客户端自己的登录，多账号请分设备。
- 没有官方客户端时，登录会用虚拟设备，并在保存前注册配对 + 做一次真实最小请求校验；校验不过会直接报错、不保存这个注定 4100404 的账号，而不是存一个之后每次请求都失败的号。
- 以前存过虚拟设备账号（guid 不是官方客户端设备）的，升级后第一次请求若仍遇 4100404，会在宿主里被标为登录失效；请删除该账号后重新登录，或改用「从本机 Marvis 导入」。

### 命令行

```bash
# 从仓库源码（拿最新代码）
magpie plugin add github:facron2004/magpie-marvis

# 从 npm
magpie plugin add magpie-marvis

# 确认装上了
magpie plugin list
# magpie-marvis  on
#   marvis (腾讯 {{PERSON_w09ndzcs}} TENCENT, 7 models)  signed in as <账号>
```

## 常见问题

**在 Marvis 客户端里也登录同一个号，会互相踢吗？** 会。`refresh` 会成对轮换 token，旧的立刻失效；同一账号只留一边。

**报 `403 4100404` 风控？** 设备身份没过：2027-01-02 起只有官方客户端真机设备（svid + 客户端 qimei36 成对）被接受。请优先用官方 Marvis 客户端登录后「从本机 Marvis 导入」，或直接点 QQ / 微信登录（检测到本机客户端时会自动用客户端设备，不再造虚拟设备死号）。需要手动指定指纹时可放 36 位 hex 的 qimei36 到 `native/qimei36.txt` 或环境变量 `MARVIS_QIMEI36`；不想联网申请配对可设 `MARVIS_QIMEI36_ONLINE=0`（虚拟设备登录时会被明确拒绝并给出提示）。

**想走本机网关或中转？** 设 `MARVIS_UPSTREAM_BASE_URL`（要含版本路径，如 `http://127.0.0.1:18080/v1`），可选 `MARVIS_UPSTREAM_API_KEY` / `MARVIS_UPSTREAM_MODEL` / `MARVIS_UPSTREAM_ACCOUNT_HEADER` / `MARVIS_UPSTREAM_ACCOUNT_FIELD`。这条路径按 OpenAI 兼容惯例原样转发（保留原生 system / tools，不做模板文本桥接），不发 Marvis 专用头，也不出 uskey。

**旧配置里的模型会不会断？** 不会。旧显示名（含 `marvis-*`）与旧数字下标 `0`…`14` 都归一成当前槽位；实测 400 的旧槽位（`kimi-k2.5`、`claude-*`、`gpt-5.4` 等）在**本地**直接 404，不出网、不拖累账号。

**微信登录用的是谁的 appid？** 官方客户端自带的公开值，已内置。要换设 `MARVIS_WX_APP_ID`。

**为什么还会遇到 4100406？** 上游入口在 2027-01-02 经历了多波收紧（18:40 `Hello` 灰度失效 → 20:00 全量失效，Observation `read_file` 短暂放行后 **21:25 起 `/v1/chat/completions` 全形状失效**）。0.3.23 起插件采用双通道自适应：桥接入口回 `4100406` 会立即无缝切到 `/v1/messages` 原生内部槽通道，并在冷却期后自动回探恢复。只有当**两条通道同时**回 `4100406`（上游把备用入口也收紧）时才会看到 `400 upstream_policy` 提示——它不代表密钥失效，也不会给账号记冷却；若在路由组里使用，Magpie 会切到组内其他模型成员。

## 参考源

完整版权声明见 [NOTICE.md](./NOTICE.md) 与 [THIRD-PARTY.md](./THIRD-PARTY.md)。

| 来源 | 用在哪 |
|---|---|
| [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)（MIT） | 0.2.57 的协议、登录与模型目录基础，本仓库在其之上继续 |
| [@pigman18/magpie-marvis](https://www.npmjs.com/package/@pigman18/magpie-marvis)（MIT） | 0.3.22 官方 Observation `read_file` 模板原文与身份续写、残留标记零宽保护思路 |
| [zhuweiyou/magpie-marvis](https://github.com/zhuweiyou/magpie-marvis)（MIT） | 0.3.22 Observation 白名单多账号复测结论、裸参数 JSON 严格兜底判据 |
| [xiaofan6ya/MiraiHub](https://github.com/xiaofan6ya/MiraiHub)（MIT） | uskey 生成算法（`src/marvis/local-uskey.mjs`），JS 版取自 [try2223/magpie-marvis-2api](https://github.com/try2223/magpie-marvis-2api)（MIT） |
| [@zhuweiyou/magpie-marvis-fallback](https://www.npmjs.com/package/@zhuweiyou/magpie-marvis-fallback)（MIT） | 在线 qimei36 申请的协议实现 |
| [magpie-community/plugins](https://github.com/magpie-community/plugins)（MIT） | SSE 折叠、OAuth state 校验、refresh 单飞等工程模式 |

---

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

## 许可

MIT。详见 [LICENSE](./LICENSE)。
