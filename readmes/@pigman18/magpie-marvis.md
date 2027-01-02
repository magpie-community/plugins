# 腾讯 Marvis · magpie 供应商插件

把腾讯 Marvis 的模型接进 [magpie](https://usemagpie.ai) 的供应商插件。不用粘贴 API key，用 QQ / 微信登录即可使用。

非官方插件，与腾讯公司无关。

- **模型阵容**：14 个对话模型槽位，覆盖 DeepSeek（V3.2 / V4 Flash / V4.1 Flash / V4 Pro）、混元（HY4 / HY4 Flash / HY-Vision 2.0）、Qwen3 Vision 与 Grounder 等模型种族；另有 `marvis-image` 文生图。
- **每日额度**：每账号每日 1000 万计费 token（缓存读取免费、输入输出五折，实际可用约 2000 万～5000 万+）。
- **优化点**：走官方 Observation(`read_file`) 模板文本桥接入口（tools 折成文本协议、响应还原标准 `tool_calls`）；可选平滑流式输出与设备级请求闸门；纯 JS 524 uskey；无需本地 Marvis 客户端；自动生成机器凭证，4100404 自动申请新凭证并支持 24 小时旧凭证池复用；自动冷却；原生图片输入。

## 在 magpie 里安装

<p>
  <a href="https://usemagpie.ai/p/@pigman18/magpie-marvis">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://usemagpie.ai/img/add-to-magpie-light.svg">
      <img src="https://usemagpie.ai/img/add-to-magpie.svg" alt="Add to magpie" width="176" height="40">
    </picture>
  </a>
</p>

点击上面的按钮会打开 magpie 的插件页并弹出 `@pigman18/magpie-marvis` 的详情，确认后点「安装」即可（链接本身不会自动安装）。

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 填入 npm 包名 `@pigman18/magpie-marvis`，或 GitHub 仓库地址 `https://github.com/pigman18/magpie-marvis`
3. 装好后到 **设置 → 供应商**，启用 **腾讯 Marvis**
4. 在该供应商下点 **添加账号**，用 QQ / 微信登录
5. 在模型列表里选一个 `marvis/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add @pigman18/magpie-marvis
magpie plugin login marvis
magpie provider on marvis
```

如果是从本机源码安装，也可以在 magpie 里选择本地目录或填本地路径；更新后重新执行一次 `magpie plugin add` 覆盖即可。

### 登录方式

| 登录方式 | 说明 |
|---|---|
| **QQ / 微信 扫码登录（NAS 方式 · 自动抓取）** | 插件打开隔离浏览器显示二维码，扫码确认后自动抓取 `oauth.html?nas_token=…` 并领取登录态；`loginType=6`，请求走 NAS 签名头，**不需要 qimei36 / uskey**，首字更快 |
| **QQ / 微信 扫码登录（NAS 方式 · 粘贴回调地址）** | 无浏览器 / 无头环境兜底：自己打开授权页扫码，把 404 回调页地址栏的 `oauth.html?nas_token=…` 整条贴回来 |
| **QQ 登录 / 微信登录** | 自动打开隔离浏览器完成 OAuth 授权，适合 Windows / macOS / Linux 桌面（需要 qimei36 / uskey） |
| **QQ / 微信登录（粘贴回调地址）** | 无浏览器环境；授权后把 `…marvis_oauth?…` 回调地址粘贴回来（需要 qimei36 / uskey） |
| **从本机 Marvis 导入** | 可选，要求电脑上已安装并登录官方 Marvis 客户端 |
| **从本机 Marvis 登录日志导入** | 可选，需要本机客户端登录过并保留日志 |

普通使用不需要官方客户端；NAS 扫码登录不需要 qimei36/uskey，老的 OAuth 登录仍保留并继续使用 qimei 缓存/自动换凭证机制。

## 提供的模型

模型列表里以 `marvis/` 开头，请求里的 `model` 是逻辑槽位：

- `deepseek-v4.1-flash-official` — **默认 / 优先派遣**
- `deepseek-v4.1-flash-external`
- `deepseek-v4.1-flash-router`
- `deepseek-v4-flash-official` — 实际落点 `deepseek-v4.1-flash-1214`
- `main-auto` — 显示为 `auto`，服务端按任务难度动态路由
- `deepseek-v4-flash-volcengine` — 纯文本，不支持图片
- `hy4`
- `hy4-flash`
- `deepseek-v3.2` — 能力未实测，保守只声明纯文本
- `deepseek-v4-pro-official` — 能力沿用 0.5.0 模型表声明
- `deepseek-v4-pro-external` — 能力沿用 0.5.0 模型表声明
- `grounder-model` — 能力未实测，保守只声明纯文本
- `hunyuan-turbos-vision` — 显示名 `HY-Vision-2.0-instruct`，仅视觉
- `venus-vision-llm` — 显示名 `qwen3-vision`，视觉 + 工具
- `marvis-image` — 文生图，在「生图模型」里使用，不走对话

> 2027-01-02 晚起对话走官方 Observation(`read_file`) 模板文本桥接入口：上游 `/v1/chat/completions` 拒绝任何非空 `tools` 字段，原来的 `system="Hello"` 也已对多个模型返回 `403 4100406`，当前 5 个官方 Observation 模板中仅 `read_file` 实测仍返回 200。插件固定 `system` 为该模板，把原 system、工具目录/协议折进 user，历史 `tool_calls`/工具结果摊平成文本，并在末尾追加下游 Agent 身份续写提示；响应侧再还原为标准 `tool_calls`。全部 14 个对话槽位保留。

> [!IMPORTANT]
> **模型对应关系与不可用时的处理**
>
> - 请求体里的 `model` 只是槽位名；实际落点看响应头 `Marvis-Actual-Model` / `Marvis-Routed-Model` 或流式首帧的 `model`。
> - `main-auto` 没有固定模型，实际会在 DeepSeek / Hy / 其他服务端路由之间切换。
> - 所有补全请求统一使用官方 Observation(`read_file`) 模板文本桥接（`tools` 已移除）；旧 `official_system_always` 开关已移除。

### 图片输入

- 声明支持图片的槽位：`deepseek-v4.1-flash-official`、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-router`、`deepseek-v4-flash-official`、`hy4`、`hy4-flash`、`hunyuan-turbos-vision`、`venus-vision-llm`（`HY-Vision-2.0-instruct` 与 `qwen3-vision` 已用真实截图实测；图片块会放在 user content 数组里）
- 不支持图片：`deepseek-v4-flash-volcengine`；`main-auto` 的动态落点不保证原生识图
- 插件只做图片输入格式归一，不自动调用其他视觉模型做桥接
- `deepseek-v3.2` 能力未实测，保守只声明纯文本
- `grounder-model` 能力未实测，保守只声明纯文本

## 被上游拒绝时申请新的机器凭证

这是本插件 0.5.2 之后的重要恢复机制，位置在供应商卡片 → **插件选项 → 「被上游拒绝时申请新的机器凭证」**。

### 机器凭证是什么

`qimei36` 是申请 uskey 时使用的 36 位设备凭证。插件不再强制依赖本机 Marvis 客户端：

- 优先使用环境变量 `MARVIS_QIMEI36`
- 其次读取插件生成缓存 `~/.cache/magpie/marvis-qimei36.json`
- 再读取 `native/qimei36.txt` / `qimei.txt`
- 再尝试本机 Marvis 客户端数据（如果安装了客户端）
- 都没有时**自动生成**一份自洽的商用台式机设备画像并申请 qimei36

自动生成使用 `src/marvis/qimei-presets.json` 中的 **32 个商用台式机预设**（Lenovo / Dell / HP / ASUS / Acer 的常见企业采购机型），每次生成会随机化 MAC、UUID、设备编号等字段，然后向 snowflake 申请新的 qimei36 并缓存。

### 选项行为

选项键：`regen_qimei_on_risk`，**默认开启**。

当上游返回 `4100404`（插件对外返回 `403 risk_blocked`）时：

1. 先把当前被风控的 qimei36 和风控时间记录到旧凭证池 `~/.cache/magpie/marvis-qimei36.pool.json`（按 `guid` 分桶；实际风控约 24 小时后才可复用）；
2. 如果该选项开启、没有显式设置 `MARVIS_QIMEI36`：优先从池中取一枚**超过 24 小时、最旧**的旧凭证，用当前请求验证一次（不占自动申请次数；验证成功就直接切回这枚旧凭证，并从池中移除；并发请求对同一枚旧凭证做 in-flight 去重）；
3. 验证失败时只有 `4100404`/风控类才刷新旧凭证 `blockedAt`；`401` 登录失效、`404` 模型不可用直接透传；其余错误不误伤旧凭证，继续申请新凭证；
4. 没有可验证的旧凭证或验证失败：自动生成一枚新的 qimei36，写入缓存并用新凭证重试当前请求一次；
5. 10 分钟内最多自动申请 3 次（`MARVIS_REGEN_WINDOW_MS` / `MARVIS_REGEN_MAX` 可在测试中覆盖，旧凭证验证不计入）；
6. 重试成功会清空本次自动申请计数和冷却状态；
7. 达到上限、生成失败，或重试遇到其他错误时，进入原有的设备冷却：首次 10 分钟，重复触发按 20 / 40 / 80 / 120 分钟退避，封顶 2 小时；冷却期内本地直接返回 `403 risk_blocked`，不再向上游发请求。

补充：

- 显式设置 `MARVIS_QIMEI36` 时，插件不会自动覆盖你指定的凭证
- 用量卡片也提供手动 **「生成机器凭证」** 按钮（magpie 支持卡片操作时显示），点击后立即生成并保存，下一个请求生效
- 自动换凭证只是应对 4100404 的恢复手段，不等于解除上游账号风控；持续被拒绝时应降低并发、等待冷却，必要时到官方渠道或 https://github.com/pigman18/magpie-marvis 反馈

## Hello 文本桥接入口（2027-01-02 起）

- 上游 `POST /v1/chat/completions` 当前拒绝任何非空 `tools` 字段，`system` 只放行字面量 `"Hello"` 或完整官方模板；旧 Observation 压缩器模板 + 身份重构路线已移除（会触发压缩器角色冲突，见 issue #16）。
- 插件把所有补全请求改写为：
  - `system` = 字面量 `"Hello"`；
  - 删除 `tools` / `tool_choice`；原 system、工具目录与调用协议折进首条 `user`；
  - 历史 assistant `tool_calls` 转成 `<tool_call>...</tool_call>` 文本，`tool` 结果转成 `<tool_result>...</tool_result>`；
  - 响应解析由通用 `src/marvis/text-call-parser.mjs` 完成：JSON 容错修复使用现成的 `jsonrepair`（含多余闭合括号、截断、非法转义、字符串化参数修复）；标准闭合 Hermes `<tool_call>` 块交由 `@inhuman.tools/tool-call-normalize` 归一化（带属性标签、未闭合、引号内字面量等情况仍走本地适配层）；解析流水线与流式扣留/护栏参考 [inboost-dev/agent-tool-parser](https://github.com/inboost-dev/agent-tool-parser) 与 [yetone/magpie](https://github.com/yetone/magpie) 的 `internal/gateway/textcalls.go`（均 MIT）；其余 DSML 全角/半角竖线、GLM `<arg_key>/<arg_value>`、半个 Hermes `<parameter>`、属性式 `<tool_call name="Bash">`、Anthropic `<tool_use>`、`<invoke>`/命名空间 invoke、MiniMax wrapper、Qwen-Agent、ChatGLM、Mistral `[TOOL_CALLS]`、Llama `<|python_tag|>`、JSON 代码块、Python 调用语法与 ReAct 由本地薄适配层处理；含 schema 感知 `arguments` 套壳拆解、无 name 推断、引号字面量保护；只还原本轮 tools 白名单内的工具，损坏或未授权块保留为正文。流式正文先增量透出，工具调用在收尾还原。
- `tool_choice:none`（含 Anthropic `{type:"none"}`）时不注入协议、也不还原 calls。
- `max_tokens` 显式给得过小时保底 4096，给 reasoning 留空间；不再有 4100406 system 折叠/官方模板前置重试。
- 403/4100406/4100404 错误体与日志会附带诊断信息（`model`、`resp`、`conv`、`qimei` 前 8 位、上游原始返回片段），便于上报 issue。
- 可选**平滑流式输出**（插件选项 `stream_smooth`，默认关；`MARVIS_STREAM_SMOOTH=1` 也可开启）：正文/思考按积压自适应节拍吐出（稳态滞后约 0.8 秒、单拍最多 240 字/20ms），工具调用/role/finish_reason/usage/[DONE] 原样透传。
- **设备级请求闸门**：同一 `guid` 默认最多 2 并发、5 秒内最多 2 个发起点，FIFO 排队；等待超过 10 秒返回 `429 request_busy`（`MARVIS_REQ_MAX_CONCURRENT` / `MARVIS_REQ_WINDOW_MS` / `MARVIS_REQ_MAX_STARTS` / `MARVIS_REQ_WAIT_MS` 可调，`MARVIS_REQ_GATE_DISABLE=1` 可关闭）。
- 工具 schema 会补齐空/缺失 `parameters` 为 `{type:"object",properties:{}}` 并删除 `description:null`；请求头带 `Accept-Encoding`（按运行时 zstd 能力发送 `gzip, deflate, br[, zstd]`）。

## 文生图

`marvis-image` 是图像生成模型，走 `/v1/images/generations`（OpenAI images 形状），不走 `/v1/chat/completions`。

### 在 magpie 里配置

1. 安装插件后，模型列表里会出现 `marvis/marvis-image`
2. 打开 **设置 → 模型 → 生图模型**，选择 `marvis/marvis-image`
3. 可选：在 **设置 → 模型 → 生图超时** 调整等待时间；插件自身轮询上限为 15 分钟
4. 直接调用：

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{"model":"marvis/marvis-image","prompt":"一只坐在窗台上的橘猫，水彩风","size":"1024x1024","n":1}'
```

返回 `{"created":…,"data":[{"b64_json":"…"}]}`（PNG base64）。

### 边界

- 生成较慢：实测 512×512 约 50 秒，尺寸越大越慢
- `size` 写 `宽x高`（如 `1024x1024`）；不写或写 `auto` 由上游决定
- `n` 最多 4（逐个排队生成，时间翻倍）
- 不支持 `/images/edits`（返回 400）
- 在对话里选 `marvis-image` 会返回本地 404，提示去「生图模型」里选

## 常见问题

**需要安装本地 Marvis 客户端吗？**
不需要。0.5.2 起机器凭证可以自动生成，请求使用纯 JS 524 uskey；只有「从本机 Marvis 导入 / 从客户端登录日志导入」这两个可选登录方式依赖客户端。

**被 4100404 拒绝了怎么办？**
确认插件选项「被上游拒绝时申请新的机器凭证」开启；插件会自动换一次凭证并重试。若仍失败或次数用尽，等待设备冷却，不要高频重试或并发压测。

**为什么模型名和实际跑的不一样？**
请求里的名字是槽位；实际模型看响应头 `Marvis-Actual-Model` / `Marvis-Routed-Model`。`main-auto` 尤其会动态路由。

**机器凭证存在哪里？**
生成结果保存在 `~/.cache/magpie/marvis-qimei36.json`；也可以用 `MARVIS_QIMEI36` 手动指定一个 36 位 hex 值。

## 开发 / 测试

```bash
node scripts/check.mjs                    # 合规检查
node --test                               # 离线语义测试
node src/marvis/qimei-fullfake.mjs --list-presets  # 查看 32 个机器凭证预设
```

## 开发文档

模型指纹检测方法见 [docs/research/modelprint-fingerprint-method.md](./docs/research/modelprint-fingerprint-method.md)；
全部 31 个对话槽位的指纹采集与「已启用」对照见 [docs/research/marvis-slot-fingerprints.md](./docs/research/marvis-slot-fingerprints.md)；
chat / 文本 → OpenAI 协议 开源项目调研见 [docs/research/chat-to-openai-tool-call-gateway-survey.md](./docs/research/chat-to-openai-tool-call-gateway-survey.md)。

## 参考源

| 来源 | 用在哪 |
|---|---|
| [zhuweiyou/magpie-marvis](https://github.com/zhuweiyou/magpie-marvis)（MIT） | 模型表、文生图流程、插件选项与 README 结构参考 |
| [inboost-dev/agent-tool-parser](https://github.com/inboost-dev/agent-tool-parser)（MIT） | 通用 text tool-call 解析流水线、JSON 修复、流式事件模型与方言覆盖 |
| [yetone/magpie](https://github.com/yetone/magpie)（MIT） | 线上网关 `textcalls.go` 的流式扣留、整包救援、多方言标记与白名单护栏 |
| [jsonrepair](https://github.com/josdejong/jsonrepair)（ISC） | 运行时依赖：LLM 畸形 JSON 修复（多余闭合括号、截断、非法转义等） |
| [@inhuman.tools/tool-call-normalize](https://github.com/here-build/inhuman-harness)（MIT） | 运行时依赖：标准 Hermes/OpenAI 工具调用归一化与 JSON 参数修复 |
| [unclecode/modelprint](https://github.com/unclecode/modelprint)（MIT） | 模型指纹探针集合（`scripts/modelprint/`） |
| 其他第三方声明 | 见 [NOTICE.md](./NOTICE.md) |

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)
