# magpie-key-usage · Key 用量

[Magpie](https://usemagpie.ai) 插件：按**网关 Key** 统计 Token 用量，每个 Key 都能展开看它用了哪些模型。**今天**、**近 7 天**、**本月**三列并排，每列都和上一个同等时段比涨跌。

![预览](docs/preview.png)

## 页面内容

- **三张汇总卡**：今天、近 7 天、本月。每张卡都有总 Token 和同期对比（今天对比昨天同一时刻，近 7 天对比再往前 7 天，本月对比上月同期），一条 **Token 构成条**（输入、输出、缓存读、缓存写），调用次数、费用和缓存命中率，以及一条走势小图。本月卡还会按当前节奏预测月底总量，设了预算的话再显示预算进度。
- **用量趋势折线图**：
  - 四个范围：今天（按小时，虚线是昨天）、近 7 天（按小时）、近 30 天（按天，附 7 日均线）、本月累计（本月、上月、预测线和预算线放在一起比）。
  - 可以按合计、**Token 构成**（堆叠面积图）、网关 Key、模型、上游账号或 Agent 拆分。
  - 鼠标悬停显示十字线和数值，点图例可以隐藏某条线。
- **Token 构成**：四个部分各用了多少、各占多少，以及近 14 天每天的构成柱状图。
- **占比环形图**：按 Key 或按模型，可切换今天、近 7 天、本月。
- **洞察**：今天用得最多的 Key 和模型、增长最快的 Key、缓存命中率、错误率、平均每次调用的用量、最忙的时段、日均用量。
- **明细表**：按网关 Key → 模型、模型 → Key、上游账号 → 模型、Agent → 模型查看。三列时间窗口并排，点列头排序，每行带近 14 天走势；鼠标悬停单元格可以看完整构成。
- **最近调用**：最近 80 次调用，可以按 Key 过滤。另有调用时段热力图（近 30 天，星期 × 小时）。
- 顶部可以切换指标：**总 Token**、输入+输出、调用次数、费用。另外可以设置数字单位、每月预算，以及导出 CSV。

## Token 的统计口径

编程 Agent 的大部分 Token 是**从缓存读回的提示词**。每次调用都会把整个对话重新发一遍，命中缓存的部分就记为「缓存读」。例如一次调用可能只有 84 个新输入和 6.6 万个输出，却有 1072 万缓存读。

- **总 Token**（默认）= 输入 + 输出 + 缓存读 + 缓存写，也就是模型实际读写的全部 Token。每一项都要计费（缓存读的单价更低），ccusage 等用量工具也是这样合计的。
- **输入+输出**：不含缓存部分。Magpie 自带的用量页和 `magpie usage` 显示的是这个数（例如 `5.1M tokens … cache read 33M`）。

两个口径都可以在顶部切换，汇总卡和明细里也始终同时显示四个部分。

## 数字单位、币种、时区跟随 Magpie 的设置

插件读取 Magpie 自己的设置（优先用 `magpie settings list --json`，不行再读 `settings.json`）：

| Magpie 设置 | 作用 |
|---|---|
| `chineseUnits`（中文单位） | 开启时显示 万 / 亿，关闭时显示 K / M / B。这个开关和界面语言无关，中文界面也可以显示 2.55M |
| `currency` / `totalCurrency` | 美元或人民币（人民币按 Magpie 缓存的汇率换算） |
| `timeZone` | 「今天」「本月」从哪个时区的零点算起；留空时用运行 Magpie 的那台机器的时区 |
| `lang` | 页面语言 |

页面右上角的「显示」菜单可以临时改数字单位，插件选项里也可以固定下来（见下文）。

> **服务器上需要注意时区**：服务器通常是 UTC，而你在东京（UTC+9）。如果 Magpie 的 `timeZone` 没有设置，「今天」会按 UTC 零点（东京时间上午 9 点）开始算，和本机看到的数字对不上。可以在服务器上执行 `magpie settings set timeZone Asia/Tokyo`，或者在插件选项里设置 `"timeZone": "Asia/Tokyo"`。页脚会显示当前用的是哪个时区、来自哪里。

## 数据从哪里来

1. 首选 `magpie usage --csv --days N`。这是 Magpie 自己导出的账本，计数规则和价格都和 Magpie 一致，每一行都带调用时用的网关 Key（`caller_key_id`、`caller_key_name`）。
2. 如果找不到可执行文件，就直接读 `~/.config/magpie/usage.jsonl`。这时网关调用没有价格，费用会标为「无价格」，不会算成 0。

插件只读数据，不改 Magpie 的配置和账本，也不读取任何凭据。

## 安装

在运行 Magpie 的那台机器上（本机或服务器），用运行 Magpie 的那个用户执行：

```sh
magpie plugin add github:YyAdnBug/magpie-key-usage
```

装好后侧边栏「插件」下面会多一个 **Key 用量**。之后用 `magpie plugin update` 更新。仓库里已经带了构建好的 `dist/`，服务器上不需要 Node 构建环境。

如果这台机器连不上 GitHub，或者想先检查一遍，可以用仓库里的脚本。它会自己找 magpie 的位置、检查运行用户，并在装完后自检：

```sh
git clone https://github.com/YyAdnBug/magpie-key-usage.git /tmp/magpie-key-usage
cd /tmp/magpie-key-usage
CHECK_ONLY=1 bash scripts/install-on-server.sh   # 只检查，不做改动
bash scripts/install-on-server.sh                # 正式安装
```

在浏览器里打开 magpie web 时，页面通过 Magpie 转发访问插件服务（`magpie.page.service`）。插件服务只监听 127.0.0.1，不需要对外开端口。如果服务器上的 Magpie 版本较旧、不会转发插件服务，可以在本机开一个隧道：`ssh -L 3517:127.0.0.1:3517 <服务器>`。

## 选项（Plugins › 本插件 › Options）

```json
{ "port": 3517, "magpie": "", "dir": "", "currency": "auto", "units": "auto", "timeZone": "auto", "allowHosts": "", "trustProxy": true }
```

- `port`：本机服务的端口，只监听 127.0.0.1。
- `magpie`：magpie 可执行文件的路径，留空时自动查找。
- `dir`：Magpie 配置目录，只在回退读取 `usage.jsonl` 和 `settings.json` 时用到。
- `currency`：`auto` 跟随 Magpie，也可以写 `usd` 或 `cny`。
- `units`：`auto` 跟随 Magpie 的中文单位开关，`zh` 固定显示 万 / 亿，`en` 固定显示 K / M / B。
- `timeZone`：`auto` 跟随 Magpie，也可以写 IANA 时区名，例如 `Asia/Tokyo`。
- `allowHosts`：除 127.0.0.1 之外还允许的 Host，用逗号分隔（例如你自己的反向代理域名）。
- `trustProxy`：是否接受 Magpie 本机代理转发的请求（来源是 127.0.0.1 且带 `X-Forwarded-For`），magpie web 需要这一项。

## 技术栈与结构

目录结构参照 [magpie-community/plugins](https://github.com/magpie-community/plugins) 里 React 页面插件的官方做法：插件的宿主部分用 TypeScript，页面用 Vite 构建，产物都在 `dist/`。

- **页面**：React 19 + TypeScript + Vite，UI 用 [shadcn/ui](https://ui.shadcn.com)（Radix + Tailwind CSS v4，组件由 `shadcn` CLI 生成在 `web/src/components/ui/`）。主题变量对接 Magpie 窗口传入的 `--magpie-*` 颜色，浅色和深色都能跟随。
- **图表**：自己写的 React + SVG 组件（`web/src/charts/`：折线和堆叠面积图、环形图、热力图、走势小图、构成条），没有用任何图表库。

```
src/            插件宿主部分（TypeScript，esbuild 构建为 dist/plugin.js）
  plugin.ts       Magpie 插件入口，启动本机服务
  server.ts       本机服务：页面、数据接口、token 校验、沙箱跨域、magpie web 代理
  source.ts       读取 magpie usage --csv 或 usage.jsonl
  settings.ts     读取 Magpie 的单位、币种、时区、语言设置
  aggregate.ts    按时区、时间窗口和维度聚合
  shared/         前后端共用：类型、口径、数字格式、时区计算
web/            页面（React + shadcn/ui，Vite 构建为 dist/ui）
page/           Magpie 沙箱里的启动页：读取主题和端口，然后跳转到本机服务
tests/          vitest 测试
```

## 开发

```sh
npm install
npm run check        # 类型检查 + 测试 + 构建
npm run build        # 构建 dist/
node dist/serve.js   # 单独运行，浏览器打开 http://127.0.0.1:3517/?lang=zh
```

改完代码要提交 `dist/`，Magpie 是直接从仓库加载 `dist/plugin.js` 的。

## License

[MIT](LICENSE)
