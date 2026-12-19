# MuseBridge for Magpie

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

想让 Magpie 直接用上 muse.ai？这个插件把你的 [MuseBridge](https://github.com/DaBinBinah/muse-bridge) 完整接进 Magpie：

- **对话（含识图与模拟工具调用）**：原样转发 Chat Completions / SSE，`chat.headers` 传递会话 ID 供上游亲和调度；
- **原生生图 / 生视频模型**：在目录中按 `modalities` 声明 `muse-image` / `muse-video`（及 `dall-e-3` / `gpt-image-1` / `sora`），Magpie「设置 → 模型 → 生图模型」可直接选中；
- **Agent 媒体工具**：注册 `generate_image`、`image_status`、`generate_video`、`video_status` 四个工具，支持本地参考图自动转 data URL、透明背景抠图与异步轮询；
- **两种登录方式**：直接填 MuseBridge API Key（登录前实时校验 `/v1/models`），或在 Magpie 里拉起独立浏览器窗口登录 `muse.ai`、自动抓取 Cookie 导入 MuseBridge 账号池；
- **账号池状态卡片**：通过 `auth.usage` 展示 MuseBridge `/readyz` 的账号池可用数与并发状态，401 自动标记登录过期。

> 小声说明：这是第三方社区插件，Magpie 官方没审过也没收录；MuseBridge 跟
> Meta/Muse AI 也没有任何官方关系。

## 登录

在 Magpie 里选择 MuseBridge 后（或终端 `magpie plugin login musebridge`）提供两种方式：

### 方式一 · MuseBridge API Key（推荐）

| 项目 | 说明 | 默认 |
|---|---|---|
| **API Key** | `m2a-` 开头，在 MuseBridge 管理面板「API 密钥」创建；首次启动时服务也会自动生成一个，存在服务端 `data/api_key`（允许带 `Bearer ` 前缀） | 必填 |
| **服务地址** | MuseBridge 服务的地址（末尾多写了 `/v1` 会自动去掉） | `http://127.0.0.1:18610` |

登录时插件会自动请求 `GET /v1/models` 校验连通性与 Key 有效性。

### 方式二 · muse.ai 网页登录（自动导入 Cookie）

在 Magpie 里拉起一个独立临时 profile 的 Chromium 系浏览器（Chrome / Edge / Chromium / Brave；装了多个时登录前可直接下拉选择，也可通过 `MUSE_CHROME` 指定路径、`MUSE_PROXY` 指定代理）打开 `https://muse.ai/`：

- 检测到 `hatch_sess` 后自动跳转 `/thread/new` 补齐网关/VM 会话 Cookie（`hatch_gw` / `hatch_vml`），随后调用 MuseBridge 的 `POST /admin/accounts` 导入账号池（同一账号重复登录时按本地指纹账本走 `PATCH /admin/accounts/{id}` 刷新，不会重复建号）；
- 需要传入 MuseBridge 管理员密钥或默认主密钥（也可先在插件选项填好 `baseUrl` / `apiKey`）；
- 登录结束（成功、失败或 15 分钟超时）立即优雅关闭窗口并删除临时 profile，不碰你日常浏览器配置；无图形桌面的 Linux 环境会直接给出清晰提示；
- 支持 `auth.refresh` 在会话到期前 10 分钟自动校验/续期（服务暂时不可达时不会误判登录过期）。

## 凭证保存在哪里

登录信息由 Magpie 宿主统一保管在 `~/.config/magpie/plugin-auth.json`
（权限 600）。网页登录的账号指纹账本仅记录 SHA-256 哈希与账号 ID（不含 Cookie 明文），保存在 `~/.config/magpie/plugins/musebridge-login-ledger.json`。

MuseBridge 自己的 muse.ai Cookie 只存在你的 MuseBridge 服务端（`data/accounts.json`）。

## 模型列表

| 模型 id | 类型 | 说明 |
|---|---|---|
| `muse-chat` | 对话 | 默认对话模型（支持文本+识图、模拟工具调用） |
| `gpt-4o` / `gpt-4o-mini` / `gpt-4.1` / `gpt-5` / `claude-sonnet-4` / `deepseek-chat` | 对话 | 常用别名 |
| `muse-image` / `dall-e-3` / `gpt-image-1` | 生图 | 文生图 / 图生图（Magpie 生图模型选择器原生可见） |
| `muse-video` / `sora` | 生视频 | 文生视频 / 首帧图生视频 |

登录后插件会从 `GET /v1/models` 刷新模型列表，并按上游返回的 `kind` 字段（`chat` / `image` / `video`）自动归类新增别名；服务不可达时回退静态目录。

## 图片 / 视频 Agent 工具

插件会自动注册四个工具（在 Magpie 中带插件前缀调用）：

| 工具 | 核心参数 | 说明 |
|---|---|---|
| `generate_image` | `prompt`、`size`、`n`、`background`（支持 `transparent` 本地抠图）、`reference_images`（最多 4 张，支持 URL / 本地路径）、`model` | 异步提交 `POST /v1/images/generations`，立即返回 `task_id` |
| `image_status` | `task_id`、`wait_seconds`（默认/上限 40） | 在宿主 55s 工具时限内短轮询 `GET /v1/images/generations/{task_id}`，完成后返回图片 URL |
| `generate_video` | `prompt`、`duration`、`size`、`first_frame`（URL / 本地路径）、`model` | 提交 `POST /v1/videos`，返回 `task_id` |
| `video_status` | `task_id` | 单次查询 `GET /v1/videos/{task_id}` |

工具连接信息解析优先级：**插件选项**（`baseUrl` / `apiKey`）→ **环境变量**（`MUSE2API_BASE_URL` / `MUSE2API_KEY`）→ **当前进程已登录的 MuseBridge 凭证**。

## 安装

前置：先跑起 MuseBridge 服务（见 [DaBinBinah/muse-bridge](https://github.com/DaBinBinah/muse-bridge#readme)）。

```bash
# 方式一 · npm
magpie plugin add muse-bridge-magpie

# 方式二 · GitHub
magpie plugin add github:DaBinBinah/muse-bridge-magpie

# 方式三 · 本地目录
git clone https://github.com/DaBinBinah/muse-bridge-magpie.git
magpie plugin add ./muse-bridge-magpie
```

## 测试

```bash
npm run check        # ① node --test 纯函数单测 + ② 模拟宿主全量契约检查
npm run real-check   # ③ 对真实服务发一次对话（需要环境变量）
```

```bash
MUSE2API_KEY=m2a-你的key MUSE2API_BASE=http://127.0.0.1:18610 npm run real-check
```

## 致谢

v1.1.0 的媒体工具、原生模态声明、网页登录导入与额度卡片设计参考并适配了 Magpie 社区的优秀 MIT 开源插件：

- [teddyztd/magpie-plugin-muse2api](https://github.com/teddyztd/magpie-plugin-muse2api)
- [JohnWangggg/magpie-muse-web](https://github.com/JohnWangggg/magpie-muse-web)

## 相关仓库

- 服务端：[DaBinBinah/muse-bridge](https://github.com/DaBinBinah/muse-bridge)
- 发布步骤：[PUBLISH.md](PUBLISH.md)

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/muse-bridge-magpie/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/muse-bridge-magpie/issues)。

## License

[MIT](LICENSE)
