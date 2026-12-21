# maas-antdigital

蚂蚁数科 MaaS（`maas.antdigital.com`）的 Magpie / OpenCode 供应商插件。

> 本插件基于 [SnarkyGhost/maas-antdigital](https://github.com/SnarkyGhost/maas-antdigital)（MIT）复刻并由 AI Agent 生成改造，项目仅供个人自用。

## 功能

- **模型推理与 Ling 流式修复**：对接 `https://maas-api.antdigital.com/v1`，内置自定义 `fetch` 仅放行官方 API 域名并禁止重定向（`redirect: 'error'`）；针对 Ling 系列 SSE 正常结束但偶发漏发 `data: [DONE]` 的问题，在检测到干净结束帧后自动补齐终止帧。
- **公开模型目录增强与兜底**：分页拉取 `/v1/models?limit=100`（带游标防环保护），非鉴权失败时自动回退 `/compatible-mode/v1/models`，全部失败时保留旧列表并标记 `magpie.fellBack`；并行拉取控制台公开模型市场元数据，自动标注限时免费模型（`限时免费`）、补齐真实视觉（`VISUAL_UNDERSTANDING`）与推理能力、过滤非对话模型并将常用编码模型置顶。
- **MiniMax H3 视频生成**：自动保留账号下可用的 MiniMax H3 视频模型（`minimax-h3` / `minimax-h3-fast` / `minimax-h3-lite` / `minimax-h3-max` / `minimax-h3-highspeed`，排除图像模型），通过统一 `fetch` 将 Magpie 的 OpenAI Videos API（`POST /v1/videos`、`GET /v1/videos/{id}`、`GET /v1/videos/{id}/content`）转译至蚂蚁数科 `/v2/video_generation` 与 `/v2/query/video_generation/{task_id}`，下载预签名 MP4 时不转发 API Key。
- **API Key 与 Cookie 解耦及滚动保活**：Cookie 仅用于查询额度并设为可选项，留空照常对话；控制台请求开启 `redirect: 'manual'` 识别登录跳转，并自动合并响应里的 `Set-Cookie` 持久化写回，延长会话寿命；Cookie 过期只影响实时额度查询，不会将账号标红下线，并保留上次额度缓存快照。
- **Token Plan 额度与资源包明细**：主窗口展示 `Credits` 总额与最近到期时间，侧栏（`aside`）补充展示按量 `Balance`、`本月已消费 Credits` 及各生效中 `activePackages` 资源包余量与到期时间。
- **默认浏览器登录（API Key 可留空自动提取）**：按系统默认浏览器内核自动适配，不强制启动 Google Chrome：
  - Chromium 系（Edge / Chrome / Chromium / Brave / Vivaldi / Opera / ego lite 等）使用 `--remote-debugging-pipe`（stdio 管道，不监听本地调试端口）；
  - Firefox 系（Firefox / Zen / LibreWolf / Waterfox）使用 WebDriver BiDi；
  - macOS Safari / Safari Technology Preview / Orion 使用系统原生 `WKWebView` 纯内存无痕窗口；
  - 内置窗口关闭快速检测、临时 profile 重试清理、Windows 进程树终止及超时残留目录清扫；
  - 浏览器登录时 API Key 可留空，登录完成后自动从控制台查询并提取可用的 `Token Plan for Agent`（`BY_CREDIT`）API Key。
- **账号名显示**：在 Magpie 中展示脱敏账号名，而非 API Key。

## 安装

```bash
magpie plugin add github:xiyingruyi/magpie-maas-antdigital
```

安装后在 Magpie 添加 `Maas AntDigital` 账号，按需选择：
- **API Key 登录（Cookie 仅用于额度查询，留空照常对话）**
- **默认浏览器登录控制台（自动获取 Cookie，API Key 可留空自动提取）**
