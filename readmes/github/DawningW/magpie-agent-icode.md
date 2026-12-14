# magpie-agent-icode

magpie 的 Agent 插件：把 **iCode**（`chrys`）注册到 magpie 的 Agents 页，把你在 magpie 里勾选的模型全部加入 iCode 自己的模型列表。

## 它做什么

这是一个 **connect-only**（多模型勾选）类型的 agent：Agents 页的 iCode 一行没有单一模型选择器，而是有一个模型菜单，给每个 magpie 模型一个勾选框（默认全部勾选）。

连接期间，插件会：

1. 为每一个勾选的模型在 iCode 的配置目录写一份独立的模型配置 `models/magpie-<slug>-<hash>.yaml`：
   - `id` 由 magpie 模型 id 稳定派生（只用小写字母、数字、连字符，文件名安全）；
   - `name` 为 `Magpie · <模型显示名>`；
   - `provider: openai`、`api_style: chat_completions`、`model_id` 为 magpie 的模型 id；
   - `base_url` 为 magpie 网关的 `/v1`，`api_key` 为 magpie 给 iCode 的 key，`bypass_proxy: true`；
   - 上下文长度、输出上限、是否支持图片取自 magpie 报的元数据（缺失时用 iCode 默认值/推算值）。
2. **不会**修改 iCode 当前的活动模型（`settings.yaml` 的 `model.profile.active`）。重启 iCode 或执行 `/reload` 后，在 iCode 自己的模型列表里选择任意一个 `Magpie · …` 模型即可。
3. 勾选框变化时每 2 秒内同步：新增勾选的写入，取消勾选的从 iCode 移除。
4. iCode 里已有的其他模型配置不受影响。

在 magpie 里点 **Disconnect**（或 `magpie icode disconnect`）时：

- 删除插件写入的所有 `models/magpie-*.yaml`（连接前就存在同名文件的话，原样放回）；
- 如果 iCode 当前的活动模型正好是插件添加的某个配置，把 `model.profile.active` 恢复为连接前的值（连接前没有这个键就删掉，不留空块）；
- 如果你在连接期间自己在 iCode 里选了别的（非插件添加的）模型配置，插件不会覆盖你后来的选择。

## 安装与使用

插件目录（本地路径）：

```sh
magpie plugin add ./magpie-agent-icode
```

### 在 magpie 的 Agents 页

1. 找到 **iCode** 一行。
2. 点模型菜单（“Pick which models iCode lists”），勾选你要加入 iCode 的模型：
   - 默认全部 magpie 模型都勾选，会生成很多配置；建议取消不需要的，只留常用的几个。
3. 连接 iCode（把 provider 设为 magpie）。
4. 重启 iCode 或执行 `/reload`，在 iCode 的模型列表里选择 `Magpie · <模型名>`。
5. 想移除时点 **Disconnect**。

### 命令行

```sh
magpie ls
magpie icode                       # 显示当前 provider 状态
magpie icode provider magpie       # 连接；为当前勾选的全部模型生成 iCode 配置
magpie icode disconnect            # 断开并清理插件添加的配置
magpie models icode                # 查看当前勾选（可见）的 magpie 模型

# 只让 iCode 看到某些 provider 的模型（相当于只勾选这些）
magpie visible icode provider-a,provider-b
# 恢复显示全部模型
magpie visible icode all
```

`magpie visible icode …` 会修改 magpie 里 iCode 的可见模型范围，是 magpie 自己的设置；测完想恢复默认可用 `magpie visible icode all`。

插件被关闭或删除时，magpie 会恢复自己的暂存文件；此时 iCode 里已写入的 `magpie-*.yaml` 不会被自动清理（Bun 运行时已经停止）。要彻底恢复 iCode，请先 Disconnect 再关闭/移除插件。

## 工作原理

iCode 的配置目录随平台不同（Windows `%APPDATA%\chrys`，其他系统 `~/.chrys`），而 magpie 的 agent 描述（`icode.agent.js`，跑在 moejs 里，无文件系统访问）只能用 `~`/`$VAR` 表达路径。因此采用和社区 `magpie-agent-deva` 相同的两层结构：

- `icode.agent.js`：声明 agent 行（id `icode`，不写 `model` 键以使用多模型勾选模式）；`connect()` 返回网关和所有勾选模型的 `models` 数组，写入 magpie 自己的暂存文件 `~/.magpie-icode-agent.json`。
- `index.mjs`：包的 `main`，由 magpie 的 Bun 插件宿主加载；每 2 秒读一次暂存文件，把 `models` 数组同步为 iCode 的 `models/magpie-*.yaml`；暂存文件没有 `models`（Disconnect）时恢复。状态记在 `~/.magpie-icode-agent-state.json`（每个插件配置的原文件备份、原本的 `active` 值）。

暂存文件由 magpie 管理（勾选变化、Sync、Disconnect 时增删键），插件不去改它。

## iCode 侧细节 / 限制

- 生成的配置是 `provider: openai` + `api_style: chat_completions`，走网关的 `/v1/chat/completions`；magpie 网关负责把它翻译成模型上游实际使用的协议。
- `max_output_tokens`：用 magpie 报的输出上限；magpie 没报时取 32000（上下文不足 64000 时取上下文的一半）。`max_context_tokens`：用 magpie 报的上下文窗口；没报时取 iCode 默认 200000，最小 100。
- `bypass_proxy: true`：网关在本机，避免 iCode 的 HTTP 代理设置影响本机回环请求。
- iCode 只在启动或 `/reload` 时重读模型配置目录和 `settings.yaml`，正在运行的 iCode 不会立刻生效。
- 如果 iCode 的某个智能体在 `agents/*.yaml` 里单独绑定了 `model.profile_id`，该绑定优先于全局的 `model.profile.active`，插件不会改智能体配置。
- 默认会把 magpie 对 iCode 可见的所有模型都写进 iCode；模型很多时（几十上百个），建议先在 Agents 页的模型菜单里取消不需要的，或用 `magpie visible icode …` 缩小范围。
- 恢复 `settings.yaml` 的 active 指针时只支持 iCode 自己写出的块状 YAML；如果该文件被手改成流式写法，插件会在日志里报错而不是猜。
- 只在 Windows 上实测过（`%APPDATA%\chrys`）；macOS / Linux 的 `~/.chrys` 路径分支有单元测试但没有真实环境验证。

## 开发与测试

```sh
node --test "test/*.test.mjs"
```

`test/yaml-edit.test.mjs` 覆盖 `settings.yaml` 的读写/删除与换行符保留；`test/icode-config.test.mjs` 覆盖配置目录解析、暂存解析、模型 id/配置生成、多模型同步与取消勾选、Disconnect 恢复、原文件备份等。
