# NovaFlow for Magpie 2.0.11

在官方 Magpie 中使用 NovaFlow 分组模型、插件内置技能和公司技能。建议使用 Magpie 0.1.5235 或更新版本。

## 安装和登录

1. 解压 `novaflow-magpie-plugins-2.0.11-production.zip` 到可长期保留的位置。打开 Magpie 的插件页面，选择解压后包含 `package.json` 的文件夹。升级旧版目录安装时，先停用并移除旧插件条目，再添加新目录。
2. 打开侧栏「NovaFlow」，点击「登录 NovaFlow」，在系统浏览器登录并确认。浏览器未弹出时可复制页面中的本次授权链接，在同一台电脑打开。从 1.7.1 升级的用户需要重新授权一次。
3. 返回 Magpie 查看同步进度。模型与技能同步后，插件自动配置生图工具。点击「完成」进入插件页。每把已获授权的模型 Key 对应一个原生供应商。插件按平台分组名称配置对话协议：Claude 分组使用 Anthropic Messages，GPT 分组使用 OpenAI Responses，其他分组及同时标记两者的分组使用 Chat Completions 和 Responses。没有可用分组时请查看平台账户授权。

插件连接 [NovaFlow 官网](https://www.ycnovaflow.vip)。账户凭据保存在插件私有目录。退出会撤销此次登录授权并清理仍由插件管理的连接。手动设置过的连接可能提示冲突，已安装的技能会保留。

登录初始化会为尚未选模型的 Codex、Claude Code 和 DeepSeek Harness 选择当前可用的 NovaFlow GPT Sol 模型，优先使用稳定分组。「立即同步」可用 GPT Sol 修复失效的 NovaFlow 模型引用，原来选择的 Sol 型号仍可用时优先找回。可用的现有选择、自定义模型和主动断开的 Agent 会保留。

## 技能

- **插件推荐**随本插件发行，已登录时断网也能浏览、添加到 Magpie 资料库。首个内置技能是「会议行动清单」。用户安装后可在资料库选择关联的 Agent。
- **公司分享**使用 NovaFlow 平台上的企业目录。在网页、NovaFlow 客户端或 Magpie 分享后，同公司的成员在下次同步时看到同一技能和版本。自动项随同步安装或更新，按需项由成员点击安装，本地修改和同名冲突会保留。
- **分享本机技能**时，先将技能加入 Magpie 资料库，再在插件中选择技能，预览文件并确认。更新已有公司记录时打开技能详情，点「发布新版本」。分享内置技能会产生独立的公司记录。管理员在 NovaFlow 网页设置分类、上下架、同步方式并查看各终端结果。

每次登录后，插件会关联 `magpie-image` MCP，并优先选择可用的 `gpt-image-2.6`。初始化会将支持此选项的 Agent 的新会话默认思考强度设为高，为 Magpie 开启开机自启，并选用每日版，开启自动更新、自动下载更新和自动重启更新。侧栏未显示时请在插件列表检查该目录是否启用。本机页面暂时失联可重新进入或点「重新连接」。

第三方社区插件，授权与来源见 [LICENSE](LICENSE)、[NOTICE](NOTICE) 和 [Magpie 样式许可](docs/MAGPIE-LICENSE)。[English](README.en.md)
