# Magpie 费用小票

将网关费用、Token 用量和调用趋势排成可自定义的小票。作为 Magpie 侧边栏插件使用时，账单随网关记录自动刷新；也可以独立运行 Web 应用，使用示例数据或导入 `usage:day` JSON，不需要启动 Magpie。

## 功能

- 通过 Magpie 的 `usage:day` 权限读取今日、近 7 日、近 30 日或全部历史数据，也可按当前时区指定日期和区间。
- 趋势图按区间长度选择日、周、月、季度或年，显示所选区间的起止时间。长区间只减少横轴标签，不截去早期用量。
- 插件监听 `usage.jsonl` 变化，并以 30 秒轮询作为兜底。
- 费用总额、Token、调用数、缓存、模型、应用、趋势、备注、条码和落款都能从组件库添加或移除，支持改名、拖拽和键盘排序。
- 在“内容”中选择 Token 的分组数字、紧凑单位或完整单位格式，按原值、千、百万、十亿换算，或自动选择单位。
- 票面底部提供可调高度的 Code 39 仿条形码。条码数据由当前日期和调用次数生成。
- 支持暖白纸张、纯色、自定义 PNG/JPEG/WebP 图片和透明背景。
- 内置 8 款字体，分为现代无衬线、编辑衬线、打印小票和像素复古四类，覆盖 Instrument Sans、Instrument Serif、IBM Plex Mono、Courier Prime、Space Mono、Press Start 2P、Silkscreen 和 VT323。
- 票面的店面名称、小票标题、周期与时间、费用总额、模块标题、明细正文、明细数值、条码与落款共 8 个区域可以分别指定字体或跟随默认字体。
- 最多上传 12 个自定义 WOFF2、WOFF、TTF、OTF 字体，支持预览、移除与自动回退；字体会保存为插件资源并在预览和导出时加载。
- 支持 PNG、JPEG、WebP 和 SVG 导出。票面以 720 px 固定排版，1×、2×、3×、4× 分别导出 720、1440、2160、2880 px 宽度，所有文字、间距与条码等比例放大。
- 点击「复制渲染图片」可直接粘贴 PNG。新版 Magpie 优先使用官方 `image.copy` bridge；独立 Web、旧版 bridge 或局域网 HTTP 下回退到剪贴板 API 与浏览器图片文档复制功能（建议 Chrome 或 Edge）。浏览器不允许自动复制时，可在弹出的原图上右键或长按选择「复制图片」。
- 设置面板分为概览、模型、内容、外观、模块和导出，支持键盘切换。GSAP 让前后两页同时横向滑动；系统开启“减少动态效果”时直接切换。
- 窄屏使用上下布局，桌面面板固定在页首，超出视口时可独立滚动。默认隐藏滚动条，避免切换标签页时内容宽度跳变。
- 相同模型 ID 跨供应商、跨应用合并费用、调用次数与 Token，模型分项只显示模型 ID。
- 默认小票标题会随日、周、月、全部和自定义区间变化，填写其他标题时保留用户文案。

## 归并上游模型并估算费用

1. 在“模型 → 新建模型归并”中，从“上游供应商”或“模型接口”分组选择模型 ID。选中的 ID 会显示为标签，可逐个移除。
2. 例如，将多个供应商的 DeepSeek ID 归为 `deepseek`，自动匹配 `deepseek-flash`。核对模型资料、单价和区间估算，也可在“计价方式”中按供应商选择官方模型或保留上游原始费用。
3. 点击“添加归并规则”，小票会合并对应的调用量、Token 和费用。修改时，在“已保存的模型归并”中展开对应规则即可就地编辑、保存或删除，支持同时展开多条规则独立编辑。

“选择模型 ID”和“计价方式”均采用分组虚拟列表，显示图标和说明，可按模型 ID、供应商或说明搜索。图标未能精确匹配时会尝试模糊匹配。

