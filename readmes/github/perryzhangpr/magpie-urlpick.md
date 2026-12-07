# magpie-urlpick

给 magpie 里的每个 provider 配多个 Base URL，插件自己测延时，把最快的那一个
**写回 provider**。中文名「URL 选路」。

不新增 provider、不改分组、不加本地代理：请求仍然由 magpie 直接发给上游，
插件只在控制面上每隔一段时间看一眼哪个入口快，然后改 provider 的 Base URL。

## 安装

在 magpie 的 **插件** 页搜 `URL 选路`，或用命令行：

```powershell
magpie plugin add github:perryzhangpr/magpie-urlpick
```

## 用法

配置只有一个入口，是图形界面：

- **在 magpie 里**：设置 → 插件 → **URL 选路**。
- **在浏览器里**：`http://127.0.0.1:3461/`（本机服务）。

在某个 provider 下加候选 URL（可启用 / 停用 / 删除 / 设为当前），保存后立刻探一轮；
界面显示每个 URL 的中位延时、失败次数、当前选择与原因。

插件行上**没有「选项」按钮**：那一行是 magpie 自带的 JSON 文本框，插件改不了它的
样子，所以插件不用它。配置存在
`~/.config/magpie/plugin-work/urlpick/urlpick.config.json`，真要手改就改那个文件。

## 探测（不花 token）

`GET <base>/models`，**不带 key**，只看状态码和耗时，响应体立刻丢掉：

- `status < 500` 算通（上游无 key 返回 401 也算通）；
- 5xx / 超时 / 连不上算失败，连续 `failRounds` 轮失败判为 down；
- 探测的是连接 + TLS + 首字节，不是真实推理速度。

同一个 URL 每轮只探一次，多个 provider 共用同一份样本。

## 切换规则

| 情况 | 动作 |
| --- | --- |
| 当前 URL 不在候选列表里 | 不动（尊重你手填的值） |
| 没有可用候选 / 全部 down | 不动 |
| 当前 URL 连续失败 ≥ `failRounds`(2) | 立刻切到最快（手动切过 30 秒内不动） |
| 最快就是当前 | 不动 |
| 最快比当前快不到 `switchGainPct`(30%) | 不动（防抖） |
| 够快，且连续 `confirmRounds`(3) 轮都更快 | 才切（距上次切换还要超过 `cooldownSec`(300s)） |

延时取每个 URL 最近 `maxSamples`(10) 个样本的**中位数**；一次失败不清空样本，
down 之后重新通了则从零开始记。

写回走 magpie 自己的 CLI（`magpie provider set <id> url=…`），由 magpie 校验并备份
`providers.json`，写完再读回确认。

## 安全

- 插件只读 `providers.json` 里每个 provider 的 `chat` 字段，**从不读 key**。
- 本地服务只听 `127.0.0.1:3461`；API 要一个写在页面 HTML 里的令牌，别的站点读不到
  那份 HTML，也就改不了你的 provider。
- 面板的 frame 是 magpie 自己的沙箱（`sandbox allow-scripts`，`connect-src 'none'`），
  插件只是把它导航到本机服务，UI 和 API 同源。

## 开发

```powershell
node --test test/decision.test.mjs   # 决策逻辑单测
node tools/smoke.mjs                 # 跑一轮真实探测
node tools/panel-harness.mjs         # 在沙箱 iframe 里试面板
```

需要 magpie 自带的 Bun（`~/.cache/magpie/bun/`）；开发时不要在 magpie 运行时改插件
目录里的文件——magpie 对按路径添加的插件每秒扫一次目录，文件一变就重启插件 host。

## 许可

MIT
