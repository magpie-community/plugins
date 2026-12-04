# Magpie Turn Guard

<img src="assets/icon.png" width="96" height="96" alt="Turn Guard：回合环、护盾与琥珀色检查点" />

按供应商配置会话轮数预警与压缩检查点的 **Magpie gateway middleware 插件**。默认 `providers: {}`，不处理任何供应商；配置对应供应商 ID 和阈值后才启用预警、暂停或自动压缩。

**这里统计的是当前请求历史中的模型回复组，不是供应商内部的精确计数。** 它不能保证一定避开上游的轮数限制。没有启用客户端桥时，不会自动压缩。尚未跑到星驰真实服务的 100 轮上限做计数校准。

`v0.2.0` 增加显式启用的 `compactAt` 和 Codex 客户端桥：达到阈值后，由桥调用 Codex 正式的 `thread/compact/start`，等压缩完成后自动继续待答请求。**无需修改 Magpie 主程序。** 桥只在你用它启动 Codex 后生效，不能热插入已经运行的桌面进程；未启用时遵循已配置的预警和暂停规则。

## 安装

需要支持 `magpie.middleware`、`onRequest`、`onProvider` 的 Magpie。已在 Magpie **0.1.5235** 对应本地源码引擎上测试。

```sh
magpie plugin add github:cduyzh/magpie-turn-guard
```

安装后先配置需要处理的供应商。升级保留 Magpie 中已保存的插件选项；清除选项后恢复为空规则。上述安装来源跟随 GitHub 默认分支，可接收后续更新。需要固定版本时也可安装 tag：

```sh
magpie plugin add github:cduyzh/magpie-turn-guard#v0.2.2
```

固定 tag 安装不会随 `magpie plugin update` 自动跨版本。升级时请安装新 tag，或改用默认分支。插件在 Magpie 的 Plugins 页面可以关闭、配置和移除；内置 `middleware` 插件必须处于启用状态。

Magpie `0.1.5305` 与 Bun `1.4.5` 对附注 tag 的更新检查可能误报提交不一致，例如 `left it at b9fa5fb, though its repository is at 7552574`。这两个值分别是 `v0.2.1` 的 tag 对象和它指向的代码提交；遇到此错误可重新执行上面的默认分支安装命令，保留已保存的选项。默认分支来源的完整 CLI 更新流程已在隔离环境中复测通过。

## 任意供应商阈值

在 Magpie 的插件 Options 中填写 JSON，或执行：

```sh
magpie plugin options magpie-turn-guard '{"language":"zh-CN","providers":{"another-provider":{"warnAt":50,"stopAt":65},"xingchiapi":{"warnAt":80,"stopAt":90}}}'
```

`another-provider` 和 `xingchiapi` 是并列的配置示例；请按需替换为 Magpie 实际的供应商 **ID**，不是显示名称或 API 域名。规则适用于该供应商的所有模型。没有列出的供应商不处理；插件不内置任何供应商专属规则。

| 选项 | 含义 |
| --- | --- |
| `enabled` | 总开关，默认 `true` |
| `language` | 提醒语言：`zh-CN`（默认）或 `en` |
| `providers` | 显式配置的供应商规则，默认 `{}`，不处理任何供应商 |
| `providers.<id>.warnAt` | 估算回复组数达到此值后，在系统提示中加入提醒；默认 `80`，`0` 关闭此预警 |
| `providers.<id>.compactAt` | 自动压缩阈值；默认 `0`（关闭）。需要 Codex 客户端桥、流式 Responses 和显式供应商模型 |
| `compactionBridge` | 仅安装并使用客户端桥时设为 `"codex-stdio-v1"`；未设置时不向旧宿主发送自动压缩指令 |
| `providers.<id>.stopAt` | 显式选择该供应商的模型时，达到此值暂停普通请求；自定义规则未填时默认 `0`，不暂停 |
| `providers.<id>: false` | 关闭该供应商规则 |

规则阈值必须为非负整数；预警和暂停都启用时，`stopAt >= warnAt`；自动压缩和暂停都启用时，`compactAt < stopAt`。选项格式详见 [options.schema.json](options.schema.json)。非法规则会在 Magpie middleware 诊断中记录错误；Magpie 的异常处理为 **fail open**，不会继续提供暂停保护。

### Codex 自动压缩

安装 `v0.2.2` 插件后，在 Node.js 22 或更新版本下运行一次安装器（macOS 桌面启动器）：

```sh
node ~/.config/magpie/plugins/node_modules/magpie-turn-guard/scripts/install-codex-bridge.mjs
```

