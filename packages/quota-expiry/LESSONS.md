# 评审反馈与教训

这一页记的是 PR #2439 两次评审（2026-12-13、2026-12-15）里指出的问题，以及修完以后
要守住的做法。改这个插件前先读一遍，别让同样的问题再出现。

## 页面在 Magpie 里加载不出来（阻塞）

Magpie 把插件页面放进 `iframe sandbox="allow-scripts"`，没有 `allow-same-origin`，
文档是不透明源（`origin` 为 `"null"`）。这带来三个坑：

- `fetch` 带自定义头会先发 `OPTIONS` 预检。服务必须应答 `OPTIONS`，并回
  `Access-Control-Allow-Origin: null`、`Access-Control-Allow-Headers`。只放行
  `Origin: null` 和服务自己的地址，其他来源 403。
- 不透明源里 `'self'` 匹配不到 `http://127.0.0.1:<port>`。CSP 的 `script-src`、
  `style-src`、`img-src`、`connect-src` 都要把本机地址显式列出来，否则 WebKit
  会拦掉。
- 页面用相对地址 `api/data`，不要用 `/api/data`：magpie web 挂在带路径前缀的
  反向代理下时，绝对路径会指错地方。

测试里要有一条真正跑预检 + `Origin: null` 读取的用例（见 `quota-expiry.test.mjs`）。

## 服务信任任意 Origin、Host 校验不全（阻塞）

- `Host` 必须连端口一起校验（`127.0.0.1:<实际端口>`、`localhost:<实际端口>`、
  `[::1]:<实际端口>`），只比主机名会被 DNS 重绑定和别的端口绕过。
- 页面 HTML 里带着 token，所以 HTML 不能回 `Access-Control-Allow-Origin: null`，
  只有数据接口可以；别的来源读 HTML 一律 403。
- `frame-ancestors` 不要写 `*`。只列 Magpie 的宿主：`wails://localhost` 与本机
  的 http(s) 地址。

## 批次窗口与路由数据（阻塞）

- 供应商插件把每个积分包写成 `aside: true` 的只展示窗口，汇总窗口照旧负责路由。
- WorkBuddy 的 `packageBatches()` 要封顶（现在 3 条），并且**逐个包** try/catch：
  一个畸形容量（带空格、非数字）不能让整个账号丢掉 `cycleOf` 和 `runsOutOf`。
  批次的追加要独立于路由数据的计算，二者不能共用一个 try。
- `creditBatches` / `packageBatches` 按「名字 + 到期时间」合并同一笔赠送，避免
  一天签到留十几行。

## 版本号与合并（阻塞）

- 每次改供应商包，先看 `upstream/main` 与 npm 上的版本：`0.2.77`、`0.2.76`
  这种号可能已经发布。rebase 到最新 main 后再取下一个版本号。
- rebase 时 `README.md` 用 `git checkout upstream/main -- README.md`，只加自己
  那一行。用旧的 README 副本会删掉别的包的条目、回退旧文案——评审第 5 项就是
  这个。
- 不要顺手重排 `package.json` 的 `exports` 之类的无关格式。

## 文档与代码一致（阻塞）

- README 说 Trae Global 也列批次，代码就必须真的给 Global 输出批次
  （`dollarBatchWindows`）。写之前先确认两个 realm 都有实现。
- 界面只有中文，`page.titles` 就只有 `zh`，并在 summary 里说明。

## 非阻塞但该做

- 单色 SVG 图标（`currentColor`）不能在服务端写成白色：浅色主题看不见。页面按
  主题给单色图标上滤镜。
- 不要内置 PNG 位图；名称和图标来自 `plugin-providers.json`，没有图标时用首字母
  的轻量 SVG。
- `waiting()` 不能覆盖刚画出来的错误横幅，否则用户看不到失败原因。
- `expiringRow` 要拿到 `provider`（批次行自己带）；`eventLine` 的 `windowLabel`
  要传 provider 的 id，不是显示名。
- 网关地址：`MAGPIE_ADDR` 优先，其次读 `gateway.json`，再退回默认端口；`[::]`
  与 `0.0.0.0` 都归一成 `127.0.0.1`。端口被旧实例占着时先复用，等它退出后接管。
- 还要补的：英文界面、Magpie 自己的菜单（代替原生 `<select>`）。
