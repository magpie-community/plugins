# 用量看板（magpie 页面插件）

一个纯页面插件：把 magpie 网关记下的 AI 用量摊成一张看板。没有 provider，没有 middleware，
只通过 magpie 的页面桥接读 `usage:day`。

界面参考 [tokenglow](https://github.com/lyinet/tokenglow)（MIT）的设计语言：深色为它的配色，
浅色是同一套结构的亮色版。跟随 magpie 窗口的明暗主题切换。

![用量看板首屏（深色主题，示例数据）](docs/screenshot-dark.png)

<details>
<summary>浅色主题与整页截图</summary>

![用量看板首屏（浅色主题，示例数据）](docs/screenshot-light.png)

![整页（深色主题，示例数据）](docs/screenshot-dark-full.png)

![整页（浅色主题，示例数据）](docs/screenshot-light-full.png)

</details>

截图里的数字是页面自带的示例数据，不是真实用量。

## 看板内容

- 顶部悬浮胶囊：状态（实时 / 读取中 / 失败 / 示例）、费用、档位、tokens、缓存命中率、请求数
- 缓存命中率环：读取 ÷（输入 + 读取 + 写入）
- 主卡：当前档位 tokens 总量、精确值、趋势曲线、四类 token 占比条和明细
- Agent 排行：按费用排序，点开看它费用最高的 5 个模型
- 请求卡：请求数、错误数、失败率、平均每次 tokens、无价格请求数
- 预估费用卡：费用、费用最高的 agent 及其占比
- 洞察：缓存命中、费用最高的 agent、连续使用、输出占比
- 数据窗口：区间、活跃天数、无价格请求数、费用口径、自动刷新周期、上次读取
- Token 活动：52 周热力图 / 近 60 天柱状 / 模型费用构成，三种视图切换
- 模型排行：按费用排序，带占比条
- 四个档位卡：今天 / 近 7 天 / 近 30 天 / 全部 的合计，点击切换
- 分享海报：四种模板（横版 / 方形 / 竖版 / 精简），选一种保存或复制
- 手动刷新 + 每 60 秒自动刷新（页面不可见时跳过）
- 窄窗口自动收成单列，窄于 720px 四张档位卡两列

## 安装

需要 magpie（带「用量」页的版本），不需要 Node、Bun 或构建。

**从 GitHub 安装**（推荐）：

```bash
magpie plugin add github:lyinet/magpie-usage-page
```

也可以用 `git+https://github.com/lyinet/magpie-usage-page.git` 或 `lyinet/magpie-usage-page`。
仓库的默认分支就是安装的版本；magpie 每 10 分钟查一次远端有没有新提交，有的话在插件那一行提示更新。

**从本地文件夹安装**（改了代码想在本地看效果）：

```bash
git clone https://github.com/lyinet/magpie-usage-page.git
cd magpie-usage-page
magpie plugin add ./
```

装好后打开 magpie 窗口，左侧栏「插件」分组下会多出「用量看板」。这个插件不在 magpie 的推荐列表里，
也没有经过 magpie 审核；它只读你本机的用量汇总，不联网、不上传任何数据。

```bash
magpie plugin            # 应看到：magpie-usage-page  on
                         #           page  用量看板 (reads usage:day)
magpie plugin --json     # 机器可读的同一份信息
magpie plugin rm magpie-usage-page   # 卸载
```

## 更新

- **从 GitHub 安装的**：`magpie plugin update` 拉取默认分支的最新提交。
- **从文件夹安装的**：`git pull` 后让窗口重新载入页面（见下）。

改完 `page/` 下的文件后，需要让窗口重新载入页面脚本。窗口离开插件页 10 分钟后才丢弃页面实例，
所以切换侧边栏不会立刻生效。可选：

- 在窗口里手动刷新页面（最快）
- 重启 magpie 窗口
- `magpie plugin off magpie-usage-page && magpie plugin on magpie-usage-page`（会改写 magpie 的 `plugins.json`）

路径插件直接读文件夹，不需要重新 `plugin add`。

如果改了 `index.html` 的结构又没等到窗口重新载入，窗口可能拿到「新版 HTML + 缓存里的旧版 `app.js`」，
页面会报 `null is not an object` 并显示「此页面已停止工作」。点卡片上的「重试」即可恢复。

## 它读什么

`package.json` 里声明了这一项权限：

```json
"magpie": { "permissions": ["usage:day"] }
```

页面只读 `usage:day`，参数按档位不同：

| 档位 | `magpie.read("usage:day", params)` |
| --- | --- |
| 今天 | `{ date: "", tz }` |
| 近 7 天 | `{ date: end, from: start, tz }` |
| 近 30 天 | `{ date: end, from: start, tz }` |
| 全部 | `{ date: end, from: "all", tz }` |

- `tz` 取自 `Intl.DateTimeFormat().resolvedOptions().timeZone`，让 magpie 按本机时区切天。
- `end` 优先用今天响应里的 `today` 字段，缺失时用本地日期。
- 近 7 / 30 天的 `start` 由 `end` 往前推 `days - 1` 天，区间包含首尾两天。
- 打开页面时只读「今天」；切到哪一档才读哪一档。读过的档位在内存里保留 60 秒，
  60 秒内切回直接显示，不再请求。自动刷新也只刷当前档。
- 首次进入且停留在「今天」时，会在后台依次预热「近 7 天」「近 30 天」；
  「全部」最慢、打开频率最低，不预热。
- 每一档单独记录请求序号：连续快速切 tab 时，先发后到的旧响应会被丢弃，
  不会覆盖当前档的新数据。
- 读取超过 2 秒，状态行变成「正在读取…已等待 N 秒」；超过 10 秒按失败处理，
  保留上一次的数据并允许手动重试。
- 某一档读取失败时，保留上一次的数据，顶部提示失败原因，其余档不受影响。

### 读取速度

`usage:day` 是 magpie 现场聚合，没有只取部分字段的参数；页面只发这一种读取，
不会为了切 tab 或画海报重复请求。同一份真实用量、经页面桥接实测（宿主已预热）：

| 档位 | 读取耗时 |
| --- | --- |
| 今天 | 0.3–1.0 秒 |
| 近 7 天 | 0.5–1.0 秒 |
| 近 30 天 | 2.9–4.3 秒 |
| 全部 | 约 5.8 秒 |

冷启动 CLI（每次新建进程，`magpie usage …`）约为今天 3.35 秒、7 天 2.43 秒、
30 天 2.95 秒、全部 2.55 秒，可作量级参考。首屏不等读取：DOM 先出骨架，
实测 30–150 ms 内就能看到卡片、标题和「正在读取…」。

### Token 口径（和内置 Usage 页对齐）

页面把四种 token 全部相加：

```text
tokens = input + output + cacheRead + cacheWrite
```

内置 Usage 页的「TOKEN（含缓存）」就是这个口径；主卡下方也拆开写了
「输入 / 输出 / 缓存读取 / 缓存写入」。CLI headline（`magpie usage today` 输出的 `... tokens`）
只算 `input + output`，把 cache read / cache write 单列在第二行，所以它比页面小是正常的。
要跟 CLI 对账，请把第二行的 `in + out + cache read + cache write` 相加；
`calls`、`errors` 和 `cost` 三项与 CLI headline 应当一致。

内置 Usage 页如果没开「含缓存」开关，Token 数也会比本页小；对账时先打开那个开关。

### 返回字段（magpie 0.1.4226 实测）

`usage:day` 返回 camelCase 字段，顶层大致是：

```jsonc
{
  "today": "2026-11-15",
  "date": "2026-11-15",
  "from": "2026-10-17",
  "calls": 30673,
  "errors": 636,
  "input": 768000000,
  "output": 22120000,
  "cacheRead": 2680000000,
  "cacheWrite": 27000000,
  "reasoning": 8100000,
  "cost": 902.7109413232398,
  "unpriced": 13375,
  "currency": "USD",
  "rate": 1,
  "agents": [
    {
      "id": "claude-desktop",
      "name": "Claude Desktop",
      "icon": "claude",
      "calls": 1825,
      "errors": 12,
      "input": 12000000,
      "output": 900000,
      "cacheRead": 310000000,
      "cacheWrite": 2000000,
      "cost": 486.9614888139998,
      "models": [
        { "id": "anyrouter/claude-fable-5-1-reversed", "model": "claude-fable-5-1-reversed",
          "provider": "anyrouter", "calls": 486, "input": 8000000, "output": 600000,
          "cacheRead": 201000000, "cacheWrite": 1400000, "cost": 474.19 }
      ],
      "moreModels": 10
    }
  ],
  "days": [{ "date": "2026-11-15", "calls": 3684, "tokens": 541586120, "cost": 5.813636878 }],
  "icons": { "claude": { "src": "data:image/png;base64,..." } }
}
```

页面用到的事实：

- `agents[]` 和每个 agent 的 `models[]` 都带 `input / output / cacheRead / cacheWrite / cost`，
  没有现成的 `tokens` 字段，页面自己把四项相加。
- `days[].tokens` 已经是四种 token 相加后的总数，用来画曲线、热力图、柱状图和算连续活跃天数。
- `days[]` 不限于所选区间：它包含截至所选日期、整个热力图跨度内有调用的每一天（最旧在前）。
  所以四个档位下热力图都是 52 周；具体跨度取决于 magpie 版本，页面按实际返回的日期绘制。
- `icons` 是图标 id 到 data URI 的映射；海报直接用这些 data URI 画图，不发网络请求。
- magpie 侧的 agent 列表和每个 agent 的模型列表都有截断；页面会把 `moreAgents` /
  `moreModels` 换算成「另有 N 个未展开」的说明，不会假装看全了。
- 名称按 magpie 返回的原样显示（agent 的图标占位字母和名称是同一个按钮里的两个元素，不是换行）。
- 两个 agent 的 id 或名称相同时，页面的展开状态和键盘焦点仍各归各的：重名的那一行会在键后加序号。

模型排行是把 `agents[].models` 按 `provider + model` 聚合后排序得到的。
因为每个 agent 只展开部分模型，某些模型可能落在截断之外；页面会在榜单下方注明
「另有 N 个模型未在 agent 明细中展开」。

页面里仍然留了一层归一化：`calls/count/requests`、`input/input_tokens`、
`cacheRead/cache_read`、`cost/usd`、`agents/topAgents`、`models/topModels` 等常见别名都能读；
缺失字段显示「—」而不是 0，不会白屏。

## 趋势曲线

- 今天：画近 14 天每日 tokens，当前档位的日期在最右
- 近 7 / 30 天：画区间内每日 tokens
- 全部：超过 90 天按周合计
- 鼠标移动或键盘左右键逐点查看，提示框显示日期、tokens、请求数、费用

## 海报

海报不是页面截图，而是用 canvas 按同一套主题色重画的：

- 四种模板，按 2× 像素比输出：

  | 模板 | 成图尺寸 | 内容 |
  | --- | --- | --- |
  | 横版 | 2400 × 1260 | 大数字、四项统计、agent 占比条和图例、52 周热力图 |
  | 方形 | 2160 × 2160 | 同上，改为上下排布 |
  | 竖版 | 2160 × 2880 | agent 逐行列出（名称、tokens、费用、占比），热力图在下 |
  | 精简 | 2400 × 1260 | 只有大数字和四项统计 |

- 卡片标题行切换模板，预览、保存和复制都用当前选中的那一种；键盘左右方向键切换
- 保存的文件名带模板名：`magpie-usage-<档位>-<模板>-<日期>.png`
- 品牌、档位、日期、tokens 大数字、折算费用、请求数、缓存命中率、最常用 agent
- 跟随 magpie 明暗主题；页面切换主题时会自动重画
- 只用系统字体（PingFang SC / Hiragino Sans GB / 苹方等），不加载外部字体或图片
- 「保存 PNG」调用 `magpie.image.save(blob, name)`，文件名形如
  `magpie-usage-all-2026-11-15.png`
- 「复制图片」调用 `magpie.image.copy(blob)`
- 没有 bridge 的预览模式下，两个按钮都会禁用，海报改用示例数据绘制

浏览器里的纯 Web 预览要复制图片，需要 https 或 localhost（浏览器剪贴板限制）；
magpie 窗口内正常可用。

## 页面

- 主题：`await magpie.ready` 拿主题，把 `--magpie-bg` / `--magpie-fg` / `--magpie-accent`
  等变量写到 `:root` 上；`magpie.onTheme` 跟随明暗切换。深色是 tokenglow 的配色，
  浅色是同一套结构的亮色版。
- 壁纸模式：窗口在页面后面画壁纸时（`data-magpie-wall`），页面隐藏背景光斑，背景保持透明。
- 数字格式：≥ 1 万显示「万」，≥ 1 亿显示「亿」；费用固定两位小数，卡片上保留原始值到 `title`。
- 布局：12 列网格；窄于 1100px 两列，窄于 720px 单列、档位卡两列，窄于 460px 进一步收紧。
  窄屏下热力图比卡片宽，可横向滚动。
- 首屏：先画骨架并显示「正在读取…」，不等待任何读取；数据到了再填内容。
- 刷新：右上角手动刷新；每 60 秒自动刷新当前档，页面不可见时跳过。
- 状态行：显示「只读取当前档 · 每 60 秒自动刷新 · 上次读取 N.N 秒」，慢读时可据此判断。
- 空状态：按档位显示「今天还没有请求 · 让 agent 走 magpie 才会统计」等文案。

### 颜色与图表

- 四类 token（输入 / 输出 / 缓存读取 / 缓存写入）的配色在明暗两种模式下都通过了
  色觉障碍可分辨性校验（相邻与全配对的 CVD ΔE ≥ 8，正常视觉 ΔE ≥ 15，对卡片底色对比度 ≥ 4.2）。
- 颜色跟随模型 / agent 本身而不是名次：切档后同一个模型颜色不变。
- 文字只用文字色，不用系列色；图表都带悬停提示，柱状图和热力图可用方向键逐项查看。
- 系统开启「减少动态效果」时，卡片流光、光斑、过渡动画全部关闭。

### 离线 / 预览

页面在 `sandbox="allow-scripts"` 的 iframe 里跑，CSP 不允许内联脚本，所以脚本都在 `app.js` 里；
页面本身不发任何网络请求（不能 `fetch`，也不能开 WebSocket），一切数字都经 `magpie.read` 走窗口。
页面只用系统字体。

直接用浏览器打开 `page/index.html` 时没有 `_magpie/bridge.js`，`window.magpie` 不存在，
页面会切到**预览模式**：顶部一条提示，四个档位都显示示例数据，并关掉自动刷新、禁用海报的
保存 / 复制。这样本地调样式时不会白屏，也不会把示例数字误当成真实用量。

## 目录

```text
package.json          name / version / type / magpie.page / magpie.permissions
page/index.html       结构
page/style.css        样式（明暗两套主题变量）
page/app.js           读数据、归一化、渲染、主题、定时刷新、海报
page/icon.svg         侧栏图标
README.md
```

## 已知边界

- 只读 `usage:day`，不读请求明细、不读配额，所以没有账号 / Key 维度、没有逐次请求的明细。
- 费用是 magpie 的估算价，和供应商账单可能有出入（缓存写入、阶梯价等由 magpie 侧计算）。
- agent 排行和模型排行受 magpie 返回条数限制；页面会注明未展开的数量。
- 模型排行是跨 agent 聚合的，不是 magpie 原生的全局模型榜。
- Token 总量包含缓存读写；与只算 `input + output` 的 CLI headline 天然不同。
- 改完脚本后窗口不会立刻重新载入（见「安装与更新」）。