安装器只准备 `~/.local/bin/codex-turn-guard` 和 `~/.local/bin/start-codex-turn-guard`，不重启 App、不立即修改插件选项。完全退出 Codex 后运行：

```sh
~/.local/bin/start-codex-turn-guard
```

启动器保存原选项，合并星驰 `compactAt:80`（保留原来的预警和暂停阈值），并通过 `CODEX_CLI_PATH` 启动桌面客户端。已有其他供应商规则保留。以后使用这个启动器才能启用桥；普通 App 图标启动不保证带上该环境变量。正在运行的 App 会被拒绝启动，不会强制退出或中断任务。恢复原选项：

```sh
~/.local/bin/start-codex-turn-guard --restore
```

手动配置或其他供应商可使用以下格式，保留 90 组时的暂停兜底：

```json
{
  "language": "zh-CN",
  "compactionBridge": "codex-stdio-v1",
  "providers": {
    "xingchiapi": { "warnAt": 80, "compactAt": 80, "stopAt": 90 }
  }
}
```

在已达到 `compactAt`、但未达到 `stopAt` 时，插件暂停本次普通请求并给桥发送专用结构化决定。桥核对供应商、线程与当前请求后，等原请求结束，再调用 Codex 的 `thread/compact/start`。确认原生压缩完成且用户没有中断或发新请求后，桥以空输入续跑；续跑的首个 HTTP 请求必须显示历史回复组数确实下降，才会转发给 Magpie。无法确认或历史未缩短时在本地停止。插件不自行删历史，不生成或替换摘要，也不伪造 token 使用量。达到 `stopAt` 优先暂停。压缩请求始终放行，压缩后的历史重新估算。

不要只开启 `compactionBridge` 而不使用启动器：普通 Codex 会将该决定显示为暂停错误，并不会仅凭 HTTP 错误自动执行压缩。桥保持 Codex 原生 turn ID 和真实生命周期，不伪造成功；压缩失败、超时、历史没有缩短、直接输入受限的子 agent 或用户中断时停止自动恢复，避免循环。当前桥处理名为 `magpie` 的 Codex Responses provider；只支持显式供应商模型，路由组继续使用预警流程。桌面入口须在当前版本实测；见 [TESTING.md](TESTING.md)。

仅提醒、不暂停：

```sh
magpie plugin options magpie-turn-guard '{"providers":{"xingchiapi":{"warnAt":80,"stopAt":0}}}'
```

禁用所有规则（保留插件安装）：

```sh
magpie plugin options magpie-turn-guard '{"providers":{}}'
```

清除选项恢复默认空规则：

```sh
magpie plugin options magpie-turn-guard off
```

关闭或移除插件：

```sh
magpie plugin off magpie-turn-guard
magpie plugin on magpie-turn-guard
magpie plugin rm magpie-turn-guard
```

## 会发生什么

1. 低于阈值，原请求不变。
2. 达到 `warnAt`，`onProvider` 根据最终实际供应商 ID，在该次请求的原生系统提示中加入预警。该提示会请求模型提醒用户，但模型是否显示这条提醒不能保证。原始用户消息、工具调用和工具结果保留。
3. 显式开启 `compactAt`、设置 `compactionBridge` 并通过桥启动 Codex 后，达到阈值会自动发起原生压缩，并在完成校验后继续。默认不启用此行为；桥外的客户端不会自动压缩。
4. 达到 `stopAt`，对 `xingchiapi/model-name` 这种**显式供应商模型**，`onRequest` 在路由前返回 HTTP `400`，错误文字说明估算计数和 `/compact` 操作。选择 `400` 而非 `429/5xx`，避免把暂停伪装成临时限流；客户端仍可能自行重试。
5. 手动输入 `/compact`，或由具备能力的 Codex 发起压缩。标准压缩端点、Codex `compaction_trigger`、压缩元数据和已知压缩提示会放行。压缩历史缩短后重新估算，无须手动清零。

插件既不生成摘要，也不修改压缩 token 阈值。因此它独立于 `model_auto_compact_token_limit`，无须删除 Codex 原有全局配置。

### 路由组与兜底

- 路由组模型可在实际转发给某供应商时收到该供应商的预警。
- **路由组不支持硬暂停**：Magpie 的 `onProvider` 无法拒绝请求；插件不会猜测组会选到哪家供应商。
- **路由组也不支持按供应商自动压缩**：`onRequest` 时实际供应商尚未选定，`onProvider` 又不能在转发前决定压缩。即使组之后选到星驰，也只提供星驰的软预警。
- 显式选 `xingchiapi/...` 达到暂停阈值时，拦截发生在路由前，整个请求暂停，其他供应商兜底也不会被尝试。
- 要获得星驰的暂停保护，请直接选择 `xingchiapi/...`，不要通过路由组间接选它。