数据源固定为 BaseLLM 的[供应商目录](https://basellm.github.io/llm-metadata/api/i18n/zh/newapi/vendors.json)、[模型目录](https://basellm.github.io/llm-metadata/api/i18n/zh/newapi/models.json)和[价格表](https://basellm.github.io/llm-metadata/api/newapi/ratio_config-v1-base.json)，不支持自定义地址。将鼠标悬停在“模型目录与价格”的刷新按钮上可查看三个接口的文件名和用途，点击即可重新请求并按 New API 的 `billing_expr` 重算费用。插件通过本地服务读取并缓存数据；独立 Web 应用由浏览器直接请求。

价格按汇总用量估算。时段定价使用当前时间计算，不能从日汇总还原逐次请求的时间、上下文和历史费率。需核对实际账单时，请选择“保留上游原始费用”。

## 安装 Magpie 插件

已安装 Magpie 的用户可以直接运行：

~~~bash
magpie plugin add github:ikenxuan/magpie-plugin-receipt
~~~

也可以使用仓库地址：

~~~bash
magpie plugin add https://github.com/ikenxuan/magpie-plugin-receipt.git
~~~

安装后，在 Magpie 侧边栏的插件页面中打开“费用小票”。插件会自己启动页面服务，用户不需要单独启动 Node 服务。

## 开发与独立 Web 应用

源码在 `dev`，默认分支 `main` 只包含可安装的插件产物。推荐使用 Node.js 26 和 `package.json` 的 `packageManager` 指定的 pnpm 版本。

~~~bash
git clone --branch dev https://github.com/ikenxuan/magpie-plugin-receipt.git
cd magpie-plugin-receipt
pnpm install --frozen-lockfile
pnpm dev
~~~

打开 Vite 输出的本机地址。独立应用默认展示示例用量，可导入 `usage:day` 返回的 JSON；设置保存在当前站点的浏览器存储中，与 Magpie 的插件选项分开。调试页面无需安装插件或连接已有的 Magpie 服务。

### 构建和验证

插件和页面都使用严格 TypeScript。Vite 构建 Node.js 插件入口、本地服务、页面启动脚本和 React 应用。界面使用 HeroUI React v3 和 Tailwind CSS v4。

文件选择遵循 HeroUI 组件边界：`@heroui/react@3.2.9` 没有导出 FileTrigger，因此上传入口只使用 `react-aria-components` 的 `FileTrigger` 打开文件对话框；可见按钮仍由 HeroUI Button 渲染，不另外封装原生文件输入或交互组件。

组件组合以安装版 HeroUI 官方示例为准，示例中的布局类按原样使用并通过测试核对，不覆盖控件皮肤。Magpie bridge 会为未自行设计界面的插件注入 `style[data-magpie="base"]`；这份未分层的兜底控件样式会压过 HeroUI 的 CSS 层，造成内部输入框双边框、箭头按钮被裁和日历挤压。因此页面连接时只从这份样式表移除通用控件规则，保留 Magpie 壁纸和面板透明规则、bridge API、主题通知及 `--magpie-*` 变量。浏览器回归使用 [Magpie 官方 bridge](https://github.com/yetone/magpie/blob/main/internal/gui/pagebridge.js) 的基础样式片段模拟该环境，不连接正在运行的 Magpie。

| 命令 | 用途 |
| --- | --- |
| `pnpm build` | 同时生成 `dist/` 插件安装包和 `dist-web/` 独立静态站点 |
| `pnpm preview` | 预览已构建的独立站点，先运行 `pnpm build` |
| `pnpm typecheck` | 检查源码、脚本和测试的类型 |
| `pnpm test` | 构建并运行核心逻辑与服务测试 |
| `pnpm test:ui` | 构建并在隔离浏览器中测试页面 |
| `pnpm check` | 检查类型、构建并验证产物结构 |
| `pnpm verify` | 一次完成类型检查、构建、单元与浏览器测试和产物验证 |

浏览器测试使用 Chrome，可通过 `RECEIPT_BROWSER` 指定浏览器可执行文件路径。测试使用临时目录、随机回环端口、模拟的 Magpie 桥接接口和元数据，不会读取或更改现有 Magpie 配置。

需要手动安装本地构建的插件时，运行 `magpie plugin add ./dist`。仅部署独立网页时，将 `dist-web/` 的内容放在静态服务器上即可。

### 分支与自动发布

- 推送 `dev` 后，GitHub Actions 按 `pnpm-lock.yaml` 安装依赖，运行 `pnpm verify`，分别上传插件与独立网页产物。
- 发布任务核对 `dev` 的最新提交，只将验证过的 `dist/` 内容同步到 `main` 根目录，清理旧产物并保留提交历史，不强制推送。独立网页从对应工作流的 Artifacts 下载，不写入 `main`。
- GitHub 仓库 Actions 设置需要允许工作流写入内容；若 `main` 有分支保护规则，需要允许该工作流更新分支。

## 扩展模块

在 `web/extensions.ts` 中注册本地数据源和小票模块。数据源只应读取用户明确配置的本地数据，页面会给每个数据源 10 秒超时，并把异常显示在对应模块中。

~~~ts
import type { ExtensionDataSource, ExtensionModuleDefinition } from "./core.ts";

export const dataSources: ExtensionDataSource[] = [
  {
    id: "billing",
    async load({ summary }) {
      return {
        invoices: summary.calls ? 1 : 0,
        balance: 12.5,
        sourceDate: summary.date,
      };
    },
  },
];

export const receiptModules: ExtensionModuleDefinition[] = [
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
pnpm build
~~~

## 页面服务和数据存储

插件入口 `index.mjs` 导出的 `PageService` 启动本地服务，监听 Magpie 配置目录中的 `usage.jsonl` 变化；实际用量通过 `usage:day` 接口读取。上传的字体与背景保存在该目录下的 `magpie-plugin-receipt/fonts` 和 `magpie-plugin-receipt/backgrounds`。资源以内容哈希命名，设置只保存资源 ID，不会把字体或图片的 Base64 内容写入 Magpie 的页面选项。旧版本保存的单个自定义字体会在首次读取设置时迁移到资源目录。

服务接口使用页面会话令牌保护。字体、背景和导出的文件会校验扩展名与文件签名，导出文件写入当前用户的 Downloads 目录。页面服务只接受本机回环请求或 Magpie 页面允许的 Origin。

## 导出说明

- PNG 保留透明背景。
- WebP 保留透明背景，浏览器不支持 WebP 编码时会在页面状态中提示失败。
- JPEG 会自动用白色或当前纸张颜色填充透明区域。
- 所有格式均以同一份 720 px 排版导出，手机与桌面保持相同构图。2× 的宽度为 1440 px，高度为 1× 的两倍。SVG 嵌入内置字体与已上传的字体数据，使用 foreignObject，适合在现代浏览器中打开。
- 位图导出上限为每边 16384 px、总计 4000 万像素。长票据超出限制时，可降低倍率、减少模块或选择 SVG。

## 目录

~~~text
src/index.ts              Magpie PageService 源码入口
src/server.ts             页面服务、模型元数据、资源上传和导出接口
web/plugin.html           插件跳转入口，构建后为 dist/page/index.html
web/bootstrap.ts          连接 Magpie 本地页面服务
web/app.html              插件页面入口
web/index.html            独立 Web 应用入口
web/app.tsx               React 应用入口
web/workspace.tsx         HeroUI 控制面板与预览布局
web/model-config.tsx      归并规则编辑、价格估算与目录刷新
web/model-pickers.tsx     模型与计价选择器、分组搜索和虚拟列表
web/receipt.tsx           小票组件和格式化
web/trend.tsx             趋势聚合与图表
web/core.ts               用量汇总、计价、日期和模块逻辑
web/extensions.ts         可插拔数据源和模块入口
web/style.css             Tailwind CSS、HeroUI 样式和字体入口
web/fonts/                随插件分发的字体及许可证
tests/                    核心逻辑、页面服务和浏览器测试
vite.config.ts            Vite 开发、样式和分包配置
scripts/build.ts          生成插件与独立站点的 Vite 构建脚本
scripts/check.ts          发行文件检查
~~~

## 许可

本项目使用 MIT License。随插件分发的 Instrument Serif、Instrument Sans、IBM Plex Mono、Courier Prime、Space Mono、Press Start 2P、Silkscreen 和 VT323 字体保留各自的 OFL 许可证，许可证文件位于源码的 `web/fonts/` 和插件安装包的 `page/fonts/` 对应子目录中。
