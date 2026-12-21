# PinK

让 PinK 使用 Magpie 中配置的模型，并查看调用用量与费用。

## 安装

需要 Magpie 0.1.2136 或更新版本，并先启动一次 PinK。
打开 Magpie 的「插件 → 发现」，清空顶部搜索框，滚动到页面底部。
在「npm 包名、GitHub 仓库或本机文件夹」输入框中填入 `magpie-plugin-pink`，点击「安装」。
顶部搜索框不一定能找到尚未收录的 Agent 插件。

也可执行：

```sh
magpie plugin add magpie-plugin-pink
```

也可通过本地安装包安装：
从 [GitHub Releases](https://github.com/YuchenWell/magpie-plugin-pink/releases/latest)
下载 `magpie-plugin-pink-0.2.0.tgz`，解压后将包含 `package.json` 的目录命名为 `PinK`。
在 Magpie 的插件页面添加该目录，或执行：

```sh
magpie plugin add /absolute/path/to/PinK
```

本地插件的显示名称取自安装目录名。
macOS 的 CLI 位于 `/Applications/magpie.app/Contents/MacOS/magpie`。

## 使用

1. 在 Agent 页面重新检测，找到 PinK，打开接入开关或选择模型
2. 在 PinK 中选择 `Magpie (PinK)` 分组下的模型
3. 在 Magpie 的用量页面按 PinK 查看调用量、Token 用量和费用

请保持 Magpie 桌面或网关服务运行，连接和模型切换会自动同步到 PinK，可能需要稍等片刻。
在 Magpie 运行期间断开、停用或移除插件，会自动恢复仍由插件管理的配置，保留用户的手动修改。
Magpie 退出后同步器随之退出，保留连接配置；下次启动并加载插件后继续同步。

Magpie 未运行时，仅执行 CLI 模型选择或断开命令不保证立即修改 PinK，需等下次加载插件。
离线停用或卸载前，请先使用下方的 `restore` 命令恢复配置；已停用的插件不会在启动时补做恢复。

仅统计经过 Magpie 网关的请求，不导入 PinK 历史会话或关联逐会话费用。
使用聊天功能仍需登录 PinK。

### 在 Cocos 项目中生图

1. 在 Magpie 的「设置 → 模型 → 图片」中选择生图模型
2. 用 PinK 打开 Cocos 项目根目录，在 Agent 模式选择 `Magpie (PinK)` 下的 BYOK 模型
3. 对 Agent 说「调用 `generate_image` 画一辆俯视角像素坦克，将 `path` 设为 `assets/tank.png`」

连接时，插件会在同步的 Profile 中加入 `magpie-image`。Magpie 通过 MCP 获取 PinK 当前工作区的根目录，并从该目录解析相对保存路径。生图模型随 Magpie 的设置变化。

如果 Profile 已有同名 MCP，插件会保留用户的配置。

## 配置

插件会同时接入已初始化的正式版、开发启动脚本使用的 `pink-dev` 和调试配置使用的 `~/.pink-dev`。在 Magpie 打开一次「PinK」，这些环境都会收到模型列表，并可在各自的 PinK 中选择模型。断开时，各目录分别恢复仍由插件管理的配置。

如果只想接入某个环境或使用自定义数据目录，先在 Magpie 断开，再在插件选项中指定 `userDataDir`。重启 Magpie 后重新连接。

```json
{
  "userDataDir": "~/.pink-dev",
  "profileIds": ["default"]
}
```

`userDataDir` 应包含 `User` 子目录。设置 `profileIds` 时，插件只同步各目录中匹配的 Profile，并遵循其继承设置。省略时同步全部 Profile。
同一系统用户仅由一个 Magpie 配置管理此连接。

状态和恢复记录保存在 `~/.config/magpie-pink`。遇到手动修改冲突时，
插件保留用户更改，可查看状态文件或使用 Node.js / Bun 执行：

```sh
node /path/to/plugin/dist/cli.mjs status
node /path/to/plugin/dist/cli.mjs restore
```

## 开发

源码构建需要 Node.js 22+：

```sh
npm ci
npm run check
npm pack
```

`npm run test:magpie` 使用官方程序进行隔离集成检查，需设置 `MAGPIE_BIN` 和 `MAGPIE_BUN`。

## 许可证

[MIT](LICENSE)。打包依赖的许可声明见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
