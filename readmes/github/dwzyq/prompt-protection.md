# Magpie 提示保护

在 Magpie 路由 Agent 请求之前，按消息角色查找指定文本，替换匹配内容或以 HTTP 400 拒绝整次请求。每条规则均可单独开启正则匹配。插件包含一个网关中间件和一个中文规则管理页，使用 Magpie 自带的 JavaScript 运行时和页面桥接，无需安装依赖或构建。

## 安装和使用

在 Magpie 的「插件 → 添加插件」里选择包含 `package.json` 的整个 `prompt-protection` 目录，或从其父目录运行下面的命令。

```sh
magpie plugin add ./prompt-protection
```

1. 在侧栏进入「提示保护」，创建规则。
2. 输入名称，在「匹配内容」中粘贴完整文本，可包含多行。需要按模式匹配时，勾选「使用正则表达式」。脱敏的替换文本默认为空，留空会删除匹配片段。作用范围留空时匹配全部角色。
3. 创建后默认启用，对后续经过该网关的 Agent 请求生效。可在规则列表编辑、筛选、单条或批量启用、禁用和删除。

Magpie 依照已安装插件的顺序运行中间件。若另一个中间件会向请求注入提示词，可将提示保护排在它之后，让注入的文本也经过规则。

## 执行规则

- 按正整数 `id` 从小到大处理 `enabled` 规则。每条规则读取上一条改写后的文本。`reject` 命中即停止路由，客户端收到协议对应的 400 错误和 `request blocked by prompt protection policy`。
- `mask` 替换每一处匹配。同一请求的供应商重试沿用已经处理过的正文，只执行一轮规则。没有改动时由宿主沿用原始字节。
- 角色为 `system`、`developer`、`user`、`assistant`、`tool`。历史工具调用参数归入调用消息的角色，工具结果归入 `tool`。规则只在请求阶段运行。
- 配置保存在本插件的 `options.rules`。`disabled`、`archived` 和带 `deletedAt` 的记录均跳过。删除使用时间戳保留原 ID。规则在网关本地执行。

## 协议覆盖

| Magpie 的 `ctx.protocol` | 处理的字段 |
| --- | --- |
| `chat` | `messages[].content` 字符串或文本块，`tool_calls[].function.arguments`，旧式 `function_call.arguments` |
| `responses` | 顶层 `instructions`、字符串 `input`、消息项的文本内容和 `text` 回退字段、函数或自定义工具调用的输入与输出 |
| `anthropic` | `system` 字符串或文本块、消息文本、`tool_use.input` 和 `tool_result.content` |
| `gemini` | `systemInstruction`、`contents[].parts[].text`、`functionCall.args` 和 `functionResponse.response`。`model` 对应 `assistant`，也识别这些字段的 snake_case 拼写 |

对原生 JSON 工具对象，规则匹配其序列化文本。如果脱敏结果仍能解析为保留键名、数组长度和非字符串值的 JSON，就写回该对象。若替换破坏结构，该次请求返回 400。普通工具参数字符串直接按文本处理。图片、音频、思考签名、工具声明和其他供应商扩展字段保持在规则扫描范围之外。

## 匹配与替换

默认按原文查找每个消息字段中的所有匹配片段，区分大小写，保留空格和换行。可以粘贴整段提示词，包括方括号、星号等符号。普通文本模式下，替换文本中的 `$1`、`$&` 等也按原样写入。

勾选「使用正则表达式」后，匹配内容按 JavaScript 正则正文解析，使用 `gu` 标志。替换文本支持 `$1`、`$<id>`、`$&` 和 `$$`。例如，表达式 `工单-(?<id>\d+)` 配合 `编号 $<id>` 会将 `工单-376` 改为 `编号 376`。

没有 `settings.useRegex` 字段的已有规则按普通文本执行。需要继续使用正则的规则，请在编辑时勾选并保存。

## 网关行为

中间件处理 Magpie 通过上表四种协议交给它的 Agent 请求。

规则在 Magpie 本地插件选项里管理，权限沿用宿主对插件设置的访问控制。网关能读到的活动规则配置无效时，插件返回通用 500 错误，以便管理员修正规则。Magpie 对中间件另设执行时限，宿主中断超时钩子时会沿用它收到的正文。宿主已有的会话记录、其他插件和外部日志受各自的设置控制。

[Magpie 插件开发文档](https://usemagpie.ai/docs/zh/plugins) · [宿主中间件执行顺序和超时语义](https://github.com/yetone/magpie/blob/main/docs/subsystems/gateway-middleware.md)

## 插件选项示例

下面是按 `user` 和 `tool` 作用域脱敏内部工单号的完整选项。直接修改插件选项时，请保留已有规则。

```json
{
  "rules": [
    {
      "id": 1,
      "name": "工单号脱敏",
      "description": "隐藏用户消息与工具输出中的内部工单号",
      "pattern": "工单-\\d+",
      "status": "enabled",
      "settings": {
        "action": "mask",
        "useRegex": true,
        "replacement": "[工单]",
        "scopes": ["user", "tool"]
      }
    }
  ]
}
```
