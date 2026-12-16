# magpie-tdocs

Magpie 的腾讯文档 AI provider。

## 安装

```bash
magpie plugin add github:Johorion/magpie-tdocs
```

## 使用

- 浏览器登录：打开 https://docs.qq.com/desktop（受控一次性窗口），聊天经 `agentgateway` SSE。
- 工具调用为 JSON 格式转换器提示词模拟，带一次性 `request_id` 与标签转义。
- 支持图片内联/上传、每日签到任务、额度卡片与导出账号。
- 实现依据与逆向对账见 `docs/reverse/tdocs/`。

## 模型与计费

- `hy4-flash-free`（Hy4 flash Free，免费模型，1M 上下文）
- `deepseek-v4.1-flash`（DeepSeek V4.1 Flash，1M）
- `deepseek-v4-pro`（DeepSeek V4 Pro，1M）
- 按文档积分计费；实测 hy4 0 积分，两个 deepseek 短请求按量扣分，见 `docs/reverse/tdocs/live-20261216.md`。

## 已知限制

- 服务端自有 `TOOL_CALL_*` 事件忽略；无视频生成。
- 目录外模型 id 原样发上游；输出上限仅 hy4 实测 40000 档，deepseek 为保守值。

## 许可

MIT
