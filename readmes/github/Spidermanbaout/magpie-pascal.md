# Magpie Pascal

非官方 Magpie 供应商插件。用自己的 Pascal API Key，通过独立安装的 [pascal2cc](https://github.com/xxzzddxzd/pascal2cc) 引擎接入 Magpie，不监听额外的本地端口。**从插件市场安装后仍需执行下方引擎初始化。**

## 安装

准备 Git、Node.js 22+ 和 Magpie。Pascal 账号需有可用项目和积分。建议使用只有一个私有项目的独立工作区，在 [Pascal 设置](https://editor.pascal.app/settings?view=api-keys) 创建专用密钥。

~~~sh
git clone https://github.com/Spidermanbaout/magpie-pascal.git
cd magpie-pascal
node setup.mjs
node test.mjs
~~~

如果已从插件市场安装，跳过下一条命令。若已有同名本地插件，请先停用旧插件，避免重复注册。
~~~sh
magpie plugin add github:Spidermanbaout/magpie-pascal
~~~

登录时在本机提示中输入密钥，请勿把密钥提交到 GitHub。
~~~sh
magpie plugin login pascal
magpie models codex
codex -m pascal/claude-opus-5-6
~~~

若 Codex 的 /model 仍显示旧列表，请等运行中的任务结束，执行 codex app-server daemon restart 并重新打开 CLI。

## 使用范围与隐私

- 提供 Opus、Architect Pro、Architect High、Sonnet、Fable、Fast 六条路由。名称是上游映射，真实可用性和计费以 Pascal 为准。
- 密钥由 Magpie 管理。请求会将对话、工具结果等传给 Pascal，可能在项目中创建自动化或临时文件并消耗积分。首次请求会自动选择项目，勿发送不允许上传的资料。
- 初始化脚本仅从原作者仓库下载[固定版本](https://github.com/xxzzddxzd/pascal2cc/blob/fa8a5df07da7983f09004bc1355f92425d227ba1/server.mjs)，校验 SHA-256 后在 ~/.magpie-pascal 生成本地模块，关闭自动放行分类器并移除 HTTP 监听。可用 node setup.mjs /path/to/server.mjs 指定同版本本地文件。上游源码未随此仓库分发，使用前请确认有权使用。升级后请重新运行初始化和测试。
- 卸载时先切换其他模型，再执行 magpie plugin logout pascal 和 magpie plugin rm github:Spidermanbaout/magpie-pascal。可手动删除 ~/.magpie-pascal/engine-fa8a5df.mjs，并在 Pascal 撤销专用密钥。

## English

Unofficial provider adapter for Magpie. Run the setup and offline test above with Node.js 22+ even when installing from Discover. Setup verifies a pinned upstream file and prepares a local module. Bring your own authorized Pascal account, private project and credits. Prompts and tool outputs go to Pascal and can be stored in project files or automations. Magpie manages the key. No separate HTTP listener is needed.
