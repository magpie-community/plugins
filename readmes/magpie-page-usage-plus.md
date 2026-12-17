# 用量速览Pro

多渠道、多账号、多模型统一可视化看板，Token 花在哪、工具用了多少、费用多少、额度还剩多少，一目了然

![用量预览，展示 30 天用量、模型明细、调用趋势、用量占比、工具用量和年度 Token 热力图](docs/screenshots/usage-overview.png)

![渠道余额，展示订阅剩余比例与重置时间、API Key 原币余额、Tavily 积分和缺少读数的原因](docs/screenshots/channel-balances.png)

[用量预览截图](https://github.com/caigg188/magpie-page-usage-plus/blob/main/docs/screenshots/usage-overview.png) · [渠道余额截图](https://github.com/caigg188/magpie-page-usage-plus/blob/main/docs/screenshots/channel-balances.png)（均使用示例数据）

## 核心功能

- **用量预览**覆盖今天、近 7 天和近 30 天。查看调用和 Token 的趋势与环比，以及费用、耗时和输出速度。明细可按模型、Agent、供应商、账号、搜索、生图和 MCP 查看。
- **用量占比**默认按 Token 排序，可切换为请求次数。环图合并不同供应商的同名模型。模型、Agent、供应商和账号明细在所选指标下方显示区间占比，搜索与生图分别按各自的总调用次数计算。
- **生图明细**展示成功率、平均耗时、分布和趋势。悬停分段条或图例可查看渠道用了哪些模型，切换到模型后可反查各渠道的调用次数。
- **年度 Token 热力图**按天显示输入、输出和缓存用量。可切换年份与色阶，也可以将缓存计入日汇总。
- **渠道余额**按供应商归组，显示订阅和套餐的剩余比例与重置时间、支持查询的 API Key 原币余额，以及 Tavily 积分。可点开账号查看近 7 天或 30 天的历史趋势。缺少读数的项目集中列出原因。

界面随 Magpie 切换浅色和深色主题。打开页面时先加载当前用量汇总，历史与分类明细按需读取。

## 安装

需要 Magpie 0.1.3400 或更新版本。

```sh
magpie plugin add npm:magpie-page-usage-plus
```

安装后，从 Magpie 左侧栏的 **插件 → 用量速览Pro** 打开。英文界面的入口名称为 **magpie-page-usage-plus**。入口尚未出现时，可关闭再打开该插件，或重载窗口。 [Magpie 插件文档](https://usemagpie.ai/docs/plugins)

## 指标口径

- **Token**默认是输入与输出之和，缓存读取单列。年度热力图打开「计入缓存」后，合计和色阶会纳入缓存读写。
- **费用**采用 Magpie 定价，只累计已定价调用，并遵循 Magpie 的币种设置。渠道余额保留供应商返回的币种或积分单位。
- **额度趋势**使用 Magpie 保留的历史读数。缺读区间用虚线连接，额度重置或切换周期用菱形标记。每日消耗按日内快照的下降量估算，实际扣费以供应商账单为准。

## 数据与权限

- **用量、费用和年度统计**读取本机 Magpie 网关的汇总。年度统计可纳入 Magpie 已获授权的本机会话，并沿用 Magpie 的去重规则。
- **计时和生图**来自本机用量账本。**搜索渠道和 Key 清单**来自本机 Magpie 配置，页面展示脱敏后的 Key。
- **订阅和 API Key 额度**读取 Magpie 已保存的额度快照。旧版 Magpie 若缺少账号清单接口，余额页会显示已有读数。Tavily 额度由本地服务使用对应 Key 向 Tavily 官方接口查询。
- 插件服务监听 `127.0.0.1`，年度用量与余额接口需要插件页面的读取令牌。

页面可见时，每分钟刷新当前用量或余额。渠道余额刷新会重读 Magpie 的额度快照。需要向供应商更新读数时，可先在 Magpie 的额度界面刷新。导入历史会话后，可将热力图滚入视野并点击插件右上角的「刷新」，重新读取所选年份。

## 设置

在 Magpie 的插件选项中可调整以下字段。

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `port` | `3546` | 插件的本地服务端口。端口占用时可换成其他空闲端口。 |
| `annualCacheDir` | 空字符串 | 年度日汇总的缓存目录。默认使用 `$XDG_CACHE_HOME/magpie-page-usage-plus`，未设置时使用 `~/.cache/magpie-page-usage-plus`。自定义路径须为绝对路径，父目录须已存在。 |

从 0.1.9 起，默认端口改为 `3546`，避开 Agent Console 使用的 `3486`。已手动设置的端口继续生效。如果两个插件都指定了 `3486`，请将其中一个改为空闲端口。

## 开发

- 在仓库根目录运行 `magpie plugin add "$PWD"`，可在 Magpie 中加载本地版本。
- 运行 `npm start` 启动本地服务，可直接在浏览器查看界面。 [用量预览](http://127.0.0.1:3546/?lang=zh&theme=light)
- 运行 `npm test` 检查数据聚合和界面逻辑。

[早期设计记录](DESIGN.md) · [维护者发版指南](docs/releasing.md)

## 许可与致谢

本项目采用 MIT 许可。部分主题样式与数字格式化沿用 Magpie 社区的用量速览插件。 [LICENSE](LICENSE) · [NOTICE](NOTICE) · [@magpie-community/page-usage](https://github.com/magpie-community/plugins/tree/main/packages/usage)
