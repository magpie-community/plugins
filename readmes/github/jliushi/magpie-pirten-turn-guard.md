# Pirten百轮守护

在 Windows 终端里用 Codex 处理长任务时，如果 Pirten 提示单个会话已达到 100 次调用上限，插件会等当前任务停止，整理进度，在同一标签页执行 `/new`，把任务交给新会话继续。

## 安装

在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」搜索 **Pirten百轮守护**，也可以在 PowerShell 中运行

```powershell
magpie plugin add github:jliushi/magpie-pirten-turn-guard
```

适用于 Windows 上通过 Magpie 使用 `pirten` 供应商的本地 Codex CLI。使用 Windows Terminal，并确保终端能运行 `codex`。当前标签页模式调用 Windows 的 `py.exe` 启动 Python 3，只用标准库。

## 使用

打开 Magpie 侧边栏的「Pirten百轮守护」。默认已开启，等待时间为 3 秒。安装后正常使用 Codex，插件从新产生的调用记录开始检查。

- **当前标签页**。插件根据会话记录定位 Codex 终端，检查输入框是否为空、界面是否显示百次上限，再执行 `/new`。确认同一进程创建了新会话后，才会填入交接提示并提交。输入框中有草稿时会暂停这次操作。
- **新标签页**。用原工作目录和模型打开 Windows Terminal 新标签页。当前标签页模式无法定位原终端或缺少 Windows Python 启动器时，也会使用这个方式。
- **等待时间**。可以选择 3、5、10 或 30 秒。

每条旧会话最多自动交接一次。交接条件是 Magpie 记录了对应的 Pirten 请求错误，同时 Codex 记录了要求新开会话的百次上限提示。正常完成、用户停止和其他错误会跳过。

## 交接内容

插件从本机读取 Magpie 的 `usage.jsonl` 和对应的 Codex 会话记录，在 Codex 数据目录的 `pirten-handoff/<会话编号>/brief.json` 保存原任务、后续要求、最近进度、编辑涉及的路径和末次操作所在行。新会话按提示读取这份文件并核对工作区。长对话会节选，必要时可按原记录位置回查。

这些文件可能包含任务正文和本机路径。新会话会通过当前配置的模型继续处理任务。要停用自动交接，在插件页关闭「自动接续 Codex 会话」即可。
