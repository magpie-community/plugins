<p align="center"><img src="page/icon.png" width="96" alt="ChatGPT Dot"></p>

# ChatGPT Dot (`chatgpt-dot-bridge`)

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

用你自己的 ChatGPT（Codex）账号，在 [Magpie](https://github.com/yetone/magpie) 里直接使用 ChatGPT Dot 模型，自带本地转发网关和测试页。

> 非官方插件，与 OpenAI 无关，账号风险自负。请求消耗你 ChatGPT 套餐里的 Codex 额度（与 Codex 共用 5 小时 / 7 天窗口）。

<p align="center"><img src="docs/preview.png" width="520" alt="ChatGPT Dot 使用效果"></p>

## 安装与使用

```bash
magpie plugin add chatgpt-dot-bridge
magpie plugin login codex-aeon
```

1. **登录**：运行上面的登录命令，或在 Magpie 侧边栏打开 **ChatGPT Dot** 页面，点「同步本机登录」（导入 `~/.codex/auth.json`）或手动填 Token。
2. **在 Magpie 里用**：登录完成后直接选 `ChatGPT Dot` 下的模型即可。
3. **给其他软件用（可选）**：
   - OpenAI 接口：`http://127.0.0.1:14326/v1`
   - Anthropic 接口：`http://127.0.0.1:14326`
   - API Key：填 ChatGPT Dot 页面「访问密钥」里的 `cae_...` 密钥

## Dot 协作

在 Magpie 侧边栏打开 **ChatGPT Dot → Dot 协作**，登录后就可以试试下面这个任务。

1. 选择 `gpt-6.3-astra`、Ultra、2 个子代理。找不到模型时先刷新模型列表。
2. 选择「修改后逐个确认」，添加需要处理的文件，输入「一位代理修复购物车漏算商品数量的问题，另一位独立审查数量为零和缺省数量两种情况。汇总修改和验证方法。」点击「分派任务」。
3. 展开「查看修改」核对原文和建议。可复制内容或下载副本。在 Chrome 或 Edge 中直接打开控制台并授权后，也可以逐个确认覆盖。提交写入前会重新核对原文。浏览器无法锁定其他应用，写回期间请暂停编辑器自动保存。
4. 切到「只读审查」继续追问，或点「新建对话」开始另一个项目。只读模式只返回分析。停止等待后，云端任务可能仍在运行。

每次提交都会发送所选 UTF-8 文本文件的文件名和内容，最多 20 个文件，合计 512 KB，文件名需互不相同。清除文件后，原对话仍保留上下文。追问会附上最近四轮的任务摘要、文件名和代理分工。网关在内存中维护对话，重启后请新建对话。

可请求 1–4 个子代理并行工作，实际调度由上游决定。面板按上游活动显示每个子代理的状态、模型和推理深度。主任务选择 Ultra 时，子代理可能显示 `xhigh`。重试可能产生额外的子线程。

**从编程客户端调用**　点击「复制 MCP 地址」，在支持 Streamable HTTP 的客户端添加该地址（默认 `http://127.0.0.1:14326/mcp`），使用控制台的访问密钥作为 Bearer 凭据。调用 `dot_delegate` 时传入 `prompt`，用 `count` 指定数量，`files` 传已授权的 `{name, content}` 文本快照。默认 `readonly`，`workspace_write` 返回完整替换建议，由客户端审查和应用。每次 MCP 调用都是独立任务。

## 功能

- 支持 OpenAI（Responses / Chat）和 Anthropic 接口、工具调用、Fast / Ultra Fast 速度档位
- `gpt-6.3-astra` 支持传递 `ultra`（最高推理与自动委派）和 `persistent`（持续处理长任务），与 Ultra Fast 加速无关。更新后请刷新模型列表；实际可用性取决于 Dot 上游。其他模型仍将这两档映射为 `max`。
- 设置思考档位：Responses 用 `reasoning.effort`，Chat 用 `reasoning_effort`，Anthropic 用 `output_config.effort`。Persistent 不会让本地网关自动续跑或取消超时。
- 自带测试台：看 5h / 7d 已用百分比（保留上游精度）、测模型连通性和输出速度
- 「请求诊断」显示本地网关记录的最近 10 次请求，包括请求模型与档位、上游改派、耗时、客户端工具请求数和 Token 来源。网关未运行时不记录 Magpie 直连请求。旧记录来源未知；未返回状态或用量不表示没有消耗。客户端工具请求不是 Dot 原生子代理的执行凭证。

## 安全

- 只在本机 `127.0.0.1:14326` 运行，拦截外部网页调用；关闭 `local_proxy` 选项可停掉本地服务
- 调用 `/v1` 接口默认需要页面里的 `cae_...` 密钥
- 只有你手动点击导入时才读一次 `~/.codex/auth.json`，不读 Magpie 的登录库，也不消耗 Codex 的 refresh token

---

## English

Unofficial [Magpie](https://github.com/yetone/magpie) plugin for ChatGPT Dot using your own ChatGPT (Codex) login, with a local gateway and test console (`http://127.0.0.1:14326`).

- **Install:** `magpie plugin add chatgpt-dot-bridge && magpie plugin login codex-aeon`
- **Dot collaboration** lets you request 1–4 agents, review selected text files and approve edits individually. The authenticated Streamable HTTP endpoint at `/mcp` offers the same task via `dot_delegate`. The client applies proposed edits.
- **Local gateway:** OpenAI (`/v1`) & Anthropic (`/v1/messages`) compatible; requires a `cae_...` key from the console.
- **Note:** Not affiliated with OpenAI; use at your own account risk. Requests share your ChatGPT Codex plan limits (same 5h / 7d windows).

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/chatgpt-dot-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/chatgpt-dot-bridge/issues)。

## License

MIT
