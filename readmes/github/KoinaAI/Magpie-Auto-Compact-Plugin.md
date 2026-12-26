# Magpie 自动压缩插件

通过 Magpie 使用 Codex 时，插件会在**请求轮数或上下文达到上限**时提醒 Codex 生成摘要，让你在原对话里继续任务，省去手动输入 `/compact`。

每个供应商都能单独设置。比如 `work` 每 24 轮压缩一次，`studio` 只在单次输入达到 96,000 个 token 时压缩。

## 安装与使用

```sh
magpie plugin add github:KoinaAI/Magpie-Auto-Compact-Plugin
```

1. 打开 Magpie 侧边栏的「插件 → 自动压缩」。
2. 在左侧列表选择供应商，打开右侧的规则开关。
3. 设置「轮数限制」和「上下文限制」，点「保存设置」。两项都开时，先达到哪项就按哪项触发。

默认上限是 **78 轮**和 **18 万输入 token**。每次请求模型算一轮，包括工具返回后继续请求模型。

需要同步轮换请求头 ID 时，在该供应商的「更多规则」中先开启「按上下文窗口轮换 ID」，再打开「同步轮换请求头 ID」。这项功能只接管本机、未单独填写网关密钥的 Codex 请求。Magpie 会显示一个「Auto Compact · Local」辅助供应商，它会沿用原供应商和模型，规则可分别设置。

列表只显示已启用且有可用模型的供应商。停用后规则会隐藏，重新启用后自动恢复。列表没更新时，点「刷新列表」。

> 请在 Codex 中开启自动压缩。插件通过调高 `usage.total_tokens` 触发摘要，因此 Codex 显示的累计用量会偏高。费用请以供应商账单为准。

## 许可与致谢

本项目采用 [AGPLv3](./LICENSE)，保留[第三方 MIT 声明](./THIRD_PARTY_NOTICES.md)。

感谢 [magpie-chat-turn-limit](https://github.com/xiangyu5230/magpie-chat-turn-limit) 和 [magpie-pirten-handoff](https://github.com/jay511992/magpie-pirten-handoff/tree/ef24f49242dd27c72065bd0fb499a72d76d0382c)。
