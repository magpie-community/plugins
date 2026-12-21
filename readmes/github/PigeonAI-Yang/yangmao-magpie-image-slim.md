<p align="center">
  <a href="https://ymtuan.live/"><img src="assets/cover.png" width="100%" alt="羊毛团 · 图片瘦身：旧图留预览，原图能找回"></a>
</p>

<h1 align="center">羊毛团 · 图片瘦身</h1>

<p align="center"><strong>让 Codex、DeepSeek Harness 和 Devin 的长对话，不再被旧图片拖慢。</strong></p>

<p align="center">羊毛团专注 AI 羊毛资讯、免费工具、省钱攻略。欢迎关注 <a href="https://space.bilibili.com/3747586991197374">B 站「羊毛团Dibo」</a> 和 <a href="https://x.com/ymtuanlive">X 频道「@ymtuanlive」</a>，收看每日更新的羊毛团日报。</p>

<p align="center">
  <a href="https://ymtuan.live/"><img src="https://img.shields.io/badge/官网-ymtuan.live-FFD43B?style=flat-square" alt="羊毛团官网"></a>
  <a href="https://space.bilibili.com/3747586991197374"><img src="https://img.shields.io/badge/B站-羊毛团Dibo-00A1D6?style=flat-square" alt="B站：羊毛团Dibo"></a>
  <a href="https://x.com/ymtuanlive"><img src="https://img.shields.io/badge/X-@ymtuanlive-000000?style=flat-square" alt="X：@ymtuanlive"></a>
  <a href="https://github.com/PigeonAI-Yang/yangmao-magpie-image-slim/releases/latest"><img src="https://img.shields.io/github/v/release/PigeonAI-Yang/yangmao-magpie-image-slim?style=flat-square" alt="最新版本"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1D1C1A?style=flat-square" alt="MIT 许可"></a>
  <a href="README.en.md"><img src="https://img.shields.io/badge/English-README-1D1C1A?style=flat-square" alt="English README"></a>
</p>

<p align="center">由 <a href="https://ymtuan.live/">羊毛团</a> 开发维护 · <a href="https://github.com/PigeonAI-Yang/yangmao-magpie-image-slim/issues">问题反馈</a></p>

## 这是干什么的

和 AI 聊久了，之前的截图、参考图、生成图会一直留在对话里。每次你发一句「继续」，这些旧图往往也会跟着重新上传一遍。对话越长，请求越大，最后可能越来越慢、超时，甚至发不出去。

**羊毛团 · 图片瘦身**是一个 Magpie 插件。它会在请求发出去之前先整理一遍图片：

- 这一轮要用的图，尽量保留原图；
- 最近几轮的旧图，大图换成小预览；
- 更早的图，换成一句文字提示；开了本地缓存后，还能按提示找回原图。

不用删聊天记录，也不用重新开对话。

## 按提供商设置预算

预算跟着**提供商**走，不跟 agent 走。不管请求是 Codex、DeepSeek Harness 还是别的 agent 发出来的，只要最终走同一个提供商，就用同一份预算。

| 提供商 | 默认预算 | 说明 |
| --- | --- | --- |
| `openai` / `codex` | 70 MB | OpenAI 与 ChatGPT 订阅路由 |
| `devin` | 10 MiB | Devin 服务端只接受 10 MiB 以内的上传 |

`provider_budgets` 的键可以是 `magpie providers` 显示的提供商 id（如 `openai`、`codex`、`devin`），也可以是请求实际去的 origin 主机名（如 `api.openai.com`、`chatgpt.com`）；`default` 是其他提供商的兜底，`0` 表示不限制。

另外，Magpie 插件宿主读一行 hook 回复的上限是 32 MiB，所以异步 hook 处理后的请求按 30 MB 封顶；比这更低的提供商预算（例如 Devin 的 10 MiB）会在路由确定后由 `onProvider` 再收紧。

## 安装

先让 Codex 正常走 Magpie，然后在 PowerShell 里运行：

```powershell
python -m pip install Pillow
magpie plugin add github:PigeonAI-Yang/yangmao-magpie-image-slim
```

- 预览图由本机 Python 生成，需要 **Python 3.11 和 Pillow**。
- Windows 独立版 Magpie 没把 `magpie` 加进 PATH 时，把命令换成 Magpie 可执行文件的完整路径。
- 也可以在 Magpie 的「插件 → 发现 → 非官方」里搜索 **Yangmao · Image Slim**。

装好后打开插件选项，把 `gatewayTimeoutMs` 设为 `15000`，给大批图片多留一点处理时间。默认预算按提供商配置：`openai` / `codex` 70 MB、`devin` 10 MiB；其他提供商默认不限制，可以在 `provider_budgets` 里补。

