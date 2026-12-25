# Modeldial

**在 magpie 里给每个模型一个分数。** 把你所有供应商的模型，按 [modeldial.com](https://modeldial.com) 的实测榜单排名，看中哪个直接启用。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="编程榜：模型按综合分排名，列出各项评分、用时、费用与速度，展开可比较各档位，下方是各供应商的启用开关" src="docs/screenshot-light.png">
</picture>

## 安装

1. 在 magpie 左侧导航栏打开 **插件 → 发现**；
2. 在右上角搜索 `modeldial`；
3. 找到作者为 mokeyjay 的 **Modeldial**，点 **安装**。

装好后，侧边栏的「插件」分组里会出现 Modeldial，点开即可使用。

## 功能

- **四个榜单**：编程、自主执行、文本、抗幻觉，各有自己的评分维度；表头悬停可看含义。
- **多档位对比**：测过多个推理档位的模型可以展开，逐项比较分数、用时与费用。
- **直接开关**：同一模型的各个供应商列在一起，点开关立即生效，与在 magpie 里勾选一样。
- **快速查找**：按模型或供应商搜索，或只看已启用的；免费模型有绿色标记。
- **复制与详情**：一键复制可直接使用的模型 ID；点模型名打开它的 modeldial 详情页。

<img alt="文本榜：同一张表换成理解与写作的八个维度" src="docs/screenshot-writing.png">

<sub>截图中的供应商为演示数据，评分取自 2026-12-25 的 modeldial.com 榜单。</sub>

## 说明

- 用时、费用与速度是 modeldial 评测时的数字，不是对你的供应商测速或计费。
- 模型按名称与榜单对应，版本号、型号词和写明的快照日期都须一致；没写日期的按最新发布的一版算。当前榜单没有收录的模型不列出，表格底部会注明数量。
- 网关未运行时仍可查看评分，但不能开关模型。
- 开关后若模型仍不可见，通常是路由分组或订阅等设置所限，页面会提示。
- 服务默认使用本机端口 `3477`，被占用时可用插件选项 `port` 更换。
- 卸载：**插件 → 已安装 → 移除**。通过开关改过的模型选择会保留。

## 数据与安全

评分数据来自 [ModelDial](https://modeldial.com)（CC BY 4.0），由本机服务读取并缓存十分钟。插件只在本机运行，不读取、不存储任何 API key。详见 [SECURITY.md](SECURITY.md)。

## 参与开发

见 [CONTRIBUTING.md](CONTRIBUTING.md)，版本变化见 [CHANGELOG.md](CHANGELOG.md)。

## License

代码以 [MIT](LICENSE) 协议发布。Modeldial 的 wordmark、图标等品牌图形版权归其权利人所有，不在 MIT 协议范围内。
