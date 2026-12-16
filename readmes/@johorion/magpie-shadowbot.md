# 影刀 ShadowBot · magpie 插件

把影刀 ShadowBot 的 6 个云端模型接进 magpie。

## 安装

```bash
magpie plugin add github:Johorion/magpie-ShadowBot
```

## 使用

- 浏览器登录或从本机导入，支持多账号。
- `gpt-` 中转模型走 Responses，其余走 Chat Completions；native 模型走 `/api/v1/ai/chat`。
- 流式由插件合成 SSE，保留真实 model、usage 与 `tool_calls`。

## 模型与计费

- 6 个模型；额度卡片显示 AI 对话次数、影刀指令次数与套餐名。
- 不发送 chatId、sessionId、appId；上游保留固定系统提示词。

## 已知限制

- native 模型只走文本化历史；上游未返回 usage 时省略。
- 非 2xx 原样返回上游状态与正文；未知模型交上游判定。

## 许可

MIT
