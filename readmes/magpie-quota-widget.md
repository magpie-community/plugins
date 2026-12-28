<div align="center">

# Magpie 额度悬浮窗

**融入 Windows 11 任务栏与桌面的 [Magpie](https://usemagpie.ai) 实时额度监控插件**

[![简体中文](https://img.shields.io/badge/语言-简体中文-16A34A?style=flat-square)](README.md)
[![English](https://img.shields.io/badge/Language-English-374151?style=flat-square)](README.en.md)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square&logo=windows11&logoColor=white)](#快速开始)
[![License](https://img.shields.io/badge/License-MIT-6B7280?style=flat-square)](LICENSE)

<br />

| 任务栏直嵌 + 单击详情卡 | 桌面玻璃卡片 |
| :---: | :---: |
| ![任务栏详情卡片](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-popover-dark.png) | ![桌面卡片](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/card.png) |

<sub>* 所有截图均使用合成背景与演示数据，不含真实账号信息。</sub>

</div>

## ✨ 特性

- **任务栏直嵌**：自动融入深/浅色任务栏空位，支持直线进度条与同心圆环切换、悬停详情、单击展开浮层与多屏切换。
- **四边贴缘 & 缩放**：支持卡片、顶/底横条、左/右竖条、圆环形态；贴边支持贴缘直线或圆环，全形态 `75% ~ 135%` 无级缩放。
- **置顶穿透**：单击图钉即可置顶并穿透点击下层应用，鼠标靠近柔和渐隐（可开关）。
- **直观语义色与重置时间**：**翡翠绿**（≥30%）/ **琥珀橙**（<30%）/ **绯红**（≤10%），同步支持余额型 API 账户；每个周期同时标出本地重置时刻和剩余倒计时，7 天与月度显示具体日期（跨年自动补充年份），5 小时仅显示时间。
- **纯本地零依赖**：每 5 秒仅读取本机 Magpie 环回网关，无遥测、无外部请求，单文件开箱即用。

## 🖼️ 预览

| 任务栏 · 深色 | 任务栏 · 浅色 |
| :---: | :---: |
| ![任务栏直线深色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-linear-dark.png) | ![任务栏直线浅色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-linear-light.png) |

| 顶部贴边直线 | 右侧贴边竖线 |
| :---: | :---: |
| ![顶部贴边直线](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-top-linear.png) | ![右侧贴边直线](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-right-linear.png) |

<details>
<summary><b>展开更多截图（圆环样式 / 右键菜单 / 悬停详情 / 缩放与穿透）</b></summary>

<br />

| 任务栏圆环 · 深色 | 任务栏圆环 · 浅色 |
| :---: | :---: |
| ![任务栏圆环深色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-ring-dark.png) | ![任务栏圆环浅色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-ring-light.png) |

| 任务栏右键菜单 · 深色 | 任务栏右键菜单 · 浅色 |
| :---: | :---: |
| ![任务栏菜单深色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-menu-dark.png) | ![任务栏菜单浅色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-menu-light.png) |

| 任务栏悬停详情 · 深色 | 任务栏悬停详情 · 浅色 |
| :---: | :---: |
| ![任务栏悬停深色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-hover-dark.png) | ![任务栏悬停浅色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-hover-light.png) |

| 任务栏详情卡 · 浅色 | 桌面右键菜单（样式与缩放） |
| :---: | :---: |
| ![任务栏浮层浅色](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/taskbar-popover-light.png) | ![桌面右键菜单](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/card-menu.png) |

| 贴边圆环（右侧） | 130% 缩放 |
| :---: | :---: |
| ![贴边圆环](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-right-ring.png) | ![130% 缩放](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/card-130.png) |

| 钉住穿透 · 卡片 | 钉住穿透 · 竖条 |
| :---: | :---: |
| ![卡片钉住](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/pin-on.png) | ![竖条钉住](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-right-pinned.png) |

**钉住穿透 · 顶部横条**

![横条钉住](https://raw.githubusercontent.com/nobugd/magpie-quota-widget/main/docs/screenshots/strip-top-pinned.png)

</details>

## 🚀 快速开始

- **作为 Magpie 插件安装**（推荐）：
  ```sh
  magpie plugin add ./magpie-quota-widget
  ```
- **直接运行**：双击 [`widget/bin/QuotaWidget.exe`](widget/bin/QuotaWidget.exe)（无需 Node.js，Windows 10/11 直接可用）。
- **调整显示**：右键托盘小猫、任务栏额度条或桌面悬浮窗，展开「显示账号」勾选账号，拖动「背景浓度」调节卡片底色。改动立即生效并自动保存，沿用原有设置。

## ⌨️ 常用操作

| 场景 | 操作 |
| :--- | :--- |
| **贴边 / 跨屏** | 拖动靠近屏幕边缘自动磁吸；快划跨屏，慢速靠近双屏交界也可贴边；拖到任意任务栏松手直接嵌入 |
| **任务栏模式** | 默认在居中图标左侧显示，左右拖动换位或跨屏。单击查看详情，按 `Esc` 收起，向上拖离回桌面 |
| **任务栏拥挤时** | 保持原侧，滚轮切换账号。窄栏显示当前账号剩余最少的周期或余额，空间不足时暂收至托盘，空位恢复后自动显示 |
| **切换样式** | 右键额度条或托盘小猫，一键切换「直线进度条 / 圆环」及多屏显示 |
| **账号与背景** | 可在右键菜单中重新勾选已隐藏的账号。背景浓度范围为 `40% ~ 100%`，只影响桌面悬浮窗和详情卡的底色 |
| **调整尺寸** | 右键菜单点击 `− / 100% / +`，或 `Ctrl + 滚轮` / `Ctrl + +/-/0`（`75%~135%`） |
| **置顶穿透** | 单击图钉（或按 `P`）开启/解除穿透；托盘或右键可开关「鼠标靠近渐隐」 |

## 🛠️ 构建与隐私

- **源码构建**：退出运行中的悬浮窗后执行 `npm run build`（调用系统自带 `.NET 4.x csc.exe`，输出 `widget/bin/QuotaWidget.exe`）。
- **隐私说明**：仅访问本机环回地址（`MAGPIE_ADDR` / `~/.config/magpie/gateway.json` / `127.0.0.1:3425`），只读取展示所需额度与排序，不保存令牌、邮箱或消费明细；状态保存在 `~/.local/state/magpie-quota-widget`。

## 📄 License

[MIT](LICENSE)
