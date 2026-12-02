# Z-API for Magpie

在 Magpie 中管理 Z-API 账号，把已有 API Key 提供的模型接入 Claude Code、Codex 等客户端。插件由本仓库独立维护，通过 GitHub Releases 分发。

## 核心功能

- **按账号选模型**。按模型名或线路搜索，勾选该账号要用的模型。可以单独停用某个 API，或恢复该账号的全部模型。
- **按线路和倍率选模型**。例如 Codex 桌面可显示 `Claude Opus 5.5 · Claude 高智商0.55x · Z-API`。同名同倍率线路优先用网站分组名区分，分组也重名时显示（A）、（B）。对话、图像、视频分别进入对应的选择器。
- **查余额和连通性**。账号卡片显示各自的余额、API 预算和官网线路监测。Claude Code 和支持状态栏扩展的 Codex CLI 还可在终端显示额度。
- **多账号签到**。在「用量 → Z-API」开启自动签到，或用「全部签到」立即执行。每个账号单独显示当天结果和奖励。

![演示账号的模型选择器，显示模型名、API 线路和倍率](docs/images/models.png)

## 快速开始

1. 下载并解压 `.tgz`，在 Magpie「插件 → 添加插件」中选择含 `package.json` 的 `package` 文件夹。[下载安装包](https://github.com/dreamees/magpie-zapi-plugin/releases)
2. 打开「供应商 → Z-API」，选择「账号密码登录」或「打开浏览器登录」。新用户可以点击「立即注册」。[注册 Z-API](https://api.zicc.cc/register?aff=S6HWZVHQ8SGP)
3. 登录后点「重新获取模型」，再到「Agent」页为 Claude Code 或 Codex 选择模型。如果目录为空，先在 Z-API 确认该账号已有可用的 API Key。

## 更多说明

升级后仍看到 `g34--` 等旧前缀时，打开「供应商 → Z-API → 模型」，切到「供应商列表」并保存，即可跟随当前目录。如需保留手选范围，先记下原选择，再勾选当前可用的线路。

- 登录、按账号快选、状态栏命令和签到配图见[使用指南](docs/GUIDE.md)。
- 测试入口、隔离环境和验收方法见[验收步骤](docs/VALIDATION.md)。
- 凭据存储、日志和问题反馈见[安全与隐私](SECURITY.md)。
- 各版本的变更见[更新记录](CHANGELOG.md)。本项目采用 [MIT 许可证](LICENSE)。
