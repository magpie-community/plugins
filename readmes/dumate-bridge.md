# DuMate-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

**GitHub 源码仓库 · <https://github.com/DaBinBinah/DuMate-bridge>**

DuMate-bridge 是 Magpie 的供应商插件。它把 Magpie 发来的 OpenAI Chat Completions 请求转换为百度搭子 DuMate Agent API 的会话与事件，再把回复转换回 Magpie 可用的格式。

**这是 DuMate 企业版的反代 Magpie 插件，个人版无法使用！**

## 安装

需要支持供应商插件的 Magpie。在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」中搜索 **DuMate-bridge** 并安装，或在终端运行：

```bash
magpie plugin add github:DaBinBinah/DuMate-bridge
magpie plugin login dumate-bridge
magpie provider test dumate-bridge qwen4-max
```

也可以下载仓库并解压，然后用 `magpie plugin add /你的绝对路径/DuMate-bridge` 从本地文件夹安装。

登录时输入 **DuMate API Key**。模型列表直接显示模型 ID，例如 `qwen4-max` 和 `claude-haiku-5-5`；模型选择器中的供应商 ID 是 `dumate-bridge`，完整模型 ID 例如 `dumate-bridge/qwen4-max`。DuMate 的显示名称 `BC-5.5-H` 对应模型 ID `claude-haiku-5-5`。

插件按账号从 DuMate 获取模型列表。成功获取的模型 ID 会按 API Key 的哈希分别保存在 Magpie 配置目录；接口暂时不可用时使用该账号最近一次成功的目录，缓存文件不含密钥。首次请求会为该账号创建一个名为 `DuMate-bridge-<哈希>` 的 Agent 和云环境，之后复用；每次聊天使用独立 Session。Agent 的内置工具默认关闭，Magpie 发来的函数工具会映射为 DuMate 自定义工具，结果会回填到原 Session。

## 多轮对话与上下文

同一个对话的后续消息会继续使用同一个 DuMate 会话，历史保存在 DuMate 服务端，插件只发送最新一条消息。会话在内存中保留 30 分钟、最多 256 个；对话被编辑、压缩或插件重启后，会新建会话并重新发送整理后的历史。

模型上下文按各厂商官网填写：GPT 1,050,000（输入最多 922,000）、Claude 1,000,000、Kimi K3.1 1,048,576，DeepSeek、Qwen、GLM、ERNIE 1,000,000；未知模型使用 128,000。DuMate 每轮还会在服务端追加自己的提示，实际可用空间略小。

## 已支持

- 普通和流式文本回复。
- Magpie 函数工具调用及工具结果回传。
- 自动避开 DuMate 的保留工具名（例如 `bash`），返回客户端时恢复原名。
- DuMate 模型列表自动发现。
- 内联 Base64 PNG、JPEG、GIF、WebP 图片输入；暂不支持远程图片 URL。
- 请求取消时中断并清理会话。

## 当前限制

- DuMate 的新会话 API 只能直接接收用户消息，不能直接写入过去的 assistant 消息。插件把之前的对话序列放入本轮系统上下文；跨轮对话能继续参考历史，但语义与原生消息历史不完全相同。函数工具调用和回填仍在同一个 DuMate Session 中完成。
- DuMate 模型列表目前不提供每个模型的上下文与输出上限；插件向 Magpie 报告 `128000/8192` 的默认路由值，不代表实际模型上限。此前的 `32768` 会使携带较长系统提示词的 Agent 在请求发出前误报上下文溢出。知道某个模型的实际容量时，可用 `magpie model context dumate-bridge/模型ID 数字` 单独覆盖。
- 自定义工具名最多 57 个字符，以便加上 DuMate 端使用的前缀。
- 只支持 OpenAI Chat Completions 模型调用；Magpie 会把 Claude Code 等客户端的请求转为该格式后交给插件。插件本身不启动可供其他程序访问的 HTTP 服务。
- DuMate 返回模型可用列表并不保证某次调用成功。模型服务错误会作为请求错误返回。

## 开发与测试

```bash
npm test
# 可选：使用自己的 DuMate Key 做实时测试
DUMATE_API_KEY='你的密钥' node scripts/smoke.mjs qwen4-max
DUMATE_API_KEY='你的密钥' node scripts/tool-smoke.mjs
```

插件无运行时 npm 依赖。若所在网络要求显式代理，Node 24 可加 `--use-env-proxy`；Magpie 自身按账号代理设置运行插件。

实现依据：[Magpie 插件规则](https://usemagpie.ai/docs/zh/plugins)、[DuMate API 快速开始](https://aca.bce.baidu.com/doc/Dumate/s/8mwc0j8yi)。模型目录的持久化与数据隔离参考了 MIT 项目 [magpie-dumate](https://github.com/R227BOUT/magpie-dumate) 和 [dumate-rance](https://github.com/RanceLee233/dumate-rance)，版权说明见 [NOTICE.md](NOTICE.md)。这两个项目使用桌面登录态和个人积分网关；其设备头、桌面文件路径等修复不适用于本插件的 Agent API Key 接口。

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/DuMate-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/DuMate-bridge/issues)。
