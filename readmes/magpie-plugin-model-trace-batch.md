# gpt 降智指纹批检

仅检测 Magpie 已有官方 ChatGPT 订阅账号的 GPT 模型输出指纹。每组请求固定账号和模型，在本机核对网关路由后，用 ModelTrace 指纹库进行比对。

## 安装与使用

1. 运行 `magpie plugin add npm:magpie-plugin-model-trace-batch`，再打开「插件 → gpt 降智指纹批检」。也可从 GitHub 安装，运行 `magpie plugin add github:dwy124610/model-trace-batch`。本次发布在 Magpie 0.1.6012 验证。
2. 选择官方 ChatGPT 订阅账号及模型，再点「开始检测」。首次打开时选中当前账号，之后添加的账号需自行勾选。已停用账号也可复测。页面显示预估请求量和检测进度。每个账号同时检查一个模型，跨账号的首轮请求至少间隔 15 秒，并发上限可设为 1 至 6。每个账号与模型首测发 3 条挑战，疑似差异可能再发 3 条。
3. 在最近 10 个批次中查看结果。选中「待复核」项目并点「二次校验」可开启新批次。对「建议屏蔽」项目，确认对应账号后才能停用。停用会让该账号的所有模型暂停参与路由。「已屏蔽账号」提供恢复入口。

额度已用完的账号会显示为不可选，并从手动检测、定时巡检、停用账号复检和二次校验中排除。额度接口暂时不可用时，页面会标记状态未获取，保留账号列表供用户决定是否继续。

定时巡检默认关闭。选好账号与模型、填写北京时间的数字五字段 Cron 并点击「保存巡检设置」后才会运行。巡检范围固定为保存时选中的账号，新增账号须勾选并重新保存。留空保存即可关闭。Magpie 恢复运行后补最近一个漏跑时段。升级时，旧版未保存明确账号名单的定时巡检会暂停，需重新选择并保存。

每轮定时巡检的报告在「检测结果」中随批次打开，列出与上一轮相比已恢复、新增降智和持续降智的账号与模型。「结果」筛选使用表格上的标签，报告保留各项的检测原因。

## 从源码部署到本机 Mac

打开 Magpie，在仓库根目录运行：

```sh
python3 scripts/install-local-plugin.py
python3 scripts/install-local-plugin.py --verify
```

第一条命令打包并更新本机插件，原注册迁入 `~/.local/share/magpie-plugin-releases/magpie-plugin-model-trace-batch/current`，沿用原有选项和巡检记录。它会检查加载的页面和接口，在原生侧栏打开两次并处理「重试」，部署失败时恢复原入口。第二条命令适合页面报错时复检现有安装。运行脚本的终端需要 macOS 辅助功能权限，更新前请结束正在跑的批次。

## 账号启停权限

检测使用已运行的本机 Magpie 网关。启停需要一个在 Magpie 中授予「管理 Magpie · 仅本机」权限的网关键。将它存入 Magpie 配置目录下 `model-trace-batch/admin-key`（当前用户拥有，权限 `0600`），也可由启动服务的环境提供 `MAGPIE_MODEL_TRACE_ADMIN_KEY`。重新启动插件宿主后生效。支持订阅账号的原生状态回读；旧版已屏蔽账号仍可恢复。

## 本机数据

插件会通过每个选中的 ChatGPT 订阅发送额外请求，消耗订阅额度。重复的人工测试流量可能使账号被标记、限制或停用。插件数据保存在 Magpie 配置目录的 `model-trace-batch` 私有目录，包含最近 30 天的批次、脱敏标识和评分，以及可恢复的屏蔽记录。桌面页从当前账号目录匹配完整登录账号。供应商凭证仍由 Magpie 持有。请求和回答正文在打分后释放。

指纹结果表示与参考样本的相似度。不同推理设置和网关处理可能影响判定，`gpt-6.1-sol` 与 `gpt-6-astra` 之间的差异会进入待复核。参考库固定随包交付，具体来源与校验和值见 [provenance.json](vendor/provenance.json)。沿用 [ModelTrace 的 MIT 授权](vendor/LICENSE.ModelTrace)。

## Magpie Mobile 自用桥接

自用版管家通过本机只读授权读取巡检报告。卡片可以打开对应批次，系统提醒使用管家和手机已有的通知设置。

桌面独立安装默认关闭桥接。使用 Magpie Mobile 自用版时，在本插件选项设为 `mobileBridge: true` 并重启宿主，或运行 `python3 scripts/install-local-plugin.py --enable-mobile-bridge`。已配对手机可选择账号和模型、开始或停止检测、二次校验、保存巡检设置以及确认「一键启用」。一键启用只启用选中的非降智账号。停用需要本机管理网关键，并由用户逐个确认。开启桥接后，本插件在私有目录生成回环接口授权。移动端操控使用 `mobile-v1.json`，管家读取报告使用独立的 `reports-v1.json`。已由插件管理的停用账号经复检验证恢复后可重新启用。

## 开发

`bun test` 包含参考库校验、路由证明、并发批次、定时补跑和本机接口权限检查。将 `MODEL_TRACE_MAGPIE_TEST_BIN` 指向 Magpie 可执行文件后，`bun test/native-smoke.mjs` 可用隔离宿主验证网关定向命中、停用和恢复，以及插件排除非 ChatGPT 账号。本机页面使用 `POST /v1/page`，其中 `inspection` 读取或保存 Cron、模型与账号选择，`rerun` 使用 `runId` 和 `rowIds` 生成复核批次。配对桥接使用独立授权的 `POST /v1/mobile`。手动检测、复核和定时巡检仅针对官方 ChatGPT 订阅；`preview` 和 `start` 指定其他供应商时返回 `invalid_selection`。旧历史仍可读取，旧屏蔽记录仍可恢复。社区版的旧摘要接口返回 `available: false`。
