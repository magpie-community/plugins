# Magpie 费用小票

一个显示在 Magpie 侧边栏中的页面插件。它把网关调用费用排成可自定义的小票，Token 统计作为次级信息展示，并在网关用量记录变化时自动刷新。

## 功能

- 通过 Magpie 的 usage:day 权限读取日、周、月、全部历史数据。
- 支持指定日期和自定义日期区间，统计区间按用户当前时区计算。
- 实时监听 Magpie 的 usage.jsonl 变化，并以 30 秒轮询作为兜底。
- 费用总额作为主信息，Token、调用数、缓存、模型、应用、每日趋势、自定义备注、条码和落款都可以从组件库添加或移除，并能即时改名、上下移动、拖拽排序或使用键盘调整顺序。
- 票面底部提供可调高度的 Code 39 仿条形码。条码数据由当前日期和调用次数生成。
- 支持暖白纸张、纯色、自定义 PNG/JPEG/WebP 图片和透明背景。
- 内置 8 款字体，分为现代无衬线、编辑衬线、打印小票和像素复古四类，覆盖 Instrument Sans、Instrument Serif、IBM Plex Mono、Courier Prime、Space Mono、Press Start 2P、Silkscreen 和 VT323。
- 票面的店面名称、小票标题、周期与时间、费用总额、模块标题、明细正文、明细数值、条码与落款共 8 个区域可以分别指定字体或跟随默认字体。
- 最多上传 12 个自定义 WOFF2、WOFF、TTF、OTF 字体，支持预览、移除与自动回退；字体会保存为插件资源并在预览和导出时加载。
- 支持 PNG、JPEG、WebP 和 SVG 导出。票面以 720 px 固定排版，1×、2×、3×、4× 分别导出 720、1440、2160、2880 px 宽度，所有文字、间距与条码等比例放大。
- 支持将当前渲染的小票 PNG 直接复制到剪贴板。
- 设置面板按导出、内容、字体、外观、模块和模型六类组织，支持键盘切换；窄屏使用精简区间按钮和上下布局，桌面面板悬停在页首且超出视口时独立滚动。
- 相同模型 ID 跨供应商、跨应用合并费用、调用次数与 Token，模型分项只显示模型 ID。
- 在“模块”设置中可从 Magpie 实际用量和 new-api 模型目录下拉选择上游 ID，用可删除标签归并并自动匹配官方价格模型（例如 `deepseek` → `deepseek-flash`）；卡片展示模型说明、标签、当前时段单价和归并后的区间估算。价格表可手动重新读取，且支持改选价格模型。
- 模型目录、供应商目录与价格表通过本地页面服务的会话保护接口读取；按 new-api 的表达式规则估算已知模型费用。按 UTC 时段变化的表达式只能按当前时段估算聚合用量，无法从日汇总还原逐次调用的历史费率。
- 默认小票标题会随日、周、月、全部和自定义区间变化，填写其他标题时保留用户文案。

## 安装

### 从 GitHub 安装

已安装 Magpie 的用户可以直接运行：

~~~bash
magpie plugin add github:ikenxuan/magpie-plugin-receipt
~~~

也可以使用仓库地址：

~~~bash
magpie plugin add https://github.com/ikenxuan/magpie-plugin-receipt.git
~~~

安装后，在 Magpie 侧边栏的插件页面中打开“费用小票”。插件会自己启动页面服务，用户不需要单独启动 Node 服务。

### 从开发分支本地构建

~~~bash
git clone --branch dev https://github.com/ikenxuan/magpie-plugin-receipt.git
cd magpie-plugin-receipt
npm ci
npm run build
magpie plugin add ./dist
~~~

Magpie 安装 `main` 分支上的构建产物。开发分支只保留 TypeScript 源码；本地调试时先构建，再将 `dist` 目录交给 Magpie。

## 开发

使用 `package.json` 中列出的 Node.js 版本范围。

~~~bash
npm ci
npm run typecheck
npm run build
npm test
npm run test:ui
npm run check
npm run verify
~~~

页面与服务源码使用严格 TypeScript。`npm run build` 使用 `tsdown` 分包生成 `dist` 中的 Magpie 安装包；`npm run verify` 执行类型检查、核心和服务测试、隔离浏览器页面测试与构建产物检查。

### 分支与自动发布

