# ModelPulse · 模型脉搏

[![CI](https://github.com/xianml/magpie-model-pulse/actions/workflows/ci.yml/badge.svg)](https://github.com/xianml/magpie-model-pulse/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/magpie-model-pulse.svg)](https://www.npmjs.com/package/magpie-model-pulse)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

面向生产环境的 **[Magpie](https://github.com/yetone/magpie)** 模型智力波动监控与防套壳验真插件。  
Production-grade LLM intelligence drift monitor (**Pelican SVG + 5-bottleneck VLM judge + adaptive baseline alerts**) and **tiered Achilles Tokens anti-spoofing** page plugin for Magpie.

![ModelPulse running inside Magpie on macOS](https://raw.githubusercontent.com/xianml/magpie-model-pulse/main/docs/screenshots/overview-mac-app.png)

---

## 安全与隐私透明承诺

Magpie 对所有第三方 GitHub 仓库插件都会展示统一的「未审核」安全提示。ModelPulse 完全开源且遵循最小权限原则（详见 [SECURITY.md](https://github.com/xianml/magpie-model-pulse/blob/main/SECURITY.md)）：

- **不劫持日常对话请求**：仅声明 `magpie.page` 页面插件，不注册任何 `middleware` 或 `hooks`，绝不读取、转发或干扰你的正常对话与 Agent 流量。
- **不接触供应商登录凭证**：不读取浏览器 Cookie、OAuth Token 或第三方客户端会话文件，仅通过本机 `127.0.0.1` 调用你自己的 Magpie `/v1/models` 与 `/v1/chat/completions` 标准网关。
- **纯本机闭环 + 零遥测**：内置 Bun 服务仅监听 `127.0.0.1:3498`（每次启动随机签发 `X-Pulse-Token` 并校验 `Host` / `Origin` / WKWebView CSP），数据全量保存在本机 `~/.config/magpie/plugin-data/model-pulse/data.db`，**零外部数据上报**。
- **零运行时外部依赖**：`package.json` 的 `dependencies` 为空，运行时仅使用 Bun / Node 内置 API，每次提交均通过 [GitHub Actions CI](https://github.com/xianml/magpie-model-pulse/actions/workflows/ci.yml) 自动执行类型检查、单元测试与清单校验。

---

## 核心能力

### 1. 鹈鹕骑车 SVG 动画 + 五大认知瓶颈 0–100 严格裁判
为什么用「鹈鹕骑车 SVG 动画」检测隐性降智？它同时卡住自回归 LLM 的五个核心认知瓶颈，靠背题与文采完全无法蒙混过关：
- **D1 静态门控（10 分）**：合法闭合、图元复杂度与动画原语检查
- **D2 盲投影空间表征（20 分）**：无视觉反馈下的二维解剖建模
- **D3 跨概念组合对齐（20 分）**：鹈鹕臀/脚/翼与车座/踏板/车把的结构耦合
- **D4 全局坐标约束（20 分）**：长程坐标零漂移，精准揪出穿模与零件散架
- **D5 隐式刚体运动学（30 分）**：车轮绕圆心原位自转 pivot 与四帧连杆同步
- 自动调用本机 Chrome 离屏截取 4 帧（`t=0s / 0.4s / 0.8s / 1.2s`）拼图，复用你 Magpie 模型库中的任意视觉模型（VLM）裁判打分；无 Chrome 或未配置视觉模型时自动降级为代码裁判。
- 支持**多模型独立并行检测**、失控思考（runaway thinking）自动降档重试，以及按供应商分组的模型选择器。

### 2. 自适应基线降智预警 + 单模型专属阈值
- **冷启动保护**：每个模型默认先累积一定次数历史样本（默认 `3` 次，可配置）建立自身中位数基线，冷启动阶段不误报降智。
- **按模型动态百分比预警**：基线就绪后，按**较自身基线跌幅百分比**（默认 `-15%`，可设 `5%–60%`）为每个模型计算专属预警线，不再把 90 分旗舰和 50 分轻量模型套在同一条死红线上。
- **单模型专属下限 + 可选全局下限**：支持在任意模型详情页右上角一键设定该模型的固定下限（5–98 分），或在「设置 → 告警推送」中按需开启全局下限。

### 3. 分级 Achilles Tokens 防套壳验真
- 内置 KRAFTON **17 目标 / 136 欠训练词元**探针库：默认快速靶向筛查（~24 词），命中异族词元或异常时自动升级全量 136 词取证，精准识别第三方中转站换皮套壳（如上图中 `Xiaomi MiMo-V2.6-Pro` 检出 `疑似 Qwen`、`Gemma 4 31B IT` 验证 `吻合 Gemini`）。
- 自动适配不同上游的思考参数（兼容 Google Gemini / Gemma 等严格 schema 接口）并内置失败快速熔断保护。

### 4. 单模型深度取证 & 深色多模型趋势曲线

| 模型详情与四帧取证 / 五维雷达 / 血统指纹 | 深色模式 · 多模型智力趋势与百分比波动 |
| --- | --- |
| ![Model Focus Forensics](https://raw.githubusercontent.com/xianml/magpie-model-pulse/main/docs/screenshots/focus-forensics.png) | ![Multi-model Dark Trend](https://raw.githubusercontent.com/xianml/magpie-model-pulse/main/docs/screenshots/multipoint-dark.png) |

### 5. 多渠道告警推送 & 复用 Magpie Notify
- 支持飞书（加签）、钉钉（加签）、企业微信、Telegram、ntfy、Bark、Gotify、Server酱、自定义 Webhook，并支持一键复用 `@magpie-community/gateway-notify` 已配置的推送渠道。

---

## 安装方式

### 方式一：在 Magpie 应用内一键安装（推荐）

1. 打开 Magpie → 进入 **插件（Plugins）** → **发现（Discover）** → **非官方 / GitHub（Unofficial）**
2. 搜索 **`ModelPulse`**（或 `magpie-model-pulse`）
3. 点击 **安装（Install）**，完成后顶部导航栏会出现 **模型脉搏** 入口。

### 方式二：通过 CLI 或自定义安装框即时安装

```sh
# 从 npm 安装（推荐）
magpie plugin add magpie-model-pulse

# 或直接从 GitHub 安装
magpie plugin add github:xianml/magpie-model-pulse
```

也可在 Magpie 应用 **插件 → 安装自定义插件** 中直接填入 `magpie-model-pulse`。

---

## 额度说明

- 手动点击「测智力 / 验血统 / 全量并行体检」以及可选开启的定时巡检会消耗所选模型及裁判模型的对应供应商额度；
- **默认关闭定时巡检**，你可随时在「设置 → 周期巡检」中按需开启并实时查看预计每日调用量。

## 本地开发与构建

```sh
bun install
bun run check       # TypeScript 类型检查 + 单元测试 + Vite & Bun 构建
bun run dev:server  # 启动本地开发服务
```

## License

[MIT](LICENSE)
