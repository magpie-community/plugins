# 模型测活

在喜鹊侧栏批量测试同一个模型。支持已启用和已停用的自定义 API 供应商，适用于 Windows x64。内置测活程序基于 [Magpie v0.1.7938](https://github.com/yetone/magpie/tree/v0.1.7938) 的供应商测试代码构建。

## 从 GitHub 安装和更新

点 [在喜鹊中打开模型测活](https://usemagpie.ai/p/github/xinxinxiaoxin/magpie-model-check)，在插件详情页安装。也可以在喜鹊的「插件」页输入 `github:xinxinxiaoxin/magpie-model-check`，或在 PowerShell 里运行下面的命令。

```powershell
magpie plugin add github:xinxinxiaoxin/magpie-model-check
```

安装时会提示包内含 Windows 程序。`bin/model-check.exe` 在本机执行喜鹊的模型测试。安装后从侧栏进入「模型测活」。后续在「插件」页找到「模型测活」，点击「检查更新」，有新版本时点击「更新」。用上面的 GitHub 地址安装会跟随仓库默认分支。

## 使用

1. 默认测试 `gpt-6.3-astra`，也可以从列表选择或输入其他模型 ID。默认每家等 60 秒，支持 5 到 180 秒，默认逐家测试，最多 3 家同时测试。
2. 点「已停用」或「已启用」，也可以搜索供应商名称或 ID。默认只显示本地配置或缓存中收录了该模型的供应商。想试列表之外的模型，取消勾选「仅显示已收录该模型的供应商」。
3. 勾选供应商或用表头全选，核对「一键测活」上的家数后点击。筛选隐藏的行会跳过。批量测试记住实际提交的选择、模型和等待设置。行末「测活」可以单独复测一家，保留上次的批量选择。
4. 按可用、失败或超时筛选结果。「停止测活」会取消正在执行和排队的测试。已发给供应商的请求可能计费。

## 测试方式

采用喜鹊「以 Codex 身份测试」的模型测试流程，按供应商的协议、模型映射、密钥限制、代理和流式设置发送请求。通常优先 Responses，其次 Chat Completions。实际协议以结果行显示为准。仅支持其他协议的供应商会显示跳过原因。订阅登录和其他插件提供的账号不在此列表中。

打开页面或点「刷新」只读取本机的供应商及模型列表。测活保留供应商的启停设置，超时只对本插件的测试生效。页面显示耗时、状态码和简短原因。偏好保存在喜鹊配置目录的 `model-check/preferences.json`。

## 重新构建

安装包已包含 `bin/model-check.exe`。需要重新编译时，准备完整的 Magpie v0.1.7938 源码和其要求的 Go 工具链，在插件目录运行 `./probe/build.ps1 -Source <源码目录>`。脚本通过 Go overlay 编入测试入口和等待时间设置。Magpie 的许可见 [MAGPIE-LICENSE.txt](bin/MAGPIE-LICENSE.txt)。
