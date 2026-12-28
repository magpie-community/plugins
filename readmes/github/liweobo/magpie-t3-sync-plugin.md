# T3 Code 模型同步

每次模型请求经过 Magpie 网关时，插件会将为 T3 Code 勾选的模型和路由组同步到 Codex、Claude 和 Antigravity（agy）模型列表。

## 从 Magpie 插件市场安装

1. 在 Windows 上安装 Node.js 22 或更高版本，并在 T3 Code 中配置 Magpie。同步器需要 T3 Code 数据目录里已有的 `settings.json` 和 `magpie-codex-models.json`。
2. 如果已经安装过文件夹版，请先在「扩展 → 插件 → 已安装」停用旧版，避免重复触发同步。
3. 打开「扩展 → 插件 → 发现」，搜索 **T3 Code 模型同步**，选择 **liweobo** 发布的插件并安装。也可以在插件输入框中粘贴 `github:liweobo/magpie-t3-sync-plugin`。

命令行安装同样使用仓库地址。

```powershell
magpie plugin add github:liweobo/magpie-t3-sync-plugin
```

## 本地安装

在 GitHub 仓库页面点击 **Code → Download ZIP**，解压整个仓库。下面以 `D:\aa` 为例，打开这一层就能直接看到 `tools`。

```text
D:\aa\tools\
├── magpie-t3-sync-plugin\   ← Magpie 安装时选这个文件夹
│   ├── package.json
│   └── index.hooks.mjs
└── magpie-t3-sync\          ← 保留在旁边
    └── magpie-t3-sync.mjs
```

如果解压后多了一层仓库名，例如 `D:\aa\magpie-t3-sync-plugin-master`，安装时选择 `D:\aa\magpie-t3-sync-plugin-master\tools\magpie-t3-sync-plugin`。插件通过相对路径调用旁边的 `magpie-t3-sync.mjs`，所以两个文件夹需要一直放在同一个 `tools` 目录下。

1. 打开 Magpie，进入 **扩展 → 插件 → 发现**。
2. 滚到 **已有想装的？**，点击 **选择文件夹**，选中 `D:\aa\tools\magpie-t3-sync-plugin`。也可以把完整路径粘贴到 **插件** 输入框。
3. 点击 **安装**，然后到 **已安装** 确认插件已启用。

## 运行环境

插件通过系统路径中的 `node` 启动同步器。也可以在启动 Magpie 前将 `MAGPIE_T3_SYNC_NODE` 设为 `node.exe` 的完整路径。

- Magpie 配置目录默认为 `%USERPROFILE%\.config\magpie`。已设置 `XDG_CONFIG_HOME` 时使用其下的 `magpie` 目录。可用 `MAGPIE_T3_SYNC_CONFIG_DIR` 指定存放 `settings.json` 和 `providers.json` 的目录。
- T3 Code 数据目录默认为 `%USERPROFILE%\.t3\userdata`。可用 `MAGPIE_T3_SYNC_DATA_DIR` 指定其他数据目录。

## 何时同步

修改 Magpie 中 T3 Code 的模型列表后，用任意模型发一次经过同一个 Magpie Gateway 的请求。插件会在处理请求前自动调用同步脚本。并发请求会共享同一次同步运行。

首次同步时，插件会为 T3 Code 的 `magpie-codex` 实例设置 `T3CODE_CODEX_LAUNCH_ARGS`，让 Codex 读取独立的模型列表 `magpie-t3-sync-codex-models.json`。从文件夹版切换过来时，插件会继续更新这份列表。Magpie 重新生成 `magpie-codex-models.json` 时，Codex 仍能读取上次同步的模型和分组。

使用插件时，保持手动常驻同步器处于停止状态。如果它正在运行，可以用下面的 `stop` 命令停止。

## 启停插件

在 Magpie 的 **扩展 → 插件 → 已安装** 页面管理插件，也可以使用下面的命令。文件夹版请将仓库地址换成安装时选择的本地路径。

```powershell
magpie plugin on github:liweobo/magpie-t3-sync-plugin
magpie plugin off github:liweobo/magpie-t3-sync-plugin
magpie plugin rm github:liweobo/magpie-t3-sync-plugin
```

## 手动同步器

在仓库根目录打开 PowerShell，可以执行以下命令。

```powershell
& .\tools\magpie-t3-sync\magpie-t3-sync.cmd start
& .\tools\magpie-t3-sync\magpie-t3-sync.cmd stop
& .\tools\magpie-t3-sync\magpie-t3-sync.cmd status
& .\tools\magpie-t3-sync\magpie-t3-sync.cmd once
```

同步器会在写入 T3 Code 配置前创建备份。