## 计数与已知边界

- 支持 Responses、Chat Completions、Anthropic Messages、Gemini 请求历史。
- 用户消息或工具结果分隔回复组；连续的 assistant/model 消息、reasoning 和并行工具调用按一组估算。工具结果不会额外计数；纯工具调用的回复也能计入。
- `compaction` / `compaction_summary` / `context_compaction` 项，以及 Magpie 还原后的 Codex 标准摘要前缀，是计数重置边界，不是“当前正在压缩”的旁路条件。后续再次达到阈值，保护仍生效。
- 压缩请求识别与 Magpie 当前规则对齐：包含 Claude Code、OpenCode、Pi、Gemini CLI、Qwen Code、Minis、Kimi Code、Alma 的提示，并允许提示位于开头 2048 个 UTF-8 字节以内。
- Responses 的 `tool_search_call` / `tool_search_output` 等真实工具项会计入回复组；相邻工具调用批次、用户消息和工具结果按 Magpie 的历史边界处理。
- **可能少计**：两次模型响应如果在历史中连续相邻、没有用户或工具结果分隔，会合并；单独的 reasoning 不算一组。供应商若按服务端累计、请求数或其他口径计数，本插件无法等价复现。
- 只能看到本次历史。完整历史未提供或增量历史无法还原时，估算可能偏低。Magpie 一般在 middleware 前还原 `previous_response_id`，但本插件不声称所有客户端均支持这一点。
- 无会话全局变量、无后台计数文件；重试不累加，不会把不同聊天的计数相加。
- 不适合作为计费、访问控制或安全边界。用户可关插件或改变阈值；这是辅助提醒工具。

## 隐私与依赖

中间件无第三方 JavaScript 依赖，不联网、不读写文件、不存储提示词、不读取或记录 API key。它只在 Magpie 传入的请求对象中扫描历史结构、加入提醒或拒绝请求。提醒文字会随请求发给对应模型供应商，使用中性的去重标记；本地拒绝和桥协议的标记不会作为上游预警注入。中间件由 Magpie 的 Go 内嵌 MoeJS 执行，不使用 Node/Bun API。

可选的 Codex 桥使用 Node.js 内置模块，启动自己拥有的 Codex app-server 子进程，并在随机端口的本机 HTTP 代理中转发其 Magpie 请求。它会在内存中读取请求以校验线程与历史计数，不把请求内容或凭据写入日志、文件；请求原有的鉴权头仍转发给你配置的 Magpie 网关。安装器仅写入启动器、安装记录和 Turn Guard 选项备份，不更改 Codex 的全局 token 阈值。

## 图标与收录

图标用薄荷色护盾表示保护、白色回合环表示历史压缩后继续、琥珀色圆点表示提前检查点，不使用文字以适配 Magpie 的 18–25 px 展示尺寸。可编辑源文件为 [assets/icon.svg](assets/icon.svg)，市场图标为 256×256 的 [assets/icon.png](assets/icon.png)。

按 [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)，在 `package.json` 的 `magpie.icon` 中声明固定版本的 HTTPS 图片地址。支持 SVG、PNG 等，文件需小于 1 MB；不能填写相对文件路径。图标会显示在 Discover 和 Installed，Magpie 负责下载缓存。`assets/` 同时包含于 npm 包。