## 怎么用

装好之后照常聊就行。请求达到 **12 MiB** 时开始处理图片；默认预算是 `openai` / `codex` 70 MB、`devin` 10 MiB。异步 hook 处理后的请求按 30 MB 封顶，更低的提供商预算在路由确定后由 `onProvider` 再收紧。

常用选项（都在 Magpie 的插件选项里改）：

| 选项 | 默认值 | 作用 |
| --- | --- | --- |
| `provider_budgets` | `{"openai": 70000000, "codex": 70000000, "devin": 10485760}` | 按提供商设置的请求体预算，单位字节 |
| `trigger_bytes` | `12582912` | 请求超过多大时开始处理图片 |
| `preview_turns` | `5` | 最近几轮的旧图保留预览 |
| `python_path` | `python` | 找不到 Python 时，填 Python 可执行文件的完整路径 |
| `gatewayTimeoutMs` | `15000` | 大批图片的处理时间上限 |

`provider_budgets` 示例：

```json
{
  "provider_budgets": {
    "openai": 70000000,
    "codex": 70000000,
    "devin": 10485760,
    "api.openai.com": 70000000,
    "default": 0
  }
}
```

键用提供商 id 或 origin 主机名都行；`0` 表示该提供商不设预算。

### 开启原图恢复（可选）

在插件选项里加上这两个目录：

```json
{
  "gatewayTimeoutMs": 15000,
  "archive_path": "D:/你的本机缓存目录/magpie-image-originals",
  "codex_history_path": "C:/Users/你的用户名/.codex"
}
```

只填 `archive_path` 就能把原图缓存到本机并按路径回读；再填 `codex_history_path`，缓存里缺图时还能从同一条 Codex 对话的本机记录里按 SHA-256 找回。缓存超过 1 GiB 时，会从最早存入的副本开始清理，目标是降到 512 MiB。

### 音频也会处理

长对话里的历史内嵌音频会被换成文字引用，原有的转写和文字记录都保留。GPT-6.2 Sol 连当前轮的原始音频也可能拒绝，所以这个路由连当前音频也会换成引用；其他匹配的路由照常接收当前音频。如果你的模型能直接听音频、需要保留完整音频，在插件选项里设 `"keep_audio": true`。

## Devin 图片缓存

原 `yangmao-magpie-devin-image-history` 已经并入本插件。现在一个插件就能同时管 Codex / DeepSeek Harness 的图片瘦身和 Devin 接入：

- 当前批次和最新 2 张图照常随请求发送；
- 更早的图存到本机缓存，请求里只留一句带路径的提示；
- 缓存满时，先清理 7 天以前、当前请求没在用的旧缓存；空间还不够时，能放进请求的旧图继续发送；
- 超过 Devin 10 MiB 转发上限、又放不进缓存的旧图，用文字提示代替；当前图仍按原图发送。

Devin 的 10 MiB 也写进了 `provider_budgets.devin`；Devin provider 插件内部还有同样的 `WIRE_LIMIT` 硬闸。

如果之前装过单独的 Devin 插件，按下面三步切换：

1. 移除旧插件，并让本插件提供 Devin：

```powershell
magpie plugin rm yangmao-magpie-devin-image-history
magpie plugin use github:PigeonAI-Yang/yangmao-magpie-image-slim devin
```

用本地路径安装时，`use` 后面填安装后显示的插件名；也可以在 Magpie 的插件设置里选择本插件提供 Devin。

2. 打开已安装插件目录里的 `devin/image-history.json`（Windows 一般在 `C:/Users/<用户名>/.config/magpie/plugins/node_modules/yangmao-magpie-image-slim/devin/image-history.json`），把 `enabled` 改成 `true`，把 `cache_dir` 填成 Magpie 和聊天客户端都能访问的绝对路径，例如：

```json
{
  "enabled": true,
  "local_file_access": true,
  "models": ["swe-2"],
  "keep_last": 2,
  "cache_dir": "D:/MagpieCache/devin-image-history",
  "cache_max_bytes": 1073741824,
  "cache_gc_min_age_days": 7,
  "cache_gc_target_ratio": 0.8
}
```

默认缓存上限 1 GiB。缓存路径会出现在发给模型的图片引用里，只在聊天客户端和 Magpie 共用这台电脑时启用。

3. 确认原来的 Devin 账号还能用。

旧插件里已经填好的 `image-history.json` 可以直接复制过来。

## 常见问题

**处理完图片，图片还会发给模型吗？** 会。插件只在本机把请求里的旧图换成预览或文字引用，处理后的请求仍然交给你在 Magpie 里选的服务商。

