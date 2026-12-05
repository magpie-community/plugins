# GPT 号池（magpie-gptpool）

把一批 ChatGPT / Codex 账号做成 Magpie 的原生 Provider 号池。

当前版本：`v0.0.3`

- **没有侧边栏，没有管理页**：使用 Magpie 自带的账号导入面板，选 TXT 或直接粘贴文本。
- **每个账号都是独立 Provider 账号**：可单独启用、排序和设置首选账号。
- **均衡调度**：按当前占用、最近使用和健康状态分摊请求；401/403/429 自动冷却并故障转移。
- **图片模型直接作为 Provider 模型提供**：`gpt-image-2`、`gpt-image-2.6`、`gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`，2.6 系列支持 GIF。
- **本机加密保存**：密码、2FA 密钥和 access token 只保存在本机 AES-256-GCM 加密库中。
- **导出本机账号**：在账号用量卡片上点「导出本机账号 TXT」，保存到本机号池的 `results/` 目录。

本项目参考并重写了 [`magpie-gptfree`](https://github.com/yang0/magpie-gptfree) 的号池后端，只保留 Provider 形态，不再附带 GUI / 侧边栏。

## 安装

在 Magpie 的「插件 → 发现 → 安装」中输入本仓库地址，例如：

```text
https://github.com/tviber/magpie-gptpool
```

插件使用 JavaScript，直接在 Magpie 的 Bun 插件宿主中运行，无需 Python 或额外后台服务。

## 粘贴 TXT 批量导入

1. 打开 Magpie 的 **Providers** 页面，点 **＋ 添加供应商**。
2. 在 **来自插件 / From plugins** 里点 **GPT 号池**。
3. 选择 **粘贴 TXT 批量导入**，再点 **改为从文件导入… / Import from a file instead…**。
4. 把账号 TXT 粘贴到文本框，或选择 TXT 文件。
5. 点 **导入 / Import**。

没有额外页面，也不会打开浏览器。首次成功导入后，GPT 号池会出现在 Providers 主列表；每个账号列在该供应商的账号列表中，并带有独立、打码的账号标签。后续可从账号列表里的「从文件导入账号…」继续导入。

> 尚未导入账号时，请到「添加供应商 → 来自插件」中查找，而不是在已添加的供应商列表中查找。若同时安装了旧版 `magpie-gptfree`，请选择来源为 `tviber/magpie-gptpool` 的「GPT 号池」。点击「改为从文件导入…」会结束登录等待，并打开 Magpie 原生导入面板。

导入面板支持一次粘贴多个文件内容；单批最多 100 个账号、总计最多 1 MiB。格式错误的行会显示为未导入，不会阻断其他有效账号。

## 浏览器登录

在「添加供应商 → 来自插件 → GPT 号池」中选择 **打开浏览器登录**。Magpie 会显示授权链接和打开网页按钮；登录完成后，账号自动加入号池。回调只监听本机 `127.0.0.1:1455`，使用 PKCE 和 state 校验。端口被其他登录流程占用时会提示重试，不会终止其他应用。

浏览器导入只保存 access token，不保存 refresh token。没有密码的浏览器账号在 token 过期后需再次网页登录；从 TXT 导入过的账号保留原有密码和 2FA 信息。

导出 TXT 时，无密码的浏览器账号使用一行 JSON（`email`、`access_token`），可与普通账号行混合，再次粘贴导入。过期 token 不会被当作可用账号导入。

## 账号格式

每行一个账号，字段使用 3 个以上连续短横线分隔，最常用的是 `----`：

| 格式 | 说明 |
| --- | --- |
| `邮箱----密码----2FA密钥` | 推荐；自动登录并验证模型访问 |
| `邮箱----密码----2FA密钥----access_token` | 未过期 token 会先验证并复用，否则重新登录 |
| `邮箱----密码` | 无 2FA 时可用，但上游要求二次验证时可能失败 |

兼容的部分导出格式：

- 第 4 字段是 `https://...` 邮箱链接时只作为元数据，不会访问。
- 第 4/5 字段中的 JWT access token 会检测格式和过期时间。
- 兼容 `邮箱----密码----2FA----access_token----refresh_token`，但 refresh token 不会写入号池。

密码和 2FA 密钥中不要包含连续 3 个短横线，否则无法无损导出。

## 模型

图片模型始终出现在 Provider 模型列表中，即使号池暂时为空：

| 模型 | 能力 |
| --- | --- |
| `gpt-image-2` | 文生图、改图 |
| `gpt-image-2.6` | 文生图、改图、GIF |
| `gpt-image-2.6-flare` | 文生图、改图、GIF |
| `gpt-image-2.6-sunburst` | 文生图、改图、GIF |

号池中有可用账号时，插件会读取该账号的 Codex 文本模型；网页版 Platform 账号会同时获得网页文本模型回退。

## 均衡调度

Provider 设置中的 **账号均衡调度** 默认开启：

- 均衡模式会综合当前进行中的请求、最近选择和冷却状态选择账号。
- 关闭后优先使用当前 Magpie Provider 账号，失败后再故障转移。
- 两种模式都会在 401、403、429 后暂时跳过对应账号，并继续尝试其他健康账号。

注意：Codex 文本模型需要 `/responses` 接口；网页 Platform 账号会自动切到网页文本通道。图片请求使用 ChatGPT Web `picture_v2` 通道。

## 导出本机账号

在 Magpie 的账号用量卡片上点击：

```text
导出本机账号 TXT
```

插件会把当前设备上的**全部号池账号**导出为可再次导入的 TXT，默认保存到：

```text
~/.magpie-gptpool/results/gptpool-accounts-YYYYMMDD-HHMMSS-xxxxxx.txt
```

导出目录权限为 `0700`，文件权限为当前用户独占（Unix `0600`）。

导出内容：

```text
邮箱----密码----2FA密钥----access_token
```

> **警告**：导出文件是明文凭证。不要上传到网盘、Git 仓库、聊天软件或公开 Issue。导出前 Magpie 会显示二次确认。

## 本机数据

默认目录：

```text
~/.magpie-gptpool/
```

主要文件：

| 文件 | 内容 |
| --- | --- |
| `master.key` | 本机加密密钥，权限 `0600` |
| `pool.enc.json` | AES-256-GCM 加密后的号池凭证 |
| `pool-stats.json` | 不含邮箱/Token/URL 的调用与额度统计 |
| `results/` | 手动导出的账号 TXT；目录 `0700`、文件 `0600` |

本地路径约定与 `magpie-modelscope-videogen` 一致：数据放在用户主目录下的插件专属隐藏目录，导出结果放在其 `results/` 子目录。

可用环境变量：

```text
MAGPIE_GTPOOL_HOME=/custom/data/dir
MAGPIE_GTPOOL_OUTPUT_DIR=/custom/results/dir
```

`MAGPIE_GTPOOL_OUTPUT_DIR` 必须是绝对路径；未设置时使用 `$MAGPIE_GTPOOL_HOME/results`。

## 安全边界

- Magpie 的 `plugin-auth.json` 中只保存打码标签、号池槽位和本地占位标记，不保存真实密码、2FA 或 access token。
- 日志与导入结果不会返回原始邮箱、密码、2FA、JWT 或上游异常原文。
- 本机加密密钥与密文在同一系统用户下可读，不等同于硬件密钥库。
- 本插件与 OpenAI 无关联；请只导入你有权使用的账号，并遵守上游服务条款。

## 开发

本地开发使用 Node.js 22+；Magpie 中使用其自带 Bun。

```bash
npm test
npm run check
```

测试使用本地 HTTP 模拟，不需要真实账号。旧版本留下的 `python-venv/` 不再使用，可自行删除；加密账号库及导出路径不变。
