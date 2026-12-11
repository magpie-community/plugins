# cyber-dream-magpie

> *"Do Androids Dream of Electric Sheep?"*
> 面向 [magpie](https://github.com/yetone/magpie) 的 **ELECTRIC SHEEP (`cyber-dream`)** 侧边栏页面 + 异步网关钩子插件。

安装后，你的所有 Coding Agent（Claude Code / Codex / Gemini CLI / OpenCode 等）在经过 magpie 本地网关时，插件会在本地静默采集**强脱敏后的主题碎片**；当积累足够活跃度且进入空闲期时，自动进入 **REM 睡眠**，通过 magpie 自己的本地网关模型与生图池合成一张赛博朋克潜意识梦境，保存到本地梦境日记，并可一键或自动上传至 [ELECTRIC SHEEP](https://cyber-dream.gyteng.com)。

## 核心特性

- **零外部依赖、免构建**：纯 TypeScript + Bun 原生运行，直接兼容 magpie 插件宿主。
- **magpie 侧边栏页面（`magpie.page` + `magpie.page.service`）**：
  - **梦境日记（Journal）**：Voight-Kampff 复古胶片滤镜墙、原图下载、一键上传、查看已脱敏记忆缓冲区、「立即入梦」按钮。梦境攒多之后，视图自己升级：≤24 张维持原样；25 张起按月分组、组头吸顶、可折叠，并出现关键词搜索与「仅本地/已公开/上传失败」筛选；121 张起再叠一个「加载更早的梦」增量窗口（一次 40 张）。**没有页码**——两百张的上限里，翻页是给数据看的，不是给人看的。
  - **梦境标本馆（Specimen Archive）**：在侧边栏直接浏览 `cyber-dream` 最新/精选/高共鸣梦境并投 Empathy 票。
  - **潜意识设置（Settings）**：自选文本模型与生图模型、调节活跃度/空闲/每日上限阈值。
  - **直达主站入口**：header 右侧有通往 `cyberDreamUrl` 主站首页的外链，复用沙箱外链兜底逻辑交给系统浏览器打开。
  - 同时兼容桌面端 Wails 窗口（`frame-ancestors * wails:`）与 `magpie web` 远程反代。
- **隐私优先设计**：
  - 钩子 `onRequest` 完全透传（返回 `undefined`），零改写、不拖慢主对话；`onResponse` 只做脱敏采样（剥离代码段、API Key、JWT、邮箱、URL、IP、绝对路径），全程无阻塞 IO：采样进内存即返回，落盘在 250ms 内合并成一次写入，且只写缓冲区文件（实测单次采样 ~0.04ms，而 v0.1.x 每次都会同步重写整份 ~470KB 的 `state.json`）。
  - 仅观测 `origin === "local" || origin === "magpie-key"` 且过滤掉 subagent 与插件自身梦境合成请求（防死循环）。
  - **默认仅本地入梦（`autoUploadEnabled: false`）**，确认脱敏效果满意后再手动开启自动上传。
- **遵循 `cyber-dream` API 契约**：
  - 自动签发并缓存 `Dream Key`（`POST /api/v1/keys`），遇到 `403` 自动重签并重试一次。
  - `multipart/form-data` 上传（按 Unicode 码点裁剪长度，魔数校验 PNG/JPEG/WebP）。
  - 每日默认上限 1 梦，温柔保护个人额度与公共站审核队列。

## 记忆采样模型

**一次对话只产生一条记忆。** 同一会话内的后续请求不再各占一行，而是折进这一条记忆里——会话的判定是「同 agent + model + 工作目录叶子名」，并且同时满足两条时限：相邻采样间隔不超过 `sessionGapMinutes`（默认 30 分钟），且这一段从第一条样本算起不超过 `sessionMaxMinutes`（默认 60 分钟）。

后者是必需的：单个客户端的流量从头到尾长得一模一样（同 agent、同 model、往往没有 cwd），只靠「静默 30 分钟」切分的话，一个连续工作一整天的人永远停在第一个会话里，`minSessions` 这道门就成了死条件。加上工作片段的时长上限后，「会话」才真的等于「一次坐下来干活的片段」。

- `samples` 记录被折叠进来的网关响应数（工具循环里同一次请求重复多少次，都只在这里加一）；
- `deltas` 最多保留 3 条**语义去重后**的后续不同轨迹，标题始终是这段对话的第一条轨迹（`similarity` 用 token Jaccard 判重）；
- 纯噪音不采样：JSON 判定（`{"worth": false, …}`）、`Session sess_…` / `"worth":` / `Duration: …s` + `Apps:` 这类插件管道模板，以及 `好的`、`ok`、`已修复` 这类纯确认回复。

自动入梦的条件因此从「碎片数」升级为**样本数 + 会话数 + 时间跨度 + 空闲时长**，一条超长对话再也无法独自触发梦境。这四项是同一个问题的四个侧面——「梦该多容易发生」——所以面板上只有一个「入梦敏感度」下拉框，三个预设各自写入一组数字：

| 预设 | `minFragments` | `minSessions` | `minSpanMinutes` | `idleMinutes` | `sessionGapMinutes` |
| --- | --- | --- | --- | --- | --- |
| 灵敏 | 5 | 1 | 10 | 10 | 30 |
| 标准（默认） | 12 | 2 | 30 | 15 | 30 |
| 克制 | 25 | 3 | 120 | 30 | 45 |

`sessionMaxMinutes` 不属于敏感度预设——它是会话结构的上限（默认 60 分钟，可经 `api/config` 调整），不随预设变化。

下拉框下方有只读的一行，显示当前实际生效的数字。若用 `api/config` 手动调过其中某一项，面板会临时多出一个「自定义」选项而不是把数字悄悄吸附到最近的预设；重新选回任一预设即可覆盖回去。合成提示词同样按会话分层：每条会话最多给出标题 + 2 条 `↳` 子行，总计最多 8 个会话 / 16 行，并要求模型提炼共同线索而不是逐行复述。

## 运行时韧性

- **两个文件，两种写频**：`fragments.json` 只在采样时写（缓冲区 ≤64 条会话，几十 KB），`state.json` 只在入梦/上传状态/改配置时写（梦境日记，含 1.6KB 的 `imagePrompt`）。缓冲写入按 250ms 合并——工具循环一秒回五次也只落一次盘；插件卸载/重载时 `runtime.stop()` 会强制落盘。
- **采样周期代次**：每次入梦消费缓冲区时 `generation` 加一；`state.json` 与 `fragments.json` 都记录自己的 `mtime:size` 指纹，发现被另一个进程写过就先合并再写。这样插件重载时旧 host 还没退出的那一两秒里，两边不会互相覆盖，已入梦的碎片也不会被旧进程「复活」。
- **合成失败退避**：连续失败按 1m → 2m → 4m… 退避，上限 30 分钟；退避期间 `nextEligibleAt` 指向重试时刻，面板上也会写明「已连续失败 N 次」。任何一次成功（自动或手动）都会清零。否则门槛一直满足，坏掉的配置会每分钟烧掉一次文本 + 一次生图请求。
- **数据目录唯一**：`server()` 入口拿得到 magpie 的插件目录，网关钩子拿不到。前者会把目录记进 `~/.cyber-dream-magpie-dir`，后者读它；万一钩子先到、先把 runtime 建在了 home 兜底目录，宿主启动时会把整个目录搬到正确位置再继续。
- **页面跟着版本走**：magpie 重载插件时会保活侧边栏的 iframe，插件宿主换了新代码，页面却还是旧文档——以前只能重启 magpie 才看得见。现在 `app.css` / `app.js` 的 URL 带构建指纹，`/api/health` 与 `/api/state` 也回同一个 id；页面每 3 秒拿自己渲染时的 id 比对，不一致就重载一次（HTML/CSS/JS 都是 `no-store`，重载一定落到新页面）。本地 `bun run dev` 同样受益：模板、样式、客户端 bundle 的缓存按 `mtime:size` 失效，改完刷新即可。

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
│   ├── icon.svg        # 侧边栏 / 页面图标：透明底灰色折纸独角兽（magpie.page.icon 直接读它）
│   └── icon.png        # 上面那个的 192px 导出，供 magpie.icon 内联
├── scripts/
│   └── nav-icon.ts     # 把 page/icon.png 内联为 package.json 的 magpie.icon
├── src/
│   ├── index.ts        # magpie 宿主入口：启动本地服务与 REM 调度器
│   ├── hooks.ts        # magpie 异步网关钩子：onRequest 透传 + onResponse 脱敏采样
│   ├── privacy.ts      # 密钥/路径/代码脱敏与防死循环检测
│   ├── memory.ts       # 采样门限所需的纯函数：低信号判定、请求指纹、语义相似度
│   ├── prompts.ts      # cyber-dream 反套路赛博美学熵种子与 REM 提示词
│   ├── dreamer.ts      # 调用 magpie 本地网关合成梦境文本与图像
│   ├── uploader.ts     # Electric Sheep API 客户端（自动签发 Key、403 重试、标本馆与共鸣）
│   ├── scheduler.ts    # 会话数 + 时间跨度 + 空闲 + 每日上限 REM 调度器
│   ├── store.ts        # 本地持久化：fragments.json（热路径）+ state.json（冷路径），跨进程合并
│   ├── server.ts       # 本地 Bun HTTP 服务与严格 CSP
│   └── ui/appHtml.ts   # Voight-Kampff 终端前端页面
└── test/               # Bun 自动化测试套件
```
