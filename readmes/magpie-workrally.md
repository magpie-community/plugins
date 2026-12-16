# magpie-workrally

把 WorkRally 接入 magpie；运行期纯 HTTP，不启动常驻浏览器。

## 安装

```bash
magpie plugin add github:Johorion/magpie-workrally
```

## 能力

- 测试快照共 67 条（聊天 8、生图 24、视频 30、TTS 2、嵌入 3）；2026-12-16 live 为 69 条（视频 32，新增 kling 4.5、Pixverse-V7）。
- 浏览器登录与从本机导入；多账号导出。
- 套餐、每日免费积分与余额额度卡片。

## 已知限制

- 音色克隆与音乐生成不列（宿主无对应输出类型）。
- 推理档位请求字段未实测；细节见 `docs/reverse/workrally/`。

## 许可

MIT
