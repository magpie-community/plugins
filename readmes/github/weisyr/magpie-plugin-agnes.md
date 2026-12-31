# magpie-plugin-agnes

对话部分按 magpie 社区版 Agnes AI 插件（v0.1.14，源仓库
`HPygmalion/magpie-plugin-agnes` 已 404）：浏览器登录国际版、
动态发现文本模型、用量显示、中国站 `agnes-cn` API Key。
生图生视频部分按 `yukiryo/magpie-plugin-agnes` 的公开记录校准
（模型别名、接口路径、Flash 约束）。自写实现，只参考公开协议
事实，未复制任何现有插件代码。图标为自绘 A 字标记
（`icon.svg`，package.json magpie 元数据与 auth 钩子均引用）。

## 与原版的差异

- **新增生图模型** `gpt-image-agnes-2.0-flash` / `2.1-flash` /
  `2.5-flash`（选择器别名，请求时还原 `agnes-image-*`），生成与编辑统一走 `/v1/images/generations`
  （宿主的 `/images/edits` 请求会改道至此）；JSON 请求的参考图
  与 `response_format` 按公开记录补进 `extra_body`，multipart 原样
  透传（模型名别名在 multipart 里不改写）。
- **新增生视频模型** `agnes-video-2.5` / `agnes-video-2.5-flash`
  （Flash 为 720P、4–12 秒，公开记录）。创建走 `POST /v1/videos`，
  返回的任务 id 编码了上游 `video_id` 与模型；查询走公开记录的
  轮询地址 `GET https://apihub.agnes-ai.com/agnesapi?video_id=<id>`，
  下载从轮询结果取视频 URL 拉取（不带 key）。
- **登录方式不同**：原版读本机桌面浏览器（Chrome/Edge/Chromium/
  Brave）会话免粘贴，手机上做不到。本版国际版为「浏览器打开 Agnes
  平台登录后，在控制台 API Key 页创建 key 粘贴」；中国站
  `agnes-cn` 用 API Key 登录（与原版一致）。
- **用量显示不同**：原版能显示 Token Plan / Agent Plan 用量与美元
  余额。公开资料确认 Agnes 无程序化用量接口（用量只在控制台
  Dashboard），原版应是读浏览器会话调控制台内部接口，确切机制无
  公开记录。本版尝试 OpenAI 兼容的
  `/v1/dashboard/billing/subscription` 并防御性解析百分比/余额，
  解析不到就如实提示去控制台查看，不编数字。

## 模型

- 文本：默认 `agnes-3.0-flash` / `agnes-2.5-flash` /
  `agnes-2.5-pro-beta`，`provider.models` 会 `GET /v1/models` 动态
  发现并合并（生图/视频型号不进文本列表），失败回退默认列表。
- 端点：国际版 `https://apihub.agnes-ai.com/v1`（官方公开目录）。
  中国站 API 域名无公开确认值，默认同国际版端点，可用插件选项
  `cnBaseUrl` 覆盖。
- Agnes 无每日签到，`auth.checkin` 如实返回 `inactive`。

## 未实测项（不要当作已验证）

- 浏览器会话登录机制与控制台内部用量接口（查不到公开记录，
  本版用粘贴 API Key 兜底）。
- `/v1/dashboard/billing/subscription` 的真实响应形状与用量字段。
- 视频创建/查询/下载的完整请求响应形状（路径为公开记录，
  字段细节未用真实账号验证）；生图 multipart 别名改写。
- 中国站 API 域名与模型可用性；默认文本型号的上下文/输出上限
  为公开目录参考值。
- 全部功能未在真机 magpie 上验证；mock 测试只覆盖形状与翻译逻辑。

## 安装

magpie 插件页导入 zip（根目录含 `package.json`、`index.mjs`、
`icon.svg`、`README.md`），然后添加 Agnes AI 账号登录。
