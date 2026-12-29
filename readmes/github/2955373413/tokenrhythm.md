# opencode-tokenrhythm-auth

Magpie / OpenCode 供应商插件：接入基元律动（[TokenRhythm](https://tokenrhythm.studio)）的按量计费聚合 API。一把 API Key 就能在 Magpie 里使用 DeepSeek、GLM、Kimi、Qwen、MiniMax、Step、Seed、LongCat 等对话模型。

## 功能

- **登录**：API Key（以 `sk_` 开头），在用户中心的 API Keys 页面创建：<https://tokenrhythm.studio/account/keys>。登录时插件会调用 `GET /v1/models` 校验 Key，填错会当场提示原因。
- **模型列表按账号过滤**：每个账号登录后，插件用该账号的 Key 请求 `https://tokenrhythm.studio/v1/models`，只保留插件收录且这个 Key 可用的对话模型。拉取失败时回退到默认列表并在账号下方说明原因；Key 失效（HTTP 401）会把账号标记为需要重新登录。
- **协议**：OpenAI Chat Completions（`@ai-sdk/openai-compatible`），基地址 `https://tokenrhythm.studio/v1`。TokenRhythm 的对话模型都支持该协议。
- **用量卡片**：显示套餐「按量计费」；并尽力通过用户中心钱包接口读取可用余额，显示为「余额 ¥x.xx」。该接口不是 TokenRhythm 公开的 API，如果 API Key 无权读取，就只显示套餐名，不影响聊天。
- **卡片操作**（Magpie v0.1.5169+）：`充值` 打开 <https://tokenrhythm.studio/account/recharge>，`API Keys` 打开 <https://tokenrhythm.studio/account/keys>。
- 不支持每日签到（TokenRhythm 没有签到活动）。

## 安装

Magpie：

```bash
# 本地文件夹（本目录）
magpie plugin add ./tokenrhythm

# 发布到 npm 后
magpie plugin add opencode-tokenrhythm-auth

# 推到 GitHub 并打 magpie-plugin topic 后
magpie plugin add github:2955373413/tokenrhythm
```

在 Magpie 应用里：打开 **插件 → 添加插件**，填入文件夹路径或包名，然后在这个供应商那一行登录。

OpenCode：本包是 OpenCode v1 形式的插件，也可以直接加入 OpenCode；`usage`、`action`、`provider.models` 等 Magpie 专属钩子会被 OpenCode 忽略。

## 登录

```bash
magpie plugin login tokenrhythm
```

按提示粘贴 API Key。之后可以这样确认：

```bash
magpie plugin                      # 查看插件
magpie providers                   # 查看账号与模型数量
magpie quota                       # 查看套餐、余额与卡片操作
magpie provider test tokenrhythm   # 发一个很小的请求测试
```

## 使用

在 agent 里用 `tokenrhythm/<模型 ID>` 指代模型，例如：

```bash
magpie codex tokenrhythm/deepseek-v4.1-flash-1214
```

或在 Magpie 应用里直接选择 TokenRhythm 下的模型。

模型的上下文长度、最大输出、工具调用、推理强度（variants）、输入模态、是否免费来自官网模型页 <https://tokenrhythm.studio/models>，由脚本生成到 `catalog.mjs`。官网新增或下线模型后同步一次：

```bash
node scripts/sync-catalog.mjs
```

同步后重新加载插件（应用里把插件关掉再打开；终端命令每次都按当前内容加载）。

## 目录结构

| 文件 | 作用 |
| --- | --- |
| `index.mjs` | 插件入口：`config`、`auth`（`authorize` / `loader` / `usage` / `action`）、`provider.models` |
| `catalog.mjs` | 自动生成的对话模型目录 |
| `scripts/sync-catalog.mjs` | 从官网模型页重新生成 `catalog.mjs` |
| `test/plugin.test.mjs` | 单元测试 |

## 开发与测试

```bash
node --test
```

在沙箱里用 Magpie 验证（不会碰到你正在用的 Magpie）：

```bash
sb=$(mktemp -d)
m() { env HOME=$sb USERPROFILE=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./tokenrhythm </dev/null
m plugin --json        # 插件列出的内容：方式、模型、加载错误
m plugin login tokenrhythm
m provider test tokenrhythm
m quota
```

## 登录信息保存在哪里

由 Magpie 保存在它配置目录的 `plugin-auth.json`（`~/.config/magpie/plugin-auth.json`），插件本身不另存密钥。多个 API Key 可以登录多次，账号名显示为 `API key …` 加 Key 末四位。

## 发布与上架

1. 修改 `package.json` 的版本号后 `npm publish`。包名 `opencode-tokenrhythm-auth`，keywords 已包含 `opencode`、`opencode-plugin`、`magpie`、`magpie-plugin`，在 Magpie 的插件搜索里能搜到。
2. 推到 GitHub，在仓库的 Topics 里加上 `magpie-plugin`，几分钟后会出现在 **插件 → 发现 → 非官方插件 · GitHub**（Magpie 不审阅第三方插件）。
3. 仓库里不需要构建，`index.mjs`、`catalog.mjs` 提交进仓库即可被 Magpie 安装。

## 许可

MIT
