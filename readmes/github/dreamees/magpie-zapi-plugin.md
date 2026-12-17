# Z-API for Magpie

在 Magpie 中管理 Z-API 账号，把已有 API Key 提供的模型接入 Claude Code、Codex 等客户端。插件由本仓库独立维护，通过 GitHub Releases 分发。

## 让 Codex 通过 Z-API 生图

安装后登录并获取模型。发现可用的 GPT Image 2、2.5 或 2.6 线路时，插件默认通过 Magpie 资源库给本机 Codex 注册 `zapi-images`，无需填写 MCP 配置或复制 Key。新开一个 Codex 会话即可要求「用 Z-API 查 1K 图片报价，单价不超过 0.03 美元时画一张云海车站的插画，完成后查实际费用」。

每次新建任务只提交一张，默认检查 0.03 美元的单张报价上限。生成和编辑可能收费。安装、查询和恢复不会提交新图片。保留原有默认生图模型，需要走中转时请明确说「用 Z-API」。[工具、断线恢复和退出方法](docs/GUIDE.md#codex-生图与账单)

## 用 Codex 选 Ultra

账号已有 Z-API 第 48 组的 `gpt-6.3-astra` 时，选择这条线路，再在 Codex 的推理菜单选择 **Ultra**。新装且沿用默认窗口策略的 Magpie 会自动配置 872K，无需另建路由组或编辑配置文件。倍率以账号实际显示为准。其他组的同名模型按各自能力显示。

首次同步会通过本机 Magpie 给这一条 Codex 线路设置窗口。已有自定义窗口或压缩策略时保留原值，可能仍提前压缩。插件不会替你选择付费档位、修改官方订阅或切换其他模型。[使用条件与撤销](docs/GUIDE.md#codex-的-ultra-和-872k) · [兼容性与实测](docs/CODEX-AUDIT.md)

## 1M 长上下文

在 Z-API 插件选项中分别打开 Claude 1M 和 GPT 1M，保存并获取模型。新会话按所选线路读取窗口。原 128K 目录在 Codex 按 95% 折算时会显示约 122K，1M 预设同样折算后约 950K。第 48 组的 Astra 仍保留 872K 与 Ultra。预设不会自动勾选其他模型、切换账号或取消上游限制。[支持的型号与分组](docs/GUIDE.md#支持-1m-的线路)

## 在 Codex 中使用 Claude

选择账号可用的 Claude 线路即可。Magpie 将 Codex Responses 转成 Anthropic Messages，插件沿用 Claude 协议并复用连接。目录未注明窗口时默认 128K。第 6、38 组符合条件的 Opus、Sonnet、Fable、Haiku 可选用「Claude 1M · 长上下文预设」。该选项会提高客户端预算，实际接收长度和长文本费用由中转商决定。详见[协议和窗口说明](docs/GUIDE.md#codex-调用-claude)。

## 核心功能

- **按账号选模型**。按模型名或线路搜索，勾选该账号要用的模型。可以单独停用某个 API，或恢复该账号的全部模型。
- **按线路和倍率选模型**。例如 Codex 桌面可显示 `Claude Opus 5.5 · Claude 高智商0.55x · Z-API`。同名同倍率线路优先用网站分组名区分，分组也重名时显示（A）、（B）。对话、图像、视频分别进入对应的选择器。
- **查余额和连通性**。账号卡片显示各自的余额、API 预算和官网线路监测。Claude Code 和支持状态栏扩展的 Codex CLI 还可在终端显示额度。
- **多账号签到**。在「用量 → Z-API」开启自动签到，或用「全部签到」立即执行。每个账号单独显示当天结果和奖励。

![演示账号的模型选择器，显示模型名、API 线路和倍率](docs/images/models.png)

## 快速开始

1. 下载并解压 `.zip` 或 `.tgz`，在 Magpie「插件 → 添加插件」中选择含 `package.json` 的 `package` 文件夹。[下载安装包](https://github.com/dreamees/magpie-zapi-plugin/releases)
2. 打开「供应商 → Z-API」，选择「账号密码登录」或「打开浏览器登录」。新用户可以点击「立即注册」。[注册 Z-API](https://api.zicc.cc/register?aff=S6HWZVHQ8SGP)
3. 登录后等待自动同步。如果看不到新模型，点「重新获取模型」。到「Agent」页为 Claude Code 或 Codex 选择模型。如果目录为空，先在 Z-API 确认该账号已有可用的 API Key。

## 更多说明

升级后仍看到 `g34--` 等旧前缀时，打开「供应商 → Z-API → 模型」，切到「供应商列表」并保存，即可跟随当前目录。如需保留手选范围，先记下原选择，再勾选当前可用的线路。

- 登录、按账号快选、状态栏命令和签到配图见[使用指南](docs/GUIDE.md)。
- 测试入口、隔离环境和验收方法见[验收步骤](docs/VALIDATION.md)。
- 凭据存储、日志和问题反馈见[安全与隐私](SECURITY.md)。
- 各版本的变更见[更新记录](CHANGELOG.md)。本项目采用 [MIT 许可证](LICENSE)。
