# cyber-dream-magpie

> *"Do Androids Dream of Electric Sheep?"*
> 面向 [magpie](https://github.com/yetone/magpie) 的 **ELECTRIC SHEEP (`cyber-dream`)** 侧边栏页面 + 异步网关钩子插件。

安装后，你的所有 Coding Agent（Claude Code / Codex / Gemini CLI / OpenCode 等）在经过 magpie 本地网关时，插件会在本地静默采集**强脱敏后的主题碎片**；当积累足够活跃度且进入空闲期时，自动进入 **REM 睡眠**，通过 magpie 自己的本地网关模型与生图池合成一张赛博朋克潜意识梦境，保存到本地梦境日记，并可一键或自动上传至 [ELECTRIC SHEEP](https://cyber-dream.gyteng.com)。

## 核心特性

- **零外部依赖、免构建**：纯 TypeScript + Bun 原生运行，直接兼容 magpie 插件宿主。
- **magpie 侧边栏页面（`magpie.page` + `magpie.page.service`）**：
  - **梦境日记（Journal）**：Voight-Kampff 复古胶片滤镜墙、原图下载、一键上传、查看已脱敏记忆缓冲区、「立即入梦」按钮。
  - **梦境标本馆（Specimen Archive）**：在侧边栏直接浏览 `cyber-dream` 最新/精选/高共鸣梦境并投 Empathy 票。
  - **潜意识设置（Settings）**：自选文本模型与生图模型、调节活跃度/空闲/每日上限阈值。
  - **直达主站入口**：header 右侧有通往 `cyberDreamUrl` 主站首页的外链，复用沙箱外链兜底逻辑交给系统浏览器打开。
  - 同时兼容桌面端 Wails 窗口（`frame-ancestors * wails:`）与 `magpie web` 远程反代。
- **隐私优先设计**：
  - 钩子 `onRequest` 完全透传（返回 `undefined`），零改写、不拖慢主对话；`onResponse` 仅做 `<5ms` 的非阻塞脱敏采样（剥离代码段、API Key、JWT、邮箱、URL、IP、绝对路径）。
  - 仅观测 `origin === "local" || origin === "magpie-key"` 且过滤掉 subagent 与插件自身梦境合成请求（防死循环）。
  - **默认仅本地入梦（`autoUploadEnabled: false`）**，确认脱敏效果满意后再手动开启自动上传。
- **遵循 `cyber-dream` API 契约**：
  - 自动签发并缓存 `Dream Key`（`POST /api/v1/keys`），遇到 `403` 自动重签并重试一次。
  - `multipart/form-data` 上传（按 Unicode 码点裁剪长度，魔数校验 PNG/JPEG/WebP）。
  - 每日默认上限 1 梦，温柔保护个人额度与公共站审核队列。

## 安装到 magpie

从 GitHub 安装：

```bash
magpie plugin add https://github.com/gyteng/cyber-dream-magpie
```

或在 magpie 桌面端：**插件 → 从 GitHub 添加**（填入 `https://github.com/gyteng/cyber-dream-magpie`），开启后即可在左侧边栏看到 **赛博梦境（Cyber Dream）**。

## 本地独立调试与测试

```bash
# 运行全部单测与集成测试
bun test

# 独立启动本地页面服务（默认 http://127.0.0.1:3489）
bun run dev
```

## 目录结构

```text
├── package.json        # magpie.page / magpie.page.service / magpie.hooks 声明
├── page/
│   ├── index.html      # magpie 沙箱引导页（自动跳转至 magpie.service 或 127.0.0.1:<port>）
│   └── icon.svg        # 侧边栏折纸独角兽图标
├── src/
│   ├── index.ts        # magpie 宿主入口：启动本地服务与 REM 调度器
│   ├── hooks.ts        # magpie 异步网关钩子：onRequest 透传 + onResponse 脱敏采样
│   ├── privacy.ts      # 密钥/路径/代码脱敏与防死循环检测
│   ├── prompts.ts      # cyber-dream 反套路赛博美学熵种子与 REM 提示词
│   ├── dreamer.ts      # 调用 magpie 本地网关合成梦境文本与图像
│   ├── uploader.ts     # Electric Sheep API 客户端（自动签发 Key、403 重试、标本馆与共鸣）
│   ├── scheduler.ts    # 活跃度 + 空闲时间 + 每日上限 REM 调度器
│   ├── store.ts        # 本地状态与梦境图像持久化
│   ├── server.ts       # 本地 Bun HTTP 服务与严格 CSP
│   └── ui/appHtml.ts   # Voight-Kampff 终端前端页面
└── test/               # Bun 自动化测试套件
```
