# Magpie 额度耗尽模型守卫

当 Magpie 收到 HTTP 402（额度用尽）或 HTTP 429（请求受限，包括普通限流）时，禁用触发该次请求的模型，直到本地时间次日零点。你也可以随时手动恢复模型。

## 功能

- 通过 Magpie 网关中间件在请求发出前返回对应的 HTTP 402 或 429，避免继续向已禁用模型发送请求。
- 通过 Magpie 异步网关钩子读取 `rests.json`，处理新出现的 HTTP 402 和全部 HTTP 429 退避记录。
- 默认在本地时间次日 `00:00` 自动恢复。
- 保留用户手动恢复入口：删除插件选项中的对应模型即可。
- 不记录账号、密钥、令牌或邮箱；状态文件只保存退避记录的哈希和插件选项。

## 安装

在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」中找到本仓库，或执行：

```powershell
magpie plugin add github:moranben/magpie-402-model-guard
```

安装后确认插件已启用。插件会在请求开始时同步 Magpie 当前仍处于活跃状态的 402 / 429 记录。

## 行为说明

插件记录的是**触发 402 或匹配 429 的请求模型**。如果请求的是路由组别名（例如 `group/group-3`），则该别名会禁用至次日零点，避免继续向该路由组发送请求。直接请求具体模型时，禁用对应模型标识。

普通限流 429 也会触发禁用。`said` 或 `error` 文本包含 `errorTexts` 中任一项时，插件会把命中文本记录为原因；未命中时使用通用原因 `HTTP 429 请求受限`。Magpie 自身仍会维护短期退避记录；本插件把禁用状态延长到次日零点，并通过网关中间件阻止后续请求。

如果 Magpie 已经自行暂停某个模型的 429，插件会在下一次请求开始时把该模型同步到 `disabled`。手动恢复后，同一条退避记录不会再次写回；只有出现新的退避记录或记录状态发生变化时才会重新写入。

需要记录更多 429 错误文本时，在插件选项中配置 `errorTexts`，例如：

```json
{
  "errorTexts": ["Credits exhausted", "Quota exceeded", "code 11140"]
}
```

这里填写错误文本片段，不区分大小写；该列表只影响原因记录，不限制 429 的禁用范围。

## 查看与手动恢复

查看当前插件选项：

```powershell
magpie plugin options github:moranben/magpie-402-model-guard
```

插件选项中的 `disabled` 保存已禁用模型，例如：

```json
{
  "gatewayTimeoutMs": 8000,
  "unlockHour": 0,
  "errorTexts": ["Credits exhausted", "requires an active credit package"],
  "disabled": {
    "group/group-3": {
      "status": 429,
      "reason": "Credits exhausted",
      "since": "2026-12-15T08:00:00.000Z",
      "until": "2026-12-15T16:00:00.000Z"
    }
  }
}
```

手动恢复某个模型时，在 Magpie「设置 → 插件 → 本插件 → 选项」中删除 `disabled` 下对应条目并保存；也可以使用命令写入完整选项 JSON：

```powershell
magpie plugin options github:moranben/magpie-402-model-guard '{"gatewayTimeoutMs":8000,"unlockHour":0,"errorTexts":["Credits exhausted","requires an active credit package"],"disabled":{}}'
```

手动恢复后，如果该模型再次返回 402 或 429，插件会重新禁用它。

## 选项

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `unlockHour` | `0` | 自动恢复的小时数，范围 `0` 到 `23`，按本机时区计算 |
| `gatewayTimeoutMs` | `8000` | 异步钩子超时时间，范围 `100` 到 `300000` 毫秒 |
| `errorTexts` | `["Credits exhausted", "requires an active credit package"]` | 用于记录 429 命中原因，不区分大小写；所有 429 都会禁用 |
| `disabled` | `{}` | 自动维护的禁用模型表，也可手动删除条目恢复 |

## 工作方式

1. 请求开始时，钩子读取 `rests.json`，将当前活跃的 HTTP 402 和 HTTP 429 同步到 `disabled`；旧版本状态升级后也会重新扫描。
2. 请求完成后，钩子再次读取 `rests.json`，识别新出现或发生变化的 HTTP 402 和 HTTP 429 记录。
3. 钩子以原子写入方式合并本插件在 `plugins.json` 中的 `disabled` 选项，只修改本插件条目。
4. 网关中间件读取 `disabled`，在后续请求发出前以条目记录的 HTTP 402 或 429 拒绝。
5. 到期后中间件自动放行，钩子在下一次响应后清理过期条目。

## 已知限制

- 依赖 Magpie 的 `rests.json` 持久化 HTTP 402 / 429 记录；若 Magpie 修改该文件结构，需要同步更新插件。
- 网关中间件最多每秒重新读取一次 `plugins.json`。刚发生 402 后的极短时间内，若请求在配置重载前到达，仍可能按 Magpie 自身退避逻辑处理。
- 本插件只针对 HTTP 402 与 HTTP 429；其他状态码不会触发禁用。

## 开发与验证

```powershell
npm run check
npm test
```

## 许可证

MIT
