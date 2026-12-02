# BoCloud (BoCoder) for Magpie

<img src="./bocoder.svg" alt="BoCoder" width="72" height="72">

一个独立的 [Magpie](https://usemagpie.ai/) 供应商插件，为 BoCloud / BoCoder 提供 API Key 登录、动态模型发现和 Chat 请求转发。不需要自行编译或修改 Magpie，可以继续使用官方版本及更新功能。

## 功能

- 使用 BoCloud API Key 登录，并通过 `/v1/models` 校验密钥、发现账号可用的模型。
- 使用 BoCoder 官方图标；在 Magpie 中显示为 BoCloud 供应商。
- 复用 Magpie 的多账号、模型路由、故障切换和协议转换功能。
- 独立供应商 ID 为 `bocloud-plugin`，与已有的自定义 `bocloud` 供应商互不覆盖。

## 安装手册（Windows / macOS / Linux）

### 1. 准备

安装并启动 [Magpie 官方版本](https://usemagpie.ai/)，使用支持 OpenCode 供应商插件的版本。该插件已在 Windows 的 Magpie `0.1.5326` 上完成本地加载及界面验证。请向 BoCloud 获取你有权使用的 API Key。

> **关于自动发现与登录：** 插件会自动发现 API Key 对应的模型，但目前不会自动读取本地已登录的 BoCoder 账号。即使本机已经安装并登录 BoCoder，也需要在 Magpie 中单独输入 API Key。未来如有官方授权或密钥导出接口，可考虑接入该接口。

### 2. 安装插件

**命令行（推荐）：** 以下命令可在 Windows PowerShell、macOS Terminal 或 Linux shell 中使用（需要 `magpie` 已在 PATH 中）：

```sh
magpie plugin add magpie-bocloud-auth
magpie plugin list
```

插件已发布至 [npm](https://www.npmjs.com/package/magpie-bocloud-auth)，上述命令会安装 npm 的 `latest` 版本。

**图形界面：** 打开 Magpie，进入 **Plugins → Discover**，在安装输入框中填写：

```text
magpie-bocloud-auth
```

点击安装。成功后可在 **Plugins → Installed** 查看插件。

**备用 GitHub 安装方式：** 若 npm 下载暂时不可用，可从 GitHub 安装：

```sh
magpie plugin add github:scstc/magpie-bocloud-auth
```

如果此前已安装 GitHub 版，可切换至 npm 版，避免同时安装两个提供 `bocloud-plugin` 的插件。以下切换已在 Windows Magpie `0.1.5328` 验证，原登录状态保留：

```sh
magpie plugin rm github:scstc/magpie-bocloud-auth
magpie plugin add magpie-bocloud-auth
```

### 3. 登录 BoCloud

1. 打开 **Providers → Add provider → From plugins → BoCloud**。
2. 输入你的 BoCloud API Key，点击 **Next** 并完成登录。
3. 插件会请求 `https://bomate.cn/v1/models` 验证 Key，并读取账号可以使用的模型。
4. 返回 Providers 页面，确认 BoCloud 供应商已启用且显示模型列表。

也可在终端中启动交互式登录（不要将真实 Key 写进命令或文档）：

```sh
magpie plugin login bocloud-plugin
```

### 4. 在 Agent 中使用

在 Magpie 的 **Agents** 页面选择 Claude Code、Codex、OpenCode 等 Agent，并选择 BoCloud 插件提供的模型。模型 ID 的前缀为 `bocloud-plugin/`，例如（仅在账号实际列出该模型时可选）：

```text
bocloud-plugin/BoCloud-2.0
```

模型列表以 BoCloud API 的实际返回为准。原有的 `bocloud/…` 自定义供应商模型不会自动迁移。

### 5. 更新与停用

推荐安装的 npm 版随 npm `latest` 更新；GitHub 版随默认分支更新。可在 **Plugins → Installed** 中检查更新。终端中 `magpie plugin update` 会检查全部已安装插件。

如果暂时不使用插件，可在 Installed 页面停用它；正式移除前，先将依赖 `bocloud-plugin/…` 的 Agent 或路由组切换到其他模型。

## 故障排查

| 现象 | 检查方式 |
| --- | --- |
| 搜索不到插件 | 在 Discover 安装框直接输入 `magpie-bocloud-auth`，或使用 GitHub 备用安装方式 |
| 登录失败 | 检查 Key 是否有效、是否能访问 `https://bomate.cn/v1`，然后重试 |
| 模型列表不全 | 以账号的模型列表权限为准；刷新供应商模型 |
| 存在两个 BoCloud | 原自定义供应商为 `bocloud`，插件为 `bocloud-plugin`，可独立使用 |

## 技术说明与验证范围

插件使用 OpenAI-compatible Chat API，基地址 `https://bomate.cn/v1`，通过 Bearer API Key 鉴权。仅向该 HTTPS API 发送用户提供的密钥，不读取其它应用的登录数据库。不声明原生 Anthropic 或 Responses 端点；由 Magpie 完成协议转换。

本地测试验证了密钥校验、动态模型发现、请求转发和密钥的目标地址限制。Windows 上验证了 Magpie 插件加载、供应商登录入口和图标显示。当前尚未完成真实账号端到端验证、macOS/Linux 实机测试，也未实现余额或套餐额度读取。

本项目为独立社区插件，不代表 BoCloud 或 Magpie 官方。BoCoder 图标来源：[BoCoder 官方网站](https://bomate.cn/bocoder-logo.svg)，归其权利人所有。

### Development

```sh
git clone https://github.com/scstc/magpie-bocloud-auth.git
cd magpie-bocloud-auth
node --test
```

Tests use synthetic keys and mocked API responses; no real account or network access is required.
