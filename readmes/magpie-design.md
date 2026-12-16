# magpie-design

把堆友Agent 接入 magpie。

## 安装

```bash
magpie plugin add github:Johorion/magpie-design
```

## 能力

- 75 个模型：25 文本 + 7 图片 + 19 视频（live `/api/agent/v1/models` 与 `listIntegrateModel/new` 去重）；文本保留真实上游 id 与成本字段。
- 聊天透传（工具调用原生 `tool_calls` / `finish_reason`）；`/v1/images/generations`；`/v1/videos` 建任务、查状态、取字节；`/images/edits` 明确 400。
- 额度/积分卡片、签到、浏览器登录、导出账号。

## 已知限制

- 视频只接纯文本生成；`input_reference` / `last_frame` / `reference_images` 返回明确 400（参考图上传未接）。
- `/images/edits` 未接；`自由灵感模版 (I2I)` 上游 `integrateGenerate` 返回 400「模型约束不存在」，原样透传。
- 媒体模型 `limit` 省略（宿主不读）；图片尺寸按模型约束归一（如仅支持 2K 的模型回落到 2K）。
- 细节见 `docs/protocol.md`、`docs/parity.md`。

## 测试

```bash
node --test "tests/**/*.test.mjs"
node scripts/check.mjs
```

## 许可

MIT
