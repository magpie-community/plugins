![](./docs/cover.png)

一个 magpie 插件，用来把你配好的各家模型按 [modeldial.com](https://modeldial.com) 的实测榜单排个序，顺手直接在里面开关启用。

供应商一多，模型列表长得看不过来，光看名字也很难记住谁强谁弱、价格差多少。装上它之后，magpie 侧边栏会多出一页榜单，只列你网关里实际有的模型，省得切出去翻排行榜再回来一个个找。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="编程榜界面：按综合分排列网关里的模型，支持展开档位对比并在下方直接开关供应商" src="docs/screenshot-light.png">
</picture>

## 安装

打开 magpie 左侧导航栏的 **插件 → 发现**，右上角搜 `modeldial`，找到作者为 `mokeyjay` 的 **Modeldial** 点安装就行。装完后侧边栏的「插件」分组里会出现入口。

卸载在 **插件 → 已安装 → 移除**，之前通过开关改过的模型启用状态不会被还原。

## 能做什么

- 切换编程、自主执行、文本、抗幻觉四个榜单，各自按对应的评测维度展示分数，鼠标悬停表头可以看具体含义。
- 测过多个推理档位（比如 high / medium / low）的模型可以直接展开，逐档对比分数、评测用时和费用。
- 同一个模型下的不同供应商归在一起，点开关立刻生效，效果和去 magpie 原生列表里勾选一样。
- 支持按模型名或供应商搜索、只看已启用模型，免费模型会带绿色标记。
- 点模型 ID 旁的图标可以直接复制，点模型名会跳到它在 modeldial.com 的详情页。

<img alt="文本榜界面：展示理解与写作相关的八个评测维度" src="docs/screenshot-writing.png">

<sub>截图里的供应商是演示数据，榜单分数取自 2026-12-31 的 modeldial.com。</sub>

## 使用说明

- 表格里的用时、费用和速度都是 modeldial 评测时的数据，不是对你自己供应商的实测。
- 模型按名称匹配榜单，版本号、型号和快照日期都要对得上；没写日期的按该型号最新一版算。当前榜单没收录的模型不会列出来，表格底部会注明未收录的数量。
- 网关没启动时也能看分，只是不能切开关；如果开了开关但在 magpie 里还是看不到，多半是路由分组或订阅规则限制了，页面上会给提示。
- 本地服务默认占 `3477` 端口，冲突的话可以在插件选项里改 `port`。

## 数据与隐私

评分数据来自 [ModelDial](https://modeldial.com)（CC BY 4.0），由插件在本地拉取并缓存 10 分钟。整个插件只在本地跑，不读也不存任何 API key，具体安全边界见 [SECURITY.md](SECURITY.md)。

更新记录见 [CHANGELOG.md](CHANGELOG.md)，想一起改的话先看 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

代码采用 [MIT](LICENSE) 协议。Modeldial 的 wordmark、图标等品牌图形版权归权利人所有，不在 MIT 范围内。
