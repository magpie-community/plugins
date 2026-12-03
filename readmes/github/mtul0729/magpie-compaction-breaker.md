# magpie-compaction-breaker

在 magpie 网关上检测 **压缩抖动**（compaction thrashing）：同一个会话在没有足够新进展的情况下反复压缩上下文。

默认分两阶段处理：

- 网关插件：第 3 次快速压缩写 warning checkpoint、注入收敛提示；第 5 次拒绝一次压缩请求；
- Codex hooks：第一次“低产出压缩”只警告；下一次仍低产出，且同一 10 分钟窗口内已有至少 3 次自动压缩时，中止一次；
- 同一触发窗口最多拒绝一次，之后进入冷却；
- 任何异常都放行，不阻断正常会话。

网关插件识别各 agent 发出的压缩专用提示词，不读取对话内容。Codex hooks 则读取 magpie 的 usage ledger，判断一次压缩是否买到了足够的新工作：上次压缩释放了多少空间、这次重建了工作窗口的多大比例、跨了多少个请求。两者都不改写对话内容。

## 两层拦截

| 层 | 作用 | 生效点 |
| --- | --- | --- |
| magpie 网关插件 | 识别压缩提示词，计数，写 checkpoint；第 3 次警告，第 5 次返回一次 `409` | 压缩请求经过 magpie 时 |
| Codex hooks | `PreCompact` 在压缩前拿到 `trigger`，用 usage ledger 判断低产出压缩：第一次警告，第二次且窗口内至少 3 次自动压缩时中止一次；`SessionStart` 和 `UserPromptSubmit` 负责把 checkpoint 指令真正送进模型上下文 | Codex 压缩前、压缩后，以及下一次用户消息 |

两层分开安装、分开生效。只装网关插件时，Codex 的 `enforce` 没有拦截点，会退化为事后观测；两层都装才会在 Codex 压缩前警告并中止。原因见 [工作原理](docs/how-it-works.md)。

## 快速开始

### 人：在 magpie 界面里点

1. 打开 magpie 的 **插件** 页，滚到底部 **已有想装的？**，填入
   `github:mtul0729/magpie-compaction-breaker`（本地目录或 git 地址也行），按 **安装**。
   装好后确认这一行是开着的。这是网关插件。
2. 切到 **资源库 → Claude 插件**，在 **查找插件** 里填
   `mtul0729/magpie-compaction-breaker`（这个框认 `owner/repo` 或 git 地址，不认 `github:` 前缀），
   勾选找到的插件，在 `for` 里勾上 Codex，点 **安装**。
3. 下次启动 Codex 时，在 hooks 审查里信任新增的 `PreCompact`、`SessionStart` 和
   `UserPromptSubmit` 三条。
   这一步只能由人完成。

想先只观察，不想被拦：在 **插件 → 已安装 → 选项** 里把网关侧的 `mode` 改成 `observe`；
Codex hook 侧用 `COMPACTION_BREAKER_CODEX_MODE=observe`。确认记录符合预期后再收紧。

完整的界面步骤、更新方式和回滚见 [安装、更新与回滚](docs/install.md)。

### agent：命令行安装

如果你是被派来安装的 agent：下面是完整安装，不需要人等界面。

```bash
git clone https://github.com/mtul0729/magpie-compaction-breaker.git
cd magpie-compaction-breaker
magpie plugin add "$PWD" && magpie plugin on magpie-compaction-breaker
magpie library plugin import "$PWD" agents=codex
```

不 clone 也可以直接指向仓库：

```bash
magpie plugin add github:mtul0729/magpie-compaction-breaker
magpie library plugin import mtul0729/magpie-compaction-breaker agents=codex
```

装完自检：

```bash
magpie plugin list | grep compaction-breaker
magpie library plugin list
```

第二条应显示 `magpie-compaction-breaker 3 hooks → codex`。最后把“下次启动 Codex 时信任
hooks 审查里的 `PreCompact`、`SessionStart` 和 `UserPromptSubmit`”转告用户。

## 查看运行记录

插件自带一个只读 CLI，直接检查本机状态：

```bash
bun bin/breaker.mjs status          # 会话、churn、trip 和插件版本
bun bin/breaker.mjs events --limit 20  # 最近的警告/阻断事件
bun bin/breaker.mjs show <session>  # 单个会话的状态与事件
bun bin/breaker.mjs doctor          # 版本、安装副本和 Codex hooks 自检
```

所有查看命令都支持 `--json`。`events` 还支持 `--session`、`--since 7d` 和 `--limit`；
完整参数见 [配置](docs/configuration.md#状态与-checkpoint)。

## 警告怎么送到模型

`PreCompact` 的 `systemMessage` 只显示在界面上，不会进入模型上下文。真正让 agent 看到
checkpoint 要求的是另外两个注入点：

- `SessionStart(compact)`：压缩成功完成后，在下一次 turn 开始时注入收敛指令；
- `UserPromptSubmit`：每次用户发消息时检查同一个 warning 状态。压缩被中止、没有产生
  `SessionStart(compact)` 时，由它在下一轮兜底注入；warning 和 block 各自只注入一次，
  早先的警告不会挡住后面阻断原因的注入。

新增或修改 hook 后，已经在运行的 Codex 不会热加载，必须退出并重新启动一次，并在 hooks
审查里信任新条目。`UserPromptSubmit` 解决的是 hook 已加载后“压缩被中止、没有
`SessionStart(compact)`”的断层，不能绕过首次加载和信任。
插件更新后如何让已有会话用上新版本，以及如何验证，见
[安装、更新与回滚](docs/install.md#更新后已有-agent-会话怎么用上)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [安装、更新与回滚](docs/install.md) | 界面与 CLI 安装、两层分别怎么更新、试装隔离、运行环境、回滚 |
| [工作原理](docs/how-it-works.md) | 为什么需要、两层拦截、Codex 压缩路径、状态机、检测范围、会话归并 |
| [干预判据设计](docs/intervention-criteria.md) | Codex 低产出压缩的警告/阻断判据、指标、状态机、失败边界与校准方法 |
| [RFC：离线 review 与外部 agent 分析接口](docs/rfc/0001-review-and-explain-interface.md) | 插件只导出证据、校验产物；LLM 由外部 agent 提供，不参与阻断判定 |
| [配置](docs/configuration.md) | 模式、网关参数、Codex 环境变量、状态与 checkpoint、风险判断 |
| [开发](docs/development.md) | 测试命令、覆盖范围、代码结构 |

## 风险

默认是 `enforce`。它不是第一次越线就硬停：网关侧第 3 次只警告、第 5 次才 `409` 一次；Codex 侧第一次低产出压缩只警告并注入收敛指令，下一次仍低产出且窗口内至少 3 次自动压缩时才中止。`maxRejects=1` 把实际影响限制在一次。即使压缩被中止，下一次用户消息也会通过 `UserPromptSubmit` 把拦截原因和 checkpoint 路径送进模型。

第一次使用建议先切到 `observe`，看 `breaker status` 的记录符合预期后再收紧。误伤时先回 `observe` 收集记录。完整说明见 [配置](docs/configuration.md#风险判断)。

## 许可证

[MIT](LICENSE)