- `dev` 是开发源码分支，包含 TypeScript、样式、测试和构建工具。
- 推送 `dev` 后，GitHub Actions 安装锁定依赖并运行 `npm run verify`。
- 验证成功后，工作流把 `dist` 内容发布到 `main` 根目录。`main` 只保留 Magpie 所需的 `package.json`、入口、服务、页面资源、README 和许可证。
- Magpie 的 GitHub 安装命令使用默认分支 `main`。不要直接把开发源码推到 `main`。
- GitHub 仓库 Actions 设置需要允许工作流写入内容；若 `main` 有分支保护规则，需要允许该工作流更新分支。

## 扩展模块

在 `page/extensions.ts` 中注册本地数据源和小票模块。数据源只应读取用户明确配置的本地数据，页面会给每个数据源 10 秒超时，并把异常显示在对应模块中。

~~~ts
export const dataSources = [
  {
    id: "billing",
    async load({ summary, usage, signal }) {
      // 这里可以读取本地数据或调用用户自己的本地服务。
      // signal 用于在页面筛选变化时停止仍未完成的读取。
      return {
        invoices: summary.calls ? 1 : 0,
        balance: 12.5,
        sourceDate: usage.date,
        signalWasProvided: Boolean(signal),
      };
    },
  },
];

export const receiptModules = [
  {
    id: "invoices",
    label: "账单份数",
    source: "billing",
    field: "invoices",
    valueLabel: "发票数量",
    format: "number",
    enabled: true,
  },
  {
    id: "balance",
    label: "账户余额",
    source: "billing",
    field: "balance",
    valueLabel: "当前余额",
    format: "money",
    enabled: false,
  },
];
~~~

field 支持点号路径，例如 account.balance。format 可以是 text、number、tokens 或 money。保存过的模块顺序和启用状态会保留，新版本重新加入的内置模块也会自动出现。

扩展修改后运行：

~~~bash
npm run build
~~~

## 页面服务和数据存储

插件的 PageService 在 index.mjs 中启动本地服务。服务读取 Magpie 配置目录中的 usage.jsonl，并将上传的字体与背景放入该目录下的 magpie-plugin-receipt/fonts 和 magpie-plugin-receipt/backgrounds。资源以内容哈希命名，设置只保存资源 ID，不会把字体或图片的 Base64 内容写入 Magpie 的页面选项。旧版本保存的单个自定义字体会在首次读取设置时迁移到资源目录。

服务接口使用页面会话令牌保护。字体、背景和导出的文件会校验扩展名与文件签名，导出文件写入当前用户的 Downloads 目录。页面服务只接受本机回环请求或 Magpie 页面允许的 Origin。

## 导出说明

- PNG 保留透明背景。
- WebP 保留透明背景，浏览器不支持 WebP 编码时会在页面状态中提示失败。
- JPEG 会自动用白色或当前纸张颜色填充透明区域。
- 所有格式均以同一份 720 px 排版导出，手机与桌面保持相同构图。2× 的宽度为 1440 px，高度为 1× 的两倍。SVG 嵌入内置字体与已上传的字体数据，使用 foreignObject，适合在现代浏览器中打开。
- 位图导出上限为每边 16384 px、总计 4000 万像素。长票据超出限制时，可降低倍率、减少模块或选择 SVG。

## 目录

~~~text
index.ts                  Magpie PageService 源码入口
server.ts                 页面服务、资源上传和导出接口
page/index.html           页面跳转入口
page/app.html             小票页面结构和侧边栏设置
page/app.tsx              React 页面交互、Magpie 读取和导出逻辑
page/core.ts              日期、汇总、模块和条形码逻辑
page/extensions.ts        可插拔数据源和模块入口
page/style.css            小票和控制栏视觉样式
page/fonts/               随插件分发的字体及许可证
page/workspace.tsx        HeroUI 设置控制面板
tests/                    核心逻辑和页面服务测试
scripts/build.ts          tsdown 页面与服务构建脚本
scripts/check.ts          发行文件检查
~~~

`dist/` 是本地构建输出；GitHub Actions 会把其内容同步到发布用的 `main` 分支。开发工作从 `dev` 分支开始。

## 许可

本项目使用 MIT License。随插件分发的 Instrument Serif、Instrument Sans、IBM Plex Mono、Courier Prime、Space Mono、Press Start 2P、Silkscreen 和 VT323 字体保留各自的 OFL 许可证，许可证文件位于对应的 page/fonts/* 目录。