GitHub 的 `magpie-plugin` topic 可让第三方插件出现在 Discover 的「未审核」区域；这不等于社区审核通过。社区列表申请见 [magpie-community/plugins#1775](https://github.com/magpie-community/plugins/pull/1775)，正式收录以该 PR 合并且官方列表更新为准。

## 开发与测试

Node.js 22+：

```sh
npm test
npm run check
```

如果本机 npm 的 Node 路径有问题，可直接运行：

```sh
node --test test/*.test.js
node --check src/index.js
```

真实 Magpie 引擎集成测试（需要 Magpie 源码和其 `go.mod` 要求的 Go 版本）：

```sh
MAGPIE_SOURCE=/path/to/magpie node scripts/test-magpie.mjs
```

脚本生成临时 Go module，导入实际 `internal/middleware`，通过 MoeJS 执行包入口；每例检查加载和 hook 错误。HOME/XDG 配置隔离，不修改运行中的 Magpie 配置，不向真实供应商发请求。测试覆盖阈值边界、供应商隔离、路由组、并行工具调用、压缩放行/恢复、结构化桥决定和四种协议。

真实 Codex 引擎集成另行执行：

```sh
MAGPIE_SOURCE=/path/to/magpie \
MAGPIE_TURN_GUARD_CODEX=/absolute/path/to/codex \
node scripts/test-codex.mjs
```

该测试使用真实 Codex app-server、真实 Magpie handler/MoeJS 和本包的桥，供应商为本机脚本化 HTTP 服务。它不消耗星驰额度，也不能代替星驰真实计数校准或桌面 UI 验收。另已完成隔离的星驰实网低阈值验证：客户端未发送压缩 RPC，桥触发原生压缩后自动续答；长回复场景的历史文本从 9995 降至 7025 个字符。该结果不代表 token 数下降、桌面已激活或星驰 100 轮私有计数已校准。当前验证结果及隔离审计限制见 [TESTING.md](TESTING.md)。接口实现可参阅 [OpenAI Codex 源码](https://github.com/openai/codex)；当前实际引擎验证版本为 `0.173.0-alpha.4.1`，旧版验证保留在测试记录中。

打包检查：

```sh
npm pack --dry-run
```

包遵循 Magpie 的 `package.json -> magpie.middleware` 规范，无 `main/exports`，无需编译。GitHub 仓库标记 `magpie-plugin` topic，便于被 Magpie Discover 搜索；这是独立第三方插件，**不代表社区审核或官方背书**。

## 从本地终端发布 npm

维护者在仓库中运行终端命令，由 GitHub Actions 使用短期 OIDC 身份向 npm 官方源发布。日常发布无需打开 npm 网页，也无需在 GitHub Secrets 中保存 `NPM_TOKEN`。本机只需要 Node.js 22+、已登录且有仓库 Actions 权限的 GitHub CLI `gh`；远端发布使用 Node.js 24。

首次绑定由有 npm 包管理权限的维护者执行（npm CLI 需支持 `npm trust`，本次使用 `11.16.0`）：

```sh
npm trust github magpie-turn-guard \
  --repo cduyzh/magpie-turn-guard \
  --file publish.yml \
  --allow-publish \
  --registry=https://registry.npmjs.org
```

npm 可能要求一次本人二步验证；已有 `npm login` 不保证免除这次验证。绑定完成后，后续由 Actions 发布时使用 OIDC，不走本机 `npm publish` 的浏览器认证。查看可信发布者配置：

```sh
npm trust list magpie-turn-guard --registry=https://registry.npmjs.org
```

发布新版本时，先更新 `package.json` 的版本、`magpie.icon` 中的固定 tag、CHANGELOG 与相应说明，提交并推送代码，再创建并推送同名版本 tag。tag 必须与调度时远端 `main` 指向同一个 commit，以确保 npm provenance 声明的源码提交与实际包一致；在发布完成前不要推进 `main`。`v0.2.2` 对应包版本 `0.2.2`；使用未发布过的新版本，npm 已存在的版本不能覆盖。新 tag 推荐普通轻量 tag，避免旧版 Magpie/Bun 的附注 tag 更新误报。

```sh
# 在仓库中；tag 已推送后执行
npm run publish:npm -- v0.2.2
```

命令从默认分支 `main` 调度固定的 `publish.yml`，关联本次请求的唯一 Actions run，输出运行链接并等待结果。工作流校验 tag 指向的 commit、包名和版本，运行检查，打包后发布同一个 `.tgz`，并从 npm 官方源读回发布结果与 integrity。失败时命令返回非零退出码，可通过输出的 Actions 链接检查原因。命令帮助：

```sh
npm run publish:npm -- --help
```

工作流与终端脚本保存在 GitHub 源码仓库，属于维护者工具，不随插件安装执行。`npm pack --dry-run` 只能检查打包清单，不能证明 OIDC 已绑定或 npm 发布成功。可信发布的要求见 [npm Trusted Publishers 文档](https://docs.npmjs.com/trusted-publishers/)。

## English

Provider-specific **estimated history turn** warnings and compaction checkpoints for Magpie. Defaults to `providers: {}` and leaves every provider untouched until configured. Configure arbitrary provider IDs through `magpie plugin options`; Xingchi is one configuration example alongside other providers. Version `0.2.0` adds opt-in `compactAt` plus a Codex app-server bridge, using the existing Magpie middleware API. Launch Codex through the bridge to invoke native compaction and resume automatically. The macOS launcher explicitly enables Xingchi at 80 estimated response groups and preserves existing provider options. The first resumed HTTP request must show fewer estimated response groups before it is forwarded. Failures, timeouts and user cancellation stop recovery. Routed groups receive configured warnings only. The middleware has no runtime dependencies or persistent state; the optional bridge forwards local HTTP traffic and the installer saves launcher files and option backups. This does not reproduce Xingchi's exact 100-turn counter. English warnings: set `"language":"en"`.

## License

MIT.
