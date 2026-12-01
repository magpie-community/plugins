# Magpie Turn Guard

<img src="assets/icon.png" width="96" height="96" alt="Turn Guard：回合环、护盾与琥珀色检查点" />

按供应商配置会话轮数预警与压缩检查点的 **Magpie gateway middleware 插件**。默认仅作用于星驰 `xingchiapi`：历史估算到 **80 组模型回复时提醒，90 组时暂停普通请求**，提示在 Codex 输入 `/compact`。

**这里统计的是当前请求历史中的模型回复组，不是供应商内部的精确计数。** 它不能保证一定避开上游的 100 轮限制，也不会自动替你执行 `/compact`。第一版已做合成历史与真实 Magpie JavaScript 引擎测试；尚未跑到星驰真实服务的 100 轮上限做计数校准。

## 安装

需要支持 `magpie.middleware`、`onRequest`、`onProvider` 的 Magpie。已在 Magpie **0.1.5235** 对应本地源码引擎上测试。

```sh
magpie plugin add github:cduyzh/magpie-turn-guard#v0.1.2
```

默认规则由代码提供，安装后无需填写选项。使用 GitHub 默认分支可接收后续更新：

```sh
magpie plugin add github:cduyzh/magpie-turn-guard
```

固定 tag 安装不会随 `magpie plugin update` 自动跨版本。升级时请安装新 tag，或改用默认分支。插件在 Magpie 的 Plugins 页面可以关闭、配置和移除；内置 `middleware` 插件必须处于启用状态。

## 任意供应商阈值

在 Magpie 的插件 Options 中填写 JSON，或执行：

```sh
magpie plugin options magpie-turn-guard '{"language":"zh-CN","providers":{"xingchiapi":{"warnAt":80,"stopAt":90},"another-provider":{"warnAt":50,"stopAt":65}}}'
```

`another-provider` 是示例，请替换成 Magpie 实际的供应商 **ID**，不是显示名称或 API 域名。规则适用于该供应商的所有模型。`providers` 一旦显式填写，会整体替换默认规则；没有列出的供应商不处理。它不是在默认星驰规则上做增量合并。

| 选项 | 含义 |
| --- | --- |
| `enabled` | 总开关，默认 `true` |
| `language` | 提醒语言：`zh-CN`（默认）或 `en` |
| `providers.<id>.warnAt` | 估算回复组数达到此值后，在系统提示中加入提醒；默认 `80`，`0` 关闭此预警 |
| `providers.<id>.stopAt` | 显式选择该供应商的模型时，达到此值暂停普通请求；自定义规则未填时默认 `0`，不暂停 |
| `providers.<id>: false` | 关闭该供应商规则 |

代码自带的星驰规则为 `warnAt:80, stopAt:90`。自定义规则阈值必须为非负整数；两个阈值都启用时，`stopAt >= warnAt`。选项格式详见 [options.schema.json](options.schema.json)。非法规则会在 Magpie middleware 诊断中记录错误；Magpie 的异常处理为 **fail open**，不会继续提供暂停保护。

仅提醒、不暂停：

```sh
magpie plugin options magpie-turn-guard '{"providers":{"xingchiapi":{"warnAt":80,"stopAt":0}}}'
```

禁用所有规则（保留插件安装）：

```sh
magpie plugin options magpie-turn-guard '{"providers":{}}'
```

清除选项恢复默认星驰规则：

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
3. 达到 `stopAt`，对 `xingchiapi/model-name` 这种**显式供应商模型**，`onRequest` 在路由前返回 HTTP `400`，错误文字说明估算计数和 `/compact` 操作。选择 `400` 而非 `429/5xx`，避免把暂停伪装成临时限流；客户端仍可能自行重试。
4. 输入 `/compact`。标准压缩端点、Codex `compaction_trigger`、压缩元数据和已知压缩提示会放行。压缩历史缩短后重新估算，无须手动清零。

插件既不生成摘要，也不修改压缩 token 阈值。因此它独立于 `model_auto_compact_token_limit`，无须删除 Codex 原有全局配置。

### 路由组与兜底

- 路由组模型可在实际转发给某供应商时收到该供应商的预警。
- **路由组不支持硬暂停**：Magpie 的 `onProvider` 无法拒绝请求；插件不会猜测组会选到哪家供应商。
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

运行时无第三方 JavaScript 依赖，不联网、不读写文件、不存储提示词、不读取或记录 API key。插件只在 Magpie 传入的请求对象中扫描历史结构、加入提醒或拒绝请求。提醒文字会随请求发给对应模型供应商。中间件由 Magpie 的 Go 内嵌 MoeJS 执行，不使用 Node/Bun API。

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

脚本生成临时 Go module，导入实际 `internal/middleware`，通过 MoeJS 执行包入口；每例检查加载和 hook 错误。HOME/XDG 配置隔离，不修改运行中的 Magpie 配置，不向真实供应商发请求。测试覆盖阈值边界、供应商隔离、路由组、并行工具调用、压缩放行/恢复和四种协议。

打包检查：

```sh
npm pack --dry-run
```

包遵循 Magpie 的 `package.json -> magpie.middleware` 规范，无 `main/exports`，无需编译。GitHub 仓库标记 `magpie-plugin` topic，便于被 Magpie Discover 搜索；这是独立第三方插件，**不代表社区审核或官方背书**。

## English

Provider-specific **estimated history turn** warnings and compaction checkpoints for Magpie. Defaults to `xingchiapi` only: warn at 80 assistant response groups, pause direct provider requests at 90. Configure arbitrary provider IDs through `magpie plugin options`. Compaction requests remain allowed. This plugin does **not** automatically execute `/compact`, cannot reproduce an upstream provider's exact turn counter, and offers warnings only for routed groups. No network, filesystem, credentials, persistent state or runtime dependencies. English warnings: set `"language":"en"`.

## License

MIT.
