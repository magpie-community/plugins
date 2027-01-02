# Magpie Fingerprint

[English](README.md) · [Magpie](https://github.com/yetone/magpie) · [lm-detector](https://github.com/Ikaleio/lm-detector)

在 Magpie 内检查疑似模型替换：比较不同渠道的同名模型，或在服务变化后重新采样。复用已有登录与网关配置，基于 `lmfpd-sdk` 的数字指纹展示参考库中的相近候选，为核查保留证据。候选排名不能单独证明模型身份。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/preview.png" alt="使用示例数据的检测界面">
</picture>

- 每批最多运行 24 个检测目标，共用三个挑战，可比较不同模型和账号。
- 实时显示采样数量与状态，支持取消、总超时和并发设置。
- 保存实际路由、原始回答、推理参数与参考库版本。
- 高级设置提供 Codex CLI、OpenCode、Cline、Roo Code 的可编辑请求头预设，也支持手动填写；额外头需在 Magpie 供应商中配置 `passHeaders`。
- 展示候选排名、模型家族和部分样本等状态。
- 跟随 Magpie 的语言、主题和壁纸，支持本地服务重启后自动恢复。
- 本地历史、JSON 导出与复制；紧凑列表、键盘切换与窄屏布局。

## 安装

在 Magpie 的 **Plugins → Discover** 中安装 **Fingerprint**，也可执行：

```sh
magpie plugin add @magpie-community/page-fingerprint
```

需要支持 `page.service` 的当前 Magpie 版本和 Bun 1.4.2+。启用后，从侧栏「模型指纹」或 provider 菜单「检测指纹」进入。点击开始会为每个检测目标发送三条采样请求，消耗对应通道的额度。

检测历史最多保存 200 批。在「检测历史」中点「导出全部」可复制 JSON 数组，独立浏览器还可下载文件。导出内容可能包含账号信息和原始回答，请妥善保管。导出后记录仍会保留，删除单条记录或确认「清空历史」即可腾出空间。

## 开发

在 `packages/fingerprint/` 中运行以下命令。源码、测试和可安装的 `dist/` 均纳入版本控制；MIT SDK 0.2.0 固定在 `vendor/lmfpd-sdk/`。安装插件及运行离线测试无需下载包，仅重建 UI、执行类型检查需要开发依赖。直接构建依赖在 `package.json` 中固定为精确版本，`bun.lock` 锁定完整依赖树并使用 `registry.npmjs.org`，构建使用 Bun 1.4.4；源码更新后重建并提交 `dist/`，不依赖安装或打包时执行脚本。

独立项目及发布记录见 [KaranocaVe/magpie-fingerprint](https://github.com/KaranocaVe/magpie-fingerprint)。

```sh
bun run rebuild
bun start
```

`rebuild` 在隔离副本中使用 `--frozen-lockfile --ignore-scripts` 安装，完成类型检查、构建和测试，再复制 `dist/` 回来并清理临时目录，避免 Bun 使用父级 monorepo 的 workspace 配置。

## 服务和参考库

社区版默认端口为 `3488`，Magpie 网关默认为 `http://127.0.0.1:3425`。如果 Windows 阻止了启动脚本加载，页面会在 6 秒后尝试默认端口。自定义端口用户可在浏览器中打开 `http://127.0.0.1:<端口>/`。

社区版默认关闭 `autoCheckBank`，打开或刷新页面不会访问参考库站点。设为 `true` 可开启后台检查。点击「检查更新」可立即检查。已有缓存时，旁边的下载图标可重新下载同一版本。开始检测时，如果没有可用快照或上次检查已满 24 小时，插件也会先检查更新。更新失败时继续使用已有快照。

每个样本最多接收 32 MiB 原始回复（包括流式返回的推理内容），可用 `maxSampleBytes` 选项调整，范围为 1 MiB 至 1 GiB。超时按检测目标单独计算，从该目标开始检测时算起，排队时间不计入。开启「要求 3 条样本均完整」时，三个样本全部完成才会评分；关闭后，会用可用的样本评分。

主源为 `https://lm.ikale.io/data/`，备用源为 `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`。这些站点会看到客户端 IP，检查和下载请求均不携带提供商凭证、模型标识、提示词或回答。仅主动开始任务才会通过网关发送采样提示。网关认证、`magpie web`、环境变量和离线数据源见 [integration.md](integration.md)。

## 范围与限制

首版实现数字指纹，分词器探测留待后续。每批任务保留其已加载的数据快照并记录 `builtAt`；远程参考库没有固定发布版本，也没有本地预置的哈希校验，备用源使用 `@latest`。概率只在参考库候选中分配，不能当成模型身份的证明。Magpie 的 middleware 和协议适配仍会生效；检测到实际 provider/model 变化时，该目标停止评分。

需要比较账号时，先选模型，再逐个勾选账号或点击「全选账号」。选择区只显示有至少两个可用账号的提供商。每个模型会在其提供商下的每个已选账号上各检测一次。未选账号的提供商仍使用 Magpie 默认路由。只选择同一提供商的模型且未勾选账号时，也可在「高级设置」手动填写账号 ID 或名称。

`bun start --demo` 提供独立的示例模式，不调用真实模型。任务被宿主重启打断后会标为「已中断」，保留已收到的回答。

采用 MIT 许可证。第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
