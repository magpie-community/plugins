# magpie-amd-token-factory

AMD Radeon Cloud **Token Factory**（中国站 [`developer.amd.com.cn`](https://developer.amd.com.cn/radeon/tokenfactory)）的 [Magpie](https://usemagpie.ai) 供应商插件。

把 AMD 免费共享模型 API（DeepSeek、Qwen、GLM、Hy4.1、MiMo 等）接进 Magpie，带清晰的**每日额度进度条**、**用量明细**和**模型实时负载**上报。

[English](#english) · [安装](#安装) · [功能亮点](#功能亮点) · [测试](#测试)

## 安装

```bash
# 1. 从 GitHub 安装插件
magpie plugin add github:louisgreen0726/magpie-amd-token-factory

# 2. 登录（粘贴你在 developer.amd.com.cn/radeon/tokenfactory 获取的 rc-... API Key）
magpie plugin login amd-cloud
```

也可以在 Magpie 面板左侧 **插件 › 发现 › 非官方插件 · GitHub** 列表里找到 **magpie-amd-token-factory**（GitHub 标签索引几分钟内收录）点击安装，然后填入你的 API Key。

> 还没有 AMD Token Factory 账号？去 [Token Factory 控制台](https://developer.amd.com.cn/radeon/tokenfactory) 免费注册，顶部「您的 API 密钥」卡片复制以 `rc-` 开头的密钥即可。日常调用免费，无需启动 GPU 实例。

## 功能亮点

- **官方 AMD 图标**：供应商列表显示标准 AMD 红标。
- **准确的免费额度展示**：以**北京时间每日 00:00** 重置的 `pts` 用量窗口为主进度条，附带时间流逝刻度。极小用量（如 `1.77e-5 pts`）精确显示，绝不四舍五入成 `0`。同时按响应头实时更新。
- **精简的只读用量行**：每分钟速率上限（RPM）、今日请求数/失败数/输入输出 Token/缓存命中率/推理 Token、近 30 天累计。只读信息行全部使用 Magpie `aside: true` 标记，仅展示、不干扰路由。
- **模型实时负载上报**：每 30 秒通过官方免鉴权负载接口（**不消耗你的 API 额度或 RPM**）拉取各模型繁忙度（0–100%）并调用 `input.magpie.load` 上报。在 Magpie **设置 › 模型 › 路由** 开启「繁忙的模型靠后」，即可自动绕开拥挤模型。
- **实时模型目录**：自动同步官方 `/v1/models`，映射上下文长度（1M / 256K 等）、多模态能力、推理强度等级（reasoning_effort variants）、工具调用与参考单价；自动隐藏 `Clef`/`d3`/`d3-flash` 等仅支持分类决策、不支持对话的内部模型。
- **Embedding 模型支持**：默认声明 `Qwen3-Embedding-8B` 为供应商 Embedding 模型（4096 维），可直接在 Magpie 网关通过 `/v1/embeddings` 调用。
- **安全无硬编码**：不存储任何硬编码 Key，凭据完全由 Magpie 的 `getAuth()` 提供；插件从不自动开启或执行任何扣积分操作，仅在卡片提供「打开控制台」跳转按钮。

## 配置说明

| 项目 | 值 |
|---|---|
| 供应商 ID | `amd-cloud` |
| Base URL | `https://developer.amd.com.cn/radeon/api/v1` |
| API Key 前缀 | `rc-…` |
| 默认单 Key 并发上限 | 8（官方典型并发限制） |

## 测试

无需真实 Key，所有外部请求在测试中均使用 Mock：

```bash
bun test
```

## 注意

- Token Factory **只在中国站**（`developer.amd.com.cn`）提供。国际站的 TokenLab（`notebooks.amd.com` / `api.tokenlab.amd.com`）是另一套独立产品与账号体系，本插件不适用。
- Token Factory 为官方免费试用与开发服务，不适合生产环境，禁止转售访问权限；模型阵容和每日额度可能由平台调整。

## License

[MIT](./LICENSE) · AMD 商标与 Logo 归 Advanced Micro Devices, Inc. 所有。

---

## English

Magpie provider plugin for AMD Radeon Cloud **Token Factory** (China site: `https://developer.amd.com.cn/radeon/tokenfactory`).

### Install

```bash
magpie plugin add github:louisgreen0726/magpie-amd-token-factory
magpie plugin login amd-cloud   # paste your rc-... API key from developer.amd.com.cn
```

### Features

- Official AMD icon, live model catalog with context/reasoning/vision metadata.
- Daily `pts` allowance bar resetting at **00:00 Beijing time (UTC+8)** with elapsed-time marker; tiny fractional usage is never rounded to `0`.
- Concise `aside: true` read-only rows for RPM limit, today's requests/tokens/cache hit rate/reasoning tokens, and 30-day totals.
- Fleet load reporting every 30s via the free unauthenticated load endpoint (zero API quota/RPM cost) — enable **busy models last** in Magpie routing settings to avoid congested models automatically.
- `Qwen3-Embedding-8B` exposed as an embedding model (4096 dimensions).
- Zero hardcoded keys; credentials come exclusively from Magpie's `getAuth()`.

### Test

```bash
bun test
```
