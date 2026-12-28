# magpie-key-usage · Key 用量

**中文** | [English](README.en.md)

[Magpie](https://usemagpie.ai) 插件：按**网关 Key** 统计 Token 用量，每个 Key 都能展开看它用了哪些模型。几个人共用一个 Magpie 网关时，可以看清谁用了多少、花了多少、哪里出错、哪里能省钱，还能按 Key 分摊账单。

![预览](docs/preview.png)

## 页面内容

### 看用量

- **三张汇总卡**：今天、近 7 天、本月，各自和上一个同等时段比涨跌（今天对比昨天同一时刻，近 7 天对比再往前 7 天，本月对比上月同期）。每张卡都有 **Token 构成条**（输入、输出、缓存读、缓存写）、调用次数、费用、缓存命中率和走势小图；本月卡还会按当前节奏预测月底总量。
- **时间范围条**（吸顶）：快捷选择今天 / 近 7 天 / 近 14 天 / 近 30 天 / 近 90 天 / 全部，日历里还能选昨天、本月、上月或任意两天。每次打开都从**今天**开始。下面所有面板都跟随这个范围，条幅右侧给出范围的汇总和环比。
- **只看某个 Key / 模型**：时间范围旁边的「只看」可以把整页（卡片、趋势、明细、排行榜等）限定到一个网关 Key、一个模型，或两者组合；打印和 CSV 导出也会跟着。实时模式仍按全部统计。
- **用量趋势折线图**：3 天内按小时、120 天内按天、更长按周；虚线是上一个同等时段。可以看累计，可以按合计、Token 构成、网关 Key、模型、上游账号或 Agent 拆分。
- **Token 构成**、**占比环形图**（按 Key / 模型 / 上游账号 / Agent）、**洞察**（用得最多的 Key 和模型、增长最快的 Key、最忙的时段、缓存命中率、错误率等）。
- **Key 排行榜**：按 Token、调用次数、费用或错误次数给 Key 排名。每行有奖牌、相对第一名的占比条、占全部的百分比、和上一时段比的涨跌、**名次升降**（▲ / ▼ / 新上榜）、调用次数、错误次数和错误率、费用、缓存命中率、最常用的模型和走势小图；设了预算的 Key 还会显示本月预算进度，设了到期日的 Key 会显示剩余天数或「已过期」。默认不列出**无网关 Key** 的调用（本机 Agent，例如 Cursor、Claude Code，用 Magpie 本地令牌直接走网关），可以用「显示无 Key 调用」开关打开。
- **明细表**：网关 Key → 模型、模型 → Key、上游账号 → 模型、Agent → 模型；所选范围、今天、近 7 天、本月并排，点列头排序。
- **最近调用**：所选范围内最近 120 次调用，固定高度、在框内滚动，可以按 Key 过滤；旁边是调用时段热力图。
- **实时模式**：右上角「实时」，每 5 秒刷新：今天累计的 Token 滚动上涨、近 5 分钟每分钟用多少 Token、近 60 分钟的分钟柱状图，新调用进来时在列表顶部闪一下。

### 管成本、看健康

- **顶部提醒**（可以点叉关掉）：
  - **异常**：某个 Key 或模型今天的用量达到平时同一时刻的 3 倍以上（和前 7 天各自到同一时刻的平均值比，且至少 10 万 Token、占今天的 5%）。账本前 7 天没有数据时不提醒。
  - **预算**：某个 Key 本月预算用到 80%、已经超出，或按当前节奏月底会超出。
  - **上游错误**：某个上游账号今天的调用有 20% 以上失败（至少 10 次调用）。
- **预算与到期**：右上角「预算与到期」可以设总的月预算，也可以**给每个 Key 单独设月预算**（Token、费用或两者都设）；「到期时间」页给每个 Key 设最后使用日。Magpie 本身不支持网关 Key 过期，所以这里**只提醒、不停用**：到期前 7 天起页面顶部、排行榜和每日摘要会提示，过期后要到 Magpie「网关 › 网关 Key」里停用或删除。
- **错误与上游健康**：按上游账号或模型列出调用次数、错误次数、错误率（绿 / 黄 / 红）和错误走势，旁边是最近失败的调用。
- **对比**：右上角「对比」。
  - **时段对比**：当前范围对比上一个同等时段，或今天、昨天、近 7 / 14 / 30 / 90 天、本月、上月中的任意一个；逐项列出 Token、调用、费用、缓存命中率、错误率、每次调用的 Token 和费用、每百万 Token 费用、输出占比，以及涨跌最大的 Key 和模型。
  - **两项对比**：两个 Key 或两个模型并排，附两条走势叠在一起。

### 好玩的

- **回顾**：把所选范围做成几页翻页故事：总量、最常用的模型、最忙的一天、最晚的一次调用、最贵的一次调用、你的「Agent 人格」，最后一页直接生成分享卡。

### 打印与导出

- **打印**：七种图，都能「保存 PNG」或「复制图片」，都可以**只打印某个 Key、某个模型或两者组合**：小票、账单、分享卡、登机牌、体检报告、奖状、台历。
- **按 Key 批量出账单**：「打印」菜单里选一个月，一次给每个网关 Key 生成一张账单图片，另有一份汇总 CSV（Token 各部分、调用、错误、费用），方便分摊费用。
- **CSV 导出**：当前明细表的 CSV，含今天、近 7 天、本月和所选范围。

### 效率

- **快捷键**：`1`–`7` 切换时间范围（今天、近 7 / 14 / 30 / 90 天、本月、全部），`P` 打印，`L` 开关实时模式，`R` 回顾，`C` 对比，`/` 筛选明细表，`?` 查看全部快捷键。
- **记住设置**：指标、数字单位、预算、Key 到期日、排行榜和健康面板的排序方式、实时模式开关都会记住；时间范围和「只看」每次打开都重置。
- **每日摘要推送**：每天定时把昨天的用量（总量和环比、用得最多的 Key 和模型、错误、快超预算或快到期的 Key）发到飞书 / Lark、Slack、企业微信、钉钉、Discord 或任意接收 JSON 的地址。配置见下文 `digestWebhook`；「显示」菜单里的「每日摘要」可以预览内容、立即发送一次。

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
2. 仅在自动查找不到 CLI 且归档目录没有条目时，读取 `~/.config/magpie/usage.jsonl`。缺少价格的记录标为「无价格」。如果指定的 CLI 不可用、导出失败或归档覆盖不明，页面提示错误。

服务按需读取，多页面共享一次导出。刷新失败时，同一查询最多显示十分钟内的旧结果，过期数据无法导出。首次打开可能比预热版本慢。详见[资源限制、迁移与回滚](docs/OPTIMIZATION.md)。

插件只读数据，不改 Magpie 的配置和账本，也不读取任何凭据。唯一会主动往外发的是每日摘要，而且只有在你配置了 `digestWebhook` 之后。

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
{ "port": 3517, "magpie": "", "dir": "", "currency": "auto", "units": "auto", "timeZone": "auto", "allowHosts": "", "trustProxy": true, "digestWebhook": "", "digestTime": "09:00" }
```

- `port`：本机服务的端口，只监听 127.0.0.1。
- `magpie`：magpie 可执行文件的路径，留空时自动查找。
- `dir`：Magpie 配置目录，只在回退读取 `usage.jsonl` 和 `settings.json` 时用到。
- `currency`：`auto` 跟随 Magpie，也可以写 `usd` 或 `cny`。
- `units`：`auto` 跟随 Magpie 的中文单位开关，`zh` 固定显示 万 / 亿，`en` 固定显示 K / M / B。
- `timeZone`：`auto` 跟随 Magpie，也可以写 IANA 时区名，例如 `Asia/Tokyo`。
- `allowHosts`：除 127.0.0.1 之外还允许的 Host，用逗号分隔（例如你自己的反向代理域名）。
- `trustProxy`：是否接受 Magpie 本机代理转发的请求（来源是 127.0.0.1 且带 `X-Forwarded-For`），magpie web 需要这一项。
- `digestWebhook`：每日摘要发到哪里，留空表示不发。填机器人的 webhook 地址（必须是 https），会按地址自动识别平台：
  - 飞书 / Lark：`https://open.feishu.cn/open-apis/bot/v2/hook/…`
  - Slack：`https://hooks.slack.com/services/…`
  - 企业微信：`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…`
  - 钉钉：`https://oapi.dingtalk.com/robot/send?access_token=…`（机器人安全设置请用「自定义关键词」，例如「Key 用量」；暂不支持「加签」）
  - Discord：`https://discord.com/api/webhooks/…`
  - 其他地址会收到 `{"title": "…", "text": "…"}`。

  webhook 地址只保存在插件选项里，页面上看不到，日志里也不会打印。
- `digestTime` 指定每日发送时间，默认 `09:00`。建议在插件中明确指定业务时区。明确失败后分别等待 15 和 30 分钟，最多重试两次。若投递结果未知，先核对收件端，再按需手动补发。

## 技术栈与结构

目录结构参照 [magpie-community/plugins](https://github.com/magpie-community/plugins) 里 React 页面插件的官方做法：插件的宿主部分用 TypeScript，页面用 Vite 构建，产物都在 `dist/`。

- **页面**：React 19 + TypeScript + Vite，UI 用 [shadcn/ui](https://ui.shadcn.com)（Radix + Tailwind CSS v4，组件由 `shadcn` CLI 生成在 `web/src/components/ui/`，尺寸整体调小了一档以适配密集看板）。主题变量对接 Magpie 窗口传入的 `--magpie-*` 颜色，浅色和深色都能跟随。
- **图表**：自己写的 React + SVG 组件（`web/src/charts/`），没有用任何图表库。
- **打印件**：`web/src/print/` 用 Canvas 绘制；在 Magpie 窗口里通过 `magpie.image.save` / `image.copy` 交给 Magpie 保存或复制（沙箱页面自己不能下载），单独打开时用浏览器下载。

```
src/            插件宿主部分（TypeScript，esbuild 构建为 dist/plugin.js）
  plugin.ts       Magpie 插件入口，启动本机服务
  server.ts       本机服务：页面、数据接口、token 校验、沙箱跨域、magpie web 代理
  source.ts       读取 magpie usage --csv 或 usage.jsonl
  settings.ts     读取 Magpie 的单位、币种、时区、语言设置
  aggregate.ts    按时区、时间窗口、维度和筛选聚合；异常、失败调用
  range.ts        时间范围解析：预设、日历自选、图表粒度
  fun.ts          打卡日历和徽章用的一年数据（/api/year）、实时模式（/api/live）
  digest.ts       每日摘要：内容、平台识别、发送
  shared/         前后端共用：类型、口径、数字格式、时区计算
web/            页面（React + shadcn/ui，Vite 构建为 dist/ui）
  src/lib/        纯计算：趋势、排行榜、徽章、省钱建议、提醒、对比（都有测试）
  src/print/      七种打印件和批量账单
page/           Magpie 沙箱里的启动页：读取主题和端口，然后跳转到本机服务
docs/           预览截图
tests/          vitest 测试
```

## 开发

```sh
npm install
npm run check                 # 类型检查 + 测试 + 构建
npm run build                 # 构建 dist/
npm run --silent bench > after.json  # 合成样本与本地 API 短测
node dist/serve.js            # 单独运行，浏览器打开 http://127.0.0.1:3517/?lang=zh
npx vite-node scripts/demo.ts # 用模拟数据运行（端口 3518），会持续产生新调用
```

改完代码要提交 `dist/`，Magpie 是直接从仓库加载 `dist/plugin.js` 的。

## License

[MIT](LICENSE)
