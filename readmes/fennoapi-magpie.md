# FennoAPI 插件 · Magpie 和 OpenCode

用一条 FennoAPI 密钥在 Magpie 或 OpenCode 里加载可用模型。插件默认连接 `https://api.fenno.ai`，按当前密钥的模型列表选择请求协议。[创建或复制密钥](https://api.fenno.ai/keys)

## Magpie

在终端依次运行以下命令，从 GitHub 安装插件、登录并刷新模型列表。

```sh
magpie plugin add github:fennoai/fenno-magpie-plugin
magpie plugin login fennoapi
magpie provider models fennoapi
```

第二步按提示粘贴密钥，第三步会列出当前密钥可用的模型。在 Magpie 的模型选择器中选中 FennoAPI 下的模型，再分配给 Codex、Claude Code 等客户端。

macOS 只安装了桌面版时，可以将命令中的 `magpie` 换成 `/Applications/magpie.app/Contents/MacOS/magpie`。

- 在 Magpie 的用量页面或运行 `magpie quota` 查看钱包余额、订阅用量或密钥限额。可见内容由密钥的计费方式决定。
- 运行 `magpie plugin login fennoapi` 可添加其他密钥。Magpie 管理每个账号的登录信息，插件按账号分别读取模型。
- 登录时提示没有可用的对话模型，可在密钥页面核对分组、订阅有效期和模型权限。

### 从本地目录安装

也可以克隆仓库或解压下载的 ZIP，在含有 `package.json` 的目录中运行 `magpie plugin add .`，然后执行上面的登录和刷新命令。Magpie 会直接从该目录加载插件，请保留该目录。

## OpenCode

先将仓库克隆到本地，再将下方对应版本的路径加入 `opencode.json` 的 `plugin` 数组。请把示例路径改为实际绝对路径，保留已有插件。

```sh
git clone https://github.com/fennoai/fenno-magpie-plugin.git
```

### OpenCode 2.x

使用插件目录。

```json
{
  "plugin": ["file:///absolute/path/fenno-magpie-plugin"]
}
```

运行 `opencode auth login fennoapi --method key` 并粘贴密钥，也可在启动前设置环境变量 `FENNO_API_KEY`。运行 `opencode models` 查看 `fennoapi/` 开头的模型。

### OpenCode 1.x

使用入口文件，并在启动 OpenCode 的环境中设置 `FENNO_API_KEY`。

```json
{
  "plugin": ["file:///absolute/path/fenno-magpie-plugin/index.mjs"]
}
```

运行 `opencode models fennoapi` 查看可用模型。切换环境变量后重新启动 OpenCode。
