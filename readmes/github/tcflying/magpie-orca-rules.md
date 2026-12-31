# Magpie Orca Rules

让本机的 Orca Bot 共用一份指令。模型仍由 Magpie 内置的 Orca 管理。插件不提供模型，也不需要密钥。

## 安装与使用

需要支持 `magpie.agent` 和 Bun 主入口的 Magpie，以及把机器人放在 `~/.orca/bots/<目录>/` 的 Orca。用 Magpie 0.1.8045 在 Windows 上测试过。自定义数据目录、远程机器人和没有 `bot.json` 的旧目录不在处理范围内。每台电脑分别安装。

```sh
magpie plugin add github:tcflying/magpie-orca-rules#v0.1.0
```

1. 启动 Magpie 并保持运行。打开 **资源库 → 指令**，勾选 **Orca Bot 公共指令**（`orca-rules`）。保留其他 Agent 原来的勾选。
2. 在该 Agent 的**专属附加指令**里写入供本机所有 Bot 共用的文字，保存。不要为此替换全局共享文本。留空即无 Bot 专属规则。也可以使用 `magpie library instructions extra orca-rules --file <文件路径>` 写入。
3. 等待约 5 秒，在 Bot 文件中检查 `SOUL.md` 末尾的 `magpie-orca-rules` 区块，然后打开新聊天。新建 Bot 也会加入；创建时自动启动的第一次请求可能早于同步，已有聊天的历史不会被抹去。

资源库会把组合后的指令写入 `~/.magpie-orca-rules/instructions.md`。插件只取其中与本地资源库 `library/instructions/orca-rules.md` 相符的专属文字。不会转发共享文本或记忆摘要。如果整段专属文字与某份非空共享指令相同或一方包含另一方，插件保守地撤下专属区块。已在同一 SOUL 中出现的完整文字也不再追加。部分重合、改写、其他 Agent 自己的附加指令或其他上下文来源仍可能重复。不要在多处重复写同一规则。

作用范围是 Bot 的 SOUL。没有为普通工作区、下层 Agent 或派发的 Worker 写入文件。Worker 是否看见文字取决于 Orca 和派发内容，需要 Worker 遵守时请在任务中明确传达。

## 关闭、卸载与恢复

- 在资源库取消勾选，等约 5 秒确认区块消失。重新勾选即可恢复。要清空专属文本，可先执行 `magpie library instructions extra orca-rules none`。
- 卸载前先取消勾选并检查 SOUL，再从插件页停用或移除。宿主正常退出时也会核对开关。异常退出、宿主未运行或关闭时序不同可能留下旧区块。
- 若有残留，先停用插件，在本仓库对应版本的根目录运行 `node index.js --remove`。`node index.js --sync` 可手动同步，`node index.js --watch` 可前台持续同步，Ctrl+C 停止。手动运行需要 Node.js 22 或更新版本。插件本身使用 Magpie 自带的 Bun。
- 每次改写前将原文保存在 `~/.magpie-orca-rules/backups/<机器人目录>/<内容摘要>.md`。可按内容和时间核对，停用后手工合并需要恢复的文字。备份可能包含私人内容，请留在本机。卸载不会删除备份。

## 文件安全与限制

只处理已有的 UTF-8 `SOUL.md`，保留 BOM、原文和区块外的改动。不要编辑标记区块，发现重复标记、内容校验不符、链接、非 UTF-8 或超过 1 MiB 的文件时跳过。可对照备份手工修复标记后再同步。同步时用独占锁，提交前复查内容和文件状态，再在同目录原子替换。外部程序不共享锁，复查和替换之间仍有极短的竞争窗口。不要同时编辑同一个文件。若异常退出后一直报 `EEXIST`，在确认没有同步进程运行后可清理 `~/.magpie-orca-rules/sync.lock`。

插件需要直接访问本机 Magpie 默认配置目录 `~/.config/magpie`、专用目录及 Bot 目录。为避免链接越界，重定向到符号链接或目录联接的配置不支持。同步错误显示在 Magpie 插件日志。插件不发起网络请求。

## 开发

运行 `node --test`。本仓库是独立的第三方插件，未经 Magpie 官方审核。
