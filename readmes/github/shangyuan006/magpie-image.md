# Magpie Image Workbench

为 [`yetone/magpie`](https://github.com/yetone/magpie) 打造的侧边栏 AI 生图工作台插件（支持官方 `ghcr.io/yetone/magpie` Docker 镜像与桌面端，无需修改 Magpie 主程序或重打镜像）。

## 核心特性

- **100% 复用 Magpie 网关与模型**：直接对接本机 `MAGPIE_ADDR`（默认 `http://127.0.0.1:3425`），自动拉取 `/v1/models?kind=chat,image`，复用 Magpie 中配置的所有生图供应商、账号池、路由分组（`group/<id>`）与对话/识图模型，无需二次配置 API Key。
- **文生图 & 多参考图图生图**：支持拖拽、点选、全局 `Ctrl+V` 粘贴最多 8 张参考图，有图自动切图生图（`/v1/images/edits`），支持从历史结果一键设为参考图，任务提交后自动快照保留参考图。
- **完整生图参数设定**：
  - 生图模型按供应商分组展示，自动标注「支持图生图」「仅手选」，支持手填自定义模型或 `group/<id>` 路由分组，也可留空跟随 Magpie 默认生图模型；
  - 画幅比例（`auto`/`1:1`/`3:2`/`2:3`/`4:3`/`3:4`/`16:9`/`9:16`）+ 清晰度档位（`1K`/`2K`/`4K`）+ 自定义像素 `WxH`；
  - 质量（`auto`/`low`/`medium`/`high`）、背景（`auto`/`opaque`/`transparent`）、输出格式（`auto`/`png`/`webp`/`jpeg`）；
  - 批量张数（1-12，自动拆分为 `n=1` 并发子任务，支持 1-4 并发）与高级透传参数（Extra JSON）；
  - 默认参数持久化与多套参数预设一键切换。
- **后台队列、单条 SSE 与历史画廊**：刷新/切页不中断，SQLite (WAL) 持久化，支持筛选/搜索/收藏/取消/重试/删除联动清理；页内 Lightbox 支持原图与图生图对比滑块、Magpie 桥接复制与 PNG 导出、右键无损另存原格式、以及一键导出原图到 `/config` 持久卷 `exports/` 目录。
- **提示词助手**：复用 Magpie 对话/识图模型，支持文字扩写、上传图与历史结果图反推、视觉灵感抽卡及多轮精修版本管理。

## 在 Magpie Docker（官方镜像）中安装

无需修改 `ghcr.io/yetone/magpie` 镜像：

### 方式 A：通过 GitHub 仓库直接安装（推荐）

在运行中的 Magpie 容器内执行：

```bash
docker exec -it magpie magpie plugin add https://github.com/shangyuan006/magpie-image
```

### 方式 B：挂载本地目录安装

1. 将本仓库（需包含构建好的 `public/` 目录）挂载进容器，例如挂载到 `/config/local-plugins/magpie-image`；
2. 在容器内执行：

```bash
docker exec -it magpie magpie plugin add /config/local-plugins/magpie-image
```

安装并启用后，刷新 `magpie web` 页面，即可在左侧边栏「插件」分组下看到 **生图工作台**。

### 数据存储路径

所有数据均落在 Magpie 持久化目录 `<MAGPIE_DATA_DIR>/image-workbench/`（官方 Docker 镜像中位于 `/config` 卷内）：
- `workbench.sqlite`：任务、预设、偏好、提示词会话与历史（WAL 模式）
- `uploads/`：上传的参考图
- `job_refs/`：图生图任务参考图快照
- `outputs/YYYY-MM-DD/`：生成原图
- `exports/`：从 Lightbox 点击「存到持久卷」导出的可读文件名无损原图

### 可选插件配置（`plugins.json` 的 `options`）

- `port`：插件本地服务端口（默认 `3488`，不可与 Magpie 网关端口相同，修改并重启插件宿主后生效）
- `gatewayUrl`：覆盖默认 Magpie 网关地址（默认读取宿主注入的 `MAGPIE_ADDR`）
- `gatewayKey`：可选网关密钥（默认同容器 loopback 调用免密）

### 运行注意事项

- 在 Magpie 中安装、更新、启停或修改任意插件配置时，Magpie 会重启插件宿主进程；此时正在执行中的生图任务会被安全标记为 `interrupted`，可在画廊中一键重试。

## 本地开发与构建

> 后端 `server/` 为纯 ESM 且零外部依赖，兼容 Magpie 的 Bun 宿主（`bun:sqlite`）与 Node 24+（`node:sqlite`）。

```bash
# 安装前端依赖并构建至 public/
npm --prefix web install
npm run build:web

# 运行自动化测试
npm test

# 本地独立启动后端调试（默认监听 127.0.0.1:3488）
npm run dev:server
```
