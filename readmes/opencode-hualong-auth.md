<p align="center">
  <img src="./assets/hualong.png" width="88" height="88" alt="华龙算力">
</p>
<h1 align="center">华龙算力 · Magpie 插件</h1>
<p align="center">
  <a href="https://api.hualong-ai.com/keys">获取 API Key</a> ·
  <a href="https://usemagpie.ai/docs/zh/plugins">Magpie 插件文档</a> ·
  <a href="https://github.com/hualongAI/opencode-hualong-auth/issues">反馈问题</a>
</p>

用华龙算力 API Key 在 Magpie 中登录，选择模型进行对话或编程。每把密钥分别同步可用模型和用量，在账号卡片里就能查看余额、订阅或密钥限额。

## 快速开始

从 GitHub 安装，按照提示粘贴密钥，然后刷新模型列表。

```sh
magpie plugin add github:hualongAI/opencode-hualong-auth
magpie plugin login hualong-ai
magpie provider refresh hualong-ai
magpie provider hualong-ai
```

只在登录提示中输入密钥，避免进入 Shell 历史。查看用量可运行 `magpie quota hualong-ai`。发送对话或执行 `magpie provider test` 可能产生费用。

## 在 Magpie 界面安装

1. 打开 **插件 → 添加插件**，填入 `github:hualongAI/opencode-hualong-auth`。也可以选择解压后包含 `package.json` 和 `index.mjs` 的本地文件夹。本地安装后请保留该文件夹。
2. 在[华龙算力密钥页](https://api.hualong-ai.com/keys)创建或选择一把已绑定目标分组的密钥。
3. 在插件页点击 **华龙算力 → 登录**，只粘贴密钥本身，去掉 `Bearer` 前缀。登录时读取一次模型列表，不发送对话。首次使用插件时，Magpie 可能需要下载 Bun。
4. 进入 **供应商 → 华龙算力**，刷新模型，为 Agent 选择一个 `hualong-ai/` 开头的模型。再次登录可添加另一把密钥。

<details>
<summary>其他安装方式与旧版升级</summary>

- **本地安装**　进入插件目录的上一级，执行 `magpie plugin add ./opencode-hualong-auth`。文件夹名与示例不同时，请替换为实际路径。
- **npm 安装**　npm 正式发布后，可用 `magpie plugin add opencode-hualong-auth`。安装前请核对包名及其关联的 GitHub 仓库。
- **macOS**　找不到 `magpie` 命令时，可将其替换为 `/Applications/magpie.app/Contents/MacOS/magpie`。
- **旧版升级**　1.0.0 和 1.0.1 的供应商 ID 为 `hualong`。升级后请在 `hualong-ai` 重新登录、刷新模型，并更新 Agent 和路由组中引用的模型。插件不会复制或删除旧账号。

</details>

## 有哪些模型

最终列表由当前密钥决定。不同分组可能提供 GPT、Claude、Gemini、DeepSeek、GLM、Qwen 等系列。举例来说，当刷新结果中有 `gpt-6.2-astra` 或 `glm-5.4` 时，在 Magpie 里对应 `hualong-ai/gpt-6.2-astra` 或 `hualong-ai/glm-5.4`。示例不保证每把密钥都能使用。

- `GET /v1/models` 提供当前密钥的模型列表。插件合并展示多分组结果，按 ID 去重，排除通配映射、分类专用的 `jev-latest` 和媒体目录中识别出的图片、视频生成模型。
- `GET /v1/models?format=codex` 补充上下文、输入类型和推理档位。`GET /v1/image-models` 和 `GET /v1/video-models` 用于识别媒体模型。补充接口暂不可用时，部分能力信息可能缺失，列表也可能暂时包含媒体模型。
- 支持 Chat Completions、Responses 和 Anthropic Messages 的普通与流式对话。具体协议、图片输入和工具调用能力取决于所选模型及分组路由。本插件不提供图片生成、视频生成或 System One 分类。

## 余额和用量怎么看

插件通过 `GET /v1/usage` 读取用量。卡片随密钥和账户类型变化。

| 类型 | 卡片内容 |
| --- | --- |
| 钱包 | 实际余额。欠费时显示负值，可用余额按零处理。 |
| 订阅 | 套餐名、剩余额度、到期时间和接口返回的日、周、月额度。没有周期上限的套餐会标明「无周期限额」。 |
| 有密钥限额 | 密钥总额度、剩余额度、到期时间和已配置的 5 小时、24 小时、7 天滚动窗口。密钥剩余额度仅代表该密钥可用的额度。 |

今日用量按北京时间展示该密钥的请求数、Token 数和实际费用（`actual_cost`，美元），以接口返回字段为准。仅在接口提供重置时间时显示倒计时。插件不估算价格或倍率。

## 登录信息存在哪里

Magpie 将 API Key 以明文保存在本机 `~/.config/magpie/plugin-auth.json`。如果设置了 `XDG_CONFIG_HOME`，路径为 `$XDG_CONFIG_HOME/magpie/plugin-auth.json`。在 macOS 和 Linux 上，文件权限为 `0600`。请勿分享、上传或提交该文件及其备份。

插件只向 `https://api.hualong-ai.com` 的指定接口发送带密钥的请求，不跟随重定向。对话内容及工具输出会随推理请求发给华龙算力。插件自身不另存密钥或对话，图标也内嵌在包中。

在 Magpie 退出对应账号，或运行 `magpie plugin logout hualong-ai`，可移除本机登录。要让密钥在所有设备上失效，请到[华龙算力密钥页](https://api.hualong-ai.com/keys)停用或撤销它。

## 常见问题

| 遇到的情况 | 建议操作 |
| --- | --- |
| 提示密钥无效、停用或过期 | 确认复制了完整的华龙算力 API Key，检查密钥状态，必要时更换后重新登录。 |
| 登录成功但列表为空 | 刷新模型，核对分组和白名单。只开通了媒体模型的密钥可能没有可供对话的模型。 |
| 能登录却无法对话 | 检查钱包余额、密钥限额和订阅状态。已通过鉴权但余额或额度用尽时，仍可登录查看用量。处理后请重新刷新模型。 |
| 提示访问受限、连接失败或请求频繁 | 检查密钥的 IP 白名单、当前网络和代理。遇到限流请稍后再试。 |
| 更新本地插件 | 保留原目录位置，换入新文件，在 Magpie 里关闭再开启插件，重新刷新模型。 |

## 反馈问题

反馈时请提供 Magpie 版本、插件版本、模型 ID、请求协议、是否流式、出错时间与 HTTP 状态码。请勿附上 API Key、登录文件、个人信息、完整日志或对话内容。

## 源码离线测试

本插件采用 OpenCode v1 供应商接口，无第三方 npm 依赖，无需安装脚本。

在含 `test/` 的源码目录中，运行 `bun test test/` 或用 Node.js 22 及以上版本运行 `node --test test/*.test.mjs`。测试只使用模拟数据，无需 API Key。

## 许可与品牌

插件代码和配套文档采用 [MIT 许可证](./LICENSE)。华龙算力的品牌名称、商标和图标由各自权利人保留权利，MIT 许可不涵盖这些品牌资产，包括 `assets/hualong.png` 和 `package.json` 中内嵌的图标。发布衍生版本时，请使用自己的名称与图标，避免让用户误以为获得了华龙算力的官方背书。