**图片处理失败会怎样？** Magpie 的请求预算检查会尝试用文字代替历史图，让这次请求继续走。

**想临时关掉插件？** 运行 `magpie plugin off yangmao-magpie-image-slim`。

## 版本更新

**[v0.3.1](https://github.com/PigeonAI-Yang/yangmao-magpie-image-slim/releases/tag/v0.3.1) · 介绍与关注说明更清楚**

- 中英文 README 和插件介绍补充羊毛团定位：专注 AI 羊毛资讯、免费工具、省钱攻略；并写清 B 站、X 频道和官网入口，欢迎关注并收看每日更新的羊毛团日报。

**[v0.3.0](https://github.com/PigeonAI-Yang/yangmao-magpie-image-slim/releases/tag/v0.3.0) · 按提供商设置预算**

- 预算不再按 Codex / DeepSeek Harness 等 agent 分，改成按提供商配置的 `provider_budgets`：默认 `openai` / `codex` 70 MB、`devin` 10 MiB，也支持按 origin 主机名匹配。
- 新增网关中间件 `onProvider`：路由确定后按实际尝试的提供商预算收紧请求；移除 `request_budget_bytes`、`dsh_budget_bytes`、`models` 和 agent 特判。
- 图片预览与归档仍由异步 hook 完成；Magpie 插件宿主单行 32 MiB 上限保留 30 MB 封顶。
- 升级提示：旧的 `request_budget_bytes` / `dsh_budget_bytes` 不再使用，请改用 `provider_budgets`。

**[v0.2.0](https://github.com/PigeonAI-Yang/yangmao-magpie-image-slim/releases/tag/v0.2.0) · 整合 Devin 图片缓存**

- 原 `yangmao-magpie-devin-image-history` 并入本插件：一个插件同时提供 Codex / DeepSeek Harness 图片瘦身和 Devin 接入（含历史图片缓存）。
- 安装后按「Devin 图片缓存」把本插件设为 Devin 的提供方，并把旧插件的 `image-history.json` 配置复制到 `devin/image-history.json`。

**[v0.1.4](https://github.com/PigeonAI-Yang/yangmao-magpie-image-slim/releases/tag/v0.1.4) · GPT 系列图片瘦身**

- Codex 请求使用 `gpt-` 或 `chatgpt-` 系列模型时，带不带服务商前缀都能匹配；原有 `codex/*` 路由继续支持。
- 原生 Codex 路由以 **30 MB** 为图片处理目标，为 Magpie 插件通信留出空间。仍优先保留当前原图，历史图可用预览或原图引用。
- 实测：同一条生图对话的一笔请求从 **199.97 MB** 降到 **8.88 MB**，保留了 **4 张当前原图**，并成功继续处理。

## 关注羊毛团

羊毛团专注 **AI 羊毛资讯、免费工具、省钱攻略** 和实用教程。欢迎关注我们的频道，收看每日更新的 **羊毛团日报**：

- **B 站**：[羊毛团Dibo](https://space.bilibili.com/3747586991197374) —— 每日更新的羊毛团日报和教程视频
- **X 频道**：[@ymtuanlive](https://x.com/ymtuanlive) —— 每日 AI 资讯、省钱攻略和羊毛快讯
- **官网**：[ymtuan.live](https://ymtuan.live/) —— AI 省钱情报、中转站对比、订阅优惠和实用工具

更多羊毛团开源项目见 [OPEN-SOURCE.md](https://github.com/PigeonAI-Yang/yangmao-skill/blob/main/OPEN-SOURCE.md)：

- 免费 AI 额度 Skill：https://github.com/PigeonAI-Yang/yangmao-skill
- X 长文写作 Skill：https://github.com/PigeonAI-Yang/x-article-creator
- 发布助手：https://github.com/PigeonAI-Yang/yangmao-publisher

## 维护与致谢

本项目由 **羊毛团** 维护。问题反馈请走 [Issues](https://github.com/PigeonAI-Yang/yangmao-magpie-image-slim/issues)；提交问题时请用截图或去掉隐私的示例，别贴完整对话记录。

- 基于 Euan Guo 的 [magpie-middleware-image-slim](https://github.com/euanguo/magpie-middleware-image-slim)，保留原作者版权和 [MIT 许可证](LICENSE)。
- Devin 接入和图片缓存基于 [magpie-community 的 Devin 插件](https://github.com/magpie-community/plugins/tree/main/packages/devin)，保留原作者署名和 [MIT 许可证](devin/LICENSE)。

[English README](README.en.md)
