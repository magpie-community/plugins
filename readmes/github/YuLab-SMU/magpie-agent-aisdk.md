# aisdk (R) 的 Magpie Agent 插件

在 Magpie 的 **Agent → 本机** 页面搜索 `aisdk`，点击 **aisdk (R)** 右侧的 **默认**，选择一个支持工具调用的对话模型。每次换模型后重新打开 R 会话。

## 安装

准备好 Magpie、R 及 [aisdk](https://github.com/YuLab-SMU/aisdk)、[aisdk.console](https://github.com/YuLab-SMU/aisdk.console) 两个 R 包。已用 Magpie 0.1.7125、R 4.5.2、aisdk 1.5.0 和 aisdk.console 0.1.0 验证。以下两种安装方式任选一种。

### 从 Magpie 插件市场安装

在 **插件 → 发现 → 非官方插件 · GitHub** 中搜索 `aisdk`，选择 **aisdk (R)**。也可以直接在终端安装同一仓库。

```sh
magpie plugin add github:YuLab-SMU/magpie-agent-aisdk
```

市场安装后请从 R 启动会话。若新电脑上还没有 aisdk 配置，请先运行下面的命令，再刷新 Agent 列表。它仅在文件不存在时创建私有配置。

```sh
config="$HOME/.config/aisdk/config.yaml"
if [ ! -e "$config" ]; then
  (umask 077 && mkdir -p "$(dirname "$config")" && set -C && printf 'models: {}\n' > "$config")
fi
```

### 连同终端启动器一起安装

在 macOS 或 Linux 上使用这一方式，便可右键点击 Agent 行，选择 **在终端中打开**。控制台顶部会显示 `magpie:供应商/模型`，输入 `/quit` 退出。

```sh
git clone https://github.com/YuLab-SMU/magpie-agent-aisdk.git
cd magpie-agent-aisdk
sh install.sh
magpie aisdk
```

安装脚本调用 `magpie plugin add` 就地加载插件，并将 `~/.local/bin/aisdk-chat` 链接到本目录的启动器。请保留插件目录。安装不会替你选择模型。如果终端找不到 `magpie`，在 macOS 上可以运行以下命令。

```sh
MAGPIE_BIN=/Applications/magpie.app/Contents/MacOS/magpie sh install.sh
```

## 在 R 中使用

选择模型后，在新的 R 会话里运行以下代码。已有 Agent 可以用 `agent$run("任务", model = aisdk::get_model())` 读取当前选择。

```r
aisdk::get_model()
aisdk.console::console_chat(aisdk::get_model())
```

安装了终端启动器后，也可以运行 `aisdk-chat`。启动器使用独立的 R 启动文件，避免已保存的控制台偏好覆盖选择。它不会改写你的 `.Rprofile` 或 `.Renviron`。

## 配置与恢复

- [Magpie 的 Agent 插件接口](https://usemagpie.ai/docs/zh/plugins#agents)负责写入和恢复 `~/.config/aisdk/config.yaml`。接入时，`default_model` 和 `model_providers.magpie` 让使用默认模型的 aisdk 会话通过网关调用模型。每个 R Agent 仍可显式指定自己的模型。
- 该文件含有 Magpie 为 aisdk 分配的网关密钥，请勿分享或提交。安装脚本仅在文件不存在时以 `0600` 新建，已有文件请检查访问权限。连接期间会停用同名配置原有的密钥环境变量和备用地址。
- 若模型与选择不符，先检查项目的 `aisdk.yaml`、`.aisdk/config.yaml` 和会话中的 `set_model()`。它们可以覆盖全局默认值。使用自定义 `XDG_CONFIG_HOME` 时，启动器会在未指定 `AISDK_CONFIG_FILE` 时补上插件路径。普通 R 会话可用 `Sys.setenv(AISDK_CONFIG_FILE = path.expand("~/.config/aisdk/config.yaml"))` 指定该路径。
- 资源库分配给 aisdk 的技能放在 `~/.aisdk/skills`。控制台和设置了 `skills = "auto"` 的 Agent 会扫描该目录。
- 关闭本行开关或运行 `magpie aisdk disconnect` 即可恢复先前的模型和网关字段。Magpie 可能留下空的 YAML 映射。

卸载时先断开。市场安装的插件可在 **插件 → 已安装** 中移除。用脚本安装的用户可从插件目录执行以下命令，移除插件和指向当前启动器的链接，保留 R 配置。

```sh
magpie plugin rm "$PWD"
launcher="$HOME/.local/bin/aisdk-chat"
if [ -L "$launcher" ] && [ "$launcher" -ef "$PWD/bin/aisdk-chat" ]; then
  rm "$launcher"
fi
```

## 测试

在源码目录用 Node.js 22 运行 `npm test`，无需安装 npm 依赖。测试使用临时用户目录、真实 Magpie 网关和本机模拟上游，覆盖模型切换、R 工具调用、流式回复、断开和停用插件。不会调用你的模型账号。
