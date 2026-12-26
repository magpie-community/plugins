# Magpie 费用小票

将网关费用、Token 用量和调用趋势排成可自定义的小票。作为 Magpie 侧边栏插件使用时，账单随网关记录自动刷新；也可以独立运行 Web 应用，使用示例数据或导入 `usage:day` JSON，不需要启动 Magpie。

## 功能

- 通过 Magpie 的 `usage:day` 权限读取今日、近 7 日、近 30 日或全部历史数据，也可按当前时区指定日期和区间。
- 趋势图按区间长度选择日、周、月、季度或年，显示所选区间的起止时间。长区间只减少横轴标签，不截去早期用量。
- 插件监听 `usage.jsonl` 变化，并以 30 秒轮询作为兜底。
- 费用、Token、调用、缓存、模型、供应商、趋势、备注、条码和落款都能从模块库添加或移除，支持改名、拖拽和键盘排序。可选预设还包括请求质量、Token 构成、活跃概况和数据覆盖；只使用现有 `usage:day` 权限，缺少数据的模块不会在票面显示。
- 在「概览 → 金额和 Token」中设置货币、小数位、Token 显示格式和单位。概览与票面同步更新。
- 在「模块 → 票头文案」中设置店面名称和小票标题。每个已启用的模块都能展开「高级 DIY」，调整标题显隐、布局、对齐、字号、字重与间距。备注、条码与落款还包含专用设置；小票落款的主、副文案分别可改。恢复默认仅影响当前模块，不改变顺序。
- 票面底部提供可调高度的 Code 39 仿条形码。条码数据由当前日期和调用次数生成。
- 外观预设包含 12 套不同布局，每套都有高明度浅色与低明度深色配色，并绑定适合版式的字体；也可以自定义票面颜色。
- 内置 15 款字体，分为现代无衬线、编辑衬线、打印小票和像素复古四类，覆盖 Instrument Sans、Instrument Serif、IBM Plex Mono、Courier Prime、Space Mono、Inconsolata、Share Tech Mono、JetBrains Mono、Sometype Mono、Press Start 2P、Silkscreen、VT323、DotGothic 16、Workbench 和缝合像素 10px。列表按家族分组并显示实际字形示例，包含窄字面等宽和中西文混排的像素字体。
- 票面的店面名称、小票标题、周期与时间、费用总额、模块标题、明细正文、明细数值、条码与落款共 8 个区域可以分别指定字体或跟随默认字体。
- 最多上传 12 个自定义 WOFF2、WOFF、TTF、OTF 字体，支持预览、移除与自动回退；字体会保存为插件资源并在预览和导出时加载。
- 支持 PNG、JPEG、WebP 和 SVG 导出。票面以 720 px 固定排版，1×、2×、3×、4× 分别导出 720、1440、2160、2880 px 宽度，所有文字、间距与条码等比例放大。
- 「导出」在翻页结束后利用空闲时间生成图片，分别显示实际分辨率和文件大小。相同设置下，导出与复制复用渲染结果。复制固定使用 PNG，优先调用浏览器剪贴板 API；局域网 HTTP 或权限受限时尝试宿主的 `image.copy`。若两者都不可用，可在弹出的原图上右键或长按选择「复制图片」。
- 设置面板按概览、模块、外观、模型、导出排列，支持键盘切换。GSAP 让前后两页同时横向滑动；系统开启“减少动态效果”时直接切换。
- 窄屏使用上下布局，桌面面板固定在页首，超出视口时可独立滚动。默认隐藏滚动条，避免切换标签页时内容宽度跳变。
- 相同模型 ID 跨供应商、跨应用合并费用、调用次数与 Token，模型分项只显示模型 ID。
- 默认小票标题会随日、周、月、全部和自定义区间变化，填写其他标题时保留用户文案。

## 归并上游模型并估算费用

1. 在「模型 → 新建模型归并」中，从「上游供应商」或「模型接口」分组选择未归并的模型 ID。名称示例优先取自当前用量中未被目录收录的上游 ID；仅当所有上游 ID 都已收录时，才随机选择一个有可用 ID 的供应商，再随机取其模型。没有可选 ID 时不展示示例。选中的 ID 会显示为标签，可逐个移除。
2. 例如，将多个供应商的 DeepSeek ID 归为 `deepseek`，自动匹配 `deepseek-flash`。核对模型资料、单价和区间估算，也可在“计价方式”中按供应商选择官方模型或保留上游原始费用。
3. 点击“添加归并规则”，小票会合并对应的调用量、Token 和费用。修改时，在“已保存的模型归并”中展开对应规则即可就地编辑、保存或删除，支持同时展开多条规则独立编辑。

“选择模型 ID”和“计价方式”均采用分组虚拟列表，显示图标和说明，可按模型 ID、供应商或说明搜索。图标未能精确匹配时会尝试模糊匹配。

