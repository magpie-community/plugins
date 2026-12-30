<div align="center">

<img src="./icon.png" width="100" height="100" alt="学习通 Logo" />

# 学习通萤火虫对话AI (`magpie-chaoxing-firefly`)

学习通「萤火虫」AI 助教的 Magpie / OpenCode 供应商插件

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Plugin-blue.svg)](https://usemagpie.ai/docs/plugins)
[![GitHub topic](https://img.shields.io/badge/topic-magpie--plugin-181717.svg)](https://github.com/topics/magpie-plugin)

[一键在 Magpie 中打开](https://usemagpie.ai/p/github/qxzs2021/magpie-chaoxing-firefly) · [报告问题](https://github.com/qxzs2021/magpie-chaoxing-firefly/issues)

</div>

把学习通网页版的「萤火虫」AI（默认机器人：**题目讲解助手** `botId=7429626930406326309`，底层模型为豆包 Seed 2.0 mini）接入 [Magpie](https://github.com/yetone/magpie)，作为标准 OpenAI 兼容模型 `chaoxing-firefly/firefly` 提供给任何支持 OpenAI 格式的客户端（DeepSeek Harness、Claude Code、Codex、Cherry Studio 等）使用。

零运行时第三方依赖（只用 `node:crypto` 和内置 `fetch`），单文件 ESM（`index.mjs`）。

## ✨ 核心特性

- 🔑 **账号密码登录（默认推荐，支持自动续期）**
  - 支持学习通手机号 / 学号 + 密码直接登录，无需手动抓包。
  - 按官方前端 `login.js` 相同算法做 AES-128-CBC 加密后提交 `https://passport2.chaoxing.com/fanyalogin`。
  - 跟随 SSO 跳转链完整收集 `vc3`、`_uid` 等会话 Cookie，自动提取 `cozeEnc`、`userId`、`cpi` 等会话参数。
- 🍪 **Cookie 粘贴登录（备用）**
  - 直接粘贴浏览器控制台 `document.cookie` 的输出即可登录，机器人 `bot_id` 可留空使用默认机器人，也可换成你自己课程里的萤火虫机器人。
  - 密码 / Cookie 彻底失效边界清晰，两种模式可多账号并存。
- ♻️ **自动续登录态（三层保障）**
  1. **`auth.refresh` + 提前续期**：由 Magpie 在会话到期前自动调用 `refresh`。账号密码模式直接用保存的密码重新登录换取新 Cookie；Cookie 模式自检并刷新 `cozeEnc` 与会话参数。
  2. **请求前会话缓存与新鲜度检查**：内存会话缓存（40 分钟新鲜窗口），过期先自检 `bot-info` 再重建会话。
  3. **失败自动重登重试**：请求上游 `talk-v1` 遇到 `429` / `401` / `403` 或登录态失效响应时，自动强制重新登录并重试一次（可用插件选项 `auto_renew` 关闭）。
- 💬 **OpenAI 兼容对话**：同时支持非流式 JSON 与流式 SSE（`stream: true`）；自动解析上游 `coreAnswer` 增量与 `follow_up` 推荐追问；支持多轮上下文拼接与附加推荐追问开关。
- 👥 **多账号与账号卡片**：支持添加多个学习通账号；卡片显示手机号（如 `13800138000（自动续期）`）、模型名称与登录状态。
- 🖼 **学习通原生图标与中文界面**：使用学习通官方红底白星图标，界面名称为「学习通萤火虫对话AI」。

## 📦 安装

### 方式 1：命令行从 GitHub 直接安装（推荐）

```bash
magpie plugin add github:qxzs2021/magpie-chaoxing-firefly
```

安装后确认状态：

```bash
magpie plugin
magpie plugin list
```

### 方式 2：Magpie 应用内一键打开插件详情页

在浏览器打开下面任意一个链接（会自动唤起 Magpie 并打开本插件的详情页，点 **安装** 即可）：

- https://usemagpie.ai/p/github/qxzs2021/magpie-chaoxing-firefly
- `magpie://plugin?name=github:qxzs2021/magpie-chaoxing-firefly`

### 方式 3：在 Magpie 的「非官方插件 · GitHub」列表中找到

1. 打开 Magpie 窗口 → 左侧 **插件 → 发现**。
2. 右上角 **「来源」** 下拉框选择 **「非官方插件 · GitHub」**（默认按「最热」排序时新仓库较靠后，可把「排序」切到按更新时间找）。
3. 本仓库已打 GitHub Topic `magpie-plugin`，并带齐 `package.json` 的 `magpie.icon` / `name` / `summary` 元数据，会显示卡片（「学习通萤火虫对话AI」，带学习通图标和简介）。Magpie 本地列表缓存每约 10 分钟刷新一次。
4. 注意：Magpie 插件页顶部的**搜索框**只搜 npm 包（结果分组标题就是「npm 上的插件」），不搜 GitHub 仓库。因此纯 GitHub 安装请走「非官方插件 · GitHub 列表」「一键打开链接」或「`magpie plugin add` 命令」。

### 更新

因为是从 GitHub 仓库直接安装（`index.mjs` 已提交在仓库根目录），非社区名单内的 GitHub 插件默认**不自动更新**。手动更新或开启自动更新：

```bash
# 手动拉取最新版
magpie plugin update

# 可选：开启本插件的自动更新
magpie plugin autoupdate github:qxzs2021/magpie-chaoxing-firefly on
```

## 🔐 登录

在 Magpie 界面的 **插件 / 模型供应商 → 学习通萤火虫对话AI → 登录** 中选择登录方式，或用命令行：

```bash
# 1 号方式：账号密码登录（交互输入账号、密码；bot_id 可留空）
magpie plugin login chaoxing-firefly 1

# 2 号方式：Cookie 登录（粘贴 document.cookie；bot_id 可留空）
magpie plugin login chaoxing-firefly 2

magpie plugin
```

验证模型可用：

```bash
magpie provider test chaoxing-firefly
magpie provider test chaoxing-firefly firefly
```

登录成功后模型 ID 为：

```text
chaoxing-firefly/firefly
```

在任意接入 Magpie 网关的客户端里把模型选成 `chaoxing-firefly/firefly` 即可开始对话。Magpie 本地网关也支持直接以 OpenAI 格式请求 `POST http://127.0.0.1:<网关端口>/v1/chat/completions`（`"model": "chaoxing-firefly/firefly"`）。

### 重新登录 / 退出

```bash
magpie plugin logout chaoxing-firefly
magpie plugin login chaoxing-firefly 1
```

同一供应商支持多账号并存：重复登录会新增账号键（如 `chaoxing-firefly#xxxx`），可在账号卡片中切换默认使用的账号。

## 🔒 凭据保存在哪里

- 所有登录信息均由 Magpie 保存在其配置目录的 **`plugin-auth.json`**（如 Windows 下 `C:\Users\<你>\.config\magpie\plugin-auth.json`，文件权限受限）：
  - `access`：当前学习通会话 Cookie；
  - `metadata.username`：手机号 / 学号（用于自动重登与卡片显示）；
  - `metadata.passwordEnc` / `refresh`：经本地 AES 加密后的密码（用于 Cookie 过期后自动重新登录，**不以明文落盘**）。
- 密码在提交给学习通登录接口前，使用与学习通官方网页端 `login.js` 一致的 AES-128-CBC（`key = iv = u2oh6Vu^HWe4_AES`、PKCS7、Base64）加密传输。
- 插件只向学习通官方域名（`passport2.chaoxing.com`、`i.chaoxing.com`、`stat2-ans.chaoxing.com` 等）发起请求，不向任何第三方服务器发送凭据。


## OpenAI Function Calling 工具调用

插件支持标准 OpenAI `tools` 工具调用（上游模型本身只输出纯文本，插件在协议层完成 `<tool_call>` 模拟与解析）。客户端（如 DSH、OpenCode）传入 `tools` 后，模型会返回标准 `tool_calls`（`finish_reason: "tool_calls"`），支持一轮返回多个工具调用，也支持把执行结果以 `role: "tool"` 回传继续多轮调用。

- 模型声明：`tool_call: true`，`attachment: true`。
- 兼容 `&lt;tool_call&gt;` 实体转义、代码块包裹、`<tool_calls>` 外层包裹等常见模型输出形式。
- 模型输出 `finish_reason` 为 `stop` 时表示本轮无工具调用。

## 图片识题示例（OpenAI 兼容请求）

```python
import base64
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:3425/v1", api_key="magpie")
b64 = base64.b64encode(open("question.jpg", "rb").read()).decode()
resp = client.chat.completions.create(
    model="chaoxing-firefly/firefly",
    messages=[{
        "role": "user",
        "content": [
            {"type": "text", "text": "请解答图中的题目"},
            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
        ],
    }],
)
print(resp.choices[0].message.content)
```


## ⚙️ 插件选项

在 Magpie 插件详情页的「插件选项」中修改，或用命令 `magpie plugin options`：

| 选项 | 默认值 | 说明 |
|---|---|---|
| `auto_renew` | `true` | 上游返回登录态失效 / 429 时自动重新登录并重试一次 |
| `keep_history` | `true` | 把 OpenAI 多轮 `messages` 拼入提问上下文，让 AI 记得前文 |
- **图文识题（多模态图片输入）**：支持 OpenAI `image_url` 格式传入 base64 图片（`data:image/...`）、纯 base64 或图片 HTTP 链接（自动带浏览器 UA 下载防 403 防盗链），自动上传到超星云盘再连同 `uploadType:1` / `files` 发给萤火虫视觉模型；单次最多 3 张，纯图片不带文字时默认按「解读图片」处理。模型已声明 `attachment: true` 与 `modalities.input: ["text", "image"]`。
- **OpenAI Function Calling 工具调用**：支持 `tools` 定义注入、`<tool_call>` 协议解析为标准 `tool_calls`（非流式与流式 SSE 均支持、支持并行多工具）、`role: "tool"` 执行结果回传，以及 HTML 实体转义标签兼容。
| `append_follow_ups` | `false` | 在回复末尾附上萤火虫返回的推荐追问建议 |

## 🧠 模型信息

| 模型 ID | 卡片显示名 | 说明 | 上下文 / 最大输出 | 多模态 | 工具调用 |
|---|---|---|---|---|---|
| `chaoxing-firefly/firefly` | `豆包 Seed 2.0 mini` | 学习通萤火虫（默认「题目讲解助手」机器人） | 32K / 8K | 仅文本 | 不支持 |

> 说明：默认 `courseName` 与 `studentName` 均为空字符串（学习通官方 `talk-v1` 接口允许为空，实测正常返回 200）。可在 Cookie 登录时指定自定义 `bot_id` 接入其他课程机器人。

## ⚠️ 常见问题

- **账号密码登录提示滑块验证码（`needVcode=1`）、双因子验证或弱密码需修改**：
  学习通风控在异常网络/IP 下会要求滑块或短信验证。此时先在浏览器打开 `passport2.chaoxing.com` 正常登录一次完成验证，然后改用「2 号方式：Cookie 登录」粘贴 Cookie 即可正常使用。普通情况下账号密码直连无需验证码。
- **自动续期会不会顶掉网页端的登录？**
  插件只使用自己的 Cookie 会话与 `cozeEnc`，正常调用网页版同一套接口，不会修改密码或踢出浏览器会话。
- **想换课程里的其他萤火虫机器人？**
  登录时第三个提示「萤火虫机器人 bot_id」填入对应机器人的 `bot_id`（可在课程页面机器人链接 `bot_id=` 参数里看到）即可。
- **完全卸载**：

  ```bash
  magpie plugin logout chaoxing-firefly
  magpie plugin rm github:qxzs2021/magpie-chaoxing-firefly
  ```

## 🛠 开发与测试

本仓库无需构建，克隆后直接修改 `index.mjs` 即可。

```bash
# 离线单元测试（不发起任何网络请求，Node >= 18 即可）
npm test
# 或
node --test

# 在沙箱 HOME 中实测插件加载（不影响本机 Magpie 配置）
magpie plugin add ./magpie-chaoxing-firefly
```

目录结构：

```text
magpie-chaoxing-firefly/
├── index.mjs          # 插件入口（ESM，导出 ChaoxingFireflyPlugin / default）
├── package.json       # npm 清单 + magpie.icon / name / summary 元数据
├── icon.png           # 插件图标
├── README.md          # 本文档
├── CHANGELOG.md       # 更新日志
├── LICENSE            # MIT 许可证
└── test/
    └── plugin.test.mjs # 离线单元测试
```

## 📄 许可证

[MIT](./LICENSE) © 2026 qxzs2021

> 本项目为社区第三方插件，与学习通官方无隶属关系。「学习通」「萤火虫」名称与图标归其各自权利人所有。
