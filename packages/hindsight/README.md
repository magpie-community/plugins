# Hindsight Memory

[中文](#中文) · [English](#english) · v0.3.1 · Apache-2.0
---

## 中文

把经过 [Magpie](https://github.com/yetone/magpie) 网关的提问与已有的 [Hindsight](https://github.com/hindsightai/hindsight) 记忆库连接起来。插件可在请求发出前查找相关记忆，按需在回答完成后保存一轮问答。**网关写入默认关闭。** 独立版 `magpie-hindsight` 和社区版 `@magpie-community/gateway-hindsight` 二选一，避免为同一流量注册两组钩子。

### 接入已有服务

1. 在 Magpie 插件市场安装，或在本地仓库执行 `magpie plugin add /path/to/magpie-hindsight`。打开 **插件 → Hindsight Memory → 设置**。
2. 填写服务根地址和已有记忆库 ID。默认使用 `http://127.0.0.1:8888` 与 `hermes`。可填写反向代理前缀，省略末尾的 `/v1`。插件不会创建库。远端需开启「允许远端连接」，建议使用 HTTPS。
3. 选择身份验证方式，点「测试当前连接」。通过后保存。顶部的连接状态与「服务」页反映已保存的连接。服务端需允许列出目标库和读取统计。
4. 在 **Agent** 展开工具行，分别确认召回、写入和记忆库。用「测试网关召回」检查草稿。默认按所选 Agent 的召回策略执行，也可以只在本次测试中忽略策略。只有执行查询时才会发送问题，不会写入记忆或更改已保存的策略。

### API 密钥

这里的密钥只用于访问 Hindsight HTTP 服务。供应商密钥由 Hindsight 服务端管理。默认匿名访问，不发送 Authorization。选择环境变量后，所有 GET 和 POST 都发送 `Authorization: Bearer …`，不跟随重定向。

- **启用**。在启动 Magpie 的进程环境中设置 `MAGPIE_HINDSIGHT_API_URL`（服务根地址）和 `MAGPIE_HINDSIGHT_API_KEY`（原始密钥，无 Bearer 前缀，最多 512 个可打印 ASCII 字符，内部无空格）。重启 Magpie，选择「环境变量」。协议、主机、端口和代理路径须与环境地址一致。未设置、格式无效或地址不匹配时停止发起该连接。
- **从旧补丁迁移**。非空的明文 `api_key` 已停用。先把凭据放入上述环境变量，再在「设置」选择环境变量，测试并保存。工作台将验证目标库并从插件选项移除旧字段。已有备份中的明文不会自动消失，建议轮换曾写入文件的密钥。工作台端口冲突时，启动页提供显式迁移选项，无法代为测试权限，请在恢复后检查连接。
- **切换身份**。带认证保存、切换服务、从认证转为匿名时，重新验证默认库和 Agent 的指定库。未通过时保留原配置。插件只保存变量名，不要把密钥填入 URL、YAML 或插件选项。

### 谁负责召回和写入

| 场景 | 网关行为 |
| --- | --- |
| 原生集成已启用 | 自动模式按召回和写入分别退让。安装 MCP 只表明工具可用，不证明自动钩子已执行。 |
| 未发现原生集成，且支持检测 | 自动模式可接手。写入仍受「允许写入」控制。 |
| 无法确认、项目级覆盖或未知 Agent | 检查本机钩子、信任状态与实际活动后，再决定是否手动接管。静态配置无法证明每次都执行。 |
| 手动或旧名单 | 手动模式未指定的工具默认关闭。旧配置有 `agents` 且未指定模式时保留旧名单行为。 |
| Hindsight 后台推理 | 对 `hindsight`、`hindsight-memory` 两个 Agent ID 关闭网关召回和写入，避免回灌。其他自定义服务 ID 请手动关闭。 |
| 工具续轮 | 复用本轮记忆和清洗后的原问题。找不到可靠的原问题时跳过采集，避免把附件或工具输出当成提问。 |
| 超时、限流或断连 | 召回失败时放行请求。连续临时失败会短暂冷却。尚未发出的写入可再次尝试，发送结果不明时保留去重标记。 |

支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini。写入会提交清洗后的提问和最终回答，可能含敏感内容。活动统计只记录计数、时间、大小、状态和标识等元数据，默认位于 `~/.cache/magpie/hindsight/activity.sqlite`，可用 `MAGPIE_HINDSIGHT_STATE_DIR` 更改目录。

### 常用配置

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `hindsight_api` | `http://127.0.0.1:8888` | Hindsight 服务根地址（不要带 `/v1`）。 |
| `api_key_env` | 空 | 仅接受固定变量名 `MAGPIE_HINDSIGHT_API_KEY`。还需在进程环境设置对应的 `MAGPIE_HINDSIGHT_API_URL`。 |
| `bank` | `hermes` | 默认共享记忆库 ID（必须已存在，插件不会私自建库）。 |
| `agent_mode` | `auto` | `auto`（自动防重复）/ `manual`（全手动）/ `legacy`（兼容旧版 `agents` 名单）。 |
| `capture` | `false` | 网关自动写入总开关，默认关闭。 |
| `recall_max_tokens` | `1024` | 单次召回 Token 预算（`1–16384`）。 |
| `recall_budget` | `low` | 召回深度：`low`（快）/ `mid`（均衡）/ `high`（深度）。 |
| `recall_types` | `[]` | 限定召回的事实类型，留空为全部；可选 `observation`、`world`、`experience`。 |
| `recall_prefer_observations` | `false` | 为 `true` 时优先用整理后的观察总结，自动剔除已被总结覆盖的原始事实。 |
| `recall_tags` | `[]` | 可选标签过滤；填了之后，网关写入的新记忆也会自动带上这些标签。 |
| `recall_tags_match` | `any_strict` | 标签匹配方式：`any_strict` / `all_strict` / `any` / `all` / `exact`。 |
| `retain_observation_scopes` | `""` | 写入整理范围：留空跟随库默认，或选 `combined` / `per_tag` / `shared` / `all_combinations`（组合数量随标签数增长）。 |
| `injection_max_bytes` | `16384` | 单次请求允许附加的总记忆字节数（含历史轮次重放，`1024–131072`）。 |
| `max_replay_blocks` | `8` | 包括当前轮及请求中已有块。范围 `1–64`，设为 `1` 可仅给当前命中留一块空间。 |
| `gatewayTimeoutMs` | `5000` | 宿主给钩子的总等待时间（预留 200ms 给宿主，实际召回上限最多 8000ms）。 |
| `allowRemote` / `allowInsecureHttp` | `false` | 连接非本机地址需显式开启；远端明文 HTTP 需再开第二项。 |
| `port` | `3482` | 本地工作台服务端口，冲突时可在启动页直接换端口恢复。 |

### 长会话与压缩

- **新提问**使用清洗后的问题召回一次。工具续轮优先复用同轮内容。若历史被截断或摘要替换，只有同一会话、原问题和工具调用标识能可靠关联时才恢复当前轮。关联失效不会用工具输出重新查询，也不会把它写成用户提问。Responses 的压缩标记之前保持原样。
- **重放上限**同时限制块数与 UTF-8 字节。达到上限后，新命中开启下一批，减少逐轮移除最早一块引起的前缀改写。已有记忆块占用额度，插件不会删除宿主提供的文本。进程重启、过期或缓存淘汰会丢失临时关联。插件不能恢复宿主已经移除的系统指令或工具声明。
- **排查方式**在「活动」查看同轮复用、历史变化后恢复、原生接管和实际注入。原生接管时请检查对应客户端的钩子与压缩设置。这里的计数只衡量网关行为。云端模型的提示缓存还受模型、路由和宿主序列化影响，须另看供应商用量。
### 查看记忆与诊断

- **记忆库** 可浏览记忆、文档、心智模型、指令、知识页面和后台任务。语义召回和反思问答需要主动提交。反思会调用模型，可能产生费用。会话列表只展示 ID、计数、时间和检查状态。会话活动按时间聚合，不拉取会话正文。
- **活动** 只统计插件观察到的请求。命中率以实际发起的网关召回为分母。网关让给原生处理的次数不能证明原生召回成功。原生日志样本单独展示，只按 Agent 筛选。网关跳过召回不会计为写入失败。写入是否完成请查看后台任务。
- **服务** 分开显示 API、数据库、记忆库任务和模型检查。连接正常时模型授权仍可能失效。仅在确认「测试模型」后才主动探测写入、整理、反思模型，可能产生费用。若模型授权失败，请检查供应商套餐与 Hindsight 启动环境，避免连续重试。

| 参考接口 | 会话列表 | 会话活动 |
| --- | --- | --- |
| [1.2.1](https://github.com/hindsightai/hindsight/blob/v1.2.1/hindsight-docs/static/openapi.json) | 不支持 | 不支持 |
| [1.3.3](https://github.com/hindsightai/hindsight/blob/v1.3.3/hindsight-docs/static/openapi.json) | 支持 | 不请求，避免被解析成会话 ID |
| [1.4.1](https://github.com/hindsightai/hindsight/blob/v1.4.1/hindsight-docs/static/openapi.json) | 支持 | 需能读取版本且服务启用会话功能 |

上表依据对应版本的接口定义。会话接口返回 404 或 405 时单独提示功能不可用，401 或 403 保留权限错误。托管服务的功能和权限可能不同。

### 本机维护

**Web 控制台**在各页顶部，可以直接刷新状态、启动、打开或停止。关闭浏览器标签页后 Web 服务仍会运行。停止 Web 只关闭插件启动的网页服务，Hindsight API 仍可处理召回和写入。

| 用途 | 默认端口 | 如何排查 |
| --- | --- | --- |
| 插件工作台 | 3482 | 打不开工作台时，在插件启动页重试或更换工作台端口。 |
| Hindsight Web 控制台 | 9999，备用 19999 | 网页暂未就绪时先刷新。其他程序启动的 Web 请到原启动器停止。 |
| Hindsight API | 8888 | 网页可用但没有连上 API 时，检查「服务」中的 API、数据库和默认记忆库。 |

工作台只管理 Windows 本机免密 HTTP 8888、没有代理路径的连接，始终以已保存的设置为准。Docker、远端、其他端口及带认证的部署请在原部署环境管理。首次手动启动 Web 可能从 npm 下载控制台。平时检查状态不会查询软件源。「服务 → 检查更新」会访问 PyPI 和 npm，「查看更新方案」同时说明 API 和 Web 的更新范围。

Windows 可能在 Magpie 重载插件时一并结束 Web。只要仍是同一次 Magpie 运行，插件确认旧宿主和所管理的 Web 都已退出，且原端口可用，就会尝试用本机已有安装恢复一次。手动停止后不会恢复。退出并重新打开 Magpie、无法核实进程归属或端口被占用时，请检查顶部提示。插件不会按端口强行关闭进程，也不设置开机自启。

更新前请备份数据库、启动配置和 Python 环境。本机 API 助手识别 `Hindsight_Server` 计划任务与虚拟环境，预检依赖并拒绝替换 GPU 栈或其他已安装的非目标依赖。若可执行文件被占用，请在「服务」核实安装目录和维护命令，再由管理员执行。无法核实进程归属时请通过原部署方式更新。升级后分别检查运行版本、数据库、记忆库与模型。

## English

Install **one** copy of the gateway plugin from Magpie or run `magpie plugin add /path/to/magpie-hindsight` from a checkout. Use an existing bank on your Hindsight HTTP server. Defaults are `http://127.0.0.1:8888` and `hermes`. Capture is disabled by default. Auto mode evaluates native recall and capture independently. Check the Agent panel before overriding uncertain detection.

Under **设置** enter the base URL without the trailing API suffix `/v1`. Remote hosts require `allowRemote`. Use HTTPS. For Bearer authentication, set both `MAGPIE_HINDSIGHT_API_URL` and `MAGPIE_HINDSIGHT_API_KEY` in the Magpie process environment, restart Magpie and select 环境变量. Inline `api_key` values are rejected. Migrate any legacy key to the environment, verify the connection and save to remove the old field. The service URL must match the environment including its proxy path. Authenticated saves, endpoint changes and switching to anonymous access revalidate the selected banks. These credentials authenticate Hindsight HTTP requests. Provider keys belong in the server configuration.

The **Web 控制台** bar is available on all panels. The plugin workbench (3482), Web dashboard (9999 or 19999) and API (8888) are separate services. Stopping a plugin-managed dashboard leaves the API running. If a Windows plugin-host reload takes the dashboard down during the same Magpie session, the plugin can try to restore it once on its original port using the installed package. Explicit stops and app restarts do not trigger recovery.

**记忆库** offers read-only browsing, semantic recall and explicit Reflect requests. Session lists require API support. Activity aggregation requires a verified 1.4+ API with sessions enabled. **活动** separates gateway requests, reuse, native ownership and submitted writes. **服务** shows connection status separately from the optional provider probe. Reflect and confirmed model tests may incur charges. The Windows maintenance UI is restricted to unauthenticated local HTTP on port 8888. Back up your deployment before updating it. A matching tool result can restore the current turn after compaction. Replay defaults to 8 memory blocks and 16,384 UTF-8 bytes. Reuse in the activity panel does not measure provider cache hits.

### Development / 开发验证

Node.js ≥ 22 and Bun ≥ 1.3.8. Bun covers SQLite tests that Node skips. Browser checks use development-only Playwright with Chromium and simulated service responses. Set `UI_SCREENSHOTS` to an output folder to capture the views. The release guard runs during `check` and `prepack`. It rejects credential defaults and missing or unsafe replay limits. The offline benchmark measures local hook time, added bytes and exact message prefixes using synthetic traffic. Pass a baseline checkout as the first argument for a comparison.

```sh
npm test
npm run check
npm run benchmark
bun test ./page/page.test.mjs ./test
# Optional, with Playwright and Chromium installed
npm run test:browser
```

### AI Disclosure / AI 参与声明

This plugin was developed with AI assistance. Review settings and data flow before enabling remote Hindsight URLs or conversation capture on sensitive chats.
