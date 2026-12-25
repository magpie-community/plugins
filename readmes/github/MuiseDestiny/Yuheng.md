<p align="center">
  <img src="page/icon.png" alt="" width="88">
</p>

# 玉衡 · Yuheng

在 [Magpie](https://usemagpie.ai/) 里并排测试不同模型，或比较同一模型在不同供应商、账号下的表现。可以查看回答、绘图、耗时和用量，按时间回看每次测试。

![糖果测试界面，使用模拟数据展示两组测试结果](docs/compare.png)

## 安装

在 Magpie 的「插件 → 发现」页面底部粘贴下面的仓库标识，点击「安装」。仓库需要可公开访问。也可以在有仓库访问权限的电脑上克隆仓库，直接选择仓库根目录安装。

```text
github:MuiseDestiny/Yuheng
```

已从本机文件夹安装过玉衡的用户，请勿同时启用两个副本。插件沿用 `magpie-apicheck` 标识，两个副本会使用同一个本地服务端口和记录目录。

打开「玉衡」，从左侧勾选目标，再选择测试。漏斗按钮可以按供应商、模型和账号状态筛选。过滤列表不会取消勾选，开始前请查看「已选」中的所有目标。

## 四种测试

| 测试 | 用途 | 如何看结果 |
| --- | --- | --- |
| 鹈鹕测试 | 用同一提示词生成 SVG | 放大、查看源码，或选两张图并排比较 |
| 糖果测试 | 比较同一道推理题的回答 | 查看原文、首字延迟、输出速率和 Token 用量 |
| 接口体检 | 检查所选目标的接口行为 | 查看各检查项、扣分原因和返回证据 |
| 指纹测试 | 每个目标同时采样三次，与本机参考库比对 | 展开候选排名和有效样本数 |

绘图和推理题支持自定义提示词。糖果题的自动判定只适用于默认题目。指纹排名受参考库覆盖范围和采样质量影响，无法证明模型身份。

## 数据和费用

- 使用 Magpie 已配置的模型和账号。测试通过本机网关发送给所选模型服务，可能消耗额度或产生费用。接口体检会发起多次请求。指纹测试同时向所有选中的目标发送请求，选中 3 个目标时会并行发起 9 次采样。
- 插件页面由本机服务提供，监听 `127.0.0.1:4397`。选择指定账号不会更改它在 Magpie 中的启停状态。
- 设置、回答、API 返回的思考摘要和历史记录保存在 `~/.config/magpie-apicheck/`。导出的报告写入下载目录，分享前请检查其中的内容。
- 服务短暂断开时会重试保存。已中断的模型请求不会自动重发。

## 开发与验证

仓库根目录就是安装目录。`index.mjs` 和 `ui/app.js` 已构建，安装插件无需执行构建脚本。源码及模拟测试位于 [source](source/)，样式和静态页面位于 [ui](ui/) 和 [page](page/)。

在仓库根目录使用 Node.js 22 或更高版本运行以下命令。

```sh
npm --prefix source ci
npm --prefix source test
npm --prefix source run build
```

可选的界面测试需要 Playwright 和 Chromium，运行时测试需要 Bun。两项测试均使用隔离的模拟网关。

```sh
node source/magpie/smoke.mjs /path/to/playwright/index.mjs
bun source/magpie/runtime-smoke.mjs
```

第三方组件的许可和署名见 [licenses](licenses/) 与 [provider-marks](provider-marks/)。指纹比对使用 [lmfpd-sdk](licenses/lmfpd-sdk/NOTICE.md) 和 [本地参考库](references/unified_bank.json)。
