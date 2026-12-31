# magpie-index-tools

让 Bilibili 的 Index 模型在 [magpie](https://usemagpie.ai) 里支持工具调用的网关中间件。实验性质。

## 支持的模型

| 模型 | 模式 | 实测 |
| --- | --- | --- |
| `Index-Nailong-9B` | 工具 + 聊天 | 能读写小文件，上下文 262K，首选 |
| `Index-Translate-9B` | 工具 + 聊天 | 能读写小文件，上下文 32K |
| `Index-Translate-35B-A3B` | 仅聊天和翻译 | 用工具时不读文件就编造内容 |
| `Index-Homura-9B` | 仅聊天和翻译 | 从不调用工具 |
| `Index-Translate-2B`、`Index-Nailong-2B`、`Index-Homura-2B` | 仅聊天和翻译 | 用工具时会乱调用 |
| `Index-Echo-S2TT-2B`、`Index-Echo-S2TT-9B` | 不处理 | 普通文字对话也返回 400 |

“仅聊天和翻译”是指中间件会去掉请求里的工具，避免 400，也避免乱执行命令。

### 各模型的特点

以下整理自[官方中文 README](https://github.com/bilibili/Index-Translate/blob/main/README_zh.md)（2026-12-30 查阅），是官方的说法，不是本项目的实测。这些都是翻译模型，不是通用编程模型；Index-Translate 家族基于 Qwen3.5 构建。

| 模型 | 官方定位 | 适合做什么 |
| --- | --- | --- |
| `Index-Translate-35B-A3B` | 旗舰翻译模型（开源权重标为 preview），150 种语言，支持图片翻译 | 重视质量的通用翻译、小语种翻译 |
| `Index-Translate-9B` | 均衡版，150 种语言，支持图片翻译 | 要严格遵守术语、格式等要求的翻译；小语种指令遵循得分在官方对比的模型中最高 |
| `Index-Translate-2B` | 端侧轻量版，150 种语言，支持图片翻译 | 短句和网页翻译；Hugging Face 用它翻译官方页面 |
| `Index-Nailong-9B` | 即 Index-NativeLong，超长文档翻译。v1.1 合并了 Index-Translate-9B 的常规翻译和指令遵循能力 | 中↔英、中↔日的整篇长文，人名术语前后一致；输入加输出最多 262,144 token |
| `Index-Nailong-2B` | Index-NativeLong 的轻量版 | 中↔英、中↔日长文档 |
| `Index-Homura-9B` | 按目标音节数翻译，用于配音。官方评测中 81.92% 的输出与目标音节数偏差不超过 10% | 配音台词、需要控制长度的字幕 |
| `Index-Homura-2B` | Index-Homura 的轻量版 | 同上 |
| `Index-Echo-S2TT-2B`、`Index-Echo-S2TT-9B` | 语音转字幕，输入是音频；官方脚本支持中文→英、日、西 | 给中文音视频做外语字幕，需用官方的语音推理脚本 |

- 官方没有说明公网接口上的 `Index-Nailong-9B` 是不是 v1.1。
- 图片翻译没有经过本中间件测试。
- 本中间件会限制单次回复长度（`Index-Nailong-9B` 默认最多 32,768 token），翻译整本书这类长文时可以调大 `maxOutput`，但不会超过上下文的八分之一。

## 解决什么问题

`https://index-translate.bilibili.com/v1` 收到带 `tools` 的请求会直接返回 400，所以 omp 这类 agent 用不了。但只要 `tool_choice` 是 `"none"`，接口就会接受 `tools`，模型也看得到工具说明，并用文字写出调用。

| 阶段 | 中间件做的事 |
| --- | --- |
| 请求 | 把 `tool_choice` 改成 `"none"`；压低过大的 `max_tokens`；合并多条 system 消息；遇到 `/skill` 命令直接替模型发出读取 `SKILL.md` 的调用 |
| 回复 | 把 `<tool_call><function=…>` 文字还原成标准的 `tool_calls`，流式和非流式都支持 |

只有完整、工具在允许范围内、参数已声明且类型正确、参数值里没有调用标签、不在代码块里、后面也没有其他正文的调用才会还原；其余一律按普通文字原样返回。

### 强制读取技能文件

聊过几句后再用 `/skill`，模型常常只回问候，或假装读过文件。所以发出技能命令后，中间件会先丢掉模型的回复，换成对 `SKILL.md` 的 `read` 调用，读完再让模型回答。命令后面带不带别的话都一样。读哪个文件按顺序判断，只看技能块，不看后面的话：

1. 技能块里用反引号写明了唯一一个 `SKILL.md` 绝对路径：读它。
2. 整段说明只有一句 `Call the Skill tool …`（如 `grill-me`）：读它点名的技能，位置取自系统提示里的技能列表，没列出就按同级目录推算。
3. 其他情况：读技能自己的 `SKILL.md`。内容和技能块重复，会多占一份上下文。

读到的文件如果只是指向另一个 `SKILL.md`，会接着读，最多连读 5 个。需要有只需 `path` 参数的 `read` 工具。

读完后，中间件会在读取结果后面补一条用户消息，要求模型现在就执行说明、直接给结果，并把命令后面带的话标明为参数。这条消息只加在发给模型的请求里，pi 的会话记录里看不到。

实测（`Index-Nailong-9B`，pi）：

| 效果 | 技能 |
| --- | --- |
| 能照做 | `grill-me`、`grill-with-docs`、`amhelp`、`to-questionnaire`；对话里有实际内容时的 `amcheckpoint`（格式对，但会把只是建议过的步骤写成已完成） |
| 只做一半 | `amcodeword`：当次照做，下一条回复就忘了；`handoff`：只写出内容，不保存文件 |
| 做不到 | `wait-what`、`tdd`、`amrules`；`lark-contact` 这类要运行命令的，只写出命令，不真的运行 |
| 会编造 | 新会话里直接用 `amcheckpoint`：没有内容可总结，就拿技能列表编一个项目 |

没有催模型多用工具：试过几种写法，它会往技能目录里乱写文件，甚至想覆盖 `SKILL.md` 本身。

## 安装

```bash
magpie plugin add github:4sh0u0/magpie-index-tools
```

中间件只处理 Chat Completions 协议，所以要让这些模型走 Chat：

```bash
magpie model api bilibili/Index-Nailong-9B bilibili/Index-Translate-9B bilibili/Index-Translate-35B-A3B bilibili/Index-Homura-9B bilibili/Index-Translate-2B bilibili/Index-Nailong-2B bilibili/Index-Homura-2B chat
```

最后启动 omp：

```bash
omp --approval-mode=always-ask --model magpie/bilibili/Index-Nailong-9B
```

## 选项

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `models` | 见上表 | 开放工具的模型（不含供应商前缀） |
| `chatModels` | 见上表 | 去掉工具、只聊天的模型 |
| `maxOutput` | `32768` | `max_tokens` 的上限，且不超过上下文的八分之一 |
| `forceSkillRead` | `true` | 设为 `false` 可关闭强制读取技能文件和读完后的执行要求 |
| `multiCalls` | `false` | 是否允许一次回复包含多个调用，见下方安全提醒 |

## 安全提醒

omp 默认不执行模型用文字写出的调用，因为文件或网页里的恶意内容可能诱导模型写出一条。经过本中间件后，omp 看到的已经是正常调用，这层拦截不再起作用。请搭配 `--approval-mode=always-ask` 使用，不要让它自动执行命令。

模型写出的调用格式没有转义。如果参数值里混入伪造的结束标签，后面的内容可能被当成另一个调用，仅凭文字无法区分。所以默认一次回复只认一个调用，多个时按普通文字返回；打开 `multiCalls` 就要承担这个风险。

## 已知限制

- 参数值里含有 `<function`、`</parameter>` 这类标签时不会还原，所以不能用它写包含这些标签的文件。
- 模型偶尔会写出格式错误的调用，这时会显示为普通文字，重试即可。
- 上游不支持强制调用，`tool_choice` 为 `required` 或指定工具时，只能由模型自己决定是否调用。

## 测试

```bash
npm test
```

## 许可证

[MIT](LICENSE)
