# <img src="./logo.svg" width="40" height="40" alt="" align="absmiddle"> magpie-google-ai-studio

`magpie-google-ai-studio` 为 [Magpie](https://github.com/yetone/magpie) 接入 Google AI Studio 网页账号，通过 `Bun.WebView` 和 Chromium 浏览器驱动 AI Studio Playground，提供标准 Gemini JSON 和 SSE 接口。

## 安装插件

在 Magpie 的 "插件 → 发现"（英文界面为 "Plugins → Discover"）中的输入框输入 `magpie-google-ai-studio` 并安装。命令行安装可以运行以下任意一条命令：

```sh
magpie plugin add magpie-google-ai-studio
```

```sh
magpie plugin add github:XYenon/magpie-google-ai-studio
```

安装后，运行 `magpie plugin update` 可以更新所有已安装的插件。

## 准备运行环境和登录

Magpie 会自动下载 Bun 来运行插件。除了 Bun，运行插件还需要可用的 Chromium 系浏览器（如 Chrome、Chromium 或 Edge）。

- 桌面系统（macOS、Windows 或带图形界面的 Linux）会自动查找系统里已经安装的 Chrome、Chromium 或 Edge。
- 非 Docker 的 Linux 服务器可以安装发行版提供的 Chromium，例如在 Debian 上运行 `sudo apt-get update && sudo apt-get install -y chromium`。如果找不到浏览器，可以通过插件选项 `chromePath` 或环境变量 `BUN_CHROME_PATH` 指定可执行文件路径。
- 在 Magpie 官方 Docker 镜像中，插件启动时会自动从 Debian 软件源下载 Chromium、字体和运行库到 `/config/cache/magpie-google-ai-studio/dependencies/`，不需要 root 权限或修改镜像。首次安装需要联网且容器用户能写入 `/config`，按官方建议挂载 `/config` 即可持久化依赖和账号会话。

准备好浏览器后，在 Magpie 的 "供应商" 页面添加 Google AI Studio 账号，或者运行命令行登录：

```sh
magpie plugin login google-ai-studio
```

选择 "登录 Google AI Studio（打开本机 Chrome）"，在弹出的 Chrome 窗口中完成 Google 登录和 AI Studio 首次使用设置，然后关闭窗口。交互式登录最多等待 10 分钟，关闭窗口后插件会自动验证并保存会话，后续生成请求都在后台运行。

登录窗口出现在运行 Magpie 的机器上。如果远程服务器或 Docker 容器没有桌面环境，请先在有桌面的机器上登录，再按[跨机器会话迁移指南](docs/session-migration.md)把会话迁移到服务器。

## 能力与限制摘要

插件支持对话生成、函数调用、结构化输出、多模态输入（图片、音频、视频和 PDF）、图片生成与编辑、内置工具（代码执行、Google 搜索、URL 上下文和 Google 地图）、Token 计数及长输出自动续写。

插件不提供剩余额度查询、显式缓存、Live、Veo、Interactions 或 Files / Drive 接口。Embedding 和语音生成等官方 API 能力请在 Magpie 中使用独立的 Google Gemini 供应商和 AI Studio API Key。详细参数行为和错误码说明见[接口能力与 Gemini 兼容说明](docs/api-capabilities.md)。

## 文档目录

下面按阅读者角色列出详细文档，方便快速查阅：

| 阅读者                         | 文档                                                   | 内容说明                                                                |
| ------------------------------ | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| 无桌面服务器用户或跨设备使用者 | [在两台机器之间迁移会话](docs/session-migration.md)    | Web 复制粘贴迁移文本、`.aistudio.json` 会话文件导入导出和命令行会话管理 |
| 部署运维人员和进阶用户         | [配置与运行环境参考](docs/configuration.md)            | 插件选项、环境变量、代理配置和官方 Docker 镜像运行机制                  |
| API 调用方和高级用户           | [接口能力与 Gemini 兼容说明](docs/api-capabilities.md) | 模型目录筛选、支持的功能表、参数校验规则、请求示例和替代方案            |
| 插件开发者和贡献者             | [开发与验证指南](docs/development.md)                  | 请求链路和 WAA 初始化机制、本地开发调试、自动化测试和冒烟测试           |

## 许可证与致谢

Copyright (C) 2026 XYenon and contributors.

本项目按 [GNU Affero General Public License 第 3 版或任何后续版本](https://www.gnu.org/licenses/agpl-3.0.html)（`AGPL-3.0-or-later`）发布，完整许可条款见 [LICENSE](LICENSE)。AIStudio2API 的 MIT 版权和许可声明保留在 [NOTICE](NOTICE) 中。

私有协议及 WAA 流程参考 [AIStudio2API](https://github.com/Mag1cFall/AIStudio2API)，标准接口参考 [Google Gemini API](https://ai.google.dev/api/generate-content)，插件契约参考 [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)。
