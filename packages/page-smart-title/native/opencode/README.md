# OpenCode 2 原生会话标题

在 OpenCode 的会话列表里直接查看标题和估计进度。首次提问「修复登录错误」时显示 `(进行中) BUG-修复登录错误`。收到「测试全部通过」后更新为 `(已完成) BUG-修复登录错误`。

## 启用

1. 找到本机的 Smart Title 插件目录，保留其中的 `title-policy.mjs` 和 `native/opencode/`。OpenCode 使用同一份本地规则，可以独立运行。
2. 在 OpenCode 2 的项目或全局 `opencode.json` 或 `opencode.jsonc` 中，将下列配置项追加到已有的 `plugins` 数组。把示例路径换成实际的插件路径。

```json
{
  "plugins": [
    {
      "package": "file:///F:/AI/magpie-smart-title/native/opencode",
      "options": { "maxTitleChars": 40 }
    }
  ]
}
```

3. 重新加载 OpenCode，创建一条未手动命名的会话并完成一次对话。可在侧栏查看结果，也可运行 `opencode session list --format json` 检查原生标题。

已通过 Windows 版 OpenCode 2.4.5 和本地模拟模型验证首次命名、续聊更新和自定义标题保护。OpenCode 2 提供插件运行环境。以上配置仅适用于 2.x 插件接口。`maxTitleChars` 默认为 40，可设为 12 到 100 之间的整数。卸载时移除对应数组项并重新加载，已写入的标题会保留。

## 行为与隐私

插件只处理当前项目中的主会话，跳过已归档、已回退和子会话。已有标题或用户改名与插件记录不一致时，插件会保留该名称。它在本机读取用户提问和可见的助手回复，结合最近的主题估算进度，不额外调用模型。

OpenCode 的插件存储会保存最近生成的短标题、主题、状态、分类和消息编号，用来识别手动改名并避免重复更新。标题可能含有提问片段，请在分享会话前检查。原生改名和 Magpie 列表可以分别启用。只有经 Magpie 网关识别的会话才会出现在 Magpie 列表中。

在 Smart Title 包目录下运行 `node --test native/opencode/adapter.test.mjs` 可检查适配器行为。
