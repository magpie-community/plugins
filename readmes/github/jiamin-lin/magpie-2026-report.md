# Magpie 2026 · AI 使用年报

<p align="center">
  <img src="media/magpie-report-preview.png" alt="Magpie 2026 AI 使用年报预览" width="920" />
</p>

<p align="center">
  <strong>把一年里与 AI 共事的痕迹，做成一段可以翻阅的时间。</strong>
</p>

<p align="center">
  <a href="#一键安装">一键安装</a>
  ·
  <a href="#观看作品">观看作品</a>
  ·
  <a href="https://usemagpie.ai/p/github/jiamin-lin/magpie-2026-report">在 Magpie 中打开</a>
</p>

## 这是什么

Magpie 记录了请求、Token、模型和活跃日期，却不会替你讲述这一年。

这份年报把那些分散在日常工作里的调用记录，重新编排成九张竖版卡片。每一页只留下一个主旨，让数字从监控面板里走出来，成为一段关于节奏、选择和持续工作的个人叙事。

它不是一张模型排行榜，也不是一份效率证明。它更像一次回望，让你看见自己把时间交给了什么，在哪些日子里反复靠近一个问题，又如何和不同的模型共同完成一件事。

## 观看作品

<p align="center">
  <video controls playsinline preload="metadata" poster="media/magpie-report-preview.png" width="920">
    <source src="https://raw.githubusercontent.com/jiamin-lin/magpie-2026-report/main/media/Magpie-2026-mobile-report-with-audio.mp4" type="video/mp4" />
    <source src="https://raw.githubusercontent.com/jiamin-lin/magpie-2026-report/main/media/Magpie-2026-mobile-report-with-audio.webm" type="video/webm" />
  </video>
</p>

如果 GitHub 当前页面不直接播放视频，也可以打开 [MP4 演示视频](media/Magpie-2026-mobile-report-with-audio.mp4) 或 [WebM 演示视频](media/Magpie-2026-mobile-report-with-audio.webm)。

## 九页叙事

| 页码 | 章节 | 这一页记录什么 |
| --- | --- | --- |
| 01 | 开场 | 这一年与 AI 相遇了多少次 |
| 02 | 活跃日历 | 哪些月份真正留下了连续的工作痕迹 |
| 03 | 一天的节奏 | 单日峰值与星期节奏如何分布 |
| 04 | 全程趋势 | 请求如何穿过一年的时间线 |
| 05 | 模型家族 | OpenAI、Anthropic、Google、AWS Quick 等真实使用家族 |
| 06 | Token 去向 | 输入、输出与总量的流动关系 |
| 07 | 调用分布 | Agent、来源和请求路径的构成 |
| 08 | 峰值时刻 | 最密集的工作节点 |
| 09 | 年度名片 | 把这一年的使用轨迹收束成一张卡片 |

## 一键安装

在 Magpie 中运行

```text
magpie plugin add github:jiamin-lin/magpie-2026-report
```

也可以打开

- [Magpie 插件页](https://usemagpie.ai/p/github/jiamin-lin/magpie-2026-report)
- `magpie://plugin?name=github:jiamin-lin/magpie-2026-report`

安装完成后，插件会出现在 Magpie 的插件列表中。页面支持自动播放、背景音乐、左右翻页、触控滑动和保存卡片。

## 数据边界

- 插件只申请 Magpie 的 `usage:day` 聚合数据。
- 页面使用请求数、Token、活跃日期、模型和 Agent 等聚合字段。
- `usage:day` 不提供小时桶，因此第 3 页展示真实的单日峰值和星期累计，不推断小时高峰。
- 费用只沿用 Magpie 返回的聚合费用值，不作为实际账单。
- 页面不读取 API 密钥、登录凭据、账号信息或聊天正文，也不会向外部服务发送使用数据。
- 报告页面和媒体资源均随插件打包，离线打开时不依赖 CDN 或远程字体。

## 设计与实现

报告采用竖版卡片叙事。每一页拥有独立的构图、色彩和转场，背景粒子、轨迹和数字动画共同维持一条连续的视觉线索。导航层融入卡片边界，桌面和手机端都保留播放、信息与保存入口。

模型家族使用本地整理的官方标识资源。缺少对应标识时使用清晰的名称卡片，不把家族 Logo 冒充某个具体模型的专属图标。背景音乐、动效和保存卡片均在本地完成。

## 项目结构

```text
page/                 Magpie page 插件
page/assets/          本地字体、Logo 与页面素材
media/                演示视频与项目预览图
制作文件/             年报的离线聚合与设计源文件
```

## 本地开发

```bash
node --check page/app.js
magpie plugin add ./
```

## 许可证

本项目采用 [MIT License](LICENSE)。