数据源固定为 BaseLLM 的[供应商目录](https://basellm.github.io/llm-metadata/api/i18n/zh/newapi/vendors.json)、[模型目录](https://basellm.github.io/llm-metadata/api/i18n/zh/newapi/models.json)和[价格表](https://basellm.github.io/llm-metadata/api/newapi/ratio_config-v1-base.json)，不支持自定义地址。将鼠标悬停在“模型目录与价格”的刷新按钮上可查看三个接口的文件名和用途，点击即可重新请求并按 New API 的 `billing_expr` 重算费用。插件通过本地服务读取并缓存数据；独立 Web 应用由浏览器直接请求。

价格按汇总用量估算。时段定价使用当前时间计算，不能从日汇总还原逐次请求的时间、上下文和历史费率。需核对实际账单时，请选择“保留上游原始费用”。

## 安装 Magpie 插件

已安装 Magpie 的用户可以直接运行：

```bash
magpie plugin add github:ikenxuan/magpie-plugin-receipt
```

也可以使用仓库地址：

```bash
magpie plugin add https://github.com/ikenxuan/magpie-plugin-receipt.git
```

安装后，在 Magpie 侧边栏的插件页面中打开“费用小票”。插件会自己启动页面服务，用户不需要单独启动 Node 服务。

## 开发与独立 Web 应用

源码在 `dev`，默认分支 `main` 只包含可安装的插件产物。推荐使用 Node.js 26 和 `package.json` 的 `packageManager` 指定的 pnpm 版本。

```bash
git clone --branch dev https://github.com/ikenxuan/magpie-plugin-receipt.git
cd magpie-plugin-receipt
pnpm install --frozen-lockfile
pnpm dev
```

打开 Vite 输出的本机地址。独立应用默认展示示例用量，可导入 `usage:day` 返回的 JSON；设置保存在当前站点的浏览器存储中，与 Magpie 的插件选项分开。调试页面无需安装插件或连接已有的 Magpie 服务。

### 构建和验证

插件和页面都使用严格 TypeScript。Vite 构建 Node.js 插件入口、本地服务、页面启动脚本和 React 应用。界面使用 HeroUI React v3 和 Tailwind CSS v4。

文件选择遵循 HeroUI 组件边界：`@heroui/react@3.2.9` 没有导出 FileTrigger，因此上传入口只使用 `react-aria-components` 的 `FileTrigger` 打开文件对话框；可见按钮仍由 HeroUI Button 渲染，不另外封装原生文件输入或交互组件。

组件组合以安装版 HeroUI 官方示例为准，示例中的布局类按原样使用并通过测试核对，不覆盖控件皮肤。Magpie bridge 会为未自行设计界面的插件注入 `style[data-magpie="base"]`；这份未分层的兜底控件样式会压过 HeroUI 的 CSS 层，造成内部输入框双边框、箭头按钮被裁和日历挤压。因此页面连接时只从这份样式表移除通用控件规则，保留 Magpie 壁纸和面板透明规则、bridge API、主题通知及 `--magpie-*` 变量。浏览器回归使用 [Magpie 官方 bridge](https://github.com/yetone/magpie/blob/main/internal/gui/pagebridge.js) 的基础样式片段模拟该环境，不连接正在运行的 Magpie。

| 命令                | 用途                                                                          |
| ------------------- | ----------------------------------------------------------------------------- |
| `pnpm build`        | 同时生成 `dist/` 插件安装包和 `dist-web/` 独立静态站点                        |
| `pnpm preview`      | 预览已构建的独立站点，先运行 `pnpm build`                                     |
| `pnpm lint`         | 使用类型感知 Oxlint 检查全部源码、脚本和测试，警告也阻止通过                  |
| `pnpm lint:fix`     | 仅自动修复安全的 lint 问题，不应用危险修复                                    |
| `pnpm format`       | 使用 Oxfmt 统一源码、样式、文档和配置格式                                     |
| `pnpm format:check` | 只检查格式，不修改文件                                                        |
| `pnpm test:lint`    | 验证弃用检测能发现 HeroUI JSX 属性和浏览器 API，且接受新版属性                |
| `pnpm typecheck`    | 检查源码、脚本和测试的类型                                                    |
| `pnpm test`         | 构建并运行核心逻辑与服务测试                                                  |
| `pnpm test:ui`      | 构建并在隔离浏览器中测试页面                                                  |
| `pnpm check`        | 检查类型、构建并验证产物结构                                                  |
| `pnpm verify`       | 一次完成 lint、格式与弃用规则回归、类型检查、构建、单元与浏览器测试和产物验证 |

Oxlint 的规则配置位于 `.oxlintrc.json`，通过 `oxlint-tsgolint` 启用类型感知分析。`typescript/no-deprecated` 将已标记弃用的类型、函数、成员和 JSX 属性视为错误，升级依赖后也会检查第三方组件继承的属性。`pnpm test:lint` 在系统临时目录生成独立 TypeScript 工程，实际验证 HeroUI Select 的旧属性与 `document.execCommand` 会被拦截，同时确认 `value` / `onChange` 不会被误报；测试不会运行这些浏览器 API，也不连接 Magpie。

Oxfmt 的规则配置位于 `.oxfmtrc.json`：统一 2 空格、双引号、分号、100 字符换行和 LF。格式化覆盖项目文件但忽略构建产物、测试输出、锁文件和第三方字体文件，不重排导入、`package.json` 字段或 Tailwind 类名，避免改变副作用顺序和 HeroUI 官方示例。提交前运行 `pnpm format`，再运行 `pnpm verify`；CI 使用相同命令校验。

浏览器测试使用 Chrome，可通过 `RECEIPT_BROWSER` 指定浏览器可执行文件路径。测试使用临时目录、随机回环端口、模拟的 Magpie 桥接接口和元数据，不会读取或更改现有 Magpie 配置。

需要手动安装本地构建的插件时，运行 `magpie plugin add ./dist`。仅部署独立网页时，将 `dist-web/` 的内容放在静态服务器上即可。

### 分支与自动发布

- 推送 `dev` 后，GitHub Actions 按 `pnpm-lock.yaml` 安装依赖，运行 `pnpm verify`，分别上传插件与独立网页产物。
- 发布任务核对 `dev` 的最新提交，只将验证过的 `dist/` 内容同步到 `main` 根目录，清理旧产物并保留提交历史，不强制推送。独立网页从对应工作流的 Artifacts 下载，不写入 `main`。
- GitHub 仓库 Actions 设置需要允许工作流写入内容；若 `main` 有分支保护规则，需要允许该工作流更新分支。

## 扩展模块

在 `web/domain/extensions.ts` 中注册本地数据源和小票模块。数据源只应读取用户明确配置的本地数据，页面会给每个数据源 10 秒超时，并把异常显示在对应模块中。

```ts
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
```

field 支持点号路径，例如 account.balance。format 可以是 text、number、tokens 或 money。保存过的模块顺序和启用状态会保留，新版本重新加入的内置模块也会自动出现。

扩展修改后运行：

```bash
pnpm build
```

## 页面服务和数据存储

插件入口 `index.mjs` 导出的 `PageService` 启动本地服务，监听 Magpie 配置目录中的 `usage.jsonl` 变化；实际用量通过 `usage:day` 接口读取。上传的字体保存在该目录下的 `magpie-plugin-receipt/fonts`。资源以内容哈希命名，设置只保存资源 ID，不会把字体的 Base64 内容写入 Magpie 的页面选项。旧版本保存的单个自定义字体会在首次读取设置时迁移到资源目录。

服务接口使用页面会话令牌保护。字体和导出的文件会校验扩展名与文件签名，导出文件写入当前用户的 Downloads 目录。页面服务只接受本机回环请求或 Magpie 页面允许的 Origin。

## 导出说明

- PNG 和 WebP 采用当前主题的纸面颜色；浏览器不支持 WebP 编码时会在页面状态中提示失败。
- JPEG 使用当前主题的纸面颜色作为底色。
- 所有格式均以同一份 720 px 排版导出，手机与桌面保持相同构图。2× 的宽度为 1440 px，高度为 1× 的两倍。SVG 嵌入内置字体与已上传的字体数据，使用 foreignObject，适合在现代浏览器中打开。
- 位图导出上限为每边 16384 px、总计 4000 万像素。长票据超出限制时，可降低倍率、减少模块或选择 SVG。

## 目录

```text
src/index.ts              Magpie PageService 源码入口
src/server.ts             页面服务生命周期与请求分发
src/server/               页面、HTTP、模型元数据、字体存储和导出接口
web/plugin.html           插件跳转入口，构建后为 dist/page/index.html
web/bootstrap.ts          连接 Magpie 本地页面服务
web/app.html              插件页面入口
web/index.html            独立 Web 应用入口
web/app.tsx               React 应用入口
web/controls/             统计区间、模块排序、控制面板与预览布局
web/models/               模型归并、模型/计价选择器和品牌图标
web/receipt/              小票组件、趋势图、统计模块和图片导出
web/domain/               用量、计价、日期、模块、字体与配置，入口为 core.ts
web/domain/billing.ts     New API 计价表达式求值器
web/domain/extensions.ts  可插拔数据源和模块入口
web/platform/             Magpie bridge、设置存储和剪贴板适配
web/appearance/           主题、布局和字体控制
web/style.css             Tailwind CSS、HeroUI 样式和字体入口
web/fonts/                随插件分发的字体及许可证
tests/                    核心逻辑、页面服务和浏览器测试
vite.config.ts            Vite 开发、样式和分包配置
scripts/build.ts          生成插件与独立站点的 Vite 构建脚本
scripts/check.ts          发行文件检查
```

## 许可

本项目使用 MIT License。所有随插件分发的字体保留各自的 OFL 许可证；缝合像素同时附带 Ark Pixel、Boutique Bitmap 和 Galmuri 的许可证声明。许可证文件位于源码的 `web/fonts/` 和插件安装包的 `page/fonts/` 对应子目录中。
