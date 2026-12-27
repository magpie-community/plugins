# magpie-provider-keepalive

轻量级 Magpie 左侧栏插件：按计划给勾选的供应商（特别是公益站 / 中转站）指定模型发送极简保活请求，防止长期只签到不调用被判定闲置删号。

## 核心特性

- **零侵入、无依赖**：纯 Node.js / Bun 实现，零第三方 npm 依赖；不注册 Provider，不挂载 `onRequest` 拦截门禁（不会返回 `403` 拦截正常对话）。
- **自动同步 Magpie 配置**：直接只读本机 `providers.json` 与 `gateway.json`，仅同步你在 Magpie 供应商中实际勾选的模型，无需重复填写 API Key 和地址。
- **原生侧栏页面**：直接在 Magpie 左侧「插件」栏以 **供应商保活** 展示，支持按来源（手动添加 / 插件登录 / 官方 API）与自定义标签筛选、隐藏已关闭/本地模型、多选批量测试及批量启停。
- **智能定时与兜底**：
  - 按北京时间定时执行，支持默认周期（每 N 天）、单站独立周期、随机错峰抖动，周期内已成功站点重启不重复发；
  - 检测到 `404` / 模型不存在时自动切换该供应商下一个已勾选模型兜底重试；
  - 定时保活失败时直接发送系统原生通知（Windows 走 Magpie 通知 ID / macOS / Linux），配合失败站点横幅与一键重试。
- **配置备份**：支持一键导出 / 导入 JSON 配置（自动脱敏不含网关 Key）。

## 安装方式

在 Magpie 插件市场搜索 `magpie-provider-keepalive`，或通过命令行安装：

```bash
magpie plugin add github:zynowhere/magpie-provider-keepalive
```

## 开源协议

MIT
