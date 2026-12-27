# Magpie 费用小票

[![构建状态](https://github.com/ikenxuan/magpie-plugin-receipt/actions/workflows/publish.yml/badge.svg?branch=dev)](https://github.com/ikenxuan/magpie-plugin-receipt/actions/workflows/publish.yml)
[![Node.js](https://img.shields.io/badge/Node.js-26-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-12-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)
[![许可证](https://img.shields.io/github/license/ikenxuan/magpie-plugin-receipt)](LICENSE)

把 Magpie 网关的费用、Token 和调用记录排成一张可自定义、可导出的实时小票。既可以作为 Magpie 插件使用，也可以单独打开 Web 应用查看示例数据或导入 `usage:day` JSON。

## 功能

- 支持今日、近 24 小时、近 7 日、近 30 日、全部历史、指定日期和日期区间。近 24 小时从刷新时刻往前计算，趋势图按小时显示。
- 费用、Token、调用、缓存、模型、供应商、趋势、备注、条码和落款都可以在模块库中启用、停用、拖拽排序和编辑。
- 每个模块提供对应的高级设置，可调整标题、显隐、布局、对齐、字号、字重、间距和专用文案。
- 支持多套票面主题的浅色、深色模式，以及小票、像素和等宽字体；票头、标题、明细、数值、条码和落款可以分别指定字体。
- 支持上传自定义字体，并在预览、导出和复制时使用。
- 支持 PNG、JPEG、WebP、SVG 导出，提供 1×、2×、3×、4× 清晰度；复制图片优先使用剪贴板，局域网 HTTP 环境下也提供宿主桥接和手动复制回退。
- 控制面板保留彩色图标，小票图标使用文字颜色；热敏打印纹理覆盖图标、文字、图表和条码，可在外观设置中开关，预览与导出同步生效。
- 支持窄屏上下布局、桌面端固定控制面板、键盘操作、虚拟列表和标签页平滑切换。

## 模型归并与计价

- 把多个供应商返回的不同模型 ID 归并为一个名称，例如将多个 DeepSeek ID 归并后自动匹配 `deepseek-flash`。
- 模型选择按「已选模型」「上游供应商」「模型接口」分组，支持搜索、图标匹配、虚拟列表和就地编辑已保存规则。
- 模型目录、供应商目录和价格表来自 BaseLLM 的 New API 数据：
  - [供应商目录](https://basellm.github.io/llm-metadata/api/i18n/zh/newapi/vendors.json)
  - [模型目录](https://basellm.github.io/llm-metadata/api/i18n/zh/newapi/models.json)
  - [价格表](https://basellm.github.io/llm-metadata/api/newapi/ratio_config-v1-base.json)
- 价格按 New API 的 `billing_expr` 计算，并支持保留上游原始费用；刷新按钮会重新读取三个接口并更新匹配结果。

## 安装

```bash
magpie plugin add github:ikenxuan/magpie-plugin-receipt
```

安装后，在 Magpie 的插件页面打开「费用小票」即可。

## 灵感来源

本项目的灵感来自 [Magpie Community Plugins 的 day-card](https://github.com/MarioZZJ/magpie-community-plugins/tree/main/packages/day-card)，在此基础上做了更多资料整理，并补充了模型归并、价格联动、票面模块化配置和图片导出等功能。

## 许可证

MIT License。随插件分发的字体遵循各自的许可证。
